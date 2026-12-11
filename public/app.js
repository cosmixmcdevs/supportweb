const app = document.querySelector('#app');
const topbarActions = document.querySelector('#topbar-actions');
const toast = document.querySelector('#toast');

const state = {
  user: null,
  authMode: 'login',
  page: 'tickets',
  ticketId: null,
  notifications: [],
  unreadNotifications: 0,
  notificationPanelOpen: false,
  pushEnabled: false,
  devicePushEndpoint: null,
};
let notificationPollTimer = null;
let pingableUsersRefreshTimer = null;

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function statusLabel(status) {
  return ({ open: 'Open', in_progress: 'In progress', closed: 'Closed' })[status] || status;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('show');
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove('show'), 3200);
}

function updateTopbar() {
  topbarActions.innerHTML = state.user
    ? `<span class="top-user">Signed in as <strong>${escapeHtml(state.user.username)}</strong></span>
       <button class="ghost-btn device-notifications-button" id="device-notifications-button" type="button"
         aria-label="${state.pushEnabled ? 'Notifications enabled' : 'Enable notifications'}"
         title="${state.pushEnabled ? 'Notifications enabled' : 'Enable notifications'}" ${state.pushEnabled ? 'disabled' : ''}>
         <span class="device-label">${state.pushEnabled ? 'Notifications on' : 'Enable notifications'}</span>
         <span class="device-short-label">${state.pushEnabled ? 'On' : 'Alerts'}</span>
       </button>
       <div class="notification-wrap ${state.notificationPanelOpen ? 'notification-open' : ''}">
         <button class="notification-button" id="notifications-button" type="button" aria-label="Notifications, ${state.unreadNotifications} unread" aria-expanded="${state.notificationPanelOpen}">
           <span aria-hidden="true">♢</span>${state.unreadNotifications ? `<span class="notification-badge">${state.unreadNotifications > 99 ? '99+' : state.unreadNotifications}</span>` : ''}
         </button>
         ${state.notificationPanelOpen ? renderNotificationPanel() : ''}
       </div>
       <button class="ghost-btn" id="logout-button" type="button">Sign out</button>`
    : '';
  document.querySelector('#device-notifications-button')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await enableDeviceNotifications();
    } catch (error) {
      showToast(error.message, true);
      button.disabled = false;
    }
  });
  document.querySelector('#notifications-button')?.addEventListener('click', async () => {
    state.notificationPanelOpen = !state.notificationPanelOpen;
    if (state.notificationPanelOpen) await refreshNotifications();
    else updateTopbar();
  });
  topbarActions.querySelectorAll('[data-notification-id]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api(`/api/notifications/${encodeURIComponent(button.dataset.notificationId)}/read`, {
          method: 'PATCH',
        });
        state.ticketId = button.dataset.ticketId;
        state.page = state.user.role.canManageTickets ? 'inbox' : 'tickets';
        state.notificationPanelOpen = false;
        await refreshNotifications();
        await renderDashboard();
      } catch (error) {
        showToast(error.message, true);
      }
    });
  });
  document.querySelector('#mark-notifications-read')?.addEventListener('click', async () => {
    try {
      await api('/api/notifications/read-all', { method: 'PATCH' });
      await refreshNotifications();
    } catch (error) {
      showToast(error.message, true);
    }
  });
  document.querySelector('#logout-button')?.addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', {
        method: 'POST',
        body: { pushEndpoint: state.devicePushEndpoint },
      });
      window.clearInterval(notificationPollTimer);
      notificationPollTimer = null;
      state.user = null;
      state.page = 'tickets';
      state.notifications = [];
      state.unreadNotifications = 0;
      state.notificationPanelOpen = false;
      state.pushEnabled = false;
      state.devicePushEndpoint = null;
      renderAuth();
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

function renderNotificationPanel() {
  return `<section class="notification-panel" aria-label="Notifications">
    <div class="notification-panel-heading"><strong>Notifications</strong>
      ${state.unreadNotifications ? '<button id="mark-notifications-read" type="button">Mark all read</button>' : ''}
    </div>
    ${state.notifications.length
      ? `<div class="notification-list">${state.notifications.map((notification) => `
        <button class="notification-item ${notification.read_at ? '' : 'notification-unread'}" type="button"
          data-notification-id="${escapeHtml(notification.id)}" data-ticket-id="${escapeHtml(notification.ticket_id)}">
          <span class="notification-item-dot"></span>
          <span class="notification-item-copy">
            <strong>${escapeHtml(notification.message)}</strong>
            <small>#${escapeHtml(notification.ticket_id)} · ${escapeHtml(notification.ticket_subject)} · ${escapeHtml(formatDate(notification.created_at))}</small>
          </span>
        </button>`).join('')}</div>`
      : '<div class="notification-empty">You’re all caught up.</div>'}
  </section>`;
}

async function refreshNotifications() {
  if (!state.user) return;
  try {
    const result = await api('/api/notifications');
    state.notifications = result.notifications;
    state.unreadNotifications = result.unreadCount;
    updateTopbar();
  } catch (error) {
    if (error.message !== 'Please log in to continue.') showToast(error.message, true);
  }
}

function startNotificationPolling() {
  window.clearInterval(notificationPollTimer);
  notificationPollTimer = window.setInterval(refreshNotifications, 20000);
  refreshNotifications();
}

function decodeVapidPublicKey(value) {
  const base64Value = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64Value.padEnd(Math.ceil(base64Value.length / 4) * 4, '=');
  const decoded = atob(padded);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

async function syncDevicePushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)
    || !('Notification' in window) || Notification.permission !== 'granted') return;

  const { publicKey } = await api('/api/push/public-key');
  if (!publicKey) return;
  const registration = await navigator.serviceWorker.register('/sw.js');
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  await api('/api/push/subscriptions', {
    method: 'POST',
    body: subscription.toJSON(),
  });
  state.pushEnabled = true;
  state.devicePushEndpoint = subscription.endpoint;
  updateTopbar();
}

async function enableDeviceNotifications() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)
    || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Device alerts need a supported browser and a secure HTTPS connection.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Allow notifications in your browser settings to receive device alerts.');
  }
  const { publicKey } = await api('/api/push/public-key');
  if (!publicKey) {
    throw new Error('Device alerts are not configured yet. Ask the server owner to set the VAPID keys in .env.');
  }
  const registration = await navigator.serviceWorker.register('/sw.js');
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeVapidPublicKey(publicKey),
    });
  }
  await api('/api/push/subscriptions', {
    method: 'POST',
    body: subscription.toJSON(),
  });
  state.pushEnabled = true;
  state.devicePushEndpoint = subscription.endpoint;
  updateTopbar();
  showToast('Device alerts are enabled.');
}

function openNotificationTicketFromUrl() {
  const ticketId = new URLSearchParams(window.location.search).get('ticket');
  if (!ticketId || !/^\d+$/.test(ticketId) || !Number.isSafeInteger(Number(ticketId)) || Number(ticketId) < 1) return;
  state.ticketId = ticketId;
  state.page = state.user.role.canManageTickets ? 'inbox' : 'tickets';
  window.history.replaceState(null, '', window.location.pathname);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.user) refreshNotifications();
});

function stopPingableUsersRefresh() {
  window.clearInterval(pingableUsersRefreshTimer);
  pingableUsersRefreshTimer = null;
}

async function refreshPingableUsers(select, ticketId, placeholder) {
  if (!select.isConnected) return;
  const query = ticketId ? `?ticketId=${encodeURIComponent(ticketId)}` : '';
  try {
    const { users } = await api(`/api/pingable-users${query}`);
    if (!select.isConnected) return;
    const selectedUserId = select.value;
    select.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>${users.map((user) => {
      const description = user.kind === 'ticket_creator' ? 'Ticket creator' : user.role_name;
      return `<option value="${escapeHtml(user.id)}" data-username="${escapeHtml(user.username)}" data-role="${escapeHtml(description)}">${escapeHtml(user.username)} · ${escapeHtml(description)}</option>`;
    }).join('')}`;
    if (users.some((user) => String(user.id) === selectedUserId)) {
      select.value = selectedUserId;
    }
    select.dispatchEvent(new Event('pingable-users-updated'));
  } catch (error) {
    if (select.isConnected && error.message !== 'Please log in to continue.') {
      showToast(error.message, true);
    }
  }
}

function watchPingableUsers(select, ticketId, placeholder) {
  stopPingableUsersRefresh();
  const refresh = () => refreshPingableUsers(select, ticketId, placeholder);
  select.addEventListener('focus', refresh);
  pingableUsersRefreshTimer = window.setInterval(refresh, 15000);
}

function attachMentionSuggestions(textarea, select) {
  if (!textarea || !select) return;
  const menu = textarea.parentElement.querySelector('.mention-menu');
  if (!menu) return;
  let activeIndex = 0;
  let mentionStart = null;

  function closeMenu() {
    menu.hidden = true;
    menu.innerHTML = '';
    mentionStart = null;
    textarea.removeAttribute('aria-activedescendant');
    textarea.setAttribute('aria-expanded', 'false');
  }

  function setActiveOption(options) {
    options.forEach((option, index) => {
      const active = index === activeIndex;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
    });
    const activeOption = options[activeIndex];
    if (activeOption) {
      textarea.setAttribute('aria-activedescendant', activeOption.id);
      activeOption.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderMenu() {
    const cursor = textarea.selectionStart;
    const precedingText = textarea.value.slice(0, cursor);
    const match = precedingText.match(/(?:^|[^A-Za-z0-9_])@([A-Za-z0-9_]*)$/);
    if (!match) {
      closeMenu();
      return;
    }

    mentionStart = cursor - match[1].length - 1;
    const query = match[1].toLowerCase();
    const matches = [...select.options]
      .filter((option) => option.value && option.dataset.username)
      .filter((option) => option.dataset.username.toLowerCase().startsWith(query))
      .slice(0, 8);

    menu.innerHTML = matches.length
      ? matches.map((option, index) => `
        <button class="mention-suggestion" type="button" role="option" aria-selected="false"
          id="mention-option-${index}" data-mention-index="${index}" data-mention-name="${escapeHtml(option.dataset.username)}">
          <strong>${escapeHtml(option.dataset.username)}</strong><span>${escapeHtml(option.dataset.role)}</span>
        </button>`).join('')
      : '<div class="mention-empty">No pingable users match.</div>';
    menu.hidden = false;
    textarea.setAttribute('aria-expanded', 'true');
    activeIndex = 0;
    setActiveOption([...menu.querySelectorAll('[data-mention-index]')]);
  }

  function chooseOption(option) {
    if (mentionStart === null) return;
    const username = option.dataset.mentionName;
    const cursor = textarea.selectionStart;
    const after = textarea.value.slice(cursor);
    const insertion = `@${username}${/^\s/.test(after) ? '' : ' '}`;
    textarea.value = `${textarea.value.slice(0, mentionStart)}${insertion}${after}`;
    const nextCursor = mentionStart + insertion.length;
    textarea.focus();
    textarea.setSelectionRange(nextCursor, nextCursor);
    closeMenu();
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  textarea.addEventListener('input', renderMenu);
  textarea.addEventListener('keyup', (event) => {
    if (event.key === 'Escape' || (!menu.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key))) return;
    renderMenu();
  });
  textarea.addEventListener('click', renderMenu);
  textarea.addEventListener('blur', () => window.setTimeout(closeMenu, 100));
  textarea.addEventListener('keydown', (event) => {
    if (menu.hidden) return;
    const options = [...menu.querySelectorAll('[data-mention-index]')];
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    } else if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      activeIndex = (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      setActiveOption(options);
    } else if (options.length && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault();
      chooseOption(options[activeIndex]);
    }
  });
  menu.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-mention-index]')) event.preventDefault();
  });
  menu.addEventListener('click', (event) => {
    const option = event.target.closest('[data-mention-index]');
    if (option) chooseOption(option);
  });
  select.addEventListener('pingable-users-updated', renderMenu);
}

function renderAuth() {
  stopPingableUsersRefresh();
  updateTopbar();
  app.innerHTML = `
    <section class="auth-layout">
      <div class="auth-intro">
        <span class="eyebrow">A better way to get help</span>
        <h1>Your next answer<br>is <em>just a ticket away.</em></h1>
        <p>Need a hand in the CosmixMC universe? Reach the right people, keep track of every update, and get back to playing.</p>
        <div class="feature-list">
          <span><i class="feature-icon">⌁</i> One place for all your support requests</span>
          <span><i class="feature-icon">↗</i> Follow replies from our server team</span>
          <span><i class="feature-icon">✦</i> Sign in with your Minecraft identity</span>
        </div>
      </div>
      <div class="auth-card">
        <h2 id="auth-title">Welcome back</h2>
        <p class="subtle" id="auth-description">Sign in to view your tickets and updates.</p>
        <div class="auth-tabs" role="tablist">
          <button class="auth-tab ${state.authMode === 'login' ? 'active' : ''}" type="button" data-auth-mode="login">Sign in</button>
          <button class="auth-tab ${state.authMode === 'signup' ? 'active' : ''}" type="button" data-auth-mode="signup">Create account</button>
        </div>
        <form id="auth-form" class="form-stack">
          <div class="field hidden" id="username-field">
            <label for="username">Minecraft username</label>
            <div class="input-wrap"><span class="input-icon">♙</span><input id="username" name="username" autocomplete="username" placeholder="Your in-game name" maxlength="16"></div>
            <span class="field-hint">Use your exact in-game name: 3–16 letters, numbers, or underscores.</span>
          </div>
          <div class="field">
            <label for="email">Email address</label>
            <div class="input-wrap"><span class="input-icon">✉</span><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" maxlength="254" required></div>
          </div>
          <div class="field">
            <label for="password">Password</label>
            <div class="input-wrap"><span class="input-icon">⌑</span><input id="password" name="password" type="password" autocomplete="current-password" placeholder="At least 10 characters" minlength="10" maxlength="72" required></div>
          </div>
          <div class="form-error" id="auth-error"></div>
          <button class="primary-btn full-width" type="submit" id="auth-submit">Sign in to support</button>
        </form>
      </div>
    </section>`;

  app.querySelectorAll('[data-auth-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.authMode = button.dataset.authMode;
      renderAuth();
    });
  });
  const signup = state.authMode === 'signup';
  app.querySelector('#username-field').classList.toggle('hidden', !signup);
  app.querySelector('#auth-title').textContent = signup ? 'Create your account' : 'Welcome back';
  app.querySelector('#auth-description').textContent = signup
    ? 'Create an account to open and follow support tickets.'
    : 'Sign in to view your tickets and updates.';
  app.querySelector('#auth-submit').textContent = signup ? 'Create support account' : 'Sign in to support';
  app.querySelector('#password').autocomplete = signup ? 'new-password' : 'current-password';
  app.querySelector('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const errorNode = app.querySelector('#auth-error');
    const button = app.querySelector('#auth-submit');
    button.disabled = true;
    button.textContent = signup ? 'Creating account…' : 'Signing in…';
    errorNode.textContent = '';
    try {
      const result = await api(`/api/auth/${signup ? 'signup' : 'login'}`, {
        method: 'POST',
        body: Object.fromEntries(form.entries()),
      });
      state.user = result.user;
      startNotificationPolling();
      syncDevicePushSubscription().catch((error) => showToast(error.message, true));
      state.page = 'tickets';
      openNotificationTicketFromUrl();
      await renderDashboard();
    } catch (error) {
      errorNode.textContent = error.message;
      button.disabled = false;
      button.textContent = signup ? 'Create support account' : 'Sign in to support';
    }
  });
}

function renderSidebar() {
  const canManage = state.user.role.canManageTickets;
  const isOwner = state.user.role.isOwner;
  const nav = [
    { page: 'tickets', label: 'My tickets', icon: '▤' },
    ...(canManage ? [{ page: 'inbox', label: 'Staff inbox', icon: '◫' }] : []),
    ...(isOwner ? [{ page: 'roles', label: 'Staff & roles', icon: '♧' }] : []),
  ];
  return `<aside class="sidebar">
    <div class="welcome-card">
      <span class="avatar">${escapeHtml(state.user.username.slice(0, 1).toUpperCase())}</span>
      <span class="welcome-copy"><strong>${escapeHtml(state.user.username)}</strong><small>${escapeHtml(state.user.role.name)}</small></span>
    </div>
    <div class="nav-label">Workspace</div>
    ${nav.map((item) => `<button class="nav-item ${state.page === item.page ? 'active' : ''}" type="button" data-page="${item.page}"><span class="nav-symbol">${item.icon}</span>${item.label}</button>`).join('')}
  </aside>`;
}

async function renderDashboard() {
  stopPingableUsersRefresh();
  updateTopbar();
  app.innerHTML = `<div class="app-layout">${renderSidebar()}<section class="main-panel"><div class="loading-state"><span class="spinner"></span><span>Loading your support workspace…</span></div></section></div>`;
  app.querySelectorAll('[data-page]').forEach((button) => {
    button.addEventListener('click', () => {
      state.page = button.dataset.page;
      state.ticketId = null;
      renderDashboard();
    });
  });
  if (state.ticketId) return renderTicketDetail(state.ticketId);
  if (state.page === 'roles') return renderRoles();
  if (state.page === 'new-ticket') return renderNewTicket();
  return renderTickets(state.page === 'inbox');
}

function setMain(html) {
  const panel = app.querySelector('.main-panel');
  if (panel) panel.innerHTML = html;
}

function ticketStats(tickets) {
  const openCount = tickets.filter((ticket) => ticket.status !== 'closed').length;
  const closedCount = tickets.length - openCount;
  return `<div class="stats-row">
    <div class="stat-card"><div class="stat-label"><span class="stat-dot"></span>Total tickets</div><div class="stat-number">${tickets.length}</div></div>
    <div class="stat-card"><div class="stat-label"><span class="stat-dot stat-green"></span>Active</div><div class="stat-number">${openCount}</div></div>
    <div class="stat-card"><div class="stat-label"><span class="stat-dot stat-gray"></span>Resolved</div><div class="stat-number">${closedCount}</div></div>
  </div>`;
}

function ticketRows(tickets, staffView) {
  if (!tickets.length) {
    return `<div class="empty-state"><div class="empty-icon">⌁</div><h3>${staffView ? 'Inbox is clear' : 'No tickets yet'}</h3>
      <p>${staffView ? 'New support requests will show up here.' : 'Whenever you need help, start a conversation with our team.'}</p>
      ${staffView ? '' : '<button class="primary-btn" id="empty-new-ticket" type="button">Create a ticket</button>'}</div>`;
  }
  return `<div class="ticket-list">${tickets.map((ticket) => `
    <button class="ticket-row" type="button" data-ticket-id="${escapeHtml(ticket.id)}">
      <span><span class="ticket-title">#${escapeHtml(ticket.id)} · ${escapeHtml(ticket.subject)}</span>
      <span class="ticket-meta">${staffView ? `${escapeHtml(ticket.customer_username)} · ` : ''}${escapeHtml(ticket.category)} · ${escapeHtml(formatDate(ticket.updated_at))}</span></span>
      <span class="ticket-status"><span class="status status-${escapeHtml(ticket.status)}">${escapeHtml(statusLabel(ticket.status))}</span></span>
      <span class="ticket-excerpt">${escapeHtml(ticket.last_message || 'No replies yet')}</span>
    </button>`).join('')}</div>`;
}

async function renderTickets(staffView) {
  try {
    const { tickets } = await api('/api/tickets');
    const heading = staffView ? 'Staff inbox' : 'Your tickets';
    setMain(`
      <div class="page-heading"><div><h1>${heading}</h1><p>${staffView ? 'Review requests and keep the community moving.' : 'Keep up with every conversation in one place.'}</p></div>
      ${staffView ? '' : '<button class="primary-btn" id="new-ticket-button" type="button">＋ New ticket</button>'}</div>
      ${staffView ? '' : ticketStats(tickets)}
      <section class="content-card"><div class="section-heading"><h2>${staffView ? 'All requests' : 'Recent requests'}</h2><span>${tickets.length} ${tickets.length === 1 ? 'ticket' : 'tickets'}</span></div>${ticketRows(tickets, staffView)}</section>`);
    app.querySelector('#new-ticket-button')?.addEventListener('click', () => {
      state.page = 'new-ticket';
      renderDashboard();
    });
    app.querySelector('#empty-new-ticket')?.addEventListener('click', () => {
      state.page = 'new-ticket';
      renderDashboard();
    });
    app.querySelectorAll('[data-ticket-id]').forEach((button) => {
      button.addEventListener('click', () => {
        state.ticketId = button.dataset.ticketId;
        renderDashboard();
      });
    });
  } catch (error) {
    setMain(`<div class="content-card empty-state"><h3>Tickets couldn’t load</h3><p>${escapeHtml(error.message)}</p></div>`);
  }
}

async function renderNewTicket() {
  let users;
  try {
    ({ users } = await api('/api/pingable-users'));
  } catch (error) {
    setMain(`<div class="content-card empty-state"><h3>Ticket form couldn’t load</h3><p>${escapeHtml(error.message)}</p></div>`);
    return;
  }
  const staffOptions = users.map((member) => `
    <option value="${escapeHtml(member.id)}" data-username="${escapeHtml(member.username)}" data-role="${escapeHtml(member.role_name)}">${escapeHtml(member.username)} · ${escapeHtml(member.role_name)}</option>
  `).join('');
  setMain(`
    <div class="page-heading"><div><h1>New ticket</h1><p>Tell us what’s going on and our team will take a look.</p></div></div>
    <section class="content-card"><div class="section-heading"><h2>Start a conversation</h2><span>We usually reply as soon as we can</span></div>
      <form class="new-ticket-form" id="new-ticket-form">
        <div class="form-grid">
          <div class="field"><label for="ticket-subject">Subject</label><input id="ticket-subject" name="subject" maxlength="120" placeholder="A short summary of the issue" required></div>
          <div class="field"><label for="ticket-category">Category</label><select id="ticket-category" name="category"><option>General</option><option>Technical</option><option>Billing</option><option>Account</option></select></div>
        </div>
        <div class="field"><label for="ticket-staff-ping">Ping a staff member <span class="field-optional">(optional)</span></label>
          <select id="ticket-staff-ping" name="assignedStaffId"><option value="">No specific staff member</option>${staffOptions}</select>
          <span class="field-hint">They’ll get an in-app notification and this ticket will be assigned to them.</span>
        </div>
        <div class="field"><label for="ticket-message">How can we help?</label><div class="mention-input-wrap"><textarea id="ticket-message" name="message" maxlength="5000" placeholder="Share the details that will help us understand your request…" aria-autocomplete="list" aria-controls="ticket-mention-menu" aria-expanded="false" autocomplete="off" required></textarea><div class="mention-menu" id="ticket-mention-menu" role="listbox" hidden></div></div><span class="field-hint">Type @ to choose a staff member to ping. Please don’t include your password or other sensitive information.</span></div>
        <div class="form-error" id="ticket-error"></div>
        <div class="reply-actions"><button class="ghost-btn" id="cancel-ticket" type="button">Cancel</button><button class="primary-btn" id="submit-ticket" type="submit">Submit ticket</button></div>
      </form>
    </section>`);
  watchPingableUsers(
    app.querySelector('#ticket-staff-ping'),
    null,
    'No specific staff member',
  );
  attachMentionSuggestions(
    app.querySelector('#ticket-message'),
    app.querySelector('#ticket-staff-ping'),
  );
  app.querySelector('#cancel-ticket').addEventListener('click', () => {
    state.page = 'tickets';
    renderDashboard();
  });
  app.querySelector('#new-ticket-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = app.querySelector('#submit-ticket');
    button.disabled = true;
    button.textContent = 'Submitting…';
    try {
      const formData = new FormData(event.currentTarget);
      const result = await api('/api/tickets', {
        method: 'POST',
        body: {
          ...Object.fromEntries(formData.entries()),
          assignedStaffId: formData.get('assignedStaffId') || null,
        },
      });
      state.page = 'tickets';
      state.ticketId = result.ticketId;
      await renderDashboard();
      showToast('Your support ticket is open.');
    } catch (error) {
      app.querySelector('#ticket-error').textContent = error.message;
      button.disabled = false;
      button.textContent = 'Submit ticket';
    }
  });
}

async function renderTicketDetail(ticketId) {
  stopPingableUsersRefresh();
  try {
    const [{ ticket, messages }, { users }] = await Promise.all([
      api(`/api/tickets/${encodeURIComponent(ticketId)}`),
      api(`/api/pingable-users?ticketId=${encodeURIComponent(ticketId)}`),
    ]);
    const staffView = state.user.role.canManageTickets;
    const pingableUserOptions = users.map((user) => {
      const description = user.kind === 'ticket_creator' ? 'Ticket creator' : user.role_name;
      return `<option value="${escapeHtml(user.id)}" data-username="${escapeHtml(user.username)}" data-role="${escapeHtml(description)}">${escapeHtml(user.username)} · ${escapeHtml(description)}</option>`;
    }).join('');
    setMain(`
      <section class="content-card ticket-detail">
        <div class="detail-top">
          <a class="back-link" id="ticket-back">← Back to ${staffView ? 'inbox' : 'my tickets'}</a>
          <div class="detail-title-row"><div><h2>#${escapeHtml(ticket.id)} · ${escapeHtml(ticket.subject)}</h2>
            <div class="detail-meta">${escapeHtml(ticket.customer_username)} · ${escapeHtml(ticket.category)} · ${escapeHtml(formatDate(ticket.created_at))}</div></div>
            <div class="detail-status-actions"><span class="status status-${escapeHtml(ticket.status)}">${escapeHtml(statusLabel(ticket.status))}</span>
              ${!staffView && ticket.status !== 'closed' ? '<button class="danger-btn" id="customer-close-ticket" type="button">Close ticket</button>' : ''}</div></div>
          ${staffView ? `<div class="field ticket-status-field"><label for="ticket-status">Update status</label><select id="ticket-status">
            ${['open', 'in_progress', 'closed'].map((status) => `<option value="${status}" ${status === ticket.status ? 'selected' : ''}>${escapeHtml(statusLabel(status))}</option>`).join('')}
          </select></div>` : ''}
        </div>
        <div class="message-thread">${messages.map((message) => {
          const isStaff = Boolean(message.is_owner) || message.role_name !== 'Member';
          return `<article class="message-card ${isStaff ? 'staff-message' : ''}">
            <div class="message-head"><span class="message-author">${escapeHtml(message.username)}${isStaff ? `<span class="message-role">${escapeHtml(message.role_name)}</span>` : ''}</span><time class="message-date">${escapeHtml(formatDate(message.created_at))}</time></div>
            <div class="message-body">${escapeHtml(message.message)}</div>
          </article>`;
        }).join('')}</div>
        ${ticket.status === 'closed' && !staffView ? '<div class="subtle closed-note">This ticket is closed. Reply below to reopen it.</div>' : ''}
        ${ticket.status === 'closed' && staffView ? '<div class="subtle closed-note">Reopen this ticket to reply.</div>' : `
          <form class="reply-form" id="reply-form"><div class="field"><label for="reply-message">Your reply</label><div class="mention-input-wrap"><textarea id="reply-message" name="message" maxlength="5000" placeholder="Add a message to this conversation…" aria-autocomplete="list" aria-controls="reply-mention-menu" aria-expanded="false" autocomplete="off" required></textarea><div class="mention-menu" id="reply-mention-menu" role="listbox" hidden></div></div><span class="field-hint">Type @ to choose ${staffView ? 'staff or this ticket’s creator' : 'a staff member'} to ping.</span></div>
          <div class="field reply-ping-field"><label for="reply-staff-ping">Ping someone on this ticket <span class="field-optional">(optional)</span></label><select id="reply-staff-ping" name="pingUserId"><option value="">No additional ping</option>${pingableUserOptions}</select><span class="field-hint">${staffView ? 'Staff can ping this ticket’s creator or another staff member.' : 'You can ping a staff member about this ticket.'}</span></div>
          <div class="reply-actions"><span class="form-error" id="reply-error">${ticket.status === 'closed' ? 'Replying will reopen this ticket.' : ''}</span><button class="primary-btn" id="reply-submit" type="submit">Send reply</button></div></form>`}
      </section>`);
    watchPingableUsers(
      app.querySelector('#reply-staff-ping'),
      ticketId,
      'No additional ping',
    );
    attachMentionSuggestions(
      app.querySelector('#reply-message'),
      app.querySelector('#reply-staff-ping'),
    );
    app.querySelector('#ticket-back').addEventListener('click', (event) => {
      event.preventDefault();
      state.ticketId = null;
      renderDashboard();
    });
    app.querySelector('#ticket-status')?.addEventListener('change', async (event) => {
      try {
        await api(`/api/tickets/${encodeURIComponent(ticketId)}/status`, {
          method: 'PATCH',
          body: { status: event.currentTarget.value },
        });
        showToast('Ticket status updated.');
        await renderTicketDetail(ticketId);
      } catch (error) {
        showToast(error.message, true);
        await renderTicketDetail(ticketId);
      }
    });
    app.querySelector('#customer-close-ticket')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api(`/api/tickets/${encodeURIComponent(ticketId)}/status`, {
          method: 'PATCH',
          body: { status: 'closed' },
        });
        await renderTicketDetail(ticketId);
        showToast('Ticket closed.');
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
      }
    });
    app.querySelector('#reply-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = app.querySelector('#reply-submit');
      button.disabled = true;
      button.textContent = 'Sending…';
      try {
        const formData = new FormData(event.currentTarget);
        await api(`/api/tickets/${encodeURIComponent(ticketId)}/messages`, {
          method: 'POST',
          body: {
            ...Object.fromEntries(formData.entries()),
            pingUserId: formData.get('pingUserId') || null,
          },
        });
        await renderTicketDetail(ticketId);
        showToast('Reply sent.');
      } catch (error) {
        app.querySelector('#reply-error').textContent = error.message;
        button.disabled = false;
        button.textContent = 'Send reply';
      }
    });
  } catch (error) {
    setMain(`<div class="content-card empty-state"><h3>Ticket couldn’t load</h3><p>${escapeHtml(error.message)}</p><button class="ghost-btn" id="ticket-error-back">Back to tickets</button></div>`);
    app.querySelector('#ticket-error-back')?.addEventListener('click', () => {
      state.ticketId = null;
      renderDashboard();
    });
  }
}

async function renderRoles(editingRoleId = null) {
  try {
    const [{ roles }, { users }] = await Promise.all([
      api('/api/admin/roles'),
      api('/api/admin/users'),
    ]);
    setMain(`
      <div class="page-heading"><div><h1>Staff & roles</h1><p>Create staff roles, then assign them to player accounts.</p></div></div>
      <section class="content-card role-section">
        <div class="section-heading"><h2>Support roles</h2><span>${roles.length} roles</span></div>
        <form class="role-form" id="role-form">
          <div class="field"><label for="role-name">New role name</label><input id="role-name" name="name" maxlength="32" placeholder="e.g. Moderator" required></div>
          <label class="check-field"><input type="checkbox" name="canManageTickets"> Manage tickets</label>
          <button class="primary-btn" id="role-submit" type="submit">Create role</button>
        </form>
        <div class="role-grid">${roles.map((role) => `<article class="role-card">
          <div class="role-card-heading"><strong>${escapeHtml(role.name)} ${role.is_owner ? '<span class="message-role">Owner</span>' : ''}</strong>
            ${role.is_owner || role.is_default ? '' : `<div class="role-card-actions">
              <button class="ghost-btn role-edit-button" type="button" data-edit-role="${escapeHtml(role.id)}">Edit</button>
              <button class="danger-btn role-delete-button" type="button" data-delete-role="${escapeHtml(role.id)}" data-role-name="${escapeHtml(role.name)}" data-role-member-count="${escapeHtml(role.member_count)}">Delete</button>
            </div>`}
          </div>
          <small>${role.is_owner ? 'Full access to tickets and staff roles.' : role.is_default ? 'Standard player account.' : role.can_manage_tickets ? 'Can manage tickets' : 'No staff permissions'}</small>
          <div class="role-count">${escapeHtml(role.member_count)} ${Number(role.member_count) === 1 ? 'member' : 'members'}</div>
          ${Number(editingRoleId) === Number(role.id) ? `<form class="role-edit-form" data-role-edit-form="${escapeHtml(role.id)}">
            <div class="field"><label for="edit-role-name-${escapeHtml(role.id)}">Role name</label>
              <input id="edit-role-name-${escapeHtml(role.id)}" name="name" maxlength="32" value="${escapeHtml(role.name)}" required></div>
            <label class="check-field"><input type="checkbox" name="canManageTickets" ${role.can_manage_tickets ? 'checked' : ''}> Manage tickets</label>
            <div class="role-edit-actions"><button class="ghost-btn" type="button" data-cancel-role-edit>Cancel</button><button class="primary-btn" type="submit">Save changes</button></div>
            <div class="form-error" data-role-edit-error></div>
          </form>` : ''}
        </article>`).join('')}</div>
      </section>
      <section class="content-card"><div class="section-heading"><h2>Player accounts</h2><span>Assigning a role takes effect immediately</span></div>
        <div class="user-table-wrap"><table class="user-table"><thead><tr><th>Minecraft username</th><th>Email</th><th>Role</th></tr></thead><tbody>
        ${users.map((user) => `<tr><td>${escapeHtml(user.username)}</td><td>${escapeHtml(user.email)}</td><td>
          ${user.is_owner ? '<span class="message-role">Owner</span>' : `<select data-user-role="${escapeHtml(user.id)}" aria-label="Role for ${escapeHtml(user.username)}">
            ${roles.filter((role) => !role.is_owner).map((role) => `<option value="${escapeHtml(role.id)}" ${Number(role.id) === Number(user.role_id) ? 'selected' : ''}>${escapeHtml(role.name)}</option>`).join('')}
          </select>`}</td></tr>`).join('')}
        </tbody></table></div>
      </section>`);

    app.querySelector('#role-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const button = app.querySelector('#role-submit');
      button.disabled = true;
      try {
        await api('/api/admin/roles', {
          method: 'POST',
          body: {
            name: form.get('name'),
            canManageTickets: form.has('canManageTickets'),
          },
        });
        showToast('Staff role created.');
        await renderRoles();
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
      }
    });
    app.querySelectorAll('[data-edit-role]').forEach((button) => {
      button.addEventListener('click', () => renderRoles(button.dataset.editRole));
    });
    app.querySelectorAll('[data-delete-role]').forEach((button) => {
      button.addEventListener('click', async () => {
        const memberCount = Number(button.dataset.roleMemberCount);
        const accountText = memberCount === 1 ? '1 assigned account' : `${memberCount} assigned accounts`;
        if (!confirm(`Delete the "${button.dataset.roleName}" role? ${accountText} will be moved to Member.`)) return;

        button.disabled = true;
        try {
          await api(`/api/admin/roles/${encodeURIComponent(button.dataset.deleteRole)}`, {
            method: 'DELETE',
          });
          showToast('Staff role deleted. Assigned accounts were moved to Member.');
          await renderRoles();
        } catch (error) {
          showToast(error.message, true);
          button.disabled = false;
        }
      });
    });
    app.querySelectorAll('[data-cancel-role-edit]').forEach((button) => {
      button.addEventListener('click', () => renderRoles());
    });
    app.querySelectorAll('[data-role-edit-form]').forEach((form) => {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        const submitButton = form.querySelector('button[type="submit"]');
        const errorNode = form.querySelector('[data-role-edit-error]');
        submitButton.disabled = true;
        errorNode.textContent = '';
        try {
          await api(`/api/admin/roles/${encodeURIComponent(form.dataset.roleEditForm)}`, {
            method: 'PATCH',
            body: {
              name: formData.get('name'),
              canManageTickets: formData.has('canManageTickets'),
            },
          });
          showToast('Staff role updated.');
          await renderRoles();
        } catch (error) {
          errorNode.textContent = error.message;
          submitButton.disabled = false;
        }
      });
    });
    app.querySelectorAll('[data-user-role]').forEach((select) => {
      select.addEventListener('change', async () => {
        try {
          await api(`/api/admin/users/${encodeURIComponent(select.dataset.userRole)}/role`, {
            method: 'PATCH',
            body: { roleId: select.value },
          });
          showToast('Account role updated.');
          await renderRoles();
        } catch (error) {
          showToast(error.message, true);
          await renderRoles();
        }
      });
    });
  } catch (error) {
    setMain(`<div class="content-card empty-state"><h3>Staff settings couldn’t load</h3><p>${escapeHtml(error.message)}</p></div>`);
  }
}

async function boot() {
  try {
    const { user } = await api('/api/me');
    state.user = user;
    startNotificationPolling();
    syncDevicePushSubscription().catch((error) => showToast(error.message, true));
    openNotificationTicketFromUrl();
    await renderDashboard();
  } catch (error) {
    state.user = null;
    if (error.message !== 'Please log in to continue.') showToast(error.message, true);
    renderAuth();
  }
}

boot();
