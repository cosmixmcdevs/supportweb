require('dotenv').config();

const mysql = require('mysql2/promise');

const requiredEnvironment = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'SESSION_SECRET'];
const missingEnvironment = requiredEnvironment.filter((key) => !process.env[key]);
if (missingEnvironment.length) {
  throw new Error(`Missing required environment variables: ${missingEnvironment.join(', ')}`);
}

const databaseOptions = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
};
const pool = mysql.createPool({
  ...databaseOptions,
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
});

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_roles (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(32) NOT NULL UNIQUE,
      can_manage_tickets TINYINT(1) NOT NULL DEFAULT 0,
      is_owner TINYINT(1) NOT NULL DEFAULT 0,
      is_default TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(254) NOT NULL UNIQUE,
      username VARCHAR(16) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role_id INT UNSIGNED NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_support_users_role FOREIGN KEY (role_id) REFERENCES support_roles(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_tickets (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id BIGINT UNSIGNED NOT NULL,
      assigned_staff_id BIGINT UNSIGNED NULL,
      subject VARCHAR(120) NOT NULL,
      category VARCHAR(20) NOT NULL,
      status ENUM('open', 'in_progress', 'closed') NOT NULL DEFAULT 'open',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_support_tickets_user_updated (user_id, updated_at),
      INDEX idx_support_tickets_status_updated (status, updated_at),
      INDEX idx_support_tickets_assigned_staff (assigned_staff_id, updated_at),
      CONSTRAINT fk_support_tickets_user FOREIGN KEY (user_id) REFERENCES support_users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const [[assignedStaffColumn]] = await pool.query(`
    SELECT COUNT(*) AS column_count
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'support_tickets'
      AND column_name = 'assigned_staff_id'
  `);
  if (!Number(assignedStaffColumn.column_count)) {
    await pool.query(`
      ALTER TABLE support_tickets
      ADD COLUMN assigned_staff_id BIGINT UNSIGNED NULL,
      ADD INDEX idx_support_tickets_assigned_staff (assigned_staff_id, updated_at)
    `);
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_messages (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      ticket_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_support_messages_ticket_created (ticket_id, created_at),
      CONSTRAINT fk_support_messages_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
      CONSTRAINT fk_support_messages_user FOREIGN KEY (user_id) REFERENCES support_users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_sessions (
      sid VARCHAR(128) NOT NULL PRIMARY KEY,
      expires BIGINT UNSIGNED NOT NULL,
      data MEDIUMTEXT NOT NULL,
      INDEX idx_support_sessions_expires (expires)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_notifications (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      recipient_user_id BIGINT UNSIGNED NOT NULL,
      actor_user_id BIGINT UNSIGNED NULL,
      ticket_id BIGINT UNSIGNED NOT NULL,
      type VARCHAR(32) NOT NULL,
      message VARCHAR(250) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      read_at TIMESTAMP NULL DEFAULT NULL,
      push_sent_at TIMESTAMP NULL DEFAULT NULL,
      INDEX idx_support_notifications_recipient_read_created
        (recipient_user_id, read_at, created_at),
      INDEX idx_support_notifications_push_pending (push_sent_at, created_at),
      CONSTRAINT fk_support_notifications_recipient
        FOREIGN KEY (recipient_user_id) REFERENCES support_users(id) ON DELETE CASCADE,
      CONSTRAINT fk_support_notifications_actor
        FOREIGN KEY (actor_user_id) REFERENCES support_users(id) ON DELETE SET NULL,
      CONSTRAINT fk_support_notifications_ticket
        FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const [[pushSentAtColumn]] = await pool.query(`
    SELECT COUNT(*) AS column_count
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'support_notifications'
      AND column_name = 'push_sent_at'
  `);
  if (!Number(pushSentAtColumn.column_count)) {
    await pool.query('ALTER TABLE support_notifications ADD COLUMN push_sent_at TIMESTAMP NULL DEFAULT NULL');
  }
  const [[pushPendingIndex]] = await pool.query(`
    SELECT COUNT(*) AS index_count
    FROM information_schema.statistics
    WHERE table_schema = DATABASE()
      AND table_name = 'support_notifications'
      AND index_name = 'idx_support_notifications_push_pending'
  `);
  if (!Number(pushPendingIndex.index_count)) {
    await pool.query('ALTER TABLE support_notifications ADD INDEX idx_support_notifications_push_pending (push_sent_at, created_at)');
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_push_subscriptions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id BIGINT UNSIGNED NOT NULL,
      endpoint TEXT NOT NULL,
      endpoint_hash CHAR(64) NOT NULL UNIQUE,
      p256dh VARCHAR(255) NOT NULL,
      auth VARCHAR(255) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_support_push_subscriptions_user (user_id),
      CONSTRAINT fk_support_push_subscriptions_user
        FOREIGN KEY (user_id) REFERENCES support_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    INSERT IGNORE INTO support_roles (name, can_manage_tickets, is_owner, is_default)
    VALUES ('Owner', 1, 1, 0), ('Member', 0, 0, 1)
  `);
}

module.exports = { pool, initializeDatabase, databaseOptions };
