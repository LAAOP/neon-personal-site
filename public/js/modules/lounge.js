import {
  $,
  $$,
  api,
  escapeHtml,
  setNotice,
  showToast,
  timeTagHtml,
} from '../api.js';

const CHANNELS = [
  { id: 'general', name: '综合广场', desc: '日常闲聊、站内动态与灵感交流' },
  { id: 'tech', name: '开源技术', desc: '代码架构、开源工具与自托管分享' },
  { id: 'party', name: '约局开黑', desc: '剧本杀跑团组队与街机联机开房' },
];

const RECALL_WINDOW_MS = 2 * 60 * 1000;
const URL_LINKIFY_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)}\]>。，；：！？）】》'"、]+$/;

const state = {
  active: false,
  channel: 'general',
  messages: [],
  hasMore: false,
  loadingMore: false,
  onlineUsers: [],
  unreadChannels: new Set(),
  lastSeenId: 0,
  myMute: null, // { muted_until: 0 | ms, reason }
  cooldownUntil: 0,
  sending: false,
};

let initialized = false;
let getUserFn = () => null;
let deps = {};
let sseSource = null;
let countdownTimer = null;

function isRegisteredUser(user) {
  return Boolean(user && Number(user.is_guest || 0) !== 1);
}

function parseShDateMs(str) {
  const s = String(str || '').trim();
  if (!s) return 0;
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}+08:00`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function getDateGroupLabel(createdAt) {
  const s = String(createdAt || '').trim();
  const day = s.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '近期消息';
  const nowSh = new Date(Date.now() + 8 * 3600 * 1000);
  const today = nowSh.toISOString().slice(0, 10);
  const yesterday = new Date(nowSh.getTime() - 86400 * 1000).toISOString().slice(0, 10);
  if (day === today) return '今天';
  if (day === yesterday) return '昨天';
  return day;
}

/**
 * 纯文本 + 安全链接高亮渲染
 * 严格先提取/校验合法 http(s):// 链接并用占位符隔离，再对全文 escapeHtml，最后回填白名单安全 <a> 标签
 */
export function renderSafeLoungeContent(rawText) {
  const src = String(rawText ?? '');
  const linkTokens = [];

  const withPlaceholders = src.replace(URL_LINKIFY_RE, (rawMatch) => {
    const cleanUrl = rawMatch.replace(TRAILING_PUNCT_RE, '');
    const trailing = rawMatch.slice(cleanUrl.length);
    try {
      const parsed = new URL(cleanUrl);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        const idx = linkTokens.length;
        const safeHref = escapeHtml(parsed.toString());
        const safeLabel = escapeHtml(cleanUrl);
        linkTokens.push(
          `<a class="lounge-link" href="${safeHref}" target="_blank" rel="noopener noreferrer nofollow">${safeLabel}</a>`
        );
        return `\u0000LNGLINK_${idx}\u0000${trailing}`;
      }
    } catch {
      // 无效 URL 按纯文本转义输出
    }
    return rawMatch;
  });

  let escaped = escapeHtml(withPlaceholders);
  // 高亮 @提及（仅作用于已转义纯文本，不触碰链接占位符）
  escaped = escaped.replace(
    /(^|[\s])@([\p{L}\p{N}_-]{1,24})/gu,
    '$1<span class="lounge-mention">@$2</span>'
  );
  escaped = escaped.replace(/\n/g, '<br />');

  return escaped.replace(/\u0000LNGLINK_(\d+)\u0000/g, (_, i) => linkTokens[Number(i)] || '');
}

/* ==================== 门禁态与双栏桌面切换 ==================== */
function renderGateView(user) {
  const gateBox = $('#loungeGateBox');
  const deskShell = $('#loungeDeskShell');
  if (!gateBox || !deskShell) return;

  gateBox.style.display = 'flex';
  deskShell.style.display = 'none';

  const isGuest = Boolean(user && Number(user.is_guest) === 1);
  gateBox.innerHTML = `
    <div class="cyber-card lounge-gate-card">
      <div class="lounge-gate-icon" aria-hidden="true">🔒</div>
      <span class="section-kicker">REGISTERED MEMBERS ONLY // 权限闸门</span>
      <h2>注册成员专属频道</h2>
      <p class="lounge-gate-desc">为保障交流环境与防刷屏安全，赛博聊天室仅对已注册正式用户开放；支持纯文本与安全链接分享。</p>
      ${
        isGuest
          ? `
            <div class="lounge-gate-guest-warn">
              你当前是免注册体验游客（<strong>${escapeHtml(user.nickname || user.username)}</strong>），游客账号无法进入或发言，请退出并注册正式账号后加入。
            </div>
            <div class="lounge-gate-actions">
              <button type="button" class="btn btn-primary" id="loungeGuestUpgradeBtn">⏻ 退出游客并注册正式账号</button>
            </div>
          `
          : `
            <div class="lounge-gate-actions">
              <button type="button" class="btn btn-primary" id="loungeOpenAuthBtn">立即登录 / 注册正式账号</button>
            </div>
          `
      }
      <div class="lounge-gate-rules">
        <span>✓ 仅限正式注册用户</span>
        <span>✓ 仅限纯文本与安全链接</span>
        <span>✓ 敏感词与防刷屏实时护航</span>
      </div>
    </div>
  `;

  $('#loungeOpenAuthBtn')?.addEventListener('click', () => deps.openAuthLoginModal?.());
  $('#loungeGuestUpgradeBtn')?.addEventListener('click', async () => {
    await deps.performLogout?.();
    deps.openAuthRegisterModal?.();
  });
}

function showDesktopView() {
  const gateBox = $('#loungeGateBox');
  const deskShell = $('#loungeDeskShell');
  if (gateBox) gateBox.style.display = 'none';
  if (deskShell) deskShell.style.display = 'grid';
}

/* ==================== 频道、在线成员与消息渲染 ==================== */
function renderChannels() {
  const list = $('#loungeChannelList');
  if (!list) return;
  list.innerHTML = CHANNELS.map((c) => {
    const isActive = state.channel === c.id;
    const hasUnread = !isActive && state.unreadChannels.has(c.id);
    return `
      <button type="button" class="lounge-chan-btn ${isActive ? 'active' : ''}" data-lounge-channel="${escapeHtml(c.id)}">
        <span class="lounge-chan-hash">#</span>
        <span class="lounge-chan-name">${escapeHtml(c.name)}</span>
        ${hasUnread ? '<span class="lounge-unread-dot" aria-label="有新消息"></span>' : ''}
      </button>
    `;
  }).join('');

  const cur = CHANNELS.find((c) => c.id === state.channel) || CHANNELS[0];
  const titleEl = $('#loungeActiveChanName');
  const descEl = $('#loungeActiveChanDesc');
  if (titleEl) titleEl.textContent = `# ${cur.name}`;
  if (descEl) descEl.textContent = cur.desc;
}

function renderOnlineUsers() {
  const count = state.onlineUsers.length;
  const countEl = $('#loungeOnlineCount');
  const sideCountEl = $('#loungeSideOnlineCount');
  if (countEl) countEl.textContent = `${count} 人在线`;
  if (sideCountEl) sideCountEl.textContent = String(count);

  const listEl = $('#loungeOnlineList');
  if (!listEl) return;
  if (!count) {
    listEl.innerHTML = '<div class="lounge-online-empty">暂无其他成员在线</div>';
    return;
  }
  const meId = getUserFn()?.id;
  listEl.innerHTML = state.onlineUsers
    .map(
      (u) => `
      <div class="lounge-member-row">
        <button type="button" class="lounge-member-main player-nick-link" data-player-profile="${escapeHtml(u.username)}" title="查看 ${escapeHtml(u.nickname)} 的玩家档案">
          <span class="lounge-member-dot" style="background:${escapeHtml(u.avatar_color || '#00F3FF')};"></span>
          <span class="lounge-member-name">${escapeHtml(u.nickname)}${u.id === meId ? ' (我)' : ''}</span>
          ${u.role === 'admin' ? '<span class="role-pill">ADMIN</span>' : ''}
        </button>
        ${u.id !== meId ? `<button type="button" class="lounge-act-btn" data-lounge-mention="${escapeHtml(u.nickname)}" title="点击 @${escapeHtml(u.nickname)}">@</button>` : ''}
        <span class="lounge-live-green" aria-hidden="true"></span>
      </div>
    `
    )
    .join('');
}

function canRecallMessage(msg, me) {
  if (!me || !msg) return false;
  if (me.role === 'admin') return false; // 管理员使用「删除」操作
  if (Number(msg.user_id) !== Number(me.id)) return false;
  const createdMs = parseShDateMs(msg.created_at);
  return createdMs === 0 || Date.now() - createdMs <= RECALL_WINDOW_MS;
}

function buildMessageHtml(msg, me) {
  const isMe = me && Number(msg.user_id) === Number(me.id);
  const isAdmin = me?.role === 'admin';
  const showRecall = canRecallMessage(msg, me);
  const showAdminMute = isAdmin && !isMe && msg.user_role !== 'admin';
  const initial = (msg.nickname || msg.username || '?').slice(0, 1).toUpperCase();

  return `
    <div class="lounge-msg ${isMe ? 'is-me' : ''}" data-lounge-msg-id="${msg.id}">
      <div class="lounge-msg-avatar" style="background:${escapeHtml(msg.avatar_color || '#00F3FF')};" aria-hidden="true">${escapeHtml(initial)}</div>
      <div class="lounge-msg-main">
        <div class="lounge-msg-head">
          ${
            msg.username
              ? `<button type="button" class="lounge-msg-nick player-nick-link" data-player-profile="${escapeHtml(msg.username)}" title="查看 ${escapeHtml(msg.nickname)} 的玩家档案">${escapeHtml(msg.nickname)}</button>`
              : `<span class="lounge-msg-nick">${escapeHtml(msg.nickname)}</span>`
          }
          ${msg.user_role === 'admin' ? '<span class="role-pill">ADMIN</span>' : ''}
          ${timeTagHtml(msg.created_at)}
          <div class="lounge-msg-actions">
            ${!isMe ? `<button type="button" class="lounge-act-btn" data-lounge-mention="${escapeHtml(msg.nickname)}" title="提及该成员">@提及</button>` : ''}
            ${showRecall ? `<button type="button" class="lounge-act-btn danger" data-lounge-delete="${msg.id}" title="2 分钟内可撤回">撤回</button>` : ''}
            ${isAdmin ? `<button type="button" class="lounge-act-btn danger" data-lounge-delete="${msg.id}" title="站长删除">删除</button>` : ''}
            ${showAdminMute ? `<button type="button" class="lounge-act-btn danger" data-lounge-mute-user="${msg.user_id}" data-lounge-mute-nick="${escapeHtml(msg.nickname)}" title="禁言该用户">禁言</button>` : ''}
          </div>
        </div>
        <div class="lounge-msg-bubble">${renderSafeLoungeContent(msg.content)}</div>
      </div>
    </div>
  `;
}

function isStreamNearBottom() {
  const el = $('#loungeMessageList');
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
}

function scrollStreamToBottom() {
  const el = $('#loungeMessageList');
  if (el) el.scrollTop = el.scrollHeight;
}

function renderMessages({ scrollBottom = false } = {}) {
  const listEl = $('#loungeMessageList');
  const olderWrap = $('#loungeLoadOlderWrap');
  if (!listEl) return;

  if (olderWrap) {
    olderWrap.style.display = state.hasMore ? 'flex' : 'none';
  }

  const me = getUserFn();
  if (!state.messages.length) {
    listEl.innerHTML =
      '<div class="lounge-empty-msg">📡 当前频道很安静 —— 发出第一条信号吧（支持纯文本与安全 http/https 链接）</div>';
    return;
  }

  let lastDay = '';
  const parts = [];
  for (const msg of state.messages) {
    const label = getDateGroupLabel(msg.created_at);
    if (label !== lastDay) {
      lastDay = label;
      parts.push(`<div class="lounge-date-divider"><span>${escapeHtml(label)}</span></div>`);
    }
    parts.push(buildMessageHtml(msg, me));
  }
  listEl.innerHTML = parts.join('');
  if (scrollBottom) scrollStreamToBottom();
}

/* ==================== 冷却与禁言倒计时控制 ==================== */
function syncComposerLockState() {
  const input = $('#loungeInput');
  const sendBtn = $('#loungeSendBtn');
  const banner = $('#loungeStatusBanner');
  if (!input || !sendBtn || !banner) return;

  const now = Date.now();
  let blockedText = '';

  if (state.myMute) {
    const until = Number(state.myMute.muted_until || 0);
    if (until === 0) {
      blockedText = `🚫 你已被站长永久禁言${state.myMute.reason ? `（原因：${state.myMute.reason}）` : ''}`;
    } else if (until > now) {
      const sec = Math.ceil((until - now) / 1000);
      const min = Math.floor(sec / 60);
      const rem = sec % 60;
      const fmt = min > 0 ? `${min}分${rem}秒` : `${rem}秒`;
      blockedText = `🚫 你当前处于禁言状态，剩余 ${fmt}${state.myMute.reason ? `（原因：${state.myMute.reason}）` : ''}`;
    } else {
      state.myMute = null;
    }
  }

  if (!blockedText && state.cooldownUntil > now) {
    const sec = Math.ceil((state.cooldownUntil - now) / 1000);
    blockedText = `⏳ 防刷屏冷却中，请 ${sec} 秒后再发言`;
  } else if (state.cooldownUntil <= now) {
    state.cooldownUntil = 0;
  }

  const locked = Boolean(blockedText);
  input.disabled = locked;
  sendBtn.disabled = locked || state.sending;

  if (locked) {
    banner.style.display = 'flex';
    banner.textContent = blockedText;
    if (!countdownTimer) {
      countdownTimer = setInterval(syncComposerLockState, 1000);
    }
  } else {
    banner.style.display = 'none';
    banner.textContent = '';
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }
}

function updateCharCounter() {
  const input = $('#loungeInput');
  const counter = $('#loungeCharCount');
  if (!input || !counter) return;
  const len = Array.from(input.value || '').length;
  counter.textContent = `${len} / 500`;
  counter.classList.toggle('is-warn', len >= 450);
}

/* ==================== SSE 实时连接管理 ==================== */
function setReconnectBanner(show) {
  const bar = $('#loungeReconnectBar');
  if (bar) bar.style.display = show ? 'flex' : 'none';
}

function disconnectSse() {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  setReconnectBanner(false);
}

function connectSse() {
  disconnectSse();
  const user = getUserFn();
  if (!isRegisteredUser(user)) return;

  const qs = state.lastSeenId > 0 ? `?after=${state.lastSeenId}` : '';
  const es = new EventSource(`/api/lounge/stream${qs}`);
  sseSource = es;

  es.addEventListener('open', () => {
    setReconnectBanner(false);
  });

  es.addEventListener('error', () => {
    if (state.active) {
      setReconnectBanner(true);
    }
  });

  es.addEventListener('presence', (e) => {
    try {
      const data = JSON.parse(e.data || '{}');
      state.onlineUsers = Array.isArray(data.onlineUsers) ? data.onlineUsers : [];
      renderOnlineUsers();
    } catch {
      // ignore
    }
  });

  es.addEventListener('message', (e) => {
    try {
      const { message } = JSON.parse(e.data || '{}');
      if (!message?.id) return;
      if (message.id > state.lastSeenId) state.lastSeenId = message.id;

      if (message.channel !== state.channel) {
        state.unreadChannels.add(message.channel);
        renderChannels();
        return;
      }

      if (state.messages.some((m) => m.id === message.id)) return;
      const shouldScroll = isStreamNearBottom() || Number(message.user_id) === Number(getUserFn()?.id);
      state.messages.push(message);
      renderMessages({ scrollBottom: shouldScroll });
    } catch {
      // ignore
    }
  });

  es.addEventListener('delete', (e) => {
    try {
      const { id } = JSON.parse(e.data || '{}');
      if (!id) return;
      const beforeLen = state.messages.length;
      state.messages = state.messages.filter((m) => m.id !== id);
      if (state.messages.length !== beforeLen) {
        renderMessages({ scrollBottom: false });
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('mute', (e) => {
    try {
      const data = JSON.parse(e.data || '{}');
      const me = getUserFn();
      if (!me || Number(data.userId) !== Number(me.id)) return;
      if (data.mutedUntil === null) {
        state.myMute = null;
        showToast('✅ 你的聊天室禁言已解除', 'ok');
      } else {
        state.myMute = { muted_until: Number(data.mutedUntil), reason: data.reason || '' };
        showToast('🚫 你已被管理员禁言', 'err');
      }
      syncComposerLockState();
    } catch {
      // ignore
    }
  });
}

/* ==================== 数据加载与消息操作 ==================== */
async function fetchMessages(channel, { before = 0 } = {}) {
  const params = new URLSearchParams({ channel, limit: '50' });
  if (before > 0) params.set('before', String(before));

  const res = await api(`/api/lounge/messages?${params.toString()}`);
  const incoming = res.messages || [];
  for (const m of incoming) {
    if (m.id > state.lastSeenId) state.lastSeenId = m.id;
  }

  state.hasMore = Boolean(res.hasMore);
  state.onlineUsers = Array.isArray(res.onlineUsers) ? res.onlineUsers : state.onlineUsers;
  state.myMute = res.myMute || null;

  if (before > 0) {
    const existingIds = new Set(state.messages.map((m) => m.id));
    const prepended = incoming.filter((m) => !existingIds.has(m.id));
    const listEl = $('#loungeMessageList');
    const prevHeight = listEl ? listEl.scrollHeight : 0;
    state.messages = [...prepended, ...state.messages];
    renderMessages({ scrollBottom: false });
    if (listEl) listEl.scrollTop = listEl.scrollHeight - prevHeight;
  } else {
    state.messages = incoming;
    state.unreadChannels.delete(channel);
    renderChannels();
    renderOnlineUsers();
    renderMessages({ scrollBottom: true });
  }
  syncComposerLockState();
}

async function sendCurrentMessage() {
  if (state.sending) return;
  const input = $('#loungeInput');
  if (!input || input.disabled) return;

  const content = input.value;
  if (!content.trim()) return;

  state.sending = true;
  syncComposerLockState();
  setNotice('#loungeComposerNotice', '');

  try {
    const { message } = await api('/api/lounge/messages', {
      method: 'POST',
      body: JSON.stringify({ channel: state.channel, content }),
    });
    input.value = '';
    updateCharCounter();
    if (message?.id) {
      if (message.id > state.lastSeenId) state.lastSeenId = message.id;
      if (!state.messages.some((m) => m.id === message.id)) {
        state.messages.push(message);
        renderMessages({ scrollBottom: true });
      }
    }
  } catch (err) {
    const msg = err.message || '发送失败';
    setNotice('#loungeComposerNotice', msg, 'err');
    // 若后端返回冷却秒数提示，启动前端倒计时锁
    const secMatch = /(\d+)\s*秒/.exec(msg);
    if (msg.includes('冷却') && secMatch) {
      state.cooldownUntil = Date.now() + Number(secMatch[1]) * 1000;
    } else if (msg.includes('禁言')) {
      await fetchMessages(state.channel).catch(() => {});
    }
  } finally {
    state.sending = false;
    syncComposerLockState();
  }
}

async function handleDeleteMessage(id) {
  try {
    await api(`/api/lounge/messages/${id}`, { method: 'DELETE' });
    state.messages = state.messages.filter((m) => m.id !== id);
    renderMessages({ scrollBottom: false });
    showToast('已撤回/删除该消息', 'ok');
  } catch (err) {
    showToast(err.message || '操作失败', 'err');
  }
}

async function handleAdminMutePrompt(userId, nickname) {
  const durStr = prompt(`对「${nickname}」施加禁言，请输入禁言分钟数（输入 0 表示永久禁言）：`, '10');
  if (durStr === null) return;
  const durationMin = Number(durStr.trim());
  if (!Number.isFinite(durationMin) || durationMin < 0) {
    showToast('请输入有效的非负数字', 'err');
    return;
  }
  const reason = prompt('禁言原因（选填）：', '刷屏或违反聊天室规范') || '';
  try {
    await api('/api/lounge/moderation/mute', {
      method: 'POST',
      body: JSON.stringify({ userId, durationMin, reason }),
    });
    showToast(`✅ 已对 ${nickname} 施加${durationMin === 0 ? '永久禁言' : `${durationMin} 分钟禁言`}`, 'ok');
  } catch (err) {
    showToast(err.message || '禁言失败', 'err');
  }
}

/* ==================== 站长控制台：🛡 聊天室风控 Tab ==================== */
const AUDIT_ACTION_LABELS = {
  blocked_word: '敏感词拦截',
  rate_limit: '频控/重复拦截',
  auto_mute: '自动 60s 冷却',
  admin_mute: '站长禁言',
  admin_delete: '站长删帖',
};

export async function loadLoungeModerationAdmin() {
  try {
    const data = await api('/api/lounge/moderation');
    const wordsEl = $('#admLoungeWordsInput');
    if (wordsEl) wordsEl.value = data.customWords || '';
    const statsEl = $('#admLoungeWordsStats');
    if (statsEl) {
      statsEl.textContent = `内置词条 ${data.defaultWordsCount || 0} 个 · 自定义词条 ${data.customWordsCount || 0} 个`;
    }

    const mutesEl = $('#admLoungeMutesList');
    if (mutesEl) {
      if (!data.mutes?.length) {
        mutesEl.innerHTML = '<div class="empty-hint">当前无禁言用户</div>';
      } else {
        mutesEl.innerHTML = data.mutes
          .map((m) => {
            const untilLabel =
              Number(m.muted_until) === 0
                ? '永久禁言'
                : `至 ${new Date(Number(m.muted_until)).toLocaleString('zh-CN', { hour12: false })}`;
            return `
              <div class="cockpit-todo-row lounge-mod-row">
                <div>
                  <strong>${escapeHtml(m.nickname || m.username || `UID#${m.user_id}`)}</strong>
                  <span class="gb-time"> · ${escapeHtml(untilLabel)}${m.reason ? ` · ${escapeHtml(m.reason)}` : ''}</span>
                </div>
                <button type="button" class="btn btn-sm btn-ghost" data-adm-unmute="${m.user_id}">解除禁言</button>
              </div>
            `;
          })
          .join('');
      }
    }

    const auditEl = $('#admLoungeAuditList');
    if (auditEl) {
      if (!data.auditLogs?.length) {
        auditEl.innerHTML = '<div class="empty-hint">暂无拦截审计记录</div>';
      } else {
        auditEl.innerHTML = data.auditLogs
          .map(
            (a) => `
            <div class="lounge-audit-row">
              <div class="lounge-audit-top">
                <span class="badge">${escapeHtml(AUDIT_ACTION_LABELS[a.action] || a.action)}</span>
                <strong>${escapeHtml(a.nickname || a.username || '未知')}</strong>
                <span class="gb-time">${escapeHtml(a.detail || '')}</span>
                ${timeTagHtml(a.created_at)}
              </div>
              ${a.snippet ? `<div class="lounge-audit-snippet">${escapeHtml(a.snippet)}</div>` : ''}
            </div>
          `
          )
          .join('');
      }
    }
  } catch (err) {
    setNotice('#admLoungeWordsNotice', err.message || '读取风控数据失败', 'err');
  }
}

/* ==================== 模块初始化与生命周期 ==================== */
export function initLounge(getUser, callbacks = {}) {
  getUserFn = getUser;
  deps = callbacks;
  if (initialized) return;
  initialized = true;

  // 频道切换
  $('#loungeChannelList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-lounge-channel]');
    if (!btn) return;
    const ch = btn.dataset.loungeChannel;
    if (!ch || ch === state.channel) {
      $('#loungeSidebar')?.classList.remove('mob-open');
      return;
    }
    state.channel = ch;
    $('#loungeSidebar')?.classList.remove('mob-open');
    renderChannels();
    try {
      await fetchMessages(ch);
    } catch (err) {
      showToast(err.message || '切换频道失败', 'err');
    }
  });

  // 移动端左侧栏抽屉开关
  $('#loungeMobDrawerBtn')?.addEventListener('click', () => {
    $('#loungeSidebar')?.classList.toggle('mob-open');
  });
  $('#loungeSidebarCloseBtn')?.addEventListener('click', () => {
    $('#loungeSidebar')?.classList.remove('mob-open');
  });

  // 加载更早历史消息
  $('#loungeLoadOlderBtn')?.addEventListener('click', async () => {
    if (state.loadingMore || !state.messages.length) return;
    state.loadingMore = true;
    try {
      await fetchMessages(state.channel, { before: state.messages[0].id });
    } catch (err) {
      showToast(err.message || '加载历史失败', 'err');
    } finally {
      state.loadingMore = false;
    }
  });

  // 消息区 & 在线成员区事件委托（@提及 / 撤回 / 删除 / 禁言）
  const handleMention = (nick) => {
    const input = $('#loungeInput');
    if (!input || input.disabled) return;
    const prefix = input.value && !input.value.endsWith(' ') ? `${input.value} ` : input.value;
    input.value = `${prefix}@${nick} `;
    updateCharCounter();
    input.focus();
  };

  $('#loungeOnlineList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lounge-mention]');
    if (btn) {
      handleMention(btn.dataset.loungeMention);
      $('#loungeSidebar')?.classList.remove('mob-open');
    }
  });

  $('#loungeMessageList')?.addEventListener('click', (e) => {
    const mentionBtn = e.target.closest('[data-lounge-mention]');
    if (mentionBtn) {
      handleMention(mentionBtn.dataset.loungeMention);
      return;
    }
    const delBtn = e.target.closest('[data-lounge-delete]');
    if (delBtn) {
      handleDeleteMessage(Number(delBtn.dataset.loungeDelete));
      return;
    }
    const muteBtn = e.target.closest('[data-lounge-mute-user]');
    if (muteBtn) {
      handleAdminMutePrompt(Number(muteBtn.dataset.loungeMuteUser), muteBtn.dataset.loungeMuteNick || '该用户');
    }
  });

  // 输入框字数统计 & Enter 发送 / Shift+Enter 换行
  $('#loungeInput')?.addEventListener('input', updateCharCounter);
  $('#loungeInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendCurrentMessage();
    }
  });
  $('#loungeComposerForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    sendCurrentMessage();
  });

  // 站长风控 Tab 事件
  $('#admLoungeWordsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const words = $('#admLoungeWordsInput')?.value || '';
      const res = await api('/api/lounge/moderation/words', {
        method: 'PUT',
        body: JSON.stringify({ words }),
      });
      setNotice('#admLoungeWordsNotice', `✅ 已保存自定义敏感词库（共 ${res.customWordsCount} 条生效）`, 'ok');
      await loadLoungeModerationAdmin();
    } catch (err) {
      setNotice('#admLoungeWordsNotice', err.message || '保存失败', 'err');
    }
  });

  $('#admLoungeMutesList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-adm-unmute]');
    if (!btn) return;
    try {
      await api(`/api/lounge/moderation/mute/${btn.dataset.admUnmute}`, { method: 'DELETE' });
      showToast('✅ 已解除禁言', 'ok');
      await loadLoungeModerationAdmin();
    } catch (err) {
      showToast(err.message || '解除失败', 'err');
    }
  });

  $('#admLoungeRefreshBtn')?.addEventListener('click', () => loadLoungeModerationAdmin());

  window.addEventListener('beforeunload', disconnectSse);
}

export async function loadLounge(user) {
  state.active = true;
  if (!isRegisteredUser(user)) {
    disconnectSse();
    renderGateView(user);
    return;
  }

  showDesktopView();
  renderChannels();
  updateCharCounter();

  try {
    await fetchMessages(state.channel);
    connectSse();
  } catch (err) {
    if (err.message?.includes('游客') || err.message?.includes('登录')) {
      disconnectSse();
      renderGateView(user);
    } else {
      showToast(err.message || '连接赛博聊天室失败', 'err');
    }
  }
}

export function leaveLounge() {
  state.active = false;
  disconnectSse();
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}
