import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const VALID_PLATFORMS = new Set(['nes', 'neogeo']);
const VALID_SYNC_MODES = new Set(['stream', 'lockstep']);
const VALID_SIGNAL_KINDS = new Set(['offer', 'answer', 'ice', 'ice_restart', 'renegotiate']);
const VALID_STATUSES = new Set(['waiting', 'playing']);
const CATALOG_ID_REGEX = /^[a-z0-9-]{2,40}$/;

const MAX_ROOMS = 80;
const MAX_SIGNAL_BYTES = 16 * 1024; // 16 KB
const SIGNAL_RATE_MAX_PER_SEC = 40;
const SIGNAL_RATE_WINDOW_MS = 1000;
const SSE_HEARTBEAT_MS = 20_000;
const TURN_CREDENTIAL_TTL_SEC = 6 * 3600; // 6 小时短期动态凭证

function getTimingMs(envName, fallbackMs, minMs = 100) {
  const raw = Number(process.env[envName]);
  if (Number.isFinite(raw) && raw >= minMs) return raw;
  return fallbackMs;
}

// 内存态复古联机房：Map<code, RetroRoom>
const retroRooms = new Map();
// 房间 SSE 订阅集：Map<code, Set<{ res, userId, seatIndex }>>
const retroStreams = new Map();
// 断线宽限计时器：Map<`${code}:${userId}`, NodeJS.Timeout>
const offlineGraceTimers = new Map();
// 房主掉线关闭计时器：Map<code, NodeJS.Timeout>
const hostDisconnectTimers = new Map();
// P2 掉线释放计时器：Map<code, NodeJS.Timeout>
const peerDisconnectTimers = new Map();
// 全员无流清理计时器：Map<code, NodeJS.Timeout>
const emptyRoomTimers = new Map();
// 信令频控窗口：Map<`${code}:${seatIndex}`, number[]>
const signalRateMap = new Map();

let staleSweepTimer = null;

function normalizeRoomCode(raw) {
  const code = String(raw || '').trim().toUpperCase();
  return CODE_REGEX.test(code) ? code : '';
}

function generateUniqueRoomCode() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    if (!retroRooms.has(code)) return code;
  }
  throw new Error('无法生成唯一复古房间码，请稍后重试');
}

function sanitizeCatalogId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return CATALOG_ID_REGEX.test(s) ? s : '';
}

function clampInputDelay(raw, fallback = 3) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 1), 8);
}

function normalizeMaxPlayers(platform, rawMax) {
  if (platform === 'neogeo') return 2;
  const n = Number.parseInt(rawMax, 10);
  return n >= 3 ? 4 : 2;
}

function normalizeSyncMode(platform, rawMode, maxPlayers = 2) {
  if (platform === 'neogeo' || maxPlayers > 2) return 'stream';
  const m = String(rawMode || 'stream').trim().toLowerCase();
  return VALID_SYNC_MODES.has(m) ? m : 'stream';
}

function sanitizeRomMeta(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object') return null;
  const name = String(input.name || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 64);
  if (!name) return null;
  const mapper = String(input.mapper ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 32);
  const hashShort = String(input.hashShort || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .toLowerCase()
    .slice(0, 16);
  return {
    name,
    mapper: mapper || 'NROM',
    hashShort,
  };
}

function hasActiveSse(code, userId) {
  if (!userId) return false;
  const subs = retroStreams.get(code);
  if (!subs) return false;
  for (const sub of subs) {
    if (Number(sub.userId) === Number(userId)) return true;
  }
  return false;
}

function isSeatUserOnline(code, userId) {
  if (!userId) return false;
  if (hasActiveSse(code, userId)) return true;
  return offlineGraceTimers.has(`${code}:${userId}`);
}

function getStreamCount(code) {
  return retroStreams.get(code)?.size || 0;
}

function sendSse(res, eventName, data) {
  if (res.writableEnded) return;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // 忽略已断开写入异常
  }
}

function clearTimerMap(map, key) {
  const timer = map.get(key);
  if (timer) {
    clearTimeout(timer);
    map.delete(key);
  }
}

function clearAllRoomTimers(code) {
  clearTimerMap(hostDisconnectTimers, code);
  clearTimerMap(emptyRoomTimers, code);
  const prefix = `${code}:`;
  for (const [k, timer] of peerDisconnectTimers.entries()) {
    if (k === code || k.startsWith(prefix)) {
      clearTimeout(timer);
      peerDisconnectTimers.delete(k);
    }
  }
  for (const [k, timer] of offlineGraceTimers.entries()) {
    if (k.startsWith(prefix)) {
      clearTimeout(timer);
      offlineGraceTimers.delete(k);
    }
  }
  for (const k of signalRateMap.keys()) {
    if (k.startsWith(prefix)) {
      signalRateMap.delete(k);
    }
  }
}

function findUserSeatIndex(room, userId) {
  if (!room || !userId) return -1;
  const uid = Number(userId);
  for (let i = 0; i < room.seats.length; i += 1) {
    if (room.seats[i] && Number(room.seats[i].userId) === uid) return i;
  }
  return -1;
}

function countOccupiedSeats(room) {
  let n = 0;
  for (const s of room.seats) {
    if (s) n += 1;
  }
  return n;
}

function buildRoomPayloadForViewer(room, viewerUserId) {
  const mySeat = findUserSeatIndex(room, viewerUserId);
  const seats = room.seats
    .map((s, idx) => {
      if (!s) return null;
      return {
        seat: idx,
        role: idx === 0 ? 'host' : 'guest',
        nickname: s.nickname,
        avatarColor: s.avatarColor,
        online: isSeatUserOnline(room.code, s.userId),
        joinedAt: s.joinedAt,
      };
    })
    .filter(Boolean);

  return {
    code: room.code,
    platform: room.platform,
    syncMode: room.syncMode,
    inputDelay: room.inputDelay,
    catalogId: room.catalogId || '',
    fourScore: Boolean(room.fourScore),
    status: room.status,
    isPrivate: room.isPrivate,
    maxPlayers: room.maxPlayers,
    occupied: seats.length,
    mySeat,
    isHost: mySeat === 0,
    romMeta: room.romMeta ? { ...room.romMeta } : null,
    seats,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

function syncUserSeatInStreams(code, userId, seatIndex) {
  const subs = retroStreams.get(code);
  if (!subs) return;
  for (const sub of subs) {
    if (Number(sub.userId) === Number(userId)) {
      sub.seatIndex = seatIndex;
    }
  }
}

function broadcastRoomState(room, reason = 'update') {
  const subs = retroStreams.get(room.code);
  if (!subs || subs.size === 0) return;
  for (const sub of subs) {
    sub.seatIndex = findUserSeatIndex(room, sub.userId);
    const payload = buildRoomPayloadForViewer(room, sub.userId);
    sendSse(sub.res, 'room_state', { reason, room: payload });
  }
}

function closeRoomAndNotify(code, reason = 'closed') {
  const room = retroRooms.get(code);
  if (!room) return;
  retroRooms.delete(code);
  clearAllRoomTimers(code);

  const subs = retroStreams.get(code);
  if (subs) {
    for (const sub of subs) {
      sendSse(sub.res, 'room_closed', { code, reason });
      try {
        sub.res.end();
      } catch {
        // ignore
      }
    }
    retroStreams.delete(code);
  }
}

function isRoomPubliclyVisible(room) {
  if (room.isPrivate) return false;
  const hostSeat = room.seats[0];
  if (!hostSeat) return false;
  if (isSeatUserOnline(room.code, hostSeat.userId)) return true;
  if (room.everConnected) return false;
  const graceMs = getTimingMs('RETRO_PUBLIC_GRACE_MS', 15_000, 0);
  return Date.now() - room.createdAtMs <= graceMs;
}

function cleanupHostDeadRooms(hostUserId) {
  const uid = Number(hostUserId);
  for (const [code, room] of retroRooms.entries()) {
    if (room.seats[0] && Number(room.seats[0].userId) === uid) {
      const anyOnline = room.seats.some((s) => s && hasActiveSse(code, s.userId));
      if (!anyOnline) {
        closeRoomAndNotify(code, 'host_recreated');
      }
    }
  }
}

function scheduleEmptyRoomCleanup(code) {
  if (getStreamCount(code) > 0) return;
  clearTimerMap(emptyRoomTimers, code);
  const delayMs = getTimingMs('RETRO_EMPTY_ROOM_MS', 20_000, 100);
  const timer = setTimeout(() => {
    emptyRoomTimers.delete(code);
    if (getStreamCount(code) > 0) return;
    closeRoomAndNotify(code, 'empty_timeout');
  }, delayMs);
  timer.unref?.();
  emptyRoomTimers.set(code, timer);
}

function scheduleHostDisconnectClose(code, hostUserId) {
  clearTimerMap(hostDisconnectTimers, code);
  const delayMs = getTimingMs('RETRO_HOST_DISCONNECT_MS', 15_000, 100);
  const timer = setTimeout(() => {
    hostDisconnectTimers.delete(code);
    const room = retroRooms.get(code);
    if (!room) return;
    if (!room.seats[0] || Number(room.seats[0].userId) !== Number(hostUserId)) return;
    if (hasActiveSse(code, hostUserId)) return;
    closeRoomAndNotify(code, 'host_disconnected');
  }, delayMs);
  timer.unref?.();
  hostDisconnectTimers.set(code, timer);
}

function schedulePeerDisconnectEvict(code, seatIdx, peerUserId) {
  const key = `${code}:${seatIdx}`;
  clearTimerMap(peerDisconnectTimers, key);
  const delayMs = getTimingMs('RETRO_PEER_DISCONNECT_MS', 10_000, 100);
  const timer = setTimeout(() => {
    peerDisconnectTimers.delete(key);
    const room = retroRooms.get(code);
    if (!room) return;
    if (!room.seats[seatIdx] || Number(room.seats[seatIdx].userId) !== Number(peerUserId)) return;
    if (hasActiveSse(code, peerUserId)) return;
    room.seats[seatIdx] = null;
    room.status = countOccupiedSeats(room) >= 2 ? 'playing' : 'waiting';
    room.updatedAt = new Date().toISOString();
    room.updatedAtMs = Date.now();
    broadcastRoomState(room, 'peer_disconnected');
  }, delayMs);
  timer.unref?.();
  peerDisconnectTimers.set(key, timer);
}

function checkSignalRateLimit(code, seatIndex) {
  const key = `${code}:${seatIndex}`;
  const now = Date.now();
  const list = signalRateMap.get(key) || [];
  const fresh = list.filter((ts) => now - ts < SIGNAL_RATE_WINDOW_MS);
  if (fresh.length >= SIGNAL_RATE_MAX_PER_SEC) {
    signalRateMap.set(key, fresh);
    return false;
  }
  fresh.push(now);
  signalRateMap.set(key, fresh);
  return true;
}

function buildIceServersForUser(userId) {
  const retroCfg = config.retro || {};
  const stunUrls = Array.isArray(retroCfg.stunUrls) && retroCfg.stunUrls.length
    ? retroCfg.stunUrls
    : ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478', 'stun:stun.l.google.com:19302'];

  const iceServers = [{ urls: stunUrls }];
  let hasTurn = false;

  const turnUrls = Array.isArray(retroCfg.turnUrls) ? retroCfg.turnUrls.filter(Boolean) : [];
  if (turnUrls.length > 0) {
    if (retroCfg.turnSecret) {
      const expiry = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SEC;
      const username = `${expiry}:${Number(userId) || 0}`;
      const credential = crypto
        .createHmac('sha1', retroCfg.turnSecret)
        .update(username)
        .digest('base64');
      iceServers.push({ urls: turnUrls, username, credential });
      hasTurn = true;
    } else if (retroCfg.turnUser && retroCfg.turnPass) {
      iceServers.push({
        urls: turnUrls,
        username: retroCfg.turnUser,
        credential: retroCfg.turnPass,
      });
      hasTurn = true;
    }
  }

  return { iceServers, hasTurn };
}

/* ==========================================================================
   1. 获取 WebRTC ICE/STUN/TURN 配置：GET /api/arcade/retro/ice-config
   ========================================================================== */
router.get('/ice-config', requireUser, (req, res) => {
  const result = buildIceServersForUser(req.user.id);
  res.setHeader('Cache-Control', 'no-store');
  return res.json(result);
});

/* ==========================================================================
   2. 公开活跃复古联机房列表：GET /api/arcade/retro/rooms
   ========================================================================== */
router.get('/rooms', (req, res) => {
  const list = [];
  for (const room of retroRooms.values()) {
    if (!isRoomPubliclyVisible(room)) continue;
    const hostSeat = room.seats[0];
    const occupied = countOccupiedSeats(room);
    const mySeat = findUserSeatIndex(room, req.user?.id);
    list.push({
      code: room.code,
      platform: room.platform,
      syncMode: room.syncMode,
      inputDelay: room.inputDelay,
      catalogId: room.catalogId || '',
      fourScore: Boolean(room.fourScore),
      status: room.status,
      romMeta: room.romMeta ? { ...room.romMeta } : null,
      hostNickname: hostSeat?.nickname || '房主',
      occupied,
      maxPlayers: room.maxPlayers,
      canJoin: occupied < room.maxPlayers || mySeat >= 0,
      isMember: mySeat >= 0,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    });
  }

  list.sort((a, b) => {
    if (a.occupied !== b.occupied) return a.occupied - b.occupied;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });

  return res.json({ rooms: list.slice(0, 30) });
});

/* ==========================================================================
   3. 创建复古联机房：POST /api/arcade/retro/rooms
   ========================================================================== */
router.post('/rooms', requireUser, (req, res) => {
  const platform = String(req.body?.platform || 'nes').trim().toLowerCase();
  if (!VALID_PLATFORMS.has(platform)) {
    return res.status(400).json({ error: '当前复古卡带馆仅支持 nes (红白机) 与 neogeo (街机) 平台' });
  }
  const maxPlayers = normalizeMaxPlayers(platform, req.body?.maxPlayers);
  const fourScore = platform === 'nes' && (maxPlayers > 2 || Boolean(req.body?.fourScore));
  const syncMode = normalizeSyncMode(platform, req.body?.syncMode, maxPlayers);
  const inputDelay = clampInputDelay(req.body?.inputDelay, 3);
  const catalogId = platform === 'nes' ? sanitizeCatalogId(req.body?.catalogId) : '';

  cleanupHostDeadRooms(req.user.id);

  if (retroRooms.size >= MAX_ROOMS) {
    return res.status(503).json({ error: '当前活跃复古联机房已满，请稍后再试' });
  }

  let code;
  try {
    code = generateUniqueRoomCode();
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const hostNick = String(req.user.nickname || req.user.username || '房主').trim().slice(0, 24) || '房主';
  const hostColor = String(req.user.avatar_color || '#00F3FF').trim() || '#00F3FF';

  const seats = new Array(maxPlayers).fill(null);
  seats[0] = {
    seat: 0,
    userId: Number(req.user.id),
    nickname: hostNick,
    avatarColor: hostColor,
    joinedAt: nowIso,
  };

  const room = {
    code,
    platform,
    maxPlayers,
    fourScore,
    syncMode,
    inputDelay,
    catalogId,
    status: 'waiting',
    isPrivate: Boolean(req.body?.isPrivate),
    romMeta: sanitizeRomMeta(req.body?.romMeta),
    everConnected: false,
    seats,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };

  retroRooms.set(code, room);

  return res.status(201).json({
    room: buildRoomPayloadForViewer(room, req.user.id),
    inviteUrl: `/#retro/room/${code}`,
  });
});

/* ==========================================================================
   4. 查询单个复古房间状态：GET /api/arcade/retro/rooms/:code
   ========================================================================== */
router.get('/rooms/:code', (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.status(404).json({ error: '复古联机房不存在或已关闭' });

  return res.json({
    room: buildRoomPayloadForViewer(room, req.user?.id || null),
  });
});

/* ==========================================================================
   5. 幂等加入复古联机房（入座 Seat 1 / P2）：POST /api/arcade/retro/rooms/:code/join
   ========================================================================== */
router.post('/rooms/:code/join', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.status(404).json({ error: '复古联机房不存在或已关闭' });

  const existingSeat = findUserSeatIndex(room, req.user.id);
  if (existingSeat >= 0) {
    syncUserSeatInStreams(code, req.user.id, existingSeat);
    return res.json({
      room: buildRoomPayloadForViewer(room, req.user.id),
      alreadySeated: true,
    });
  }

  let freeSeat = -1;
  for (let i = 1; i < room.maxPlayers; i += 1) {
    if (!room.seats[i]) {
      freeSeat = i;
      break;
    }
  }
  if (freeSeat < 0) {
    return res.status(409).json({ error: `该复古联机房已满员（当前支持 ${room.maxPlayers} 人联机）` });
  }

  const SEAT_COLORS = ['#00F3FF', '#FF2A6D', '#FCEE0A', '#39FF14'];
  const nowIso = new Date().toISOString();
  const nick = String(req.user.nickname || req.user.username || `玩家${freeSeat + 1}P`).trim().slice(0, 24) || `玩家${freeSeat + 1}P`;
  const color = String(req.user.avatar_color || SEAT_COLORS[freeSeat] || '#FF2A6D').trim() || '#FF2A6D';

  clearTimerMap(peerDisconnectTimers, `${code}:${freeSeat}`);
  room.seats[freeSeat] = {
    seat: freeSeat,
    userId: Number(req.user.id),
    nickname: nick,
    avatarColor: color,
    joinedAt: nowIso,
  };
  room.status = 'playing';
  room.updatedAt = nowIso;
  room.updatedAtMs = Date.now();

  syncUserSeatInStreams(code, req.user.id, freeSeat);
  broadcastRoomState(room, 'peer_joined');

  return res.json({
    room: buildRoomPayloadForViewer(room, req.user.id),
    alreadySeated: false,
  });
});

/* ==========================================================================
   6. 离开复古联机房：POST /api/arcade/retro/rooms/:code/leave
   ========================================================================== */
router.post('/rooms/:code/leave', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.json({ ok: true, closed: true });

  const mySeat = findUserSeatIndex(room, req.user.id);
  if (mySeat === 0) {
    closeRoomAndNotify(code, 'host_left');
    return res.json({ ok: true, closed: true });
  }

  if (mySeat >= 1) {
    clearTimerMap(peerDisconnectTimers, `${code}:${mySeat}`);
    clearTimerMap(offlineGraceTimers, `${code}:${req.user.id}`);
    room.seats[mySeat] = null;
    room.status = countOccupiedSeats(room) >= 2 ? 'playing' : 'waiting';
    room.updatedAt = new Date().toISOString();
    room.updatedAtMs = Date.now();
    syncUserSeatInStreams(code, req.user.id, -1);
    broadcastRoomState(room, 'peer_left');
    return res.json({ ok: true, closed: false, room: buildRoomPayloadForViewer(room, req.user.id) });
  }

  return res.json({ ok: true, closed: false });
});

/* ==========================================================================
   7. 房主更新当前插卡元信息与状态：PATCH /api/arcade/retro/rooms/:code/meta
   ========================================================================== */
router.patch('/rooms/:code/meta', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.status(404).json({ error: '复古联机房不存在或已关闭' });

  const mySeat = findUserSeatIndex(room, req.user.id);
  if (mySeat !== 0) {
    return res.status(403).json({ error: '仅房主可更新插卡与房间状态' });
  }

  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'romMeta')) {
    room.romMeta = sanitizeRomMeta(req.body.romMeta);
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'catalogId')) {
    room.catalogId = room.platform === 'nes' ? sanitizeCatalogId(req.body.catalogId) : '';
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'fourScore')) {
    room.fourScore = room.platform === 'nes' && (room.maxPlayers > 2 || Boolean(req.body.fourScore));
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'syncMode')) {
    room.syncMode = normalizeSyncMode(room.platform, req.body.syncMode, room.maxPlayers);
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'inputDelay')) {
    room.inputDelay = clampInputDelay(req.body.inputDelay, room.inputDelay);
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'status')) {
    const nextStatus = String(req.body.status || '').trim().toLowerCase();
    if (!VALID_STATUSES.has(nextStatus)) {
      return res.status(400).json({ error: '无效的房间状态' });
    }
    room.status = nextStatus;
  }
  room.updatedAt = new Date().toISOString();
  room.updatedAtMs = Date.now();

  broadcastRoomState(room, 'meta');
  return res.json({ room: buildRoomPayloadForViewer(room, req.user.id) });
});

/* ==========================================================================
   8. SSE 实时房间状态与定向 WebRTC 信令流：GET /api/arcade/retro/rooms/:code/stream
   ========================================================================== */
router.get('/rooms/:code/stream', (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.status(404).json({ error: '复古联机房不存在或已关闭' });

  const userId = req.user?.id ? Number(req.user.id) : null;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  clearTimerMap(emptyRoomTimers, code);
  room.everConnected = true;

  let reconnectedFromGrace = false;
  if (userId) {
    const graceKey = `${code}:${userId}`;
    if (offlineGraceTimers.has(graceKey)) {
      clearTimerMap(offlineGraceTimers, graceKey);
      reconnectedFromGrace = true;
    }
    if (room.seats[0] && Number(room.seats[0].userId) === userId) {
      clearTimerMap(hostDisconnectTimers, code);
    }
    const reconnectSeat = findUserSeatIndex(room, userId);
    if (reconnectSeat >= 1) {
      clearTimerMap(peerDisconnectTimers, `${code}:${reconnectSeat}`);
    }
  }

  const seatIndex = findUserSeatIndex(room, userId);
  const sub = { res, userId, seatIndex };
  if (!retroStreams.has(code)) retroStreams.set(code, new Set());
  retroStreams.get(code).add(sub);

  sendSse(res, 'room_state', {
    reason: 'init',
    room: buildRoomPayloadForViewer(room, userId),
  });

  if (userId && !reconnectedFromGrace && seatIndex >= 0) {
    for (const peer of retroStreams.get(code) || []) {
      if (peer === sub) continue;
      peer.seatIndex = findUserSeatIndex(room, peer.userId);
      sendSse(peer.res, 'room_state', {
        reason: seatIndex >= 1 ? 'peer_online' : 'presence',
        room: buildRoomPayloadForViewer(room, peer.userId),
      });
    }
  }

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(': ping\n\n');
      } catch {
        // ignore
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();

  res.on('close', () => {
    clearInterval(heartbeat);
    const set = retroStreams.get(code);
    if (set) {
      set.delete(sub);
      if (set.size === 0) retroStreams.delete(code);
    }

    if (getStreamCount(code) === 0) {
      scheduleEmptyRoomCleanup(code);
    }

    if (!userId || hasActiveSse(code, userId)) return;

    const graceKey = `${code}:${userId}`;
    if (!offlineGraceTimers.has(graceKey)) {
      const graceMs = getTimingMs('RETRO_OFFLINE_GRACE_MS', 4_000, 100);
      const timer = setTimeout(() => {
        offlineGraceTimers.delete(graceKey);
        const currentRoom = retroRooms.get(code);
        if (!currentRoom || hasActiveSse(code, userId)) return;
        broadcastRoomState(currentRoom, 'presence');
      }, graceMs);
      timer.unref?.();
      offlineGraceTimers.set(graceKey, timer);
    }

    const latestRoom = retroRooms.get(code);
    if (!latestRoom) return;
    const latestSeat = findUserSeatIndex(latestRoom, userId);
    if (latestSeat === 0) {
      scheduleHostDisconnectClose(code, userId);
    } else if (latestSeat >= 1) {
      schedulePeerDisconnectEvict(code, latestSeat, userId);
    }
  });
});

/* ==========================================================================
   9. WebRTC 信令定向转发（不落库）：POST /api/arcade/retro/rooms/:code/signal
   ========================================================================== */
router.post('/rooms/:code/signal', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) return res.status(404).json({ error: '复古联机房不存在' });
  const room = retroRooms.get(code);
  if (!room) return res.status(404).json({ error: '复古联机房不存在或已关闭' });

  const fromSeat = findUserSeatIndex(room, req.user.id);
  if (fromSeat < 0) {
    return res.status(403).json({ error: '仅本房已入座玩家可发送 WebRTC 信令' });
  }

  const toSeat = Number(req.body?.toSeat);
  if (!Number.isInteger(toSeat) || toSeat < 0 || toSeat >= room.maxPlayers || toSeat === fromSeat) {
    return res.status(400).json({ error: `目标座位 toSeat 必须为对端有效座位 (0..${room.maxPlayers - 1})` });
  }

  const kind = String(req.body?.kind || '').trim();
  if (!VALID_SIGNAL_KINDS.has(kind)) {
    return res.status(400).json({ error: '无效的信令类型（允许：offer / answer / ice / ice_restart）' });
  }

  if (!checkSignalRateLimit(code, fromSeat)) {
    return res.status(429).json({ error: '信令发送过于频繁，请合并 ICE 候选后发送' });
  }

  const payload = req.body?.payload;
  if (payload === undefined || payload === null) {
    return res.status(400).json({ error: '缺少信令载荷 payload' });
  }

  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return res.status(400).json({ error: '信令载荷无法序列化为 JSON' });
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_SIGNAL_BYTES) {
    return res.status(413).json({ error: '信令载荷超出 16 KB 限制' });
  }

  const targetSeatObj = room.seats[toSeat];
  if (!targetSeatObj) {
    return res.status(409).json({ error: '对端座位当前无人入座' });
  }

  const envelope = {
    code,
    fromSeat,
    toSeat,
    kind,
    payload,
    ts: Date.now(),
  };

  let delivered = 0;
  for (const sub of retroStreams.get(code) || []) {
    if (Number(sub.userId) === Number(targetSeatObj.userId)) {
      sendSse(sub.res, 'rtc_signal', envelope);
      delivered += 1;
    }
  }

  room.updatedAt = new Date().toISOString();
  room.updatedAtMs = Date.now();
  return res.json({ ok: true, delivered });
});

/* ==========================================================================
   定时兜底扫描：清理超过 60 秒无人建连且无人的孤儿复古房
   ========================================================================== */
export function scheduleRetroRoomCleanup() {
  if (staleSweepTimer) return;
  staleSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of retroRooms.entries()) {
      if (getStreamCount(code) === 0 && now - room.updatedAtMs > 60_000) {
        closeRoomAndNotify(code, 'stale_cleanup');
      }
    }
  }, 60_000);
  staleSweepTimer.unref?.();
}

export function resetRetroRoomsForTest() {
  for (const code of Array.from(retroRooms.keys())) {
    closeRoomAndNotify(code, 'test_reset');
  }
  signalRateMap.clear();
}

export default router;
