require('dotenv').config();

const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { pool, initializeDatabase } = require('./database');
const { logAudit } = require('./audit-log');

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const usernamePattern = /^[A-Za-z0-9_]{3,16}$/;

async function createOwnerAccount(rawEmail, username, suppliedPassword) {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!emailPattern.test(email) || email.length > 254) {
    throw new Error('Enter a valid email address.');
  }
  if (!usernamePattern.test(username || '')) {
    throw new Error('Minecraft usernames must be 3–16 letters, numbers, or underscores.');
  }

  await initializeDatabase();
  const [[ownerRole]] = await pool.query('SELECT id FROM support_roles WHERE is_owner = 1 LIMIT 1');
  if (!ownerRole) throw new Error('The Owner role is missing from the database.');

  const [[existingUser]] = await pool.query('SELECT id FROM support_users WHERE email = ?', [email]);
  const password = suppliedPassword || (!existingUser ? randomBytes(18).toString('base64url') : null);
  if (password && (password.length < 10 || Buffer.byteLength(password, 'utf8') > 72)) {
    throw new Error('Passwords must be at least 10 characters and no more than 72 bytes.');
  }

  if (password) {
    const passwordHash = await bcrypt.hash(password, 12);
    if (existingUser) {
      await pool.query(
        'UPDATE support_users SET username = ?, password_hash = ?, role_id = ? WHERE id = ?',
        [username, passwordHash, ownerRole.id, existingUser.id],
      );
    } else {
      await pool.query(
        'INSERT INTO support_users (email, username, password_hash, role_id) VALUES (?, ?, ?, ?)',
        [email, username, passwordHash, ownerRole.id],
      );
    }
  } else {
    await pool.query(
      'UPDATE support_users SET username = ?, role_id = ? WHERE id = ?',
      [username, ownerRole.id, existingUser.id],
    );
  }

  const account = {
    email,
    username,
    existing: Boolean(existingUser),
    temporaryPassword: !existingUser && !suppliedPassword ? password : null,
    passwordWasSet: Boolean(suppliedPassword),
  };
  logAudit(existingUser ? 'owner.promoted' : 'account.created', {
    userId: existingUser ? existingUser.id : undefined,
    username,
    role: 'Owner',
    source: 'owner_command',
    passwordReset: Boolean(existingUser && suppliedPassword),
  });
  return account;
}

module.exports = { createOwnerAccount };
