import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';
import { notifyUser } from '../utils/notifications.js';

const router = Router();

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const EVENT_TYPE_REGEX = /^[a-zA-Z0-9_.:-]{1,40}$/;
const MAX_EVENT_BYTES = 32 * 1024; // 32 KB
const MAX_PUBLIC_STATE_BYTES = 64 * 1024; // 64 KB
const MAX_PRIVATE_STATES_BYTES = 128 * 1024; // 128 KB
const MAX_FINISH_PAYLOAD_BYTES = 16 * 1024; // 16 KB
const MAX_EVENTS_PER_ROOM = 200;
const EVENT_RATE_MAX_PER_SEC = 15;
const EVENT_RATE_WINDOW_MS = 1000;
const SSE_HEARTBEAT_MS = 20_000;
const OFFLINE_GRACE_MS = 4_000;
const HOST_TRANSFER_MS = 60_000;
const EMPTY_WAITING_CLOSE_MS = Math.max(200, Number(process.env.ARCADE_EMPTY_WAITING_MS || 15_000));
const EMPTY_PLAYING_CLOSE_MS = Math.max(200, Number(process.env.ARCADE_EMPTY_PLAYING_MS || 45_000));
const PUBLIC_ROOM_GRACE_MS = Math.max(0, Number(process.env.ARCADE_PUBLIC_GRACE_MS || 15_000));
const STALE_ROOM_CLEANUP_INTERVAL_MS = 2 * 60 * 1000;
const STALE_EMPTY_MINUTES = 3;
const MAX_TARGET_ROUNDS = 20;
const BOT_COLORS = ['#00F3FF', '#FF2A6D', '#FCEE0A', '#B26BFF', '#00FF9D', '#FB923C'];

// Map<roomCode, Set<{ res, userId, seatIndex, isAdmin }>>
const roomStreams = new Map();
// Map<`${roomCode}:${userId}`, NodeJS.Timeout> — 断线 4 秒宽限计时器，期间仍视为在线防刷新闪烁
const offlineGraceTimers = new Map();
// Map<roomCode, NodeJS.Timeout> — waiting 状态下房主持续离线 60 秒后自动顺延
const hostTransferTimers = new Map();
// Map<roomCode, NodeJS.Timeout> — 全员离线空房短宽限自动关房计时器
const emptyRoomTimers = new Map();
// Map<roomCode, Set<number>> — playing 状态下主动点击离开房间的真人 userId
const leftPlayingUsers = new Map();
// Set<roomCode> — 记录曾经建立过 SSE 连接的房间，用于精准识别“人走空”的旧房
const everConnectedRooms = new Set();
// Map<`${roomCode}:${seatIndex}`, number[]> — 联机事件按座位滑动窗口限流（15 条/秒）
const seatEventTimestamps = new Map();

let cleanupTimer = null;

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function normalizeRoomCode(raw) {
  const code = String(raw || '').trim().toUpperCase();
  return CODE_REGEX.test(code) ? code : '';
}

function generateUniqueRoomCode(db) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    const exists = db.prepare('SELECT 1 FROM arcade_rooms WHERE code = ?').get(code);
    if (!exists) return code;
  }
  throw new Error('无法生成唯一房间码，请重试');
}

function hasActiveSseConnection(roomCode, userId) {
  if (!userId) return false;
  const subs = roomStreams.get(roomCode);
  if (!subs) return false;
  for (const sub of subs) {
    if (Number(sub.userId) === Number(userId)) return true;
  }
  return false;
}

function isUserOnlineInRoom(roomCode, userId) {
  if (!userId) return false;
  if (hasActiveSseConnection(roomCode, userId)) return true;
  return offlineGraceTimers.has(`${roomCode}:${userId}`);
}

function getRoomOnlineHumanCount(roomCode, seats) {
  let count = 0;
  for (const s of seats) {
    if (Number(s.is_bot) === 0 && s.user_id && isUserOnlineInRoom(roomCode, s.user_id)) {
      count += 1;
    }
  }
  return count;
}

function getRoomStreamCount(roomCode) {
  return roomStreams.get(roomCode)?.size || 0;
}

function clearHostTransferTimer(roomCode) {
  const timer = hostTransferTimers.get(roomCode);
  if (timer) {
    clearTimeout(timer);
    hostTransferTimers.delete(roomCode);
  }
}

function cancelEmptyRoomCleanup(roomCode) {
  const timer = emptyRoomTimers.get(roomCode);
  if (timer) {
    clearTimeout(timer);
    emptyRoomTimers.delete(roomCode);
  }
}

function clearAllRoomTimers(roomCode) {
  clearHostTransferTimer(roomCode);
  cancelEmptyRoomCleanup(roomCode);
  leftPlayingUsers.delete(roomCode);
  everConnectedRooms.delete(roomCode);
  const prefix = `${roomCode}:`;
  for (const [key, timer] of offlineGraceTimers.entries()) {
    if (key.startsWith(prefix)) {
      clearTimeout(timer);
      offlineGraceTimers.delete(key);
    }
  }
  for (const key of seatEventTimestamps.keys()) {
    if (key.startsWith(prefix)) {
      seatEventTimestamps.delete(key);
    }
  }
}

function parseSqlDatetimeMs(sqlDateStr) {
  const raw = String(sqlDateStr || '').trim();
  if (!raw) return 0;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}+08:00`;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

function isRoomPubliclyVisible(roomRow, onlineCount) {
  if (onlineCount > 0) return true;
  if (everConnectedRooms.has(roomRow.code)) return false;
  const createdMs = parseSqlDatetimeMs(roomRow.created_at);
  if (!createdMs) return false;
  return Date.now() - createdMs <= PUBLIC_ROOM_GRACE_MS;
}

function scheduleEmptyRoomCleanupIfNeeded(roomCode) {
  if (getRoomStreamCount(roomCode) > 0) return;
  cancelEmptyRoomCleanup(roomCode);
  let delayMs = EMPTY_PLAYING_CLOSE_MS;
  try {
    const db = getDb();
    const row = loadRoomRow(db, roomCode);
    if (!row) return;
    delayMs = row.status === 'waiting' ? EMPTY_WAITING_CLOSE_MS : EMPTY_PLAYING_CLOSE_MS;
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    emptyRoomTimers.delete(roomCode);
    try {
      if (getRoomStreamCount(roomCode) > 0) return;
      const db = getDb();
      const row = loadRoomRow(db, roomCode);
      if (!row) return;
      const seats = loadRoomSeats(db, row.id);
      if (getRoomOnlineHumanCount(roomCode, seats) > 0) return;
      db.prepare('DELETE FROM arcade_rooms WHERE id = ?').run(row.id);
      clearAllRoomTimers(roomCode);
    } catch (err) {
      console.error(`[arcade-rooms] empty room auto-close error (${roomCode}):`, err?.message || err);
    }
  }, delayMs);
  timer.unref?.();
  emptyRoomTimers.set(roomCode, timer);
}

function cleanupHostDeadRooms(db, hostUserId) {
  if (!hostUserId) return;
  const oldRooms = db
    .prepare('SELECT id, code, status, created_at FROM arcade_rooms WHERE host_user_id = ?')
    .all(hostUserId);
  const now = Date.now();
  for (const r of oldRooms) {
    // 若旧房仍有任意活跃 SSE 连接（例如别人还在房内），绝不误删
    if (getRoomStreamCount(r.code) > 0) continue;
    const ageMs = now - parseSqlDatetimeMs(r.created_at);
    const shouldClean =
      everConnectedRooms.has(r.code) ||
      leftPlayingUsers.has(r.code) ||
      r.status !== 'waiting' ||
      ageMs > PUBLIC_ROOM_GRACE_MS;
    if (shouldClean) {
      db.prepare('DELETE FROM arcade_rooms WHERE id = ?').run(r.id);
      clearAllRoomTimers(r.code);
    }
  }
}

function getSeriesPlayerKey(seatRow) {
  if (Number(seatRow.is_bot) === 1 || seatRow.user_id === null || seatRow.user_id === undefined) {
    return `b:${String(seatRow.nickname || `BOT#${seatRow.seat_index}`)}`;
  }
  return `u:${Number(seatRow.user_id)}`;
}

function buildSeriesScoresList(roomRow, seatsRaw) {
  const rawMap = safeJsonParse(roomRow.series_scores_json, {});
  const map = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? rawMap : {};
  const seatByKey = new Map();
  for (const s of seatsRaw) {
    seatByKey.set(getSeriesPlayerKey(s), s);
  }

  const merged = new Map();
  for (const [k, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const liveSeat = seatByKey.get(k);
    merged.set(k, {
      key: k,
      isBot: Boolean(entry.isBot),
      nickname: liveSeat?.nickname || String(entry.nickname || '玩家'),
      avatarColor: liveSeat?.avatar_color || String(entry.avatarColor || '#00F3FF'),
      wins: Number(entry.wins || 0),
      score: Number(entry.score || 0),
      rounds: Number(entry.rounds || 0),
      currentSeat: liveSeat ? Number(liveSeat.seat_index) : -1,
    });
  }
  for (const s of seatsRaw) {
    const k = getSeriesPlayerKey(s);
    if (!merged.has(k)) {
      merged.set(k, {
        key: k,
        isBot: Number(s.is_bot) === 1,
        nickname: s.nickname,
        avatarColor: s.avatar_color || '#00F3FF',
        wins: 0,
        score: 0,
        rounds: 0,
        currentSeat: Number(s.seat_index),
      });
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.score !== a.score) return b.score - a.score;
    return a.currentSeat - b.currentSeat;
  });
}

function computeSeriesChampions(seriesList) {
  if (!Array.isArray(seriesList) || !seriesList.length) return [];
  const top = seriesList[0];
  if (top.wins <= 0 && top.score <= 0) return [];
  return seriesList
    .filter((p) => p.wins === top.wins && p.score === top.score)
    .map((p) => ({
      key: p.key,
      nickname: p.nickname,
      wins: p.wins,
      score: p.score,
      currentSeat: p.currentSeat,
    }));
}

function syncAllRoomStreamsSeats(db, roomRow) {
  const subs = roomStreams.get(roomRow.code);
  if (!subs || !subs.size) return;
  const seats = loadRoomSeats(db, roomRow.id);
  const seatByUser = new Map();
  for (const s of seats) {
    if (Number(s.is_bot) === 0 && s.user_id !== null) {
      seatByUser.set(Number(s.user_id), Number(s.seat_index));
    }
  }
  for (const sub of subs) {
    if (sub.userId && seatByUser.has(Number(sub.userId))) {
      sub.seatIndex = seatByUser.get(Number(sub.userId));
    } else {
      sub.seatIndex = -1;
    }
  }
}

/**
 * 加密随机打乱房间内已入座玩家的 seat_index（保持 host_user_id 不变，打破房主永远 0 号位/固定先手/固定当庄）
 */
function shuffleRoomSeats(db, roomRow, avoidSameFirstSeat = false) {
  if (Number(roomRow.shuffle_seats) !== 1) return false;
  const seats = loadRoomSeats(db, roomRow.id);
  if (seats.length < 2) return false;

  const origOrder = seats.map((s) => s.id);
  const prevFirstId = seats.find((s) => Number(s.seat_index) === 0)?.id ?? null;

  const shuffled = [...seats];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  // 再来一局时若 0 号位仍恰好与上一局相同，将其与随机非 0 位互换，避免连续同一人先手/当庄
  if (avoidSameFirstSeat && prevFirstId !== null && shuffled[0].id === prevFirstId && shuffled.length >= 2) {
    const swapIdx = 1 + crypto.randomInt(shuffled.length - 1);
    [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
  }

  // 仅当顺序确实变化或需要写回时在事务中无冲突重排 seat_index
  const changed = shuffled.some((s, idx) => s.id !== origOrder[idx]);
  if (!changed && !avoidSameFirstSeat) return false;

  const tempShiftStmt = db.prepare('UPDATE arcade_room_seats SET seat_index = seat_index + 100 WHERE room_id = ?');
  const setIdxStmt = db.prepare('UPDATE arcade_room_seats SET seat_index = ? WHERE id = ?');

  db.exec('BEGIN IMMEDIATE');
  try {
    tempShiftStmt.run(roomRow.id);
    for (let i = 0; i < shuffled.length; i += 1) {
      setIdxStmt.run(i, shuffled[i].id);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  syncAllRoomStreamsSeats(db, roomRow);
  return true;
}

function sendSse(res, event, data, id = null) {
  if (!res || res.writableEnded) return;
  try {
    if (id !== null && id !== undefined) {
      res.write(`id: ${id}\n`);
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // 忽略已断开的 socket 写入异常
  }
}

function resolveRoomGamePlayUrl(db, gameRow, allowDraftPreview = false) {
  if (!gameRow) return '';
  const currentVer = Number(gameRow.current_version || 0);
  if (gameRow.status === 'published' && currentVer > 0) {
    return `/play/${gameRow.slug}/v${currentVer}/`;
  }
  if (allowDraftPreview) {
    const latest = db
      .prepare('SELECT preview_token FROM game_versions WHERE game_id = ? ORDER BY version DESC LIMIT 1')
      .get(gameRow.id);
    if (latest?.preview_token) {
      return `/play/${gameRow.slug}/draft-${latest.preview_token}/`;
    }
  }
  return '';
}

function loadRoomRow(db, code) {
  return db.prepare('SELECT * FROM arcade_rooms WHERE code = ?').get(code);
}

function loadRoomSeats(db, roomId) {
  return db
    .prepare(
      `SELECT s.*,
              CASE WHEN u.id IS NOT NULL AND COALESCE(u.is_guest, 0) = 0 AND COALESCE(u.profile_public, 1) = 1
                   THEN u.username ELSE NULL END AS profile_username
       FROM arcade_room_seats s
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.room_id = ?
       ORDER BY s.seat_index ASC`
    )
    .all(roomId);
}

/**
 * 按查看者身份构建房间详情与隔离后的快照。
 * 核心隐私铁律：privateState 仅取 private_states_json[String(mySeat)]，
 * 未入座/旁观者永远为 null，绝不下发完整 private_states_json 或他人数据。
 */
function buildRoomPayloadForViewer(db, roomRow, viewerUserId = null, opts = {}) {
  if (!roomRow) return null;
  const seatsRaw = loadRoomSeats(db, roomRow.id);
  const gameRow = db.prepare('SELECT * FROM games WHERE id = ?').get(roomRow.game_id);

  let mySeat = -1;
  let hostSeat = -1;

  const seats = seatsRaw.map((s) => {
    const isBot = Number(s.is_bot) === 1;
    const isHostSeat = !isBot && s.user_id !== null && Number(s.user_id) === Number(roomRow.host_user_id);
    if (isHostSeat) hostSeat = Number(s.seat_index);
    if (!isBot && viewerUserId && s.user_id !== null && Number(s.user_id) === Number(viewerUserId)) {
      mySeat = Number(s.seat_index);
    }
    const online = isBot ? true : isUserOnlineInRoom(roomRow.code, s.user_id);
    return {
      seatIndex: Number(s.seat_index),
      userId: s.user_id === null ? null : Number(s.user_id),
      username: isBot ? null : s.profile_username || null,
      nickname: s.nickname,
      avatarColor: s.avatar_color || '#00F3FF',
      isBot,
      ready: Number(s.ready) === 1 || isHostSeat || isBot,
      isHost: isHostSeat,
      online,
      joinedAt: s.joined_at,
    };
  });

  const isHost = Boolean(viewerUserId && Number(roomRow.host_user_id) === Number(viewerUserId));
  const allowDraftPreview = Boolean(opts.isAdmin || gameRow?.status !== 'published');
  const playUrl = resolveRoomGamePlayUrl(db, gameRow, allowDraftPreview);

  const publicState = roomRow.public_state_json ? safeJsonParse(roomRow.public_state_json, null) : null;
  let privateState = null;
  let hostState = null;
  if (roomRow.private_states_json) {
    const allPrivate = safeJsonParse(roomRow.private_states_json, null);
    if (allPrivate && typeof allPrivate === 'object' && !Array.isArray(allPrivate)) {
      if (mySeat >= 0 && Object.prototype.hasOwnProperty.call(allPrivate, String(mySeat))) {
        privateState = allPrivate[String(mySeat)];
      }
      // 仅对当前房主本人下发房主权威私有状态（如全体手牌/牌堆，用于房主刷新恢复），非房主与旁观者恒为 null
      if (isHost && Object.prototype.hasOwnProperty.call(allPrivate, '__host__')) {
        hostState = allPrivate.__host__;
      }
    }
  }

  const targetRounds = Math.max(0, Number(roomRow.target_rounds || 0));
  const roundNo = Number(roomRow.round_no || 0);
  const seriesScores = buildSeriesScoresList(roomRow, seatsRaw);
  const seriesFinished = Boolean(targetRounds > 0 && roundNo >= targetRounds && roomRow.status === 'finished');
  const seriesChampions = seriesFinished ? computeSeriesChampions(seriesScores) : [];

  return {
    room: {
      id: roomRow.id,
      code: roomRow.code,
      gameId: roomRow.game_id,
      gameSlug: roomRow.game_slug,
      hostUserId: roomRow.host_user_id,
      hostSeat,
      minPlayers: Number(roomRow.min_players),
      maxPlayers: Number(roomRow.max_players),
      fixedPlayers: Number(roomRow.fixed_players) === 1,
      allowBotFill: Number(roomRow.allow_bot_fill) === 1,
      isPrivate: Number(roomRow.is_private) === 1,
      status: roomRow.status,
      roundNo,
      targetRounds,
      shuffleSeats: Number(roomRow.shuffle_seats) === 1,
      seriesFinished,
      seriesScores,
      seriesChampions,
      stateVersion: Number(roomRow.state_version || 0),
      lastEventSeq: Number(roomRow.last_event_seq || 0),
      mySeat,
      isHost,
      spectator: mySeat < 0,
      occupied: seats.length,
      onlineCount: getRoomOnlineHumanCount(roomRow.code, seatsRaw),
      seats,
      game: gameRow
        ? {
            id: gameRow.id,
            slug: gameRow.slug,
            title: gameRow.title,
            summary: gameRow.summary || '',
            genre: gameRow.genre,
            aspect: gameRow.aspect || '16:9',
            supports_touch: Number(gameRow.supports_touch) !== 0,
            cover_url: gameRow.cover_url || '',
            multiplayer_mode: gameRow.multiplayer_mode || 'solo',
            min_players: Number(gameRow.min_players || 1),
            max_players: Number(gameRow.max_players || 1),
            recommended_players: Number(gameRow.recommended_players || 2),
            fixed_players: Number(gameRow.fixed_players) === 1,
            allow_bot_fill: Number(gameRow.allow_bot_fill) === 1,
            status: gameRow.status,
            playUrl,
          }
        : null,
      createdAt: roomRow.created_at,
      updatedAt: roomRow.updated_at,
    },
    snapshot: {
      version: Number(roomRow.state_version || 0),
      roundNo: Number(roomRow.round_no || 0),
      publicState,
      privateState,
      hostState,
    },
  };
}

function syncUserSeatInStreams(roomCode, userId, nextSeatIndex) {
  if (!userId) return;
  const subs = roomStreams.get(roomCode);
  if (!subs) return;
  for (const sub of subs) {
    if (Number(sub.userId) === Number(userId)) {
      sub.seatIndex = nextSeatIndex;
    }
  }
}

function broadcastRoomState(db, roomCode, reason = 'state') {
  broadcastRoomEventPerViewer(db, roomCode, 'room_state', { reason });
}

function broadcastRoomEventPerViewer(db, roomCode, eventName, extra = {}) {
  const subs = roomStreams.get(roomCode);
  if (!subs || !subs.size) return;
  const roomRow = loadRoomRow(db, roomCode);
  if (!roomRow) return;

  for (const sub of subs) {
    const payload = buildRoomPayloadForViewer(db, roomRow, sub.userId, { isAdmin: sub.isAdmin });
    if (!payload) continue;
    sub.seatIndex = payload.room.mySeat;
    sendSse(sub.res, eventName, { ...extra, ...payload });
  }
}

function broadcastSimpleEvent(roomCode, eventName, data) {
  const subs = roomStreams.get(roomCode);
  if (!subs || !subs.size) return;
  for (const sub of subs) {
    sendSse(sub.res, eventName, data);
  }
}

function closeRoomStreams(roomCode, reason = 'closed') {
  const subs = roomStreams.get(roomCode);
  if (subs && subs.size) {
    for (const sub of subs) {
      sendSse(sub.res, 'room_closed', { code: roomCode, reason });
      try {
        sub.res.end();
      } catch {
        // ignore
      }
    }
  }
  roomStreams.delete(roomCode);
  clearAllRoomTimers(roomCode);
}

/**
 * 按座位严格过滤广播 game_event：
 * - targetSeat === null：公开事件，发给房间内全部连接（含旁观者）
 * - targetSeat !== null：私密事件，仅发给 sub.seatIndex === targetSeat 的连接；旁观者 (-1) 与其他座位绝不可见
 */
function broadcastGameEvent(roomCode, eventObj) {
  const subs = roomStreams.get(roomCode);
  if (!subs || !subs.size) return;
  const hasTarget = eventObj.targetSeat !== null && eventObj.targetSeat !== undefined;
  for (const sub of subs) {
    if (hasTarget) {
      if (sub.seatIndex < 0 || Number(sub.seatIndex) !== Number(eventObj.targetSeat)) {
        continue;
      }
    }
    sendSse(sub.res, 'game_event', eventObj, eventObj.seq);
  }
}

function scheduleHostTransferIfNeeded(roomCode) {
  if (hostTransferTimers.has(roomCode)) return;
  const timer = setTimeout(() => {
    hostTransferTimers.delete(roomCode);
    try {
      const db = getDb();
      const roomRow = loadRoomRow(db, roomCode);
      if (!roomRow || roomRow.status !== 'waiting') return;
      if (hasActiveSseConnection(roomCode, roomRow.host_user_id)) return;

      const seats = loadRoomSeats(db, roomRow.id);
      const nextHost = seats.find(
        (s) =>
          Number(s.is_bot) === 0 &&
          s.user_id !== null &&
          Number(s.user_id) !== Number(roomRow.host_user_id) &&
          hasActiveSseConnection(roomCode, s.user_id)
      );
      if (!nextHost) return;

      db.prepare(
        `UPDATE arcade_rooms SET host_user_id = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`
      ).run(nextHost.user_id, roomRow.id);
      db.prepare('UPDATE arcade_room_seats SET ready = 1 WHERE id = ?').run(nextHost.id);
      broadcastRoomState(db, roomCode, 'host_transferred');
    } catch (err) {
      console.error(`[arcade-rooms] host transfer error (${roomCode}):`, err?.message || err);
    }
  }, HOST_TRANSFER_MS);
  timer.unref?.();
  hostTransferTimers.set(roomCode, timer);
}

function checkSeatEventRateLimit(roomCode, seatIndex) {
  const key = `${roomCode}:${seatIndex}`;
  const now = Date.now();
  const cutoff = now - EVENT_RATE_WINDOW_MS;
  let stamps = seatEventTimestamps.get(key);
  if (!stamps) {
    stamps = [];
    seatEventTimestamps.set(key, stamps);
  }
  while (stamps.length && stamps[0] <= cutoff) {
    stamps.shift();
  }
  if (stamps.length >= EVENT_RATE_MAX_PER_SEC) {
    return false;
  }
  stamps.push(now);
  return true;
}

function formatEventRow(row) {
  return {
    seq: Number(row.seq),
    roundNo: Number(row.round_no || 1),
    fromSeat: Number(row.from_seat),
    targetSeat: row.target_seat === null || row.target_seat === undefined ? null : Number(row.target_seat),
    type: row.event_type,
    data: safeJsonParse(row.payload_json, null),
    createdAt: row.created_at,
  };
}

function requireRoomAndHost(req, res, db) {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    res.status(404).json({ error: '房间不存在' });
    return null;
  }
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    res.status(404).json({ error: '房间不存在或已关闭' });
    return null;
  }
  if (Number(roomRow.host_user_id) !== Number(req.user.id)) {
    res.status(403).json({ error: '仅房主可执行此操作' });
    return null;
  }
  return roomRow;
}

/* ==========================================================================
   1. 公开联机房间大厅列表：GET /api/arcade/rooms?slug=
   ========================================================================== */
router.get('/', (req, res) => {
  const db = getDb();
  const slug = String(req.query.slug || '').trim().toLowerCase();

  const where = ["r.status IN ('waiting', 'playing')", 'r.is_private = 0', 'g.deleted_at IS NULL'];
  const params = [];
  if (slug) {
    where.push('r.game_slug = ?');
    params.push(slug);
  }
  if (!req.admin) {
    where.push("g.status = 'published'");
  }

  const rows = db
    .prepare(
      `SELECT r.*, g.title AS game_title, g.genre AS game_genre, g.cover_url AS game_cover_url,
              g.aspect AS game_aspect, g.status AS game_status
       FROM arcade_rooms r
       JOIN games g ON g.id = r.game_id
       WHERE ${where.join(' AND ')}
       ORDER BY CASE WHEN r.status = 'waiting' THEN 0 ELSE 1 END, r.updated_at DESC, r.id DESC
       LIMIT 50`
    )
    .all(...params);

  const seatStmt = db.prepare('SELECT * FROM arcade_room_seats WHERE room_id = ? ORDER BY seat_index ASC');

  const rooms = [];
  for (const r of rows) {
    const seats = seatStmt.all(r.id);
    const onlineCount = getRoomOnlineHumanCount(r.code, seats);
    // 过滤已无人在线且超过建房初始宽限期的僵尸/空房间
    if (!isRoomPubliclyVisible(r, onlineCount)) continue;

    const hostSeat = seats.find((s) => Number(s.is_bot) === 0 && Number(s.user_id) === Number(r.host_user_id));
    const occupied = seats.length;
    const maxPlayers = Number(r.max_players);
    const mySeatObj = req.user
      ? seats.find((s) => Number(s.is_bot) === 0 && Number(s.user_id) === Number(req.user.id))
      : null;

    rooms.push({
      code: r.code,
      gameSlug: r.game_slug,
      gameTitle: r.game_title,
      gameGenre: r.game_genre,
      gameCoverUrl: r.game_cover_url || '',
      gameAspect: r.game_aspect || '16:9',
      status: r.status,
      roundNo: Number(r.round_no || 0),
      targetRounds: Math.max(0, Number(r.target_rounds || 0)),
      shuffleSeats: Number(r.shuffle_seats) === 1,
      occupied,
      minPlayers: Number(r.min_players),
      maxPlayers,
      fixedPlayers: Number(r.fixed_players) === 1,
      allowBotFill: Number(r.allow_bot_fill) === 1,
      onlineCount,
      hostNickname: hostSeat?.nickname || '房主',
      canJoin: r.status === 'waiting' && (occupied < maxPlayers || Boolean(mySeatObj)),
      isMember: Boolean(mySeatObj),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });
  }

  return res.json({ rooms });
});

/* ==========================================================================
   2. 创建联机房间：POST /api/arcade/rooms
   ========================================================================== */
router.post('/', requireUser, (req, res) => {
  const db = getDb();
  const slug = String(req.body?.slug || '').trim().toLowerCase();
  if (!slug) {
    return res.status(400).json({ error: '请指定要开房的游戏 slug' });
  }

  const game = db.prepare('SELECT * FROM games WHERE slug = ? AND deleted_at IS NULL').get(slug);
  if (!game) {
    return res.status(404).json({ error: '游戏不存在' });
  }
  if (game.status !== 'published' && !req.admin) {
    return res.status(404).json({ error: '游戏尚未发布，无法开房' });
  }
  if (game.multiplayer_mode !== 'online' && game.multiplayer_mode !== 'both') {
    return res.status(400).json({ error: '该游戏当前不支持在线联机模式' });
  }

  const fixedPlayers = Number(game.fixed_players) === 1 ? 1 : 0;
  const gameMin = Math.min(Math.max(Number(game.min_players || 2), 2), 6);
  const gameMax = Math.min(Math.max(Number(game.max_players || 2), gameMin), 6);

  let roomMin;
  let roomMax;
  if (fixedPlayers === 1) {
    roomMin = gameMax;
    roomMax = gameMax;
  } else {
    roomMin = gameMin;
    const rec = Math.min(Math.max(Number(game.recommended_players || gameMin), roomMin), gameMax);
    const reqMax = req.body?.maxPlayers !== undefined ? Number.parseInt(req.body.maxPlayers, 10) : rec;
    roomMax = Number.isFinite(reqMax) ? Math.min(Math.max(reqMax, roomMin), gameMax) : rec;
  }

  const isPrivate = req.body?.isPrivate ? 1 : 0;
  const allowBotFill =
    Number(game.allow_bot_fill) === 1 ? (req.body?.allowBotFill === false || Number(req.body?.allowBotFill) === 0 ? 0 : 1) : 0;
  const rawTargetRounds = Number.parseInt(req.body?.targetRounds, 10);
  const targetRounds =
    Number.isFinite(rawTargetRounds) && rawTargetRounds > 0
      ? Math.min(rawTargetRounds, MAX_TARGET_ROUNDS)
      : 0;
  const shuffleSeats = req.body?.shuffleSeats === true || Number(req.body?.shuffleSeats) === 1 ? 1 : 0;

  // 开新房前自动清理当前房主名下已无人在线的旧僵尸房，防止首页残留
  cleanupHostDeadRooms(db, req.user.id);

  let code;
  try {
    code = generateUniqueRoomCode(db);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  const hostNick = String(req.user.nickname || req.user.username || '房主').trim().slice(0, 24) || '房主';
  const hostColor = String(req.user.avatar_color || '#00F3FF').trim() || '#00F3FF';

  const info = db
    .prepare(
      `INSERT INTO arcade_rooms (
         code, game_id, game_slug, host_user_id,
         min_players, max_players, fixed_players, allow_bot_fill, is_private,
         target_rounds, shuffle_seats, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`
    )
    .run(
      code,
      game.id,
      game.slug,
      req.user.id,
      roomMin,
      roomMax,
      fixedPlayers,
      allowBotFill,
      isPrivate,
      targetRounds,
      shuffleSeats
    );

  const roomId = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO arcade_room_seats (room_id, seat_index, user_id, nickname, avatar_color, is_bot, ready)
     VALUES (?, 0, ?, ?, ?, 0, 1)`
  ).run(roomId, req.user.id, hostNick, hostColor);

  const roomRow = db.prepare('SELECT * FROM arcade_rooms WHERE id = ?').get(roomId);
  const payload = buildRoomPayloadForViewer(db, roomRow, req.user.id, { isAdmin: Boolean(req.admin) });

  return res.status(201).json({
    ...payload,
    inviteUrl: `/#arcade/room/${code}`,
  });
});

/* ==========================================================================
   3. SSE 按座位隔离推送流：GET /api/arcade/rooms/:code/stream
   ========================================================================== */
router.get('/:code/stream', (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }

  const userId = req.user?.id || null;
  const isAdmin = Boolean(req.admin);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // 有人连入即取消全员离线自动清理计时器，并清除其主动离席标记
  cancelEmptyRoomCleanup(code);
  everConnectedRooms.add(code);
  if (userId) {
    leftPlayingUsers.get(code)?.delete(Number(userId));
  }

  // 若用户在 4 秒掉线宽限期内重连，取消离线定时器，避免闪烁
  let reconnectedFromGrace = false;
  if (userId) {
    const graceKey = `${code}:${userId}`;
    const graceTimer = offlineGraceTimers.get(graceKey);
    if (graceTimer) {
      clearTimeout(graceTimer);
      offlineGraceTimers.delete(graceKey);
      reconnectedFromGrace = true;
    }
    if (Number(roomRow.host_user_id) === Number(userId)) {
      clearHostTransferTimer(code);
    }
  }

  const initialPayload = buildRoomPayloadForViewer(db, roomRow, userId, { isAdmin });
  const seatIndex = initialPayload.room.mySeat;

  const sub = { res, userId, seatIndex, isAdmin };
  if (!roomStreams.has(code)) roomStreams.set(code, new Set());
  roomStreams.get(code).add(sub);

  // 连接建立立即发送一次当前视角的 room_state（已包含在线态更新）
  const refreshedPayload = buildRoomPayloadForViewer(db, roomRow, userId, { isAdmin });
  sub.seatIndex = refreshedPayload.room.mySeat;
  sendSse(res, 'room_state', { reason: 'init', ...refreshedPayload });

  // 按 Last-Event-ID 或 ?afterSeq= 严格按座位隐私过滤补发遗漏 game_event
  const afterSeq = Number.parseInt(req.headers['last-event-id'] || req.query.afterSeq || '0', 10) || 0;
  if (afterSeq > 0) {
    const missed =
      sub.seatIndex >= 0
        ? db
            .prepare(
              `SELECT * FROM arcade_room_events
               WHERE room_id = ? AND round_no = ? AND seq > ?
                 AND (target_seat IS NULL OR target_seat = ?)
               ORDER BY seq ASC LIMIT 200`
            )
            .all(roomRow.id, roomRow.round_no, afterSeq, sub.seatIndex)
        : db
            .prepare(
              `SELECT * FROM arcade_room_events
               WHERE room_id = ? AND round_no = ? AND seq > ?
                 AND target_seat IS NULL
               ORDER BY seq ASC LIMIT 200`
            )
            .all(roomRow.id, roomRow.round_no, afterSeq);

    for (const evRow of missed) {
      const formatted = formatEventRow(evRow);
      sendSse(res, 'game_event', formatted, formatted.seq);
    }
  }

  // 若并非宽限期内无感重连且为真人玩家上线，向同房其他人广播在线态
  if (userId && !reconnectedFromGrace && sub.seatIndex >= 0) {
    for (const peer of roomStreams.get(code) || []) {
      if (peer === sub) continue;
      const peerPayload = buildRoomPayloadForViewer(db, roomRow, peer.userId, { isAdmin: peer.isAdmin });
      if (peerPayload) {
        peer.seatIndex = peerPayload.room.mySeat;
        sendSse(peer.res, 'room_state', { reason: 'presence', ...peerPayload });
      }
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
    const set = roomStreams.get(code);
    if (set) {
      set.delete(sub);
      if (set.size === 0) roomStreams.delete(code);
    }

    // 房间内已无任何活跃 SSE 连接时，启动短宽限自动关房计时器（防刷新误删，杜绝僵尸房）
    if (getRoomStreamCount(code) === 0) {
      scheduleEmptyRoomCleanupIfNeeded(code);
    }

    if (!userId) return;
    // 若该用户在同一房间还有其他活跃连接（例如双标签页），不判定掉线
    if (hasActiveSseConnection(code, userId)) return;

    const graceKey = `${code}:${userId}`;
    if (!offlineGraceTimers.has(graceKey)) {
      const timer = setTimeout(() => {
        offlineGraceTimers.delete(graceKey);
        try {
          const latestDb = getDb();
          if (hasActiveSseConnection(code, userId)) return;
          broadcastRoomState(latestDb, code, 'presence');
        } catch {
          // ignore
        }
      }, OFFLINE_GRACE_MS);
      timer.unref?.();
      offlineGraceTimers.set(graceKey, timer);
    }

    try {
      const latestDb = getDb();
      const latestRoom = loadRoomRow(latestDb, code);
      if (latestRoom && latestRoom.status === 'waiting' && Number(latestRoom.host_user_id) === Number(userId)) {
        scheduleHostTransferIfNeeded(code);
      }
    } catch {
      // ignore
    }
  });
});

/* ==========================================================================
   4. 获取房间详情与隔离快照：GET /api/arcade/rooms/:code
   ========================================================================== */
router.get('/:code', (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }

  const payload = buildRoomPayloadForViewer(db, roomRow, req.user?.id || null, {
    isAdmin: Boolean(req.admin),
  });
  return res.json(payload);
});

/* ==========================================================================
   5. 幂等入座：POST /api/arcade/rooms/:code/join
   ========================================================================== */
router.post('/:code/join', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }

  const seats = loadRoomSeats(db, roomRow.id);
  const existingSeat = seats.find((s) => Number(s.is_bot) === 0 && Number(s.user_id) === Number(req.user.id));
  if (existingSeat) {
    syncUserSeatInStreams(code, req.user.id, Number(existingSeat.seat_index));
    const payload = buildRoomPayloadForViewer(db, roomRow, req.user.id, { isAdmin: Boolean(req.admin) });
    return res.json({ ...payload, alreadySeated: true });
  }

  // 进行中/已结束房间不允许新玩家抢座，返回旁观者视角
  if (roomRow.status !== 'waiting') {
    const payload = buildRoomPayloadForViewer(db, roomRow, req.user.id, { isAdmin: Boolean(req.admin) });
    return res.json({ ...payload, spectator: true });
  }

  const maxPlayers = Number(roomRow.max_players);
  const occupiedIndices = new Set(seats.map((s) => Number(s.seat_index)));

  let targetSeat = -1;
  if (req.body?.seatIndex !== undefined && req.body?.seatIndex !== null && req.body?.seatIndex !== '') {
    const requested = Number.parseInt(req.body.seatIndex, 10);
    if (Number.isInteger(requested) && requested >= 0 && requested < maxPlayers && !occupiedIndices.has(requested)) {
      targetSeat = requested;
    }
  }
  if (targetSeat < 0) {
    for (let i = 0; i < maxPlayers; i += 1) {
      if (!occupiedIndices.has(i)) {
        targetSeat = i;
        break;
      }
    }
  }
  if (targetSeat < 0) {
    return res.status(409).json({ error: '房间座位已满' });
  }

  const nick = String(req.user.nickname || req.user.username || '玩家').trim().slice(0, 24) || '玩家';
  const color = String(req.user.avatar_color || '#00F3FF').trim() || '#00F3FF';

  try {
    db.prepare(
      `INSERT INTO arcade_room_seats (room_id, seat_index, user_id, nickname, avatar_color, is_bot, ready)
       VALUES (?, ?, ?, ?, ?, 0, 0)`
    ).run(roomRow.id, targetSeat, req.user.id, nick, color);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      return res.status(409).json({ error: '该座位刚被其他玩家占用，请重试' });
    }
    throw err;
  }

  db.prepare("UPDATE arcade_rooms SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(roomRow.id);
  syncUserSeatInStreams(code, req.user.id, targetSeat);

  const updatedRoom = loadRoomRow(db, code);
  broadcastRoomState(db, code, 'join');
  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json(payload);
});

/* ==========================================================================
   6. 离座：POST /api/arcade/rooms/:code/leave
   ========================================================================== */
router.post('/:code/leave', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }

  const seats = loadRoomSeats(db, roomRow.id);
  const mySeatRow = seats.find((s) => Number(s.is_bot) === 0 && Number(s.user_id) === Number(req.user.id));
  if (!mySeatRow) {
    return res.json({ ok: true, left: false, roomClosed: false });
  }

  // 进行中：记录主动离席；若房间内已无其他在线真人（或全部真人均已主动离开），直接关闭空房避免僵尸残留
  if (roomRow.status === 'playing') {
    if (!leftPlayingUsers.has(code)) leftPlayingUsers.set(code, new Set());
    leftPlayingUsers.get(code).add(Number(req.user.id));

    const leftSet = leftPlayingUsers.get(code);
    const otherHumans = seats.filter(
      (s) => Number(s.is_bot) === 0 && s.user_id !== null && Number(s.user_id) !== Number(req.user.id)
    );
    const anyOtherOnline = otherHumans.some((s) => hasActiveSseConnection(code, s.user_id));
    const allHumansLeft = otherHumans.every((s) => leftSet.has(Number(s.user_id)));

    if (otherHumans.length === 0 || allHumansLeft || !anyOtherOnline) {
      db.prepare('DELETE FROM arcade_rooms WHERE id = ?').run(roomRow.id);
      closeRoomStreams(code, 'empty');
      return res.json({ ok: true, left: true, keptSeat: false, roomClosed: true });
    }

    db.prepare("UPDATE arcade_rooms SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(roomRow.id);
    broadcastSimpleEvent(code, 'player_left', {
      code,
      seatIndex: Number(mySeatRow.seat_index),
      nickname: mySeatRow.nickname,
      keptSeat: true,
    });
    broadcastRoomState(db, code, 'leave_playing');
    return res.json({ ok: true, left: true, keptSeat: true, roomClosed: false });
  }

  // waiting / finished 状态直接删座
  db.prepare('DELETE FROM arcade_room_seats WHERE id = ?').run(mySeatRow.id);
  syncUserSeatInStreams(code, req.user.id, -1);

  const remainingHumans = db
    .prepare('SELECT * FROM arcade_room_seats WHERE room_id = ? AND is_bot = 0 ORDER BY seat_index ASC')
    .all(roomRow.id);

  if (remainingHumans.length === 0) {
    db.prepare('DELETE FROM arcade_rooms WHERE id = ?').run(roomRow.id);
    closeRoomStreams(code, 'empty');
    return res.json({ ok: true, left: true, roomClosed: true });
  }

  // 若离座者为房主，自动顺延给座位号最小的真人玩家
  if (Number(roomRow.host_user_id) === Number(req.user.id)) {
    const nextHost = remainingHumans[0];
    clearHostTransferTimer(code);
    db.prepare(
      `UPDATE arcade_rooms SET host_user_id = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`
    ).run(nextHost.user_id, roomRow.id);
    db.prepare('UPDATE arcade_room_seats SET ready = 1 WHERE id = ?').run(nextHost.id);
  } else {
    db.prepare("UPDATE arcade_rooms SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(roomRow.id);
  }

  broadcastRoomState(db, code, 'leave');
  const updatedRoom = loadRoomRow(db, code);
  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, left: true, roomClosed: false, ...payload });
});

/* ==========================================================================
   7. 切换准备状态：POST /api/arcade/rooms/:code/ready
   ========================================================================== */
router.post('/:code/ready', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }
  if (roomRow.status !== 'waiting') {
    return res.status(400).json({ error: '仅等待开局阶段可切换准备状态' });
  }

  const seatRow = db
    .prepare('SELECT * FROM arcade_room_seats WHERE room_id = ? AND user_id = ? AND is_bot = 0')
    .get(roomRow.id, req.user.id);
  if (!seatRow) {
    return res.status(403).json({ error: '请先入座后再切换准备状态' });
  }

  const isHost = Number(roomRow.host_user_id) === Number(req.user.id);
  let nextReady = 1;
  if (!isHost) {
    if (req.body?.ready !== undefined) {
      nextReady = req.body.ready ? 1 : 0;
    } else {
      nextReady = Number(seatRow.ready) === 1 ? 0 : 1;
    }
  }

  db.prepare('UPDATE arcade_room_seats SET ready = ? WHERE id = ?').run(nextReady, seatRow.id);
  db.prepare("UPDATE arcade_rooms SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(roomRow.id);

  broadcastRoomState(db, code, 'ready');
  const updatedRoom = loadRoomRow(db, code);
  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, ready: nextReady === 1, ...payload });
});

/* ==========================================================================
   8. 增删 AI Bot 托管座位（仅房主）：POST /api/arcade/rooms/:code/bots
   ========================================================================== */
router.post('/:code/bots', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  if (roomRow.status !== 'waiting') {
    return res.status(400).json({ error: '仅等待开局阶段可增删 AI Bot' });
  }
  if (Number(roomRow.allow_bot_fill) !== 1) {
    return res.status(400).json({ error: '当前房间不支持 AI Bot 补位' });
  }

  const action = String(req.body?.action || '').trim().toLowerCase();
  const seats = loadRoomSeats(db, roomRow.id);
  const maxPlayers = Number(roomRow.max_players);

  if (action === 'add') {
    const occupied = new Set(seats.map((s) => Number(s.seat_index)));
    let targetSeat = -1;
    if (req.body?.seatIndex !== undefined && req.body?.seatIndex !== null && req.body?.seatIndex !== '') {
      const requested = Number.parseInt(req.body.seatIndex, 10);
      if (Number.isInteger(requested) && requested >= 0 && requested < maxPlayers && !occupied.has(requested)) {
        targetSeat = requested;
      }
    }
    if (targetSeat < 0) {
      for (let i = 0; i < maxPlayers; i += 1) {
        if (!occupied.has(i)) {
          targetSeat = i;
          break;
        }
      }
    }
    if (targetSeat < 0) {
      return res.status(409).json({ error: '房间座位已满，无法再添加 AI Bot' });
    }

    const botName = `NEON-BOT #${targetSeat + 1}`;
    const botColor = BOT_COLORS[targetSeat % BOT_COLORS.length];
    db.prepare(
      `INSERT INTO arcade_room_seats (room_id, seat_index, user_id, nickname, avatar_color, is_bot, ready)
       VALUES (?, ?, NULL, ?, ?, 1, 1)`
    ).run(roomRow.id, targetSeat, botName, botColor);
  } else if (action === 'remove') {
    const bots = seats.filter((s) => Number(s.is_bot) === 1);
    if (!bots.length) {
      return res.status(400).json({ error: '房间内当前没有 AI Bot 座位' });
    }
    let targetBot = null;
    if (req.body?.seatIndex !== undefined && req.body?.seatIndex !== null && req.body?.seatIndex !== '') {
      const requested = Number.parseInt(req.body.seatIndex, 10);
      targetBot = bots.find((b) => Number(b.seat_index) === requested) || null;
      if (!targetBot) {
        return res.status(404).json({ error: '指定座位不是 AI Bot' });
      }
    } else {
      targetBot = bots[bots.length - 1];
    }
    db.prepare('DELETE FROM arcade_room_seats WHERE id = ?').run(targetBot.id);
  } else {
    return res.status(400).json({ error: 'action 必须为 add 或 remove' });
  }

  db.prepare("UPDATE arcade_rooms SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(roomRow.id);
  broadcastRoomState(db, roomRow.code, 'bots');
  const updatedRoom = loadRoomRow(db, roomRow.code);
  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, ...payload });
});

/* ==========================================================================
   9. 开始游戏（仅房主）：POST /api/arcade/rooms/:code/start
   ========================================================================== */
router.post('/:code/start', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  if (roomRow.status !== 'waiting') {
    return res.status(400).json({ error: '房间当前不是等待开局状态' });
  }

  const seats = loadRoomSeats(db, roomRow.id);
  const totalSeats = seats.length;
  const humans = seats.filter((s) => Number(s.is_bot) === 0);
  if (humans.length < 1) {
    return res.status(400).json({ error: '至少需要 1 名真人玩家才能开局' });
  }

  const fixedPlayers = Number(roomRow.fixed_players) === 1;
  const minPlayers = Number(roomRow.min_players);
  const maxPlayers = Number(roomRow.max_players);
  if (fixedPlayers) {
    if (totalSeats !== maxPlayers) {
      return res.status(400).json({ error: `本游戏为固定 ${maxPlayers} 人局，当前已入座 ${totalSeats} 人` });
    }
  } else if (totalSeats < minPlayers) {
    return res.status(400).json({ error: `人数不足，至少需要 ${minPlayers} 人才能开局（当前 ${totalSeats} 人）` });
  }

  const unreadyHuman = humans.find(
    (s) => Number(s.user_id) !== Number(roomRow.host_user_id) && Number(s.ready) !== 1
  );
  if (unreadyHuman) {
    return res.status(400).json({ error: `还有玩家未准备（${unreadyHuman.nickname}）` });
  }

  const nextRound = Number(roomRow.round_no || 0) + 1;
  clearHostTransferTimer(roomRow.code);
  leftPlayingUsers.delete(roomRow.code);

  // 开启随机座位时，开局即加密随机打乱全体座位（打破房主永远 0 号位/先手/首当庄/首发言）
  shuffleRoomSeats(db, roomRow, false);

  db.prepare(
    `UPDATE arcade_rooms
     SET status = 'playing',
         round_no = ?,
         series_scores_json = '{}',
         public_state_json = '',
         private_states_json = '{}',
         state_version = 0,
         last_event_seq = 0,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(nextRound, roomRow.id);
  db.prepare("DELETE FROM arcade_room_events WHERE room_id = ? AND event_type != 'match_finished'").run(roomRow.id);

  const updatedRoom = loadRoomRow(db, roomRow.code);
  // 单帧按查看者视角推送完整隔离后的 game_start（含 room 与 snapshot），避免再发 room_state 引发双发牌与清屏竞态
  broadcastRoomEventPerViewer(db, roomRow.code, 'game_start', {
    reason: 'start',
    code: roomRow.code,
    roundNo: nextRound,
    startedAt: updatedRoom.updated_at,
  });

  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, ...payload });
});

/* ==========================================================================
   10. 再来一局（仅房主）：POST /api/arcade/rooms/:code/rematch
   ========================================================================== */
router.post('/:code/rematch', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  if (roomRow.status !== 'playing' && roomRow.status !== 'finished') {
    return res.status(400).json({ error: '仅进行中或已结束的房间可发起再来一局' });
  }

  const targetRounds = Math.max(0, Number(roomRow.target_rounds || 0));
  const curRound = Number(roomRow.round_no || 0);
  const seriesReset =
    Boolean(req.body?.resetSeries) || (targetRounds > 0 && curRound >= targetRounds && roomRow.status === 'finished');
  const nextRound = seriesReset ? 1 : curRound + 1;
  leftPlayingUsers.delete(roomRow.code);

  // 开启随机座位时，每局随机重排座位并避免同一人连续两局占 0 号位
  shuffleRoomSeats(db, roomRow, true);

  if (seriesReset) {
    db.prepare(
      `UPDATE arcade_rooms
       SET status = 'playing',
           round_no = ?,
           series_scores_json = '{}',
           public_state_json = '',
           private_states_json = '{}',
           state_version = 0,
           last_event_seq = 0,
           updated_at = datetime('now', '+8 hours')
       WHERE id = ?`
    ).run(nextRound, roomRow.id);
    db.prepare('DELETE FROM arcade_room_events WHERE room_id = ?').run(roomRow.id);
  } else {
    db.prepare(
      `UPDATE arcade_rooms
       SET status = 'playing',
           round_no = ?,
           public_state_json = '',
           private_states_json = '{}',
           state_version = 0,
           last_event_seq = 0,
           updated_at = datetime('now', '+8 hours')
       WHERE id = ?`
    ).run(nextRound, roomRow.id);
    db.prepare("DELETE FROM arcade_room_events WHERE room_id = ? AND event_type != 'match_finished'").run(roomRow.id);
  }

  const updatedRoom = loadRoomRow(db, roomRow.code);
  // 单帧按查看者视角推送完整隔离后的 game_rematch，彻底消除异步竞态
  broadcastRoomEventPerViewer(db, roomRow.code, 'game_rematch', {
    reason: 'rematch',
    code: roomRow.code,
    roundNo: nextRound,
    seriesReset,
    startedAt: updatedRoom.updated_at,
  });

  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, seriesReset, ...payload });
});

/* ==========================================================================
   11. 结算本局（仅房主）：POST /api/arcade/rooms/:code/finish
   ========================================================================== */
router.post('/:code/finish', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  if (roomRow.status !== 'playing' && roomRow.status !== 'finished') {
    return res.status(400).json({ error: '房间尚未开局，无法结算' });
  }

  const maxPlayers = Number(roomRow.max_players);
  const rawWinners = Array.isArray(req.body?.winnerSeats) ? req.body.winnerSeats : [];
  const winnerSeats = Array.from(
    new Set(
      rawWinners
        .map((n) => Number.parseInt(n, 10))
        .filter((n) => Number.isInteger(n) && n >= 0 && n < maxPlayers)
    )
  );
  const summary = String(req.body?.summary || '').trim().slice(0, 300);
  const scores = req.body?.scores !== undefined ? req.body.scores : null;

  let serializedCheck = '';
  try {
    serializedCheck = JSON.stringify({ winnerSeats, scores, summary });
  } catch {
    return res.status(400).json({ error: '结算数据无法序列化为 JSON' });
  }
  if (Buffer.byteLength(serializedCheck, 'utf8') > MAX_FINISH_PAYLOAD_BYTES) {
    return res.status(413).json({ error: '结算数据超出 16 KB 限制' });
  }

  const seats = loadRoomSeats(db, roomRow.id);
  const participantUserIds = seats
    .filter((s) => Number(s.is_bot) === 0 && s.user_id !== null)
    .map((s) => Number(s.user_id));
  const winnerUserIds = seats
    .filter((s) => Number(s.is_bot) === 0 && s.user_id !== null && winnerSeats.includes(Number(s.seat_index)))
    .map((s) => Number(s.user_id));

  // 记录联机结算事件供玩家档案统计，并按稳定玩家键累加跨局系列赛胜场与总分（洗牌换座不丢分）
  const roundNo = Number(roomRow.round_no || 0);
  const targetRounds = Math.max(0, Number(roomRow.target_rounds || 0));
  const alreadyRecorded = db
    .prepare("SELECT 1 FROM arcade_room_events WHERE room_id = ? AND round_no = ? AND event_type = 'match_finished' LIMIT 1")
    .get(roomRow.id, roundNo);

  let nextSeriesJson = roomRow.series_scores_json || '{}';
  if (!alreadyRecorded) {
    const rawSeries = safeJsonParse(nextSeriesJson, {});
    const seriesMap = rawSeries && typeof rawSeries === 'object' && !Array.isArray(rawSeries) ? { ...rawSeries } : {};
    const scoreObj = scores && typeof scores === 'object' && !Array.isArray(scores) ? scores : {};

    for (const s of seats) {
      const pKey = getSeriesPlayerKey(s);
      const prev = seriesMap[pKey] && typeof seriesMap[pKey] === 'object' ? seriesMap[pKey] : {};
      const seatIdx = Number(s.seat_index);
      const rawRoundScore = Number(scoreObj[String(seatIdx)]);
      const addScore = Number.isFinite(rawRoundScore) ? rawRoundScore : 0;
      const won = winnerSeats.includes(seatIdx) ? 1 : 0;
      seriesMap[pKey] = {
        key: pKey,
        isBot: Number(s.is_bot) === 1,
        nickname: s.nickname,
        avatarColor: s.avatar_color || '#00F3FF',
        wins: Number(prev.wins || 0) + won,
        score: Number(prev.score || 0) + addScore,
        rounds: Number(prev.rounds || 0) + 1,
      };
    }
    nextSeriesJson = JSON.stringify(seriesMap);

    db.prepare(
      `INSERT INTO arcade_room_events (room_id, seq, round_no, from_seat, target_seat, event_type, payload_json)
       VALUES (?, 0, ?, -1, NULL, 'match_finished', ?)`
    ).run(
      roomRow.id,
      roundNo,
      JSON.stringify({ winnerSeats, winnerUserIds, participantUserIds, scores, summary })
    );
  }

  db.prepare(
    `UPDATE arcade_rooms
     SET status = 'finished',
         series_scores_json = ?,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(nextSeriesJson, roomRow.id);

  const updatedRoom = loadRoomRow(db, roomRow.code);
  const seriesScores = buildSeriesScoresList(updatedRoom, seats);
  const seriesFinished = Boolean(targetRounds > 0 && roundNo >= targetRounds);
  const seriesChampions = seriesFinished ? computeSeriesChampions(seriesScores) : [];

  const result = {
    code: roomRow.code,
    roundNo,
    targetRounds,
    seriesFinished,
    seriesScores,
    seriesChampions,
    winnerSeats,
    scores,
    summary,
  };
  broadcastSimpleEvent(roomRow.code, 'match_finished', result);
  broadcastRoomState(db, roomRow.code, 'finish');

  const payload = buildRoomPayloadForViewer(db, updatedRoom, req.user.id, { isAdmin: Boolean(req.admin) });
  return res.json({ ok: true, result, ...payload });
});

/* ==========================================================================
   11.5 房主定向邀请站内玩家：POST /api/arcade/rooms/:code/invite
   ========================================================================== */
router.post('/:code/invite', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  const targetUsername = String(req.body?.username || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,32}$/.test(targetUsername)) {
    return res.status(400).json({ error: '请输入有效的目标用户名' });
  }
  const targetUser = db
    .prepare('SELECT id, username, nickname, is_guest FROM users WHERE lower(username) = ?')
    .get(targetUsername);
  if (!targetUser || Number(targetUser.is_guest || 0) === 1) {
    return res.status(404).json({ error: '未找到该正式玩家' });
  }
  if (Number(targetUser.id) === Number(req.user.id)) {
    return res.status(400).json({ error: '不能邀请自己' });
  }

  const gameRow = db.prepare('SELECT title FROM games WHERE id = ?').get(roomRow.game_id);
  const gameTitle = gameRow?.title || roomRow.game_slug;

  notifyUser(db, {
    userId: targetUser.id,
    kind: 'room_invite',
    title: '🌐 收到联机房间邀请',
    body: `${req.user.nickname} 邀请你加入《${gameTitle}》房间 ${roomRow.code}`,
    link: `#arcade/room/${roomRow.code}`,
    payload: { roomCode: roomRow.code, gameSlug: roomRow.game_slug },
  });

  return res.json({
    ok: true,
    invited: { username: targetUser.username, nickname: targetUser.nickname },
  });
});

/* ==========================================================================
   12. 发送联机事件（公开广播 / 私密定向单播）：POST /api/arcade/rooms/:code/event
   ========================================================================== */
router.post('/:code/event', requireUser, (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  if (!code) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const db = getDb();
  const roomRow = loadRoomRow(db, code);
  if (!roomRow) {
    return res.status(404).json({ error: '房间不存在或已关闭' });
  }

  const mySeatRow = db
    .prepare('SELECT seat_index FROM arcade_room_seats WHERE room_id = ? AND user_id = ? AND is_bot = 0')
    .get(roomRow.id, req.user.id);
  if (!mySeatRow) {
    return res.status(403).json({ error: '仅本房已入座玩家可发送联机事件' });
  }
  const fromSeat = Number(mySeatRow.seat_index);

  const eventType = String(req.body?.type || '').trim();
  if (!EVENT_TYPE_REGEX.test(eventType)) {
    return res.status(400).json({ error: '无效的事件类型（需匹配 ^[a-zA-Z0-9_.:-]{1,40}$）' });
  }

  let targetSeat = null;
  if (req.body?.targetSeat !== undefined && req.body?.targetSeat !== null && req.body?.targetSeat !== '') {
    const parsedTarget = Number(req.body.targetSeat);
    if (!Number.isInteger(parsedTarget) || parsedTarget < 0 || parsedTarget >= Number(roomRow.max_players)) {
      return res.status(400).json({ error: `targetSeat 必须为 null 或 0..${Number(roomRow.max_players) - 1} 的整数` });
    }
    targetSeat = parsedTarget;
  }

  if (!checkSeatEventRateLimit(code, fromSeat)) {
    return res.status(429).json({ error: '联机事件发送过于频繁（单座位上限 15 条/秒）' });
  }

  const rawData = req.body?.data !== undefined ? req.body.data : null;
  let payloadJson;
  try {
    payloadJson = JSON.stringify(rawData);
  } catch {
    return res.status(400).json({ error: '事件数据无法序列化为 JSON' });
  }
  if (payloadJson === undefined) payloadJson = 'null';

  if (Buffer.byteLength(payloadJson, 'utf8') > MAX_EVENT_BYTES) {
    return res.status(413).json({ error: '联机事件载荷超出 32 KB 限制' });
  }

  const nextSeq = Number(roomRow.last_event_seq || 0) + 1;
  const roundNo = Number(roomRow.round_no || 0);

  db.prepare(
    `UPDATE arcade_rooms
     SET last_event_seq = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(nextSeq, roomRow.id);

  const info = db
    .prepare(
      `INSERT INTO arcade_room_events (room_id, seq, round_no, from_seat, target_seat, event_type, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(roomRow.id, nextSeq, roundNo, fromSeat, targetSeat, eventType, payloadJson);

  // 每房间仅保留最近 200 条事件，自动裁剪最旧记录
  if (nextSeq > MAX_EVENTS_PER_ROOM) {
    db.prepare("DELETE FROM arcade_room_events WHERE room_id = ? AND seq <= ? AND event_type != 'match_finished'").run(
      roomRow.id,
      nextSeq - MAX_EVENTS_PER_ROOM
    );
  }

  const savedRow = db.prepare('SELECT * FROM arcade_room_events WHERE id = ?').get(info.lastInsertRowid);
  const eventObj = formatEventRow(savedRow);

  broadcastGameEvent(code, eventObj);
  return res.status(201).json({ ok: true, event: eventObj });
});

/* ==========================================================================
   13. 保存公共/按座位隔离的私密状态快照（仅房主）：PUT /api/arcade/rooms/:code/snapshot
   ========================================================================== */
router.put('/:code/snapshot', requireUser, (req, res) => {
  const db = getDb();
  const roomRow = requireRoomAndHost(req, res, db);
  if (!roomRow) return;

  let publicStateJson = roomRow.public_state_json || '';
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'publicState')) {
    const pub = req.body.publicState;
    if (pub === null || pub === undefined) {
      publicStateJson = '';
    } else {
      try {
        publicStateJson = JSON.stringify(pub);
      } catch {
        return res.status(400).json({ error: 'publicState 无法序列化为 JSON' });
      }
      if (Buffer.byteLength(publicStateJson, 'utf8') > MAX_PUBLIC_STATE_BYTES) {
        return res.status(413).json({ error: 'publicState 超出 64 KB 限制' });
      }
    }
  }

  let privateStatesJson = roomRow.private_states_json || '{}';
  const hasPrivProp = Object.prototype.hasOwnProperty.call(req.body || {}, 'privateStates');
  const hasHostProp = Object.prototype.hasOwnProperty.call(req.body || {}, 'hostState');

  if (hasPrivProp || hasHostProp) {
    const existingAll = safeJsonParse(roomRow.private_states_json, {});
    const cleaned =
      !hasPrivProp && existingAll && typeof existingAll === 'object' && !Array.isArray(existingAll)
        ? { ...existingAll }
        : {};

    if (hasPrivProp) {
      const priv = req.body.privateStates;
      if (priv !== null && priv !== undefined) {
        if (typeof priv !== 'object' || Array.isArray(priv)) {
          return res.status(400).json({ error: 'privateStates 必须是按座位索引映射的 JSON 对象（如 { "0": ..., "1": ... }）' });
        }
        const maxPlayers = Number(roomRow.max_players);
        for (const [k, v] of Object.entries(priv)) {
          const seatNum = Number.parseInt(k, 10);
          if (String(seatNum) === k && seatNum >= 0 && seatNum < maxPlayers) {
            cleaned[k] = v;
          }
        }
      }
    }

    if (hasHostProp) {
      const hostSt = req.body.hostState;
      if (hostSt === null || hostSt === undefined) {
        delete cleaned.__host__;
      } else {
        cleaned.__host__ = hostSt;
      }
    } else if (existingAll && Object.prototype.hasOwnProperty.call(existingAll, '__host__') && !hasPrivProp) {
      cleaned.__host__ = existingAll.__host__;
    }

    try {
      privateStatesJson = JSON.stringify(cleaned);
    } catch {
      return res.status(400).json({ error: 'privateStates 无法序列化为 JSON' });
    }
    if (Buffer.byteLength(privateStatesJson, 'utf8') > MAX_PRIVATE_STATES_BYTES) {
      return res.status(413).json({ error: 'privateStates 超出 128 KB 限制' });
    }
  }

  const nextVersion = Number(roomRow.state_version || 0) + 1;
  db.prepare(
    `UPDATE arcade_rooms
     SET public_state_json = ?,
         private_states_json = ?,
         state_version = ?,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(publicStateJson, privateStatesJson, nextVersion, roomRow.id);

  return res.json({
    ok: true,
    version: nextVersion,
    roundNo: Number(roomRow.round_no || 0),
  });
});

/* ==========================================================================
   14. 空房 / 死房自动巡检清理（超 3 分钟无更新且无人在线）
   ========================================================================== */
export function cleanupStaleArcadeRooms() {
  try {
    const db = getDb();
    const staleRows = db
      .prepare(
        `SELECT id, code FROM arcade_rooms
         WHERE updated_at < datetime('now', '+8 hours', '-${STALE_EMPTY_MINUTES} minutes')`
      )
      .all();

    let removed = 0;
    for (const row of staleRows) {
      if (getRoomStreamCount(row.code) > 0) continue;
      const seats = loadRoomSeats(db, row.id);
      if (getRoomOnlineHumanCount(row.code, seats) > 0) continue;
      db.prepare('DELETE FROM arcade_rooms WHERE id = ?').run(row.id);
      clearAllRoomTimers(row.code);
      removed += 1;
    }
    if (removed > 0) {
      console.log(`[arcade-rooms] cleaned up ${removed} stale empty room(s)`);
    }
    return removed;
  } catch (err) {
    console.error('[arcade-rooms] stale cleanup error:', err?.message || err);
    return 0;
  }
}

export function scheduleArcadeRoomCleanup() {
  if (cleanupTimer) return cleanupTimer;
  cleanupTimer = setInterval(() => {
    cleanupStaleArcadeRooms();
  }, STALE_ROOM_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();
  return cleanupTimer;
}

export default router;
