const assert = require('node:assert/strict');
const test = require('node:test');
const { findPingableStaff, pingStaff } = require('../pings');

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
