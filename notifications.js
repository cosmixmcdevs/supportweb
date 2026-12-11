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

module.exports = { createNotification };
