import { api, showToast } from '../api.js';

const MAX_MSG_BYTES = 64 * 1024; // 64 KB
const MAX_ROOM_EVENT_BYTES = 32 * 1024; // 32 KB
const MAX_ROOM_PUBLIC_STATE_BYTES = 64 * 1024; // 64 KB
const MAX_ROOM_SNAPSHOT_BYTES = 128 * 1024; // 128 KB
const MAX_ROOM_SNAPSHOT_ENVELOPE_BYTES = 256 * 1024; // 允许超 128KB 的快照到达校验函数以回传明确错误
const MAX_ROOM_FINISH_BYTES = 16 * 1024; // 16 KB
const MAX_COVER_REPLY_BYTES = 2 * 1024 * 1024; // 封面截图回复放宽至 2MB
const MAX_MSGS_PER_SEC = 60;
const SLOT_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;
const ROOM_EVENT_TYPE_REGEX = /^[a-zA-Z0-9_.:-]{1,40}$/;
const THIRD_PARTY_EXTENSION_ERROR_RE =
  /chrome-extension:\/\/|moz-extension:\/\/|safari-(?:web-)?extension:\/\/|Failed to connect to MetaMask|MetaMask|inpage\.js|contentscript\.js|okxwallet|tronLink|phantom/i;

function isThirdPartyExtensionError(payload) {
  const combined = `${payload?.message || ''} ${payload?.filename || ''} ${payload?.stack || ''}`;
  return THIRD_PARTY_EXTENSION_ERROR_RE.test(combined);
}

function readHostTheme() {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    primary: pick('--c-primary', '#00F3FF'),
    accent: pick('--c-accent', '#FF00FF'),
    highlight: pick('--c-highlight', '#FCEE0A'),
    danger: pick('--c-danger', '#FF003C'),
    success: pick('--c-success', '#00FF9D'),
    private: pick('--c-private', '#B26BFF'),
    bg0: pick('--bg-0', '#05050A'),
    bg1: pick('--bg-1', '#0b101e'),
    fg1: pick('--fg-1', '#E2F1F8'),
    fg2: pick('--fg-2', '#9fb8cc'),
    fontDisplay: pick('--font-display', '"Orbitron", monospace'),
    fontMono: pick('--font-mono', '"JetBrains Mono", monospace'),
  };
}

function estimateBytes(obj) {
  try {
    return new TextEncoder().encode(JSON.stringify(obj)).length;
  } catch {
    return Infinity;
  }
}

function guestSaveKey(slug, slot) {
  return `neon-arcade:${slug}:${slot}`;
}

/**
 * 严格白名单清洗房间状态对象：
 * 绝不向沙箱 iframe 传递 userId / user_id / hostUserId / token / email / privateStates 等敏感字段。
 */
function sanitizeRoomInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw.room && typeof raw.room === 'object' ? raw.room : raw;
  const roomCode = String(r.roomCode || r.code || '').trim().toUpperCase();
  if (!roomCode) return null;

  const rawSeats = Array.isArray(r.seats) ? r.seats : [];
  const seats = rawSeats.map((s) => ({
    seat: Number(s?.seat ?? s?.seatIndex ?? s?.seat_index ?? 0),
    nickname: String(s?.nickname || '玩家').slice(0, 24),
    avatarColor: String(s?.avatarColor || s?.avatar_color || '#00F3FF').slice(0, 24),
    ready: Boolean(s?.ready),
    online: Boolean(s?.online),
    isBot: Boolean(s?.isBot ?? s?.is_bot),
  }));

  const rawSnap = raw.snapshot !== undefined ? raw.snapshot : r.snapshot;
  const isHost = Boolean(r.isHost);
  const snapshot =
    rawSnap && typeof rawSnap === 'object'
      ? {
          version: Number(rawSnap.version ?? 0),
          publicState: rawSnap.publicState !== undefined ? rawSnap.publicState : null,
          privateState: rawSnap.privateState !== undefined ? rawSnap.privateState : null,
          hostState: isHost && rawSnap.hostState !== undefined ? rawSnap.hostState : null,
        }
      : null;

  return {
    roomCode,
    gameSlug: String(r.gameSlug || r.game_slug || r.game?.slug || '').slice(0, 48),
    status: String(r.status || 'waiting'),
    roundNo: Number(r.roundNo ?? r.round_no ?? 0),
    mySeat: Number(r.mySeat ?? -1),
    hostSeat: Number(r.hostSeat ?? -1),
    isHost,
    minPlayers: Number(r.minPlayers ?? r.min_players ?? 2),
    maxPlayers: Number(r.maxPlayers ?? r.max_players ?? 2),
    allowBotFill: Boolean(r.allowBotFill ?? r.allow_bot_fill),
    seats,
    snapshot,
  };
}

function sanitizeRoomEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const targetSeat =
    ev.targetSeat === null || ev.targetSeat === undefined || ev.targetSeat === ''
      ? null
      : Number(ev.targetSeat);
  return {
    seq: Number(ev.seq ?? 0),
    roundNo: Number(ev.roundNo ?? ev.round_no ?? 0),
    fromSeat: Number(ev.fromSeat ?? ev.from_seat ?? -1),
    targetSeat: Number.isInteger(targetSeat) ? targetSeat : null,
    type: String(ev.type || ''),
    data: ev.data !== undefined ? ev.data : null,
    createdAt: ev.createdAt ? String(ev.createdAt) : '',
  };
}

/**
 * 宿主侧游戏通信桥：严格校验 event.source === iframe.contentWindow，
 * 绝不向沙箱内发送任何敏感信息（token/userId/email 等）。
 */
export function createGameBridge(iframe, options = {}) {
  const {
    slug = '',
    version = '',
    getUser = () => null,
    getMuted = () => false,
    getVolume = () => 0.7,
    getGuestNickname = () => localStorage.getItem('neon_arcade_guest_nick') || '赛博访客',
    getDaily = () => null,
    onReady = null,
    onGameOver = null,
    onError = null,
    onTimeout = null,
    onAchievement = null,
    onLog = null,
    onTraffic = null,
    roomController = null,
    loadTimeoutMs = 10000,
  } = options;

  let destroyed = false;
  let isReady = false;
  let reqSeq = 0;
  let rateTimestamps = [];
  const pending = new Map();
  const unlockedAchIds = new Set();
  const pendingAchIds = new Set();
  const guestNotifiedAchIds = new Set();

  function buildSettings(overrides = {}) {
    const user = getUser?.() || null;
    const reducedMotion = Boolean(
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
    const touch = Boolean(
      window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0
    );
    const lowFx = document.documentElement.getAttribute('data-fx') === 'low';
    const muted = typeof overrides.muted === 'boolean' ? overrides.muted : Boolean(getMuted?.());
    const volume =
      typeof overrides.volume === 'number'
        ? Math.min(1, Math.max(0, overrides.volume))
        : Math.min(1, Math.max(0, Number(getVolume?.() ?? 0.7)));

    // 仅传递最小非敏感玩家展示信息（绝不传 userId / email / token）
    const player = user
      ? {
          nickname: String(user.nickname || user.username || '玩家').slice(0, 16),
          isGuest: Boolean(user.is_guest),
          loggedIn: true,
        }
      : {
          nickname: String(getGuestNickname?.() || '赛博访客').slice(0, 16),
          isGuest: true,
          loggedIn: false,
        };

    const rawDaily = overrides.daily !== undefined ? overrides.daily : getDaily?.();
    const daily =
      rawDaily && typeof rawDaily === 'object' && rawDaily.available && rawDaily.date && rawDaily.seed
        ? {
            available: true,
            date: String(rawDaily.date).slice(0, 10),
            seed: String(rawDaily.seed).slice(0, 16),
          }
        : { available: false, date: '', seed: '' };

    return {
      muted,
      volume,
      reducedMotion,
      lowFx,
      theme: readHostTheme(),
      locale: 'zh-CN',
      touch,
      player,
      daily,
    };
  }

  function postToGame(type, payload, id) {
    if (destroyed || !iframe?.contentWindow) return;
    const msg = { __neon: 1, type, payload };
    if (id) msg.id = id;
    onTraffic?.({ dir: 'out', type, id: id || null, payload, ts: Date.now() });
    try {
      iframe.contentWindow.postMessage(msg, '*');
    } catch {
      // ignore detached iframe
    }
  }

  function requestFromGame(type, payload, timeoutMs = 4000) {
    if (destroyed || !iframe?.contentWindow) {
      return Promise.reject(new Error('游戏实例已关闭'));
    }
    const id = `host_${++reqSeq}_${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`游戏响应超时: ${type}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      postToGame(type, payload, id);
    });
  }

  function replyToGame(type, id, ok, data, error) {
    if (!id) return;
    postToGame(`${type}:reply`, ok ? { ok: true, data } : { ok: false, error: String(error || '操作失败') }, id);
  }

  function sendSettings(overrides = {}) {
    postToGame('settings', buildSettings(overrides));
  }

  function pushRoomState(roomInfo) {
    const clean = sanitizeRoomInfo(roomInfo);
    if (clean) postToGame('room:state', clean);
  }

  function pushRoomStart(roomInfo) {
    const clean = sanitizeRoomInfo(roomInfo);
    if (clean) {
      postToGame('resume');
      postToGame('room:start', clean);
    }
  }

  function pushRoomEvent(ev) {
    const clean = sanitizeRoomEvent(ev);
    if (clean) postToGame('room:event', clean);
  }

  function pushRoomRematch(roomInfo) {
    const clean = sanitizeRoomInfo(roomInfo);
    if (clean) {
      postToGame('resume');
      postToGame('room:rematch', clean);
    }
  }

  function pushRoomClosed(reason = 'closed') {
    postToGame('room:closed', { reason: String(reason || 'closed').slice(0, 120) });
  }

  function getRoomCodeFromController() {
    const code = roomController?.roomCode || roomController?.getRoomInfo?.()?.roomCode || roomController?.getRoomInfo?.()?.code || '';
    return String(code || '').trim().toUpperCase();
  }

  async function handleRoomEvent(msgType, id, payload) {
    if (!roomController) {
      return replyToGame(msgType, id, false, null, '当前不在联机房间中');
    }
    const evType = String(payload?.type || '').trim();
    if (!ROOM_EVENT_TYPE_REGEX.test(evType)) {
      return replyToGame(msgType, id, false, null, '无效的联机事件类型');
    }

    let targetSeat = null;
    if (msgType === 'room:sendTo') {
      const parsed = Number(payload?.targetSeat);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 5) {
        return replyToGame(msgType, id, false, null, '无效的目标座位号');
      }
      targetSeat = parsed;
    }

    const data = payload?.data !== undefined ? payload.data : null;
    const payloadBytes = estimateBytes({ type: evType, data, targetSeat });
    if (payloadBytes > MAX_ROOM_EVENT_BYTES) {
      return replyToGame(msgType, id, false, null, '联机事件载荷超出 32KB 限制');
    }

    try {
      let res;
      if (msgType === 'room:broadcast' && typeof roomController.broadcast === 'function') {
        res = await roomController.broadcast(evType, data);
      } else if (msgType === 'room:sendTo' && typeof roomController.sendTo === 'function') {
        res = await roomController.sendTo(targetSeat, evType, data);
      } else if (typeof roomController.sendEvent === 'function') {
        res = await roomController.sendEvent({ type: evType, data, targetSeat });
      } else {
        const code = getRoomCodeFromController();
        if (!code) throw new Error('房间码缺失');
        res = await api(`/api/arcade/rooms/${encodeURIComponent(code)}/event`, {
          method: 'POST',
          body: JSON.stringify({ type: evType, data, targetSeat }),
        });
      }
      replyToGame(msgType, id, true, { seq: Number(res?.seq ?? res?.event?.seq ?? 0) });
    } catch (err) {
      replyToGame(msgType, id, false, null, err?.message || '发送联机事件失败');
    }
  }

  async function handleRoomSaveSnapshot(id, payload) {
    if (!roomController) {
      return replyToGame('room:saveSnapshot', id, false, null, '当前不在联机房间中');
    }
    const publicState = payload?.publicState !== undefined ? payload.publicState : null;
    const privateStates = payload?.privateStates !== undefined ? payload.privateStates : {};
    const hasHostState = Object.prototype.hasOwnProperty.call(payload || {}, 'hostState');
    const hostState = hasHostState ? payload.hostState : undefined;

    if (privateStates !== null && (typeof privateStates !== 'object' || Array.isArray(privateStates))) {
      return replyToGame('room:saveSnapshot', id, false, null, 'privateStates 必须为按座位号映射的对象');
    }
    if (publicState !== null && estimateBytes(publicState) > MAX_ROOM_PUBLIC_STATE_BYTES) {
      return replyToGame('room:saveSnapshot', id, false, null, 'publicState 超出 64KB 限制');
    }
    const snapBody = hasHostState ? { publicState, privateStates, hostState } : { publicState, privateStates };
    if (estimateBytes(snapBody) > MAX_ROOM_SNAPSHOT_BYTES) {
      return replyToGame('room:saveSnapshot', id, false, null, '联机快照超出 128KB 限制');
    }

    try {
      let res;
      if (typeof roomController.saveSnapshot === 'function') {
        res = await roomController.saveSnapshot(snapBody);
      } else {
        const code = getRoomCodeFromController();
        if (!code) throw new Error('房间码缺失');
        res = await api(`/api/arcade/rooms/${encodeURIComponent(code)}/snapshot`, {
          method: 'PUT',
          body: JSON.stringify(snapBody),
        });
      }
      replyToGame('room:saveSnapshot', id, true, { version: Number(res?.version ?? 0) });
    } catch (err) {
      replyToGame('room:saveSnapshot', id, false, null, err?.message || '保存联机快照失败');
    }
  }

  async function handleRoomFinishMatch(id, payload) {
    if (!roomController) {
      return replyToGame('room:finishMatch', id, false, null, '当前不在联机房间中');
    }
    const winnerSeats = Array.isArray(payload?.winnerSeats)
      ? payload.winnerSeats.map((n) => Number.parseInt(n, 10)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 5)
      : [];
    const scores = payload?.scores !== undefined ? payload.scores : null;
    const summary = String(payload?.summary || '').trim().slice(0, 300);

    if (estimateBytes({ winnerSeats, scores, summary }) > MAX_ROOM_FINISH_BYTES) {
      return replyToGame('room:finishMatch', id, false, null, '结算数据超出 16KB 限制');
    }

    try {
      if (typeof roomController.finishMatch === 'function') {
        await roomController.finishMatch({ winnerSeats, scores, summary });
      } else {
        const code = getRoomCodeFromController();
        if (!code) throw new Error('房间码缺失');
        await api(`/api/arcade/rooms/${encodeURIComponent(code)}/finish`, {
          method: 'POST',
          body: JSON.stringify({ winnerSeats, scores, summary }),
        });
      }
      replyToGame('room:finishMatch', id, true, { ok: true });
    } catch (err) {
      replyToGame('room:finishMatch', id, false, null, err?.message || '提交联机结算失败');
    }
  }

  // 10 秒加载超时检测
  const loadTimer = setTimeout(() => {
    if (destroyed || isReady) return;
    if (typeof onTimeout === 'function') {
      onTimeout();
    } else {
      onError?.({ message: '游戏未响应（10 秒内未收到 ready 信号），请尝试重载或返回' });
    }
  }, loadTimeoutMs);

  async function handleSubmitScore(id, payload) {
    try {
      const user = getUser?.() || null;
      const body = {
        score: Number(payload?.score),
        mode: String(payload?.mode || 'default').slice(0, 24),
        duration_ms: Number(payload?.durationMs ?? payload?.duration_ms ?? 0),
      };
      if (!user) {
        body.nickname = String(getGuestNickname?.() || '赛博访客').trim().slice(0, 16) || '赛博访客';
      }
      const res = await api(`/api/arcade/games/${encodeURIComponent(slug)}/scores`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      replyToGame('submitScore', id, true, {
        rank: res.rank,
        best: res.personalBest,
        isNewBest: Boolean(res.isNewBest),
      });
    } catch (err) {
      replyToGame('submitScore', id, false, null, err.message);
    }
  }

  async function handleSave(id, payload) {
    const slot = String(payload?.slot || 'default').trim();
    if (!SLOT_REGEX.test(slot)) {
      return replyToGame('save', id, false, null, '非法存档槽位名称');
    }
    const data = payload?.data ?? null;
    let serialized;
    try {
      serialized = JSON.stringify(data);
    } catch {
      return replyToGame('save', id, false, null, '存档不可序列化');
    }
    if (new TextEncoder().encode(serialized).length > MAX_MSG_BYTES) {
      return replyToGame('save', id, false, null, '存档超出 64KB 上限');
    }

    const user = getUser?.() || null;
    try {
      if (user) {
        await api(`/api/arcade/games/${encodeURIComponent(slug)}/saves/${encodeURIComponent(slot)}`, {
          method: 'PUT',
          body: JSON.stringify({ data }),
        });
      } else {
        localStorage.setItem(guestSaveKey(slug, slot), serialized);
      }
      replyToGame('save', id, true, { ok: true });
    } catch (err) {
      replyToGame('save', id, false, null, err.message);
    }
  }

  async function handleLoad(id, payload) {
    const slot = String(payload?.slot || 'default').trim();
    if (!SLOT_REGEX.test(slot)) {
      return replyToGame('load', id, false, null, '非法存档槽位名称');
    }
    const user = getUser?.() || null;
    try {
      if (user) {
        const res = await api(
          `/api/arcade/games/${encodeURIComponent(slug)}/saves/${encodeURIComponent(slot)}`
        );
        replyToGame('load', id, true, res.data ?? null);
      } else {
        const raw = localStorage.getItem(guestSaveKey(slug, slot));
        replyToGame('load', id, true, raw ? JSON.parse(raw) : null);
      }
    } catch (err) {
      replyToGame('load', id, false, null, err.message);
    }
  }

  async function handleAchievement(payload) {
    const achId = String(payload?.id || '').trim().slice(0, 40);
    if (!achId || !slug) return;

    const user = getUser?.() || null;
    if (!user) {
      if (guestNotifiedAchIds.has(achId)) return;
      guestNotifiedAchIds.add(achId);
      if (typeof onAchievement === 'function') {
        onAchievement({ id: achId, guestHint: true, unlocked: false, already: false });
      } else {
        showToast('🏆 达成成就！登录后成就将被永久记录', 'ok');
      }
      return;
    }

    if (unlockedAchIds.has(achId) || pendingAchIds.has(achId)) return;
    pendingAchIds.add(achId);
    try {
      const res = await api(`/api/arcade/games/${encodeURIComponent(slug)}/achievements`, {
        method: 'POST',
        body: JSON.stringify({ ach_id: achId }),
      });
      if (destroyed) return;
      if (res && res.ok) {
        unlockedAchIds.add(achId);
        const ach = res.achievement || null;
        const already = Boolean(res.already);
        if (!already) {
          window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'achievement', label: '解锁游戏成就' } }));
        }
        if (typeof onAchievement === 'function') {
          onAchievement({ id: achId, unlocked: !already, already, achievement: ach });
        } else if (!already && ach) {
          showToast(`🏆 成就解锁：${ach.title}${ach.desc ? ` — ${ach.desc}` : ''}`, 'ok');
        }
      }
    } catch (err) {
      onLog?.([`成就上报未记录 (${achId}): ${err?.message || '未知错误'}`]);
    } finally {
      pendingAchIds.delete(achId);
    }
  }

  function onMessage(ev) {
    if (destroyed) return;
    // 核心安全校验：仅接受当前 iframe.contentWindow 发来的消息，不校验 opaque origin
    if (!iframe?.contentWindow || ev.source !== iframe.contentWindow) return;

    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.__neon !== 1 || typeof msg.type !== 'string') return;

    // 频率限流：每秒最多 60 条，超出直接丢弃
    const now = Date.now();
    rateTimestamps = rateTimestamps.filter((t) => now - t < 1000);
    if (rateTimestamps.length >= MAX_MSGS_PER_SEC) return;
    rateTimestamps.push(now);

    // 体积校验：普通消息 ≤ 64KB（联机快照外层放宽至 256KB 以便回传 128KB 超限报错；封面截图回传放宽至 2MB）
    let limit = MAX_MSG_BYTES;
    if (msg.type === 'captureCover:reply') {
      limit = MAX_COVER_REPLY_BYTES;
    } else if (msg.type === 'room:saveSnapshot') {
      limit = MAX_ROOM_SNAPSHOT_ENVELOPE_BYTES;
    }
    if (estimateBytes(msg) > limit) return;

    onTraffic?.({
      dir: 'in',
      type: msg.type,
      id: msg.id || null,
      payload: msg.type === 'captureCover:reply' ? { ok: msg.payload?.ok, hasDataUrl: Boolean(msg.payload?.data?.dataUrl) } : msg.payload,
      ts: Date.now(),
    });

    // 宿主发起请求的回复
    if (msg.id && pending.has(msg.id) && msg.type.endsWith(':reply')) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      const p = msg.payload || {};
      if (p.ok) entry.resolve(p.data);
      else entry.reject(new Error(p.error || '游戏请求失败'));
      return;
    }

    const payload = msg.payload || {};
    switch (msg.type) {
      case 'ready':
        if (!isReady) {
          isReady = true;
          clearTimeout(loadTimer);
        }
        sendSettings();
        if (roomController) {
          const latestRoom = roomController.getRoomInfo?.();
          if (latestRoom) pushRoomState(latestRoom);
        }
        onReady?.(payload);
        break;
      case 'room:broadcast':
      case 'room:sendTo':
        handleRoomEvent(msg.type, msg.id, payload);
        break;
      case 'room:saveSnapshot':
        handleRoomSaveSnapshot(msg.id, payload);
        break;
      case 'room:finishMatch':
        handleRoomFinishMatch(msg.id, payload);
        break;
      case 'submitScore':
        handleSubmitScore(msg.id, payload);
        break;
      case 'gameOver':
        onGameOver?.(payload);
        break;
      case 'save':
        handleSave(msg.id, payload);
        break;
      case 'load':
        handleLoad(msg.id, payload);
        break;
      case 'achievement': {
        handleAchievement(payload);
        break;
      }
      case 'haptic': {
        const ms = Math.min(Math.max(Number(payload.ms) || 30, 5), 500);
        try {
          navigator.vibrate?.(ms);
        } catch {
          // ignore
        }
        break;
      }
      case 'log': {
        const args = Array.isArray(payload.args) ? payload.args : [payload];
        onLog?.(args);
        console.log(`[Arcade:${slug}]`, ...args);
        break;
      }
      case 'error':
        if (isThirdPartyExtensionError(payload)) break;
        onError?.({
          slug: String(slug || '').slice(0, 40),
          version: String(version || '').slice(0, 16),
          message: String(payload.message || '游戏运行异常').slice(0, 300),
          filename: String(payload.filename || '').slice(0, 120),
          lineno: Number(payload.lineno || 0),
          colno: Number(payload.colno || 0),
          stack: String(payload.stack || '').slice(0, 2048),
        });
        break;
      default:
        break;
    }
  }

  function onVisibilityChange() {
    if (destroyed) return;
    if (document.hidden) {
      // 仅单机模式切后台自动暂停；联机模式禁止因切窗发送邀请而锁死牌桌
      if (!roomController) postToGame('pause');
    } else if (roomController) {
      postToGame('resume');
    }
  }

  function onExternalSettingsChange() {
    if (!destroyed) sendSettings();
  }

  // 监听站点主题 (OVERDRIVE) 与低霓虹模式 (data-fx) 实时变化并立即推送给游戏
  const themeObserver = new MutationObserver(() => {
    if (!destroyed) sendSettings();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-fx'],
  });

  const reducedMql = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  reducedMql?.addEventListener?.('change', onExternalSettingsChange);
  window.addEventListener('message', onMessage);
  window.addEventListener('neon:arcade-settings-changed', onExternalSettingsChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    pause() {
      postToGame('pause');
    },
    resume() {
      postToGame('resume');
    },
    async restart() {
      if (destroyed || !iframe) return;
      try {
        const res = await requestFromGame('restart', {}, 600);
        if (res && res.handled) return;
      } catch {
        // 未注册 restart 监听或超时 -> 兜底重载 iframe
      }
      if (!destroyed && iframe) {
        const currentSrc = iframe.getAttribute('src') || iframe.src;
        if (currentSrc && currentSrc !== 'about:blank') {
          iframe.src = currentSrc;
        }
      }
    },
    sendSettings,
    pushRoomState,
    pushRoomStart,
    pushRoomEvent,
    pushRoomRematch,
    pushRoomClosed,
    async captureCover() {
      const res = await requestFromGame('captureCover', {}, 4000);
      if (!res?.dataUrl) throw new Error('未能获取到游戏画布封面');
      return res.dataUrl;
    },
    pressVirtualKey(key, down) {
      postToGame('vkey', { key: String(key || ''), down: Boolean(down) });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(loadTimer);
      themeObserver.disconnect();
      reducedMql?.removeEventListener?.('change', onExternalSettingsChange);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('neon:arcade-settings-changed', onExternalSettingsChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('游戏桥已销毁'));
      }
      pending.clear();
      if (iframe) {
        try {
          iframe.src = 'about:blank';
        } catch {
          // ignore
        }
      }
    },
  };
}
