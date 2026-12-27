import { $, $$, api, escapeHtml, showToast, timeTagHtml } from '../api.js';

let initialized = false;
let getUserFn = () => null;
let onNavigateLink = null;
let sse = null;
let baseDocTitle = document.title || 'NEON // 个人赛博空间';
let unreadCount = 0;
let items = [];
let panelOpen = false;
let lastSeenId = 0;

function formatBadgeText(count) {
  const n = Math.max(0, Number(count || 0));
  if (n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

function syncTitleAndBadges() {
  const text = formatBadgeText(unreadCount);
  document.title = unreadCount > 0 ? `(${text}) ${baseDocTitle}` : baseDocTitle;

  $$('[data-notif-badge]').forEach((el) => {
    if (unreadCount > 0) {
      el.textContent = text;
      el.style.display = 'inline-flex';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  });

  const unreadHeader = $('#notifPanelUnreadCount');
  if (unreadHeader) {
    unreadHeader.textContent = unreadCount > 0 ? `${unreadCount} 条未读` : '全部已读';
  }
}

function renderList() {
  const listEl = $('#notifPanelList');
  if (!listEl) return;

  if (!items.length) {
    listEl.innerHTML = '<div class="notif-empty">📡 暂无站内通知</div>';
    return;
  }

  listEl.innerHTML = items
    .slice(0, 20)
    .map((n) => {
      const unread = !n.read_at;
      return `
        <button type="button" class="notif-item ${unread ? 'is-unread' : ''}" data-notif-id="${Number(n.id)}">
          <span class="notif-item-dot ${unread ? 'active' : ''}" aria-hidden="true"></span>
          <span class="notif-item-copy">
            <strong class="notif-item-title">${escapeHtml(n.title)}</strong>
            ${n.body ? `<span class="notif-item-body">${escapeHtml(n.body)}</span>` : ''}
            <span class="notif-item-time">${timeTagHtml(n.created_at)}</span>
          </span>
        </button>
      `;
    })
    .join('');
}

async function fetchNotifications() {
  if (!getUserFn()) return;
  try {
    const res = await api('/api/notifications?limit=20');
    items = Array.isArray(res.notifications) ? res.notifications : [];
    unreadCount = Number(res.unreadCount || 0);
    if (items.length) {
      lastSeenId = Math.max(lastSeenId, Number(items[0].id || 0));
    }
    syncTitleAndBadges();
    renderList();
  } catch {
    // 忽略瞬时拉取失败
  }
}

export function disconnectNotifications() {
  if (sse) {
    try {
      sse.close();
    } catch {
      // ignore
    }
    sse = null;
  }
  unreadCount = 0;
  items = [];
  lastSeenId = 0;
  closeNotificationPanel();
  syncTitleAndBadges();
}

export function connectNotifications() {
  if (!getUserFn()) {
    disconnectNotifications();
    return;
  }
  if (sse) {
    fetchNotifications();
    return;
  }

  fetchNotifications();

  try {
    const qs = lastSeenId > 0 ? `?after=${lastSeenId}` : '';
    const es = new EventSource(`/api/notifications/stream${qs}`);
    sse = es;

    es.addEventListener('init', (ev) => {
      try {
        const data = JSON.parse(ev.data || '{}');
        if (typeof data.unreadCount === 'number') {
          unreadCount = data.unreadCount;
          syncTitleAndBadges();
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('notification', (ev) => {
      try {
        const data = JSON.parse(ev.data || '{}');
        const notif = data.notification;
        if (notif && notif.id) {
          lastSeenId = Math.max(lastSeenId, Number(notif.id));
          items = [notif, ...items.filter((x) => x.id !== notif.id)].slice(0, 20);
          showToast(`🔔 ${notif.title}`, 'ok');
        }
        if (typeof data.unreadCount === 'number') {
          unreadCount = data.unreadCount;
        }
        syncTitleAndBadges();
        renderList();
      } catch {
        // ignore
      }
    });

    es.addEventListener('unread', (ev) => {
      try {
        const data = JSON.parse(ev.data || '{}');
        if (typeof data.unreadCount === 'number') {
          unreadCount = data.unreadCount;
          syncTitleAndBadges();
          if (unreadCount === 0) {
            items = items.map((x) => (x.read_at ? x : { ...x, read_at: new Date().toISOString() }));
            renderList();
          }
        }
      } catch {
        // ignore
      }
    });
  } catch {
    // 浏览器不支持 EventSource 时仅保留拉取
  }
}

export function openNotificationPanel() {
  if (!getUserFn()) return;
  panelOpen = true;
  $('#notifPanelBackdrop')?.classList.add('open');
  $('#notifTriggerBtn')?.setAttribute('aria-expanded', 'true');
  fetchNotifications();
}

export function closeNotificationPanel() {
  panelOpen = false;
  $('#notifPanelBackdrop')?.classList.remove('open');
  $('#notifTriggerBtn')?.setAttribute('aria-expanded', 'false');
}

export function toggleNotificationPanel() {
  if (panelOpen) closeNotificationPanel();
  else openNotificationPanel();
}

export function initNotifications(getUser, deps = {}) {
  if (initialized) return;
  initialized = true;
  getUserFn = getUser;
  onNavigateLink = deps.onNavigateLink || null;
  baseDocTitle = document.title.replace(/^\(\d+\+?\)\s*/, '') || 'NEON // 个人赛博空间';

  $('#notifPanelCloseBtn')?.addEventListener('click', closeNotificationPanel);
  $('#notifPanelBackdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeNotificationPanel();
  });

  $('#notifMarkAllReadBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/notifications/read', {
        method: 'POST',
        body: JSON.stringify({ all: true }),
      });
      unreadCount = Number(res.unreadCount || 0);
      items = items.map((x) => (x.read_at ? x : { ...x, read_at: new Date().toISOString() }));
      syncTitleAndBadges();
      renderList();
      showToast('✅ 全部通知已标为已读', 'ok');
    } catch (err) {
      showToast(err.message || '操作失败', 'err');
    }
  });

  $('#notifPanelList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-notif-id]');
    if (!btn) return;
    const id = Number(btn.dataset.notifId);
    const item = items.find((x) => x.id === id);
    if (!item) return;

    if (!item.read_at) {
      item.read_at = new Date().toISOString();
      unreadCount = Math.max(0, unreadCount - 1);
      syncTitleAndBadges();
      renderList();
      api('/api/notifications/read', {
        method: 'POST',
        body: JSON.stringify({ id }),
      })
        .then((res) => {
          if (typeof res?.unreadCount === 'number') {
            unreadCount = res.unreadCount;
            syncTitleAndBadges();
          }
        })
        .catch(() => {});
    }

    closeNotificationPanel();
    if (item.link || item.payload?.roomId) {
      onNavigateLink?.(item);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelOpen) {
      closeNotificationPanel();
    }
  });
}

export function refreshNotificationBadgesDom() {
  syncTitleAndBadges();
}
