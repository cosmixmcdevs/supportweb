const assert = require('node:assert/strict');
const test = require('node:test');
const {
  hashPushEndpoint,
  isValidPushEndpoint,
} = require('../push-notifications');

test('accepts known browser push service endpoints over HTTPS', () => {
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/example'), true);
  assert.equal(isValidPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/example'), true);
  assert.equal(isValidPushEndpoint('https://web.push.apple.com/example'), true);
  assert.equal(isValidPushEndpoint('https://notify.windows.com/w/?token=example'), true);
});

test('rejects non-HTTPS and non-browser push endpoints', () => {
  assert.equal(isValidPushEndpoint('http://fcm.googleapis.com/fcm/send/example'), false);
  assert.equal(isValidPushEndpoint('https://127.0.0.1/admin'), false);
  assert.equal(isValidPushEndpoint('https://attacker.example/push'), false);
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com.attacker.example/push'), false);
});

test('hashes subscription endpoints into fixed-size identifiers', () => {
  const first = hashPushEndpoint('https://fcm.googleapis.com/fcm/send/example');
  const same = hashPushEndpoint('https://fcm.googleapis.com/fcm/send/example');
  const different = hashPushEndpoint('https://fcm.googleapis.com/fcm/send/other');

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, same);
  assert.notEqual(first, different);
});
