const { createNotification } = require('./notifications');

async function findPingableStaff(database, staffUserId) {
  if (!Number.isSafeInteger(Number(staffUserId)) || Number(staffUserId) < 1) {
    return null;
  }

  const [[staff]] = await database.query(`
    SELECT u.id, u.username, r.name AS role_name
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    WHERE u.id = ? AND r.can_manage_tickets = 1
  `, [staffUserId]);

  return staff || null;
}

async function pingStaff(connection, {
  staffUserId,
  actorUserId,
  actorUsername,
  ticketId,
  context,
}) {
  const message = context === 'new_ticket'
    ? `${actorUsername} pinged you on a new ticket.`
    : `${actorUsername} pinged you on a ticket.`;

  return createNotification(connection, {
    recipientUserId: staffUserId,
    actorUserId,
    ticketId,
    type: 'staff_ping',
    message,
  });
}

module.exports = { findPingableStaff, pingStaff };
