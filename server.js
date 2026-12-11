require('dotenv').config();

const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');
const session = require('express-session');
const { rateLimit } = require('express-rate-limit');
const helmet = require('helmet');
const { pool, initializeDatabase } = require('./database');
const MySQLSessionStore = require('./session-store');
const { createOwnerAccount } = require('./owner-account');
const sessionStore = new MySQLSessionStore(pool);

const app = express();
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  req.body ??= {};
  next();
});
app.use(session({
  name: 'cosmixmc.sid',
  secret: process.env.SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000,
  },
}));
sessionStore.on('error', (error) => console.error('Session store error:', error));

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many accounts created from this address. Please try again later.' },
});
const usernamePattern = /^[A-Za-z0-9_]{3,16}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const categories = new Set(['General', 'Technical', 'Billing', 'Account']);

async function findUserById(id) {
  const [rows] = await pool.query(`
    SELECT u.id, u.email, u.username, u.created_at, r.id AS role_id, r.name AS role_name,
      r.can_manage_tickets, r.is_owner
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    WHERE u.id = ?
  `, [id]);
  return rows[0] || null;
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    createdAt: user.created_at,
    role: {
      id: user.role_id,
      name: user.role_name,
      canManageTickets: Boolean(user.can_manage_tickets),
      isOwner: Boolean(user.is_owner),
    },
  };
}

const requireUser = asyncRoute(async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Please log in to continue.' });
  req.user = await findUserById(req.session.userId);
  if (!req.user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Your account could not be found. Please log in again.' });
  }
  next();
});

const requireOwner = (req, res, next) => {
  if (!req.user.is_owner) return res.status(403).json({ error: 'Only an owner can manage staff roles.' });
  next();
};

const requireTicketManager = (req, res, next) => {
  if (!req.user.can_manage_tickets) return res.status(403).json({ error: 'You do not have permission to manage tickets.' });
  next();
};

app.post('/api/auth/signup', signupLimiter, asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!emailPattern.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (!usernamePattern.test(username)) {
    return res.status(400).json({ error: 'Use your Minecraft username (3–16 letters, numbers, or underscores).' });
  }
  if (password.length < 10 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Your password must be at least 10 characters and no more than 72 bytes.' });
  }
  const [[memberRole]] = await pool.query('SELECT id FROM support_roles WHERE is_default = 1 LIMIT 1');
  if (!memberRole) throw new Error('The default Member role is missing.');
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const [result] = await pool.query(
      'INSERT INTO support_users (email, username, password_hash, role_id) VALUES (?, ?, ?, ?)',
      [email, username, passwordHash, memberRole.id],
    );
    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => error ? reject(error) : resolve());
    });
    req.session.userId = result.insertId;
    res.status(201).json({ user: publicUser(await findUserById(result.insertId)) });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That email or Minecraft username is already registered.' });
    }
    throw error;
  }
}));

app.post('/api/auth/login', loginLimiter, asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const [rows] = await pool.query(
    'SELECT id, password_hash FROM support_users WHERE email = ? LIMIT 1',
    [email],
  );
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
  req.session.userId = user.id;
  res.json({ user: publicUser(await findUserById(user.id)) });
}));

app.post('/api/auth/logout', requireUser, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('cosmixmc.sid');
    res.json({ ok: true });
  });
});

app.get('/api/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

app.get('/api/tickets', requireUser, asyncRoute(async (req, res) => {
  const canManage = Boolean(req.user.can_manage_tickets);
  const [rows] = await pool.query(`
    SELECT t.id, t.subject, t.category, t.status, t.created_at, t.updated_at,
      u.username AS customer_username, u.email AS customer_email,
      (SELECT message FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message
    FROM support_tickets t
    JOIN support_users u ON u.id = t.user_id
    ${canManage ? '' : 'WHERE t.user_id = ?'}
    ORDER BY t.updated_at DESC, t.id DESC
    LIMIT 100
  `, canManage ? [] : [req.user.id]);
  res.json({ tickets: rows });
}));

app.post('/api/tickets', requireUser, asyncRoute(async (req, res) => {
  const subject = String(req.body.subject || '').trim();
  const category = String(req.body.category || '');
  const message = String(req.body.message || '').trim();
  if (subject.length < 4 || subject.length > 120) {
    return res.status(400).json({ error: 'The subject must be between 4 and 120 characters.' });
  }
  if (!categories.has(category)) return res.status(400).json({ error: 'Choose a valid ticket category.' });
  if (message.length < 10 || message.length > 5000) {
    return res.status(400).json({ error: 'The message must be between 10 and 5,000 characters.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [ticketResult] = await connection.query(
      'INSERT INTO support_tickets (user_id, subject, category) VALUES (?, ?, ?)',
      [req.user.id, subject, category],
    );
    await connection.query(
      'INSERT INTO support_messages (ticket_id, user_id, message) VALUES (?, ?, ?)',
      [ticketResult.insertId, req.user.id, message],
    );
    await connection.commit();
    res.status(201).json({ ticketId: ticketResult.insertId });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

app.get('/api/tickets/:id', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT t.id, t.user_id, t.subject, t.category, t.status, t.created_at, t.updated_at,
      u.username AS customer_username, u.email AS customer_email
    FROM support_tickets t
    JOIN support_users u ON u.id = t.user_id
    WHERE t.id = ?
  `, [req.params.id]);
  const ticket = rows[0];
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  if (Number(ticket.user_id) !== Number(req.user.id) && !req.user.can_manage_tickets) {
    return res.status(403).json({ error: 'You do not have access to this ticket.' });
  }
  const [messages] = await pool.query(`
    SELECT m.id, m.message, m.created_at, u.username, r.name AS role_name, r.is_owner
    FROM support_messages m
    JOIN support_users u ON u.id = m.user_id
    JOIN support_roles r ON r.id = u.role_id
    WHERE m.ticket_id = ?
    ORDER BY m.created_at, m.id
  `, [ticket.id]);
  res.json({ ticket, messages });
}));

app.post('/api/tickets/:id/messages', requireUser, asyncRoute(async (req, res) => {
  const message = String(req.body.message || '').trim();
  if (message.length < 1 || message.length > 5000) {
    return res.status(400).json({ error: 'Your reply must be between 1 and 5,000 characters.' });
  }
  const [rows] = await pool.query('SELECT user_id, status FROM support_tickets WHERE id = ?', [req.params.id]);
  const ticket = rows[0];
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const isCustomer = Number(ticket.user_id) === Number(req.user.id);
  if (!isCustomer && !req.user.can_manage_tickets) {
    return res.status(403).json({ error: 'You do not have access to this ticket.' });
  }
  if (ticket.status === 'closed' && !isCustomer) {
    return res.status(400).json({ error: 'Reopen this ticket before replying.' });
  }
  await pool.query(
    'INSERT INTO support_messages (ticket_id, user_id, message) VALUES (?, ?, ?)',
    [req.params.id, req.user.id, message],
  );
  await pool.query(
    "UPDATE support_tickets SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [isCustomer && ticket.status === 'closed' ? 'open' : ticket.status, req.params.id],
  );
  res.status(201).json({ ok: true });
}));

app.patch('/api/tickets/:id/status', requireUser, requireTicketManager, asyncRoute(async (req, res) => {
  const status = String(req.body.status || '');
  if (!['open', 'in_progress', 'closed'].includes(status)) {
    return res.status(400).json({ error: 'Choose a valid ticket status.' });
  }
  const [[ticket]] = await pool.query('SELECT id FROM support_tickets WHERE id = ?', [req.params.id]);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  await pool.query('UPDATE support_tickets SET status = ? WHERE id = ?', [status, req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/admin/roles', requireUser, requireOwner, asyncRoute(async (req, res) => {
  const [roles] = await pool.query(`
    SELECT r.id, r.name, r.can_manage_tickets, r.is_owner, r.is_default,
      COUNT(u.id) AS member_count
    FROM support_roles r
    LEFT JOIN support_users u ON u.role_id = r.id
    GROUP BY r.id
    ORDER BY r.is_owner DESC, r.is_default DESC, r.name
  `);
  res.json({ roles });
}));

app.post('/api/admin/roles', requireUser, requireOwner, asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{1,31}$/.test(name)) {
    return res.status(400).json({ error: 'Role names must be 2–32 characters and use letters, numbers, spaces, _ or -.' });
  }
  try {
    const [result] = await pool.query(
      'INSERT INTO support_roles (name, can_manage_tickets) VALUES (?, ?)',
      [name, req.body.canManageTickets === true ? 1 : 0],
    );
    res.status(201).json({ roleId: result.insertId });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A role with that name already exists.' });
    throw error;
  }
}));

app.get('/api/admin/users', requireUser, requireOwner, asyncRoute(async (req, res) => {
  const [users] = await pool.query(`
    SELECT u.id, u.email, u.username, u.created_at, r.id AS role_id, r.name AS role_name, r.is_owner
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    ORDER BY u.created_at DESC
    LIMIT 200
  `);
  res.json({ users });
}));

app.patch('/api/admin/users/:id/role', requireUser, requireOwner, asyncRoute(async (req, res) => {
  const roleId = Number(req.body.roleId);
  if (!Number.isSafeInteger(roleId) || roleId < 1) {
    return res.status(400).json({ error: 'Choose a valid staff role.' });
  }
  const [[role]] = await pool.query('SELECT id, is_owner FROM support_roles WHERE id = ?', [roleId]);
  if (!role || role.is_owner) {
    return res.status(400).json({ error: 'Only the terminal command can grant the Owner role.' });
  }
  if (Number(req.params.id) === Number(req.user.id)) {
    return res.status(400).json({ error: 'You cannot change your own owner role here.' });
  }
  const [[user]] = await pool.query('SELECT id FROM support_users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  await pool.query('UPDATE support_users SET role_id = ? WHERE id = ?', [role.id, req.params.id]);
  res.json({ ok: true });
}));

app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
}));

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body must be valid JSON.' });
  if (error.code === 'ER_DATA_TOO_LONG') return res.status(400).json({ error: 'One of the submitted fields is too long.' });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const port = Number(process.env.PORT || 3000);
function registerConsoleCommands() {
  let ownerCommandRunning = false;
  let consoleInputBuffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    consoleInputBuffer += chunk;
    if (consoleInputBuffer.length > 4096 && !consoleInputBuffer.includes('\n')) {
      console.error('Console command is too long.');
      consoleInputBuffer = '';
      return;
    }
    const lines = consoleInputBuffer.split(/\r?\n/);
    consoleInputBuffer = lines.pop() || '';
    for (const line of lines) {
      if (line.length > 512) {
        console.error('Console command is too long.');
        continue;
      }
      const [command, email, username, password, ...extra] = line.trim().split(/\s+/);
      if (command !== 'owner:add') continue;
      if (ownerCommandRunning) {
        console.error('An owner command is already running.');
        continue;
      }
      if (!email || !username || extra.length) {
        console.log('Usage: owner:add <email> <MinecraftUsername> [password]');
        continue;
      }
      ownerCommandRunning = true;
      createOwnerAccount(email, username, password)
        .then((account) => {
          console.log(`Owner account ready: ${account.email} (${account.username})`);
          if (account.temporaryPassword) {
            console.log(`Temporary password (shown once): ${account.temporaryPassword}`);
            console.log('Save it securely; use the owner:add command again to reset it if needed.');
          } else if (account.passwordWasSet) {
            console.log('The supplied password was set for this owner account.');
          } else {
            console.log('Existing password retained.');
          }
        })
        .catch((error) => console.error(`Could not create owner account: ${error.message}`))
        .finally(() => { ownerCommandRunning = false; });
    }
  });
}

initializeDatabase().then(() => {
  registerConsoleCommands();
  app.listen(port, '0.0.0.0', () => console.log(`CosmixMC Support listening on port ${port}`));
}).catch((error) => {
  console.error('Could not initialize the support database:', error);
  pool.end()
    .catch((closeError) => console.error('Could not close the database pool:', closeError))
    .finally(() => { process.exitCode = 1; });
});
