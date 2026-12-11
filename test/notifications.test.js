const assert = require('node:assert/strict');
const test = require('node:test');
const { createNotification, notifyTicketStaff } = require('../notifications');

function createDb() {
  const inserts = [];
  return {
    inserts,
    async query(sql, values) {
      assert.match(sql, /INSERT INTO support_notifications/);
      inserts.push(values);
      return [{ insertId: inserts.length }];
    },
  };
}

test('creates a notification with its recipient, actor, ticket, and message', async () => {
  const db = createDb();
  const id = await createNotification(db, {
    recipientUserId: 5,
    actorUserId: 2,
    ticketId: 14,
    type: 'staff_ping',
    message: 'A player pinged you on a ticket.',
  });

  assert.equal(id, 1);
  assert.deepEqual(db.inserts[0], [5, 2, 14, 'staff_ping', 'A player pinged you on a ticket.']);
});

test('does not create a self-notification', async () => {
  const db = createDb();
  const id = await createNotification(db, {
    recipientUserId: 2,
    actorUserId: 2,
    ticketId: 14,
    type: 'staff_ping',
    message: 'Self ping.',
  });

  assert.equal(id, null);
  assert.equal(db.inserts.length, 0);
});

test('notifies ticket staff except the actor and explicitly excluded staff', async () => {
  const inserts = [];
  const db = {
    async query(sql, values) {
      if (/SELECT u\.id/.test(sql)) {
        assert.deepEqual(values, [3]);
        return [[{ id: 4 }, { id: 5 }, { id: 6 }]];
      }
      assert.match(sql, /INSERT INTO support_notifications/);
      inserts.push(values);
      return [{ insertId: inserts.length }];
    },
  };

  const ids = await notifyTicketStaff(db, {
    actorUserId: 3,
    ticketId: 14,
    type: 'ticket_created',
    message: 'A new ticket was opened.',
    excludeUserIds: [5],
  });

  assert.deepEqual(ids, [1, 2]);
  assert.deepEqual(inserts, [
    [4, 3, 14, 'ticket_created', 'A new ticket was opened.'],
    [6, 3, 14, 'ticket_created', 'A new ticket was opened.'],
  ]);
});
