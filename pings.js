const { createNotification } = require('./notifications');

function extractMentionedUsernames(message) {
  const usernames = new Set();
  const mentionPattern = /(?:^|[^A-Za-z0-9_])@([A-Za-z0-9_]{3,16})(?![A-Za-z0-9_])/g;
  for (const match of String(message || '').matchAll(mentionPattern)) {
    usernames.add(match[1].toLowerCase());
  }
  return [...usernames];
}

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

async function findMentionedStaff(database, message, actorUserId) {
  const usernames = extractMentionedUsernames(message);
  if (!usernames.length) return [];

  const placeholders = usernames.map(() => '?').join(', ');
  const [staff] = await database.query(`
    SELECT u.id, u.username, r.name AS role_name
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    WHERE r.can_manage_tickets = 1
      AND u.id != ?
      AND LOWER(u.username) IN (${placeholders})
    ORDER BY u.username
  `, [actorUserId, ...usernames]);

  return staff;
}

async function notifyMentionedStaff(connection, {
  message,
  actorUserId,
  actorUsername,
  ticketId,
  excludeUserIds = [],
}) {
  const excluded = new Set(excludeUserIds.map(Number));
  const staff = await findMentionedStaff(connection, message, actorUserId);
  const notifiedUserIds = [];

  for (const member of staff) {
    if (excluded.has(Number(member.id))) continue;
    await createNotification(connection, {
      recipientUserId: member.id,
      actorUserId,
      ticketId,
      type: 'staff_mention',
      message: `${actorUsername} mentioned you on a ticket.`,
    });
    notifiedUserIds.push(Number(member.id));
  }

  return notifiedUserIds;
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

module.exports = {
  extractMentionedUsernames,
  findPingableStaff,
  findMentionedStaff,
  notifyMentionedStaff,
  pingStaff,
};
