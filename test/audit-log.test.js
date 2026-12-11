const assert = require('node:assert/strict');
const test = require('node:test');
const { logAudit } = require('../audit-log');

test('writes timestamped JSON audit events without adding message content', () => {
  const originalLog = console.log;
  const output = [];
  console.log = (line) => output.push(line);
  try {
    logAudit('ticket.reply_added', {
      ticketId: 42,
      username: 'MinecraftName',
    });
  } finally {
    console.log = originalLog;
  }

  assert.equal(output.length, 1);
  assert.match(output[0], /^\[AUDIT\] /);
  const record = JSON.parse(output[0].slice('[AUDIT] '.length));
  assert.equal(record.event, 'ticket.reply_added');
  assert.equal(record.ticketId, 42);
  assert.equal(record.username, 'MinecraftName');
  assert.ok(Number.isFinite(Date.parse(record.timestamp)));
});
