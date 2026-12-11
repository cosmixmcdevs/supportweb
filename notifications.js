async function createNotification(connection, {
  recipientUserId,
  actorUserId,
  ticketId,
  type,
  message,
}) {
  if (Number(recipientUserId) === Number(actorUserId)) return null;

  const [result] = await connection.query(`
    INSERT INTO support_notifications
      (recipient_user_id, actor_user_id, ticket_id, type, message)
    VALUES (?, ?, ?, ?, ?)
  `, [recipientUserId, actorUserId, ticketId, type, message]);

  return result.insertId;
}

async function notifyTicketStaff(connection, {
  actorUserId,
  ticketId,
  type,
  message,
  excludeUserIds = [],
}) {
  const [staff] = await connection.query(`
    SELECT u.id
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    WHERE r.can_manage_tickets = 1 AND u.id != ?
  `, [actorUserId]);
  const excluded = new Set(excludeUserIds.map(Number));
  const notificationIds = [];

  for (const member of staff) {
    if (excluded.has(Number(member.id))) continue;
    const notificationId = await createNotification(connection, {
      recipientUserId: member.id,
      actorUserId,
      ticketId,
      type,
      message,
    });
    if (notificationId !== null) notificationIds.push(notificationId);
  }

  return notificationIds;
}

module.exports = { createNotification, notifyTicketStaff };
