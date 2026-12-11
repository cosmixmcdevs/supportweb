const webPush = require('web-push');
const { createHash } = require('node:crypto');

let publicKey = null;
let enabled = false;
const deliveryRetryState = new Map();

const allowedPushHosts = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];

function configureWebPush(environment = process.env) {
  const configuredPublicKey = environment.VAPID_PUBLIC_KEY;
  const configuredPrivateKey = environment.VAPID_PRIVATE_KEY;
  if (!configuredPublicKey && !configuredPrivateKey) return false;
  if (!configuredPublicKey || !configuredPrivateKey || !environment.VAPID_SUBJECT) {
    throw new Error('Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT together.');
  }

  webPush.setVapidDetails(
    environment.VAPID_SUBJECT,
    configuredPublicKey,
    configuredPrivateKey,
  );
  publicKey = configuredPublicKey;
  enabled = true;
  return true;
}

function getVapidPublicKey() {
  return enabled ? publicKey : null;
}

function hashPushEndpoint(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex');
}

function isValidPushEndpoint(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const allowedHost = allowedPushHosts.some((host) => url.hostname === host)
    || url.hostname === 'notify.windows.com'
    || url.hostname.endsWith('.notify.windows.com');
  return url.protocol === 'https:'
    && !url.username
    && !url.password
    && (!url.port || url.port === '443')
    && allowedHost;
}

async function sendPendingPushNotifications(database) {
  if (!enabled) return 0;

  await database.query(`
    UPDATE support_notifications
    SET push_sent_at = CURRENT_TIMESTAMP
    WHERE push_sent_at IS NULL
      AND created_at < DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 10 MINUTE)
  `);
  const [notifications] = await database.query(`
    SELECT n.id, n.recipient_user_id, n.ticket_id, n.message
    FROM support_notifications n
    WHERE n.push_sent_at IS NULL
    ORDER BY n.id
    LIMIT 50
  `);

  let deliveredCount = 0;
  for (const notification of notifications) {
    const retryState = deliveryRetryState.get(Number(notification.id));
    if (retryState && retryState.retryAt > Date.now()) continue;

    const [subscriptions] = await database.query(
      'SELECT id, endpoint, p256dh, auth FROM support_push_subscriptions WHERE user_id = ?',
      [notification.recipient_user_id],
    );
    let deliveryFailed = false;
    const payload = JSON.stringify({
      title: 'CosmixMC Support',
      body: notification.message,
      tag: `notification-${notification.id}`,
      url: `/?ticket=${encodeURIComponent(notification.ticket_id)}`,
    });

    for (const subscription of subscriptions) {
      try {
        await webPush.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        }, payload, { TTL: 120, urgency: 'high' });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await database.query('DELETE FROM support_push_subscriptions WHERE id = ?', [subscription.id]);
        } else {
          deliveryFailed = true;
          console.error(
            'Device push delivery failed for notification',
            notification.id,
            error.statusCode || error.code || 'network error',
          );
        }
      }
    }

    if (deliveryFailed) {
      const attempts = (retryState?.attempts || 0) + 1;
      const retryDelay = Math.min(60000, 2000 * (2 ** Math.min(attempts, 5)));
      deliveryRetryState.set(Number(notification.id), {
        attempts,
        retryAt: Date.now() + retryDelay,
      });
    } else {
      deliveryRetryState.delete(Number(notification.id));
      await database.query(
        'UPDATE support_notifications SET push_sent_at = CURRENT_TIMESTAMP WHERE id = ? AND push_sent_at IS NULL',
        [notification.id],
      );
      deliveredCount += subscriptions.length;
    }
  }
  return deliveredCount;
}

function startPushDelivery(database) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sendPendingPushNotifications(database);
    } catch (error) {
      console.error('Device push queue failed:', error);
    } finally {
      running = false;
      setTimeout(run, 2000);
    }
  };
  run();
}

module.exports = {
  configureWebPush,
  getVapidPublicKey,
  hashPushEndpoint,
  isValidPushEndpoint,
  sendPendingPushNotifications,
  startPushDelivery,
};
