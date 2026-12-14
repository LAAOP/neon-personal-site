import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
const rateLimitMap = new Map();
const WINDOW_MS = 15 * 1000;

router.get('/', (req, res) => {
  const db = getDb();
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '40', 10) || 40, 1), 100);
  const messages = db
    .prepare(
      `SELECT g.id, g.user_id, g.nickname, g.message, g.created_at,
              u.role AS user_role, u.avatar_color
       FROM guestbook g
       LEFT JOIN users u ON u.id = g.user_id
       ORDER BY g.id DESC LIMIT ?`
    )
    .all(limit);
  return res.json({ messages });
});

router.post('/', (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const lastAt = rateLimitMap.get(ip) || 0;
  if (!req.admin && Date.now() - lastAt < WINDOW_MS) {
    return res.status(429).json({ error: '信号发射过于频繁，请 15 秒后再试' });
  }

  const nickname = req.user
    ? req.user.nickname
    : String(req.body?.nickname || '').trim();
  const email = String(req.body?.email || '').trim();
  const message = String(req.body?.message || '').trim();

  if (!nickname || nickname.length > 32) {
    return res.status(400).json({ error: '昵称必填且不超过 32 个字符' });
  }
  if (!message || message.length > 500) {
    return res.status(400).json({ error: '留言内容必填且不超过 500 个字符' });
  }

  const db = getDb();
  const info = db
    .prepare('INSERT INTO guestbook (user_id, nickname, email, message) VALUES (?, ?, ?, ?)')
    .run(req.user?.id || null, nickname, email.slice(0, 80), message);

  rateLimitMap.set(ip, Date.now());
  if (rateLimitMap.size > 500) rateLimitMap.clear();

  const entry = db
    .prepare(
      `SELECT g.id, g.user_id, g.nickname, g.message, g.created_at,
              u.role AS user_role, u.avatar_color
       FROM guestbook g
       LEFT JOIN users u ON u.id = g.user_id
       WHERE g.id = ?`
    )
    .get(info.lastInsertRowid);
  return res.status(201).json({ entry });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的留言 ID' });
  }

  const db = getDb();
  const info = db.prepare('DELETE FROM guestbook WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '留言不存在' });
  }
  return res.json({ ok: true });
});

export default router;
