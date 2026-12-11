const assert = require('node:assert/strict');
const test = require('node:test');
const MySQLSessionStore = require('../session-store');

function createPool() {
  const sessions = new Map();
  return {
    sessions,
    async query(sql, values) {
      if (sql.includes('SELECT expires, data')) {
        const row = sessions.get(values[0]);
        return [[row ? { expires: row.expires, data: row.data } : undefined].filter(Boolean)];
      }
      if (sql.includes('INSERT INTO support_sessions')) {
        sessions.set(values[0], { expires: values[1], data: values[2] });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('UPDATE support_sessions SET expires')) {
        const row = sessions.get(values[1]);
        if (row) row.expires = values[0];
        return [{ affectedRows: row ? 1 : 0 }];
      }
      if (sql.includes('DELETE FROM support_sessions WHERE sid')) {
        sessions.delete(values[0]);
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL in session store test: ${sql}`);
    },
  };
}

function call(store, method, ...args) {
  return new Promise((resolve, reject) => {
    store[method](...args, (error, value) => error ? reject(error) : resolve(value));
  });
}

test('stores, reads, and touches sessions in the MySQL session table', async () => {
  const pool = createPool();
  const store = new MySQLSessionStore(pool);
  const sessionData = {
    userId: 7,
    cookie: { expires: new Date(Date.now() + 60_000).toISOString(), maxAge: 60_000 },
  };

  await call(store, 'set', 'session-id', sessionData);
  assert.deepEqual(await call(store, 'get', 'session-id'), sessionData);

  const updatedExpiry = Date.now() + 120_000;
  await call(store, 'touch', 'session-id', {
    cookie: { expires: new Date(updatedExpiry).toISOString() },
  });
  assert.equal(pool.sessions.get('session-id').expires, updatedExpiry);
  clearInterval(store.cleanupTimer);
});

test('deletes expired sessions when they are read', async () => {
  const pool = createPool();
  const store = new MySQLSessionStore(pool);
  pool.sessions.set('expired-session', {
    expires: Date.now() - 1,
    data: JSON.stringify({ userId: 7 }),
  });

  assert.equal(await call(store, 'get', 'expired-session'), null);
  assert.equal(pool.sessions.has('expired-session'), false);
  clearInterval(store.cleanupTimer);
});
