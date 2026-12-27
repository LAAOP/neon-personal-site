import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin, requireRegisteredUser } from '../middleware/auth.js';
import { notifyUser } from '../utils/notifications.js';
import {
  DEFAULT_BLOCKED_WORDS,
  LOUNGE_CHANNELS,
  LOUNGE_CHANNEL_SET,
  checkSensitiveWords,
  invalidateBlockedWordsCache,
  loungeRateGuard,
  parseCustomBlockedWords,
  sanitizeAndValidateMessage,
} from '../utils/loungeGuard.js';

const router = Router();
const RECALL_WINDOW_MS = 2 * 60 * 1000; // 本人 2 分钟内可撤回

// 所有聊天室接口均强制要求已注册正式用户（彻底阻断未登录与 is_guest=1 游客）
router.use(requireRegisteredUser);

// SSE 实时在线连接池（同一用户多标签页自动按 userId 去重统计在线成员）
const loungeStreams = new Set();

function sendSse(res, event, data, id = null) {
  if (res.writableEnded) return;
  if (id !== null && id !== undefined) {
    res.write(`id: ${id}\n`);
  }
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function getOnlineUsersList() {
  const byUser = new Map();
  for (const sub of loungeStreams) {
    if (!byUser.has(sub.user.id)) {
      byUser.set(sub.user.id, {
        id: sub.user.id,
        username: sub.user.username,
        nickname: sub.user.nickname,
        avatar_color: sub.user.avatar_color || '#00F3FF',
        role: sub.user.role || 'user',
      });
    }
  }
  return Array.from(byUser.values()).sort((a, b) => {
    if (a.role === 'admin' && b.role !== 'admin') return -1;
    if (b.role === 'admin' && a.role !== 'admin') return 1;
    return a.id - b.id;
  });
}

function broadcastEvent(event, payload, eventId = null) {
  for (const sub of loungeStreams) {
    try {
      sendSse(sub.res, event, payload, eventId);
    } catch {
      // ignore broken pipe; close handler cleans up
    }
  }
}

function broadcastPresence() {
  const onlineUsers = getOnlineUsersList();
  broadcastEvent('presence', {
    onlineCount: onlineUsers.length,
    onlineUsers,
  });
}

function safeParseLinks(raw) {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function formatMessage(row) {
  return {
    id: row.id,
    channel: row.channel,
    user_id: row.user_id,
    username: row.username,
    nickname: row.nickname,
    avatar_color: row.avatar_color || '#00F3FF',
    user_role: row.user_role || 'user',
    content: row.content,
    links: safeParseLinks(row.links_json),
    created_at: row.created_at,
  };
}

function parseSqliteShTimestampMs(str) {
  const s = String(str || '').trim();
  if (!s) return 0;
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}+08:00`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function getCustomBlockedWordsRaw(db) {
  const row = db
    .prepare("SELECT value FROM site_settings WHERE key = 'lounge_blocked_words'")
    .get();
  return row?.value || '';
}

function writeAuditLog(db, user, action, detail, snippet = '') {
  const cleanSnippet = Array.from(String(snippet || '').replace(/\s+/g, ' ').trim())
    .slice(0, 120)
    .join('');
  db.prepare(
    `INSERT INTO lounge_audit_logs (user_id, username, nickname, action, detail, snippet)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    user?.id || null,
    String(user?.username || '').slice(0, 40),
    String(user?.nickname || '').slice(0, 40),
    action,
    String(detail || '').slice(0, 200),
    cleanSnippet
  );
}

function getActiveMuteForUser(db, userId) {
  const mute = db.prepare('SELECT * FROM lounge_mutes WHERE user_id = ?').get(userId);
  if (!mute) return null;
  const until = Number(mute.muted_until || 0);
  if (until > 0 && until <= Date.now()) {
    db.prepare('DELETE FROM lounge_mutes WHERE user_id = ?').run(userId);
    return null;
  }
  return {
    user_id: mute.user_id,
    muted_until: until,
    reason: mute.reason || '',
    created_at: mute.created_at,
  };
}

/* ==================== 1. 原生 SSE 实时事件流 GET /api/lounge/stream ==================== */
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sub = {
    res,
    user: {
      id: req.user.id,
      username: req.user.username,
      nickname: req.user.nickname,
      avatar_color: req.user.avatar_color || '#00F3FF',
      role: req.user.role || 'user',
    },
  };
  loungeStreams.add(sub);

  // 支持 Last-Event-ID / ?after= 断线补发
  const afterId = Number.parseInt(req.headers['last-event-id'] || req.query.after || '0', 10) || 0;
  if (afterId > 0) {
    const db = getDb();
    const missed = db
      .prepare('SELECT * FROM lounge_messages WHERE deleted_at IS NULL AND id > ? ORDER BY id ASC LIMIT 100')
      .all(afterId);
    for (const row of missed) {
      sendSse(res, 'message', { message: formatMessage(row) }, row.id);
    }
  }

  broadcastPresence();

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 20000);
  heartbeat.unref?.();

  res.on('close', () => {
    clearInterval(heartbeat);
    loungeStreams.delete(sub);
    broadcastPresence();
  });
});

/* ==================== 2. 历史消息与频道状态 GET /api/lounge/messages ==================== */
router.get('/messages', (req, res) => {
  const channel = String(req.query.channel || 'general').trim();
  if (!LOUNGE_CHANNEL_SET.has(channel)) {
    return res.status(400).json({ error: '无效的聊天室频道' });
  }
  const before = Number.parseInt(req.query.before || '0', 10) || 0;
  const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit || '50', 10) || 50));

  const db = getDb();
  const rows = before > 0
    ? db
        .prepare(
          `SELECT * FROM lounge_messages
           WHERE channel = ? AND deleted_at IS NULL AND id < ?
           ORDER BY id DESC LIMIT ?`
        )
        .all(channel, before, limit + 1)
    : db
        .prepare(
          `SELECT * FROM lounge_messages
           WHERE channel = ? AND deleted_at IS NULL
           ORDER BY id DESC LIMIT ?`
        )
        .all(channel, limit + 1);

  const hasMore = rows.length > limit;
  const slice = rows.slice(0, limit).reverse().map(formatMessage);
  const onlineUsers = getOnlineUsersList();
  const myMute = getActiveMuteForUser(db, req.user.id);

  return res.json({
    channel,
    channels: LOUNGE_CHANNELS,
    messages: slice,
    hasMore,
    onlineCount: onlineUsers.length,
    onlineUsers,
    myMute,
  });
});

/* ==================== 3. 发送消息 POST /api/lounge/messages ==================== */
router.post('/messages', (req, res) => {
  const channel = String(req.body?.channel || 'general').trim();
  if (!LOUNGE_CHANNEL_SET.has(channel)) {
    return res.status(400).json({ error: '无效的聊天室频道' });
  }

  const db = getDb();

  // 1. 禁言检查
  const activeMute = getActiveMuteForUser(db, req.user.id);
  if (activeMute) {
    const untilText =
      activeMute.muted_until === 0
        ? '永久禁言'
        : `禁言至 ${new Date(activeMute.muted_until).toLocaleString('zh-CN', { hour12: false })}`;
    return res.status(403).json({
      error: `你当前处于禁言状态（${untilText}${activeMute.reason ? `：${activeMute.reason}` : ''}）`,
      code: 'USER_MUTED',
      mutedUntil: activeMute.muted_until,
      reason: activeMute.reason,
    });
  }

  // 2. 纯文本清洗、长度/重复字/协议/链接校验
  let cleaned;
  try {
    cleaned = sanitizeAndValidateMessage(req.body?.content);
  } catch (err) {
    return res.status(400).json({ error: err.message, code: err.code || 'INVALID_CONTENT' });
  }

  // 3. 敏感词防绕过过滤
  const customWordsRaw = getCustomBlockedWordsRaw(db);
  const sensitive = checkSensitiveWords(cleaned.content, customWordsRaw);
  if (sensitive.blocked) {
    writeAuditLog(db, req.user, 'blocked_word', `频道 #${channel} 命中敏感词拦截`, cleaned.content);
    return res.status(400).json({
      error: '消息包含受限或敏感内容，无法发送',
      code: 'SENSITIVE_CONTENT',
    });
  }

  // 4. 多层防刷屏与自动 60 秒冷却
  const rate = loungeRateGuard.checkAndRecord(req.user.id, cleaned.content, {
    isAdmin: req.user.role === 'admin',
  });
  if (!rate.allowed) {
    writeAuditLog(
      db,
      req.user,
      rate.action || 'rate_limit',
      `频道 #${channel} 触发 ${rate.code}`,
      cleaned.content
    );
    return res.status(429).json({
      error: rate.error,
      code: rate.code,
      retryAfterSec: rate.retryAfterSec || 10,
      cooldownUntil: rate.cooldownUntil || 0,
    });
  }

  // 5. 落库并实时 SSE 广播
  const info = db
    .prepare(
      `INSERT INTO lounge_messages (channel, user_id, username, nickname, avatar_color, user_role, content, links_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      channel,
      req.user.id,
      req.user.username,
      req.user.nickname,
      req.user.avatar_color || '#00F3FF',
      req.user.role || 'user',
      cleaned.content,
      JSON.stringify(cleaned.links)
    );

  const row = db.prepare('SELECT * FROM lounge_messages WHERE id = ?').get(info.lastInsertRowid);
  const message = formatMessage(row);
  broadcastEvent('message', { message }, message.id);

  // 触发站内通知：解析 @昵称 / @用户名（每条消息最多通知 5 人，排除本人）
  const mentionMatches = Array.from(cleaned.content.matchAll(/@([^\s@，。！？,.:;!?]{1,24})/g)).map(
    (m) => m[1].trim()
  );
  if (mentionMatches.length > 0) {
    const notifiedIds = new Set([Number(req.user.id)]);
    const findUserStmt = db.prepare(
      `SELECT id FROM users
       WHERE COALESCE(is_guest, 0) = 0 AND (lower(nickname) = lower(?) OR lower(username) = lower(?))
       LIMIT 1`
    );
    let count = 0;
    for (const token of mentionMatches) {
      if (count >= 5) break;
      const target = findUserStmt.get(token, token);
      if (target && !notifiedIds.has(Number(target.id))) {
        notifiedIds.add(Number(target.id));
        count += 1;
        notifyUser(db, {
          userId: target.id,
          kind: 'lounge_mention',
          title: '💬 聊天室有人 @ 了你',
          body: `${req.user.nickname} 在 #${channel} 提及了你：${cleaned.content.slice(0, 72)}`,
          link: '#lounge',
          payload: { channel, messageId: message.id },
        });
      }
    }
  }

  return res.status(201).json({ message });
});

/* ==================== 4. 撤回 / 站长删除 DELETE /api/lounge/messages/:id ==================== */
router.delete('/messages/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的消息 ID' });
  }

  const db = getDb();
  const msg = db
    .prepare('SELECT * FROM lounge_messages WHERE id = ? AND deleted_at IS NULL')
    .get(id);
  if (!msg) {
    return res.status(404).json({ error: '消息不存在或已撤回' });
  }

  const isAdmin = req.user.role === 'admin';
  const isOwner = Number(msg.user_id) === Number(req.user.id);

  if (!isAdmin && !isOwner) {
    return res.status(403).json({ error: '无权删除他人消息' });
  }

  if (!isAdmin && isOwner) {
    const createdMs = parseSqliteShTimestampMs(msg.created_at);
    if (createdMs > 0 && Date.now() - createdMs > RECALL_WINDOW_MS) {
      return res.status(403).json({ error: '发送已超过 2 分钟，无法撤回' });
    }
  }

  db.prepare(
    "UPDATE lounge_messages SET deleted_at = datetime('now', '+8 hours') WHERE id = ?"
  ).run(id);

  if (isAdmin && !isOwner) {
    writeAuditLog(
      db,
      { id: msg.user_id, username: msg.username, nickname: msg.nickname },
      'admin_delete',
      `站长 ${req.user.nickname} 删除了消息 #${id}`,
      msg.content
    );
  }

  broadcastEvent('delete', { id, channel: msg.channel });
  return res.json({ ok: true, id, channel: msg.channel });
});

/* ==================== 5. 站长风控管理接口（requireAdmin） ==================== */
router.get('/moderation', requireAdmin, (_req, res) => {
  const db = getDb();
  const customWords = getCustomBlockedWordsRaw(db);
  const now = Date.now();

  // 清理已过期的临时禁言
  db.prepare('DELETE FROM lounge_mutes WHERE muted_until > 0 AND muted_until <= ?').run(now);

  const mutes = db
    .prepare(
      `SELECT m.user_id, m.muted_until, m.reason, m.muted_by, m.created_at,
              u.username, u.nickname, u.avatar_color
       FROM lounge_mutes m
       LEFT JOIN users u ON u.id = m.user_id
       ORDER BY m.created_at DESC`
    )
    .all();

  const auditLogs = db
    .prepare('SELECT * FROM lounge_audit_logs ORDER BY id DESC LIMIT 50')
    .all();

  return res.json({
    customWords,
    customWordsCount: parseCustomBlockedWords(customWords).length,
    defaultWordsCount: DEFAULT_BLOCKED_WORDS.length,
    mutes,
    auditLogs,
  });
});

router.put('/moderation/words', requireAdmin, (req, res) => {
  const raw = String(req.body?.words ?? '').slice(0, 20000);
  const db = getDb();
  db.prepare(
    `INSERT INTO site_settings (key, value) VALUES ('lounge_blocked_words', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(raw);
  invalidateBlockedWordsCache();
  const count = parseCustomBlockedWords(raw).length;
  return res.json({ ok: true, customWords: raw, customWordsCount: count });
});

router.post('/moderation/mute', requireAdmin, (req, res) => {
  const userId = Number(req.body?.userId);
  const durationMinRaw = Number(req.body?.durationMin ?? 10);
  const reason = Array.from(String(req.body?.reason || '').trim()).slice(0, 120).join('');

  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: '无效的用户 ID' });
  }
  if (!Number.isFinite(durationMinRaw) || durationMinRaw < 0 || durationMinRaw > 525600) {
    return res.status(400).json({ error: '禁言时长须为 0（永久）或 1–525600 分钟' });
  }

  const db = getDb();
  const target = db
    .prepare('SELECT id, username, nickname, role FROM users WHERE id = ?')
    .get(userId);
  if (!target) {
    return res.status(404).json({ error: '目标用户不存在' });
  }
  if (target.role === 'admin' || target.id === req.user.id) {
    return res.status(400).json({ error: '无法禁言管理员账号' });
  }

  const mutedUntil = durationMinRaw === 0 ? 0 : Date.now() + Math.round(durationMinRaw) * 60 * 1000;
  db.prepare(
    `INSERT INTO lounge_mutes (user_id, muted_until, reason, muted_by, created_at)
     VALUES (?, ?, ?, ?, datetime('now', '+8 hours'))
     ON CONFLICT(user_id) DO UPDATE SET
       muted_until = excluded.muted_until,
       reason = excluded.reason,
       muted_by = excluded.muted_by,
       created_at = excluded.created_at`
  ).run(userId, mutedUntil, reason, req.user.id);

  writeAuditLog(
    db,
    target,
    'admin_mute',
    `站长 ${req.user.nickname} 施加${durationMinRaw === 0 ? '永久禁言' : `${Math.round(durationMinRaw)}分钟禁言`}`,
    reason || '违反聊天室规范'
  );

  broadcastEvent('mute', { userId, mutedUntil, reason });
  return res.json({ ok: true, userId, mutedUntil, reason });
});

router.delete('/moderation/mute/:userId', requireAdmin, (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: '无效的用户 ID' });
  }
  const db = getDb();
  db.prepare('DELETE FROM lounge_mutes WHERE user_id = ?').run(userId);
  broadcastEvent('mute', { userId, mutedUntil: null, reason: '' });
  return res.json({ ok: true, userId });
});

export default router;
