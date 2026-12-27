import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';
import {
  MAX_SSE_CONNS_PER_USER,
  broadcastUnreadCount,
  formatNotificationRow,
  getUnreadCount,
  registerNotificationStream,
  sendSseEvent,
} from '../utils/notifications.js';

const router = Router();
const SSE_HEARTBEAT_MS = 20_000;

// 所有通知接口均需要已登录用户（包括正式用户与游客，各自仅读写本人通知）
router.use(requireUser);

/* ==================== 1. 原生 SSE 实时通知流 GET /api/notifications/stream ==================== */
router.get('/stream', (req, res) => {
  const userId = req.user.id;
  const reg = registerNotificationStream(userId, res);
  if (!reg.ok) {
    return res.status(429).json({
      error: `通知实时连接数已达上限（同一账号最多 ${MAX_SSE_CONNS_PER_USER} 条连接）`,
      code: 'TOO_MANY_CONNECTIONS',
      limit: MAX_SSE_CONNS_PER_USER,
    });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const db = getDb();
  const unreadCount = getUnreadCount(db, userId);
  sendSseEvent(res, 'init', { unreadCount });

  // 支持 Last-Event-ID / ?after= 断线补发
  const afterId = Number.parseInt(req.headers['last-event-id'] || req.query.after || '0', 10) || 0;
  if (afterId > 0) {
    const missed = db
      .prepare(
        `SELECT * FROM notifications
         WHERE user_id = ? AND id > ?
         ORDER BY id ASC LIMIT 50`
      )
      .all(userId, afterId);
    for (const row of missed) {
      const notif = formatNotificationRow(row);
      sendSseEvent(res, 'notification', { notification: notif, unreadCount }, notif.id);
    }
  }

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    reg.unregister();
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
});

/* ==================== 2. 通知分页列表 GET /api/notifications ==================== */
router.get('/', (req, res) => {
  const userId = req.user.id;
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '20', 10) || 20, 1), 50);
  const before = Number.parseInt(req.query.before || '0', 10) || 0;
  const unreadOnly = String(req.query.unread || '') === '1';

  const db = getDb();
  const where = ['user_id = ?'];
  const params = [userId];
  if (before > 0) {
    where.push('id < ?');
    params.push(before);
  }
  if (unreadOnly) {
    where.push('read_at IS NULL');
  }

  const rows = db
    .prepare(
      `SELECT * FROM notifications
       WHERE ${where.join(' AND ')}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...params, limit + 1);

  const hasMore = rows.length > limit;
  const notifications = rows.slice(0, limit).map(formatNotificationRow);
  const unreadCount = getUnreadCount(db, userId);

  return res.json({
    notifications,
    unreadCount,
    hasMore,
    nextCursor: hasMore && notifications.length ? notifications[notifications.length - 1].id : null,
  });
});

/* ==================== 3. 标记单条或全部已读 POST /api/notifications/read ==================== */
router.post('/read', (req, res) => {
  const userId = req.user.id;
  const db = getDb();
  const markAll = Boolean(req.body?.all);

  if (markAll) {
    db.prepare(
      `UPDATE notifications
       SET read_at = datetime('now', '+8 hours')
       WHERE user_id = ? AND read_at IS NULL`
    ).run(userId);
  } else {
    const id = Number.parseInt(req.body?.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: '请提供有效的通知 ID 或设置 all: true' });
    }
    db.prepare(
      `UPDATE notifications
       SET read_at = datetime('now', '+8 hours')
       WHERE id = ? AND user_id = ? AND read_at IS NULL`
    ).run(id, userId);
  }

  const unreadCount = getUnreadCount(db, userId);
  broadcastUnreadCount(userId, unreadCount);
  return res.json({ ok: true, unreadCount });
});

export default router;
