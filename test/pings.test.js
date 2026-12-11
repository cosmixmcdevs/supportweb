const assert = require('node:assert/strict');
const test = require('node:test');
const {
  extractMentionedUsernames,
  findMentionedStaff,
  findPingableStaff,
  notifyMentionedStaff,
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

test('looks up mentioned ticket staff and excludes the message author', async () => {
  let queryValues;
  const database = {
    async query(sql, values) {
      assert.match(sql, /r\.can_manage_tickets = 1/);
      queryValues = values;
      return [[{ id: 8, username: 'ModName', role_name: 'Moderator' }]];
    },
  };

  const staff = await findMentionedStaff(database, 'Please help, @ModName!', 3);

  assert.deepEqual(staff, [{ id: 8, username: 'ModName', role_name: 'Moderator' }]);
  assert.deepEqual(queryValues, [3, 'modname']);
  assert.deepEqual(await findMentionedStaff(database, 'No mention here', 3), []);
});

test('sends in-app mention notifications and skips explicitly pinged staff', async () => {
  const inserts = [];
  const connection = {
    async query(sql, values) {
      if (sql.includes('SELECT u.id, u.username')) {
        return [[
          { id: 8, username: 'ModName', role_name: 'Moderator' },
          { id: 9, username: 'HelperName', role_name: 'Helper' },
        ]];
      }
      assert.match(sql, /INSERT INTO support_notifications/);
      inserts.push(values);
      return [{ insertId: inserts.length }];
    },
  };

  const notified = await notifyMentionedStaff(connection, {
    message: '@ModName can you check this, @HelperName?',
    actorUserId: 3,
    actorUsername: 'PlayerName',
    ticketId: 44,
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
