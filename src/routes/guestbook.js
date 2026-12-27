import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';
import { clientFingerprint, getClientIp } from '../utils/security.js';
import { notifyUser } from '../utils/notifications.js';

const router = Router();
const rateLimitMap = new Map();
const WINDOW_MS = 12 * 1000;
const ALLOWED_MOODS = new Set(['🔥 超酷', '👋 路过', '💡 建议', '🤝 交友', '🎮 开黑']);
const PINNED_NOTE_KEY = 'guestbook_pinned_note';
const DEFAULT_PINNED_NOTE =
  '欢迎接入赛博信号板！无论是打个招呼、分享灵感、交流技术，还是约一局跑团/联机小游戏，都欢迎在这里留下你的足迹。';

function getPinnedNote(db) {
  const row = db.prepare('SELECT value FROM site_settings WHERE key = ?').get(PINNED_NOTE_KEY);
  if (!row) return DEFAULT_PINNED_NOTE;
  return String(row.value || '');
}

// 永不下发 email 字段（评审 5.3 P1），附带站长置顶寄语
router.get('/', (req, res) => {
  const db = getDb();
  const fp = clientFingerprint(req);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '40', 10) || 40, 1), 100);
  const messages = db
    .prepare(
      `SELECT g.id, g.user_id, g.nickname, g.message, g.mood, g.likes,
              g.reply_text, g.reply_at, g.created_at,
              u.role AS user_role, u.avatar_color,
              EXISTS(SELECT 1 FROM guestbook_likes gl WHERE gl.guestbook_id = g.id AND gl.fingerprint = ?) AS liked_by_me
       FROM guestbook g
       LEFT JOIN users u ON u.id = g.user_id
       WHERE g.deleted_at IS NULL
       ORDER BY g.id DESC LIMIT ?`
    )
    .all(fp, limit);
  return res.json({ messages, pinnedNote: getPinnedNote(db) });
});

// 站长编辑留言板置顶寄语（复用 site_settings）
router.put('/pinned-note', requireAdmin, (req, res) => {
  const note = String(req.body?.pinnedNote ?? '').trim().slice(0, 300);
  const db = getDb();
  db.prepare('INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)').run(
    PINNED_NOTE_KEY,
    note
  );
  return res.json({ ok: true, pinnedNote: note });
});

router.post('/', (req, res) => {
  // 蜜罐防垃圾机器人字段
  if (req.body?.website) {
    return res.status(400).json({ error: '请求异常' });
  }

  const ip = getClientIp(req);
  const lastAt = rateLimitMap.get(ip) || 0;
  if (!req.admin && Date.now() - lastAt < WINDOW_MS) {
    return res.status(429).json({ error: '信号发射过于频繁，请 12 秒后再试' });
  }

  const nickname = req.user
    ? req.user.nickname
    : String(req.body?.nickname || '').trim();
  const email = String(req.body?.email || '').trim();
  const message = String(req.body?.message || '').trim();
  const moodRaw = String(req.body?.mood || '👋 路过').trim();
  const mood = ALLOWED_MOODS.has(moodRaw) ? moodRaw : '👋 路过';

  if (!nickname || nickname.length > 32) {
    return res.status(400).json({ error: '昵称必填且不超过 32 个字符' });
  }
  if (!message || message.length > 500) {
    return res.status(400).json({ error: '留言内容必填且不超过 500 个字符' });
  }

  const db = getDb();
  const info = db
    .prepare('INSERT INTO guestbook (user_id, nickname, email, message, mood, likes) VALUES (?, ?, ?, ?, ?, 0)')
    .run(req.user?.id || null, nickname, email.slice(0, 80), message, mood);

  rateLimitMap.set(ip, Date.now());
  if (rateLimitMap.size > 500) rateLimitMap.clear();

  const entry = db
    .prepare(
      `SELECT g.id, g.user_id, g.nickname, g.message, g.mood, g.likes,
              g.reply_text, g.reply_at, g.created_at,
              u.role AS user_role, u.avatar_color
       FROM guestbook g
       LEFT JOIN users u ON u.id = g.user_id
       WHERE g.id = ?`
    )
    .get(info.lastInsertRowid);
  return res.status(201).json({ entry });
});

// 按访客指纹每条限赞 1 次（再次点击可取消或提示已赞，评审 3.1 #04 & 5.3）
router.post('/:id/like', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的留言 ID' });
  }
  const db = getDb();
  const exists = db.prepare('SELECT id, likes FROM guestbook WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!exists) return res.status(404).json({ error: '留言不存在' });

  const fp = clientFingerprint(req);
  const already = db
    .prepare('SELECT 1 FROM guestbook_likes WHERE guestbook_id = ? AND fingerprint = ?')
    .get(id, fp);

  if (already) {
    return res.json({ id, likes: exists.likes, alreadyLiked: true });
  }

  db.prepare('INSERT INTO guestbook_likes (guestbook_id, fingerprint) VALUES (?, ?)').run(id, fp);
  db.prepare('UPDATE guestbook SET likes = likes + 1 WHERE id = ?').run(id);
  const row = db.prepare('SELECT id, likes FROM guestbook WHERE id = ?').get(id);
  return res.json({ id: row.id, likes: row.likes, alreadyLiked: false });
});

// 站长单层回复（评审 3.1 #04）
router.put('/:id/reply', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const replyText = String(req.body?.reply_text || '').trim().slice(0, 400);
  const db = getDb();
  const targetEntry = db
    .prepare('SELECT id, user_id, nickname FROM guestbook WHERE id = ? AND deleted_at IS NULL')
    .get(id);
  if (!targetEntry) return res.status(404).json({ error: '留言不存在' });

  db.prepare(
    `UPDATE guestbook
     SET reply_text = ?, reply_at = CASE WHEN ? = '' THEN '' ELSE datetime('now', '+8 hours') END
     WHERE id = ? AND deleted_at IS NULL`
  ).run(replyText, replyText, id);

  if (replyText && targetEntry.user_id && Number(targetEntry.user_id) !== Number(req.user.id)) {
    notifyUser(db, {
      userId: targetEntry.user_id,
      kind: 'guestbook_reply',
      title: '💬 站长回复了你的留言',
      body: replyText.slice(0, 100),
      link: '#home',
      payload: { guestbookId: id },
    });
  }

  return res.json({ ok: true, reply_text: replyText });
});

// 软删除（支持 5 秒撤销恢复）
router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的留言 ID' });
  }

  const db = getDb();
  const info = db
    .prepare(`UPDATE guestbook SET deleted_at = datetime('now', '+8 hours') WHERE id = ? AND deleted_at IS NULL`)
    .run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '留言不存在' });
  }
  return res.json({ ok: true, undoKind: 'guestbook', undoId: id });
});

export default router;
