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

async function findPingableUsers(database, {
  actorUserId,
  canManageTickets,
  ticketId = null,
}) {
  const [staff] = await database.query(`
    SELECT u.id, u.username, r.name AS role_name, r.can_manage_tickets
    FROM support_users u
    JOIN support_roles r ON r.id = u.role_id
    WHERE r.can_manage_tickets = 1 AND u.id != ?
    ORDER BY u.username
  `, [actorUserId]);

  const users = staff.map((member) => ({ ...member, kind: 'staff' }));
  if (!canManageTickets || !ticketId) return users;

  const [[ticketCreator]] = await database.query(`
    SELECT u.id, u.username, r.name AS role_name, r.can_manage_tickets
    FROM support_tickets t
    JOIN support_users u ON u.id = t.user_id
    JOIN support_roles r ON r.id = u.role_id
    WHERE t.id = ? AND u.id != ? AND r.can_manage_tickets = 0
  `, [ticketId, actorUserId]);

  if (ticketCreator) users.push({ ...ticketCreator, kind: 'ticket_creator' });
  return users;
}

async function findPingableUser(database, {
  userId,
  actorUserId,
  canManageTickets,
  ticketId = null,
}) {
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1) return null;

  const users = await findPingableUsers(database, {
    actorUserId,
    canManageTickets,
    ticketId,
  });
  return users.find((user) => Number(user.id) === Number(userId)) || null;
}

async function findMentionedUsers(database, {
  message,
  actorUserId,
  canManageTickets,
  ticketId = null,
}) {
  const usernames = extractMentionedUsernames(message);
  if (!usernames.length) return [];

  const users = await findPingableUsers(database, {
    actorUserId,
    canManageTickets,
    ticketId,
  });
  const mentioned = new Set(usernames);
  return users.filter((user) => mentioned.has(user.username.toLowerCase()));
}

async function notifyMentionedUsers(connection, {
  message,
  actorUserId,
  actorUsername,
  ticketId,
  canManageTickets,
  excludeUserIds = [],
}) {
  const excluded = new Set(excludeUserIds.map(Number));
  const mentionedUsers = await findMentionedUsers(connection, {
    message,
    actorUserId,
    canManageTickets,
    ticketId,
  });
  const notifiedUserIds = [];

  for (const member of mentionedUsers) {
    if (excluded.has(Number(member.id))) continue;
    await createNotification(connection, {
      recipientUserId: member.id,
      actorUserId,
      ticketId,
      type: member.kind === 'staff' ? 'staff_mention' : 'ticket_mention',
      message: member.kind === 'staff'
        ? `${actorUsername} mentioned you on a ticket.`
        : `${actorUsername} mentioned you in your ticket.`,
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
  findPingableUsers,
  findPingableUser,
  findMentionedUsers,
  notifyMentionedUsers,
  pingStaff,
};
