const session = require('express-session');

class MySQLSessionStore extends session.Store {
  constructor(pool) {
    super();
    this.pool = pool;
    this.cleanupTimer = setInterval(() => {
      this.pool.query('DELETE FROM support_sessions WHERE expires <= ?', [Date.now()])
        .catch((error) => this.emit('error', error));
    }, 15 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  get(sid, callback) {
    this.pool.query('SELECT expires, data FROM support_sessions WHERE sid = ?', [sid])
      .then(async ([rows]) => {
        const row = rows[0];
        if (!row) return callback(null, null);
        if (Number(row.expires) <= Date.now()) {
          return this.destroy(sid, (error) => callback(error, null));
        }
        callback(null, JSON.parse(row.data));
      })
      .catch(callback);
  }

  set(sid, sessionData, callback = () => {}) {
    const cookie = sessionData.cookie || {};
    const expires = cookie.expires
      ? new Date(cookie.expires).getTime()
      : Date.now() + (Number(cookie.maxAge) || 24 * 60 * 60 * 1000);
    this.pool.query(`
      INSERT INTO support_sessions (sid, expires, data) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)
    `, [sid, expires, JSON.stringify(sessionData)])
      .then(() => callback(null))
      .catch(callback);
  }

  destroy(sid, callback = () => {}) {
    this.pool.query('DELETE FROM support_sessions WHERE sid = ?', [sid])
      .then(() => callback(null))
      .catch(callback);
  }

  touch(sid, sessionData, callback = () => {}) {
    const cookie = sessionData.cookie || {};
    const expires = cookie.expires
      ? new Date(cookie.expires).getTime()
      : Date.now() + (Number(cookie.maxAge) || 24 * 60 * 60 * 1000);
    this.pool.query('UPDATE support_sessions SET expires = ? WHERE sid = ?', [expires, sid])
      .then(() => callback(null))
      .catch(callback);
  }
}

module.exports = MySQLSessionStore;
