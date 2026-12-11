const assert = require('node:assert/strict');
const test = require('node:test');
const {
  extractMentionedUsernames,
  findMentionedUsers,
  findPingableStaff,
  findPingableUsers,
  findPingableUser,
  notifyMentionedUsers,
  pingStaff,
} = require('../pings');

test('extracts unique @usernames without interpreting email addresses as mentions', () => {
  assert.deepEqual(
    extractMentionedUsernames('Hi @ModName, ask @modname or email staff@example.com.'),
    ['modname'],
  );
  assert.deepEqual(extractMentionedUsernames('@ab @a_username @ThisNameIsTooLong123'), ['a_username']);
});

test('only resolves a user with ticket-management permission as pingable staff', async () => {
  const queries = [];
  const database = {
    async query(sql, values) {
      queries.push({ sql, values });
      return [[{ id: 7, username: 'ModName', role_name: 'Moderator' }]];
    },
  };

  assert.deepEqual(await findPingableStaff(database, '7'), {
    id: 7,
    username: 'ModName',
    role_name: 'Moderator',
  });
  assert.deepEqual(queries[0].values, ['7']);

  assert.equal(await findPingableStaff(database, 'not-an-id'), null);
  assert.equal(queries.length, 1);
});

test('sends a new-ticket ping through the notification store', async () => {
  let inserted;
  const connection = {
    async query(sql, values) {
      inserted = { sql, values };
      return [{ insertId: 15 }];
    },
  };

  const notificationId = await pingStaff(connection, {
    staffUserId: 7,
    actorUserId: 3,
    actorUsername: 'PlayerName',
    ticketId: 44,
    context: 'new_ticket',
  });

  assert.equal(notificationId, 15);
  assert.match(inserted.sql, /INSERT INTO support_notifications/);
  assert.deepEqual(inserted.values, [
    7,
    3,
    44,
    'staff_ping',
    'PlayerName pinged you on a new ticket.',
  ]);
});

test('customers can ping staff but cannot ping unrelated non-staff accounts', async () => {
  const queries = [];
  const database = {
    async query(sql, values) {
      queries.push({ sql, values });
      return [[{
        id: 8,
        username: 'ModName',
        role_name: 'Moderator',
        can_manage_tickets: 1,
      }]];
    },
  };

  const users = await findPingableUsers(database, {
    actorUserId: 3,
    canManageTickets: false,
    ticketId: 44,
  });
  assert.deepEqual(users.map((user) => user.kind), ['staff']);
  assert.equal(queries.length, 1);
  assert.equal(await findPingableUser(database, {
    userId: 9,
    actorUserId: 3,
    canManageTickets: false,
    ticketId: 44,
  }), null);
});

test('staff can ping only the non-staff creator of the current ticket', async () => {
  const database = {
    async query(sql, values) {
      if (sql.includes('FROM support_tickets t')) {
        assert.deepEqual(values, [44, 2]);
        return [[{
          id: 3,
          username: 'TicketPlayer',
          role_name: 'Member',
          can_manage_tickets: 0,
        }]];
      }
      return [[{
        id: 8,
        username: 'OtherStaff',
        role_name: 'Moderator',
        can_manage_tickets: 1,
      }]];
    },
  };

  const users = await findPingableUsers(database, {
    actorUserId: 2,
    canManageTickets: true,
    ticketId: 44,
  });
  assert.deepEqual(users.map((user) => user.kind), ['staff', 'ticket_creator']);

  const creator = await findPingableUser(database, {
    userId: 3,
    actorUserId: 2,
    canManageTickets: true,
    ticketId: 44,
  });
  assert.equal(creator.kind, 'ticket_creator');

  assert.equal(await findPingableUser(database, {
    userId: 9,
    actorUserId: 2,
    canManageTickets: true,
    ticketId: 44,
  }), null);
});

test('only resolves mentioned users from the actor ticket-specific ping list', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM support_tickets t')) {
        return [[{ id: 3, username: 'TicketPlayer', role_name: 'Member', can_manage_tickets: 0 }]];
      }
      return [[{ id: 8, username: 'ModName', role_name: 'Moderator', can_manage_tickets: 1 }]];
    },
  };

  const users = await findMentionedUsers(database, {
    message: 'Please help @ModName and @TicketPlayer',
    actorUserId: 2,
    canManageTickets: true,
    ticketId: 44,
  });
  assert.deepEqual(users.map((user) => user.username), ['ModName', 'TicketPlayer']);
});

test('sends in-app mention notifications and skips explicitly pinged users', async () => {
  const inserts = [];
  const connection = {
    async query(sql, values) {
      if (sql.includes('FROM support_tickets t')) {
        return [[{ id: 9, username: 'HelperName', role_name: 'Helper', can_manage_tickets: 0 }]];
      }
      if (sql.includes('SELECT u.id, u.username')) {
        return [[
          { id: 8, username: 'ModName', role_name: 'Moderator', can_manage_tickets: 1 },
        ]];
      }
      assert.match(sql, /INSERT INTO support_notifications/);
      inserts.push(values);
      return [{ insertId: inserts.length }];
    },
  };

  const notified = await notifyMentionedUsers(connection, {
    message: '@ModName can you check this, @HelperName?',
    actorUserId: 3,
    actorUsername: 'PlayerName',
    ticketId: 44,
    canManageTickets: true,
    excludeUserIds: [9],
  });

  assert.deepEqual(notified, [8]);
  assert.deepEqual(inserts, [[
    8,
    3,
    44,
    'staff_mention',
    'PlayerName mentioned you on a ticket.',
  ]]);
});
