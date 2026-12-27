import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { hashPassword, verifyPassword } from '../db/init.js';
import {
  clearSessionCookie,
  createSessionToken,
  requireUser,
  setSessionCookie,
} from '../middleware/auth.js';

const router = Router();

router.use(requireUser);

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * 1. 导出当前用户个人全部数据 JSON：GET /api/account/export
 * - 严格仅包含当前登录用户自己的数据
 * - 绝不包含 password_hash、token_version、加密后的 API 密钥或他人数据
 */
router.get('/export', (req, res) => {
  const db = getDb();
  const uid = req.user.id;

  const profile = db
    .prepare(
      `SELECT id, username, nickname, role, bio, avatar_color,
              COALESCE(is_guest, 0) AS is_guest,
              COALESCE(profile_public, 1) AS profile_public,
              created_at
       FROM users
       WHERE id = ?`
    )
    .get(uid);

  const todos = db
    .prepare(
      `SELECT id, title, note, priority, category, due_date, completed, status,
              subtasks, pomodoros, source_spark_id, created_at, updated_at
       FROM todos
       WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY id DESC`
    )
    .all(uid)
    .map((t) => ({
      ...t,
      subtasks: safeJsonParse(t.subtasks, []),
    }));

  const sparks = db
    .prepare(
      `SELECT id, content, tags, color, pinned, image_url, linked_todo_id,
              COALESCE(is_public, 0) AS is_public, created_at, updated_at
       FROM sparks
       WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY id DESC`
    )
    .all(uid);

  const sessions = db
    .prepare(
      `SELECT id, title, persona, system_prompt, created_at, updated_at
       FROM chat_sessions
       WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY id DESC`
    )
    .all(uid);

  const msgStmt = db.prepare(
    `SELECT id, role, content, engine_label, created_at
     FROM chat_messages
     WHERE session_id = ?
     ORDER BY id ASC`
  );
  const chatSessions = sessions.map((s) => ({
    ...s,
    messages: msgStmt.all(s.id),
  }));

  const gameScores = db
    .prepare(
      `SELECT s.id, g.slug AS game_slug, g.title AS game_title,
              s.nickname, s.score, s.mode, s.duration_ms, s.created_at
       FROM game_scores s
       LEFT JOIN games g ON g.id = s.game_id
       WHERE s.user_id = ?
       ORDER BY s.id DESC`
    )
    .all(uid);

  const gameSaves = db
    .prepare(
      `SELECT gs.id, g.slug AS game_slug, g.title AS game_title,
              gs.slot, gs.data_json, gs.updated_at
       FROM game_saves gs
       LEFT JOIN games g ON g.id = gs.game_id
       WHERE gs.user_id = ?
       ORDER BY gs.updated_at DESC`
    )
    .all(uid)
    .map((r) => ({
      id: r.id,
      game_slug: r.game_slug || '',
      game_title: r.game_title || '',
      slot: r.slot,
      data: safeJsonParse(r.data_json, null),
      updated_at: r.updated_at,
    }));

  const gameAchievements = db
    .prepare(
      `SELECT ga.id, g.slug AS game_slug, g.title AS game_title,
              ga.ach_id, ga.title, ga.desc, ga.unlocked_at
       FROM game_achievements ga
       LEFT JOIN games g ON g.id = ga.game_id
       WHERE ga.user_id = ?
       ORDER BY ga.unlocked_at DESC`
    )
    .all(uid);

  const guestbook = db
    .prepare(
      `SELECT id, nickname, mood, message, likes, reply_text, reply_at, created_at
       FROM guestbook
       WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY id DESC`
    )
    .all(uid);

  const safeName = String(profile?.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `attachment; filename="neon-account-export-${safeName}.json"`);
  return res.json({
    exportedAt: new Date().toISOString(),
    profile,
    todos,
    sparks,
    chatSessions,
    gameScores,
    gameSaves,
    gameAchievements,
    guestbook,
  });
});

/**
 * 2. 游客升级为正式账号：POST /api/account/upgrade
 * - 仅 is_guest = 1 的用户可调用
 * - 保留同一 user.id，从而无损保留原有战绩、云存档与成就
 */
router.post('/upgrade', (req, res) => {
  if (Number(req.user.is_guest || 0) !== 1) {
    return res.status(400).json({ error: '当前已是正式账号，无需升级' });
  }

  const username = String(req.body?.username || '').trim().toLowerCase();
  const nickname = String(req.body?.nickname || req.user.nickname || username).trim();
  const password = String(req.body?.password || '');
  const confirmPassword = req.body?.confirmPassword;

  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    return res.status(400).json({ error: '用户名需为 3–24 位小写字母、数字、下划线或连字符' });
  }
  if (!nickname || nickname.length > 24) {
    return res.status(400).json({ error: '昵称必填且不超过 24 个字符' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: '密码长度至少需要 6 位' });
  }
  if (confirmPassword !== undefined && password !== String(confirmPassword)) {
    return res.status(400).json({ error: '两次输入的密码不一致' });
  }

  const db = getDb();
  const taken = db
    .prepare('SELECT id FROM users WHERE lower(username) = ? AND id != ?')
    .get(username, req.user.id);
  if (taken) {
    return res.status(409).json({ error: '该用户名已被注册，请换一个试试' });
  }

  const nextHash = hashPassword(password);
  db.prepare(
    `UPDATE users
     SET username = ?,
         nickname = ?,
         password_hash = ?,
         is_guest = 0,
         profile_public = 1,
         bio = CASE WHEN bio = '受邀跑团访客' THEN '新接入的赛博旅人' ELSE bio END
     WHERE id = ?`
  ).run(username, nickname, nextHash, req.user.id);

  // 同步刷新其已有游戏成绩上的显示昵称（若修改了昵称）
  if (nickname !== req.user.nickname) {
    db.prepare('UPDATE game_scores SET nickname = ? WHERE user_id = ?').run(nickname, req.user.id);
  }

  const updated = db
    .prepare(
      `SELECT id, username, nickname, role, bio, avatar_color, token_version,
              is_guest, COALESCE(profile_public, 1) AS profile_public, created_at
       FROM users WHERE id = ?`
    )
    .get(req.user.id);

  setSessionCookie(res, createSessionToken(updated));
  return res.json({
    ok: true,
    user: updated,
    message: '游客账号已升级为正式账号，历史战绩、存档与成就已完整保留',
  });
});

/**
 * 3. 自助注销账号：POST /api/account/delete
 * - 站长账号禁止自助注销（403）
 * - 需要二次确认（confirm: true）且正式用户必须重新校验密码
 * - 用户名改为 deleted_<id>，昵称改为「已注销用户」，个人数据软删除，token_version + 1 吊销所有会话
 * - 保留匿名化的游戏成绩（nickname 统一改为「已注销用户」）
 */
router.post('/delete', (req, res) => {
  if (req.user.role === 'admin') {
    return res.status(403).json({ error: '站长账号不支持自助注销' });
  }
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: '请先勾选确认注销账号' });
  }

  const db = getDb();
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!userRow) {
    return res.status(404).json({ error: '账号不存在' });
  }

  const isGuest = Number(userRow.is_guest || 0) === 1;
  if (!isGuest) {
    const password = String(req.body?.password || '');
    if (!password || !verifyPassword(password, userRow.password_hash)) {
      return res.status(400).json({ error: '密码验证失败，无法注销账号' });
    }
  }

  const uid = Number(userRow.id);
  const deletedUsername = `deleted_${uid}`;
  const randomPwdHash = hashPassword(crypto.randomBytes(24).toString('hex'));
  const nextTv = Number(userRow.token_version || 1) + 1;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `UPDATE users
       SET username = ?,
           nickname = '已注销用户',
           bio = '',
           profile_public = 0,
           password_hash = ?,
           token_version = ?
       WHERE id = ?`
    ).run(deletedUsername, randomPwdHash, nextTv, uid);

    db.prepare(
      "UPDATE todos SET deleted_at = datetime('now', '+8 hours') WHERE user_id = ? AND deleted_at IS NULL"
    ).run(uid);
    db.prepare(
      "UPDATE sparks SET deleted_at = datetime('now', '+8 hours'), is_public = 0 WHERE user_id = ? AND deleted_at IS NULL"
    ).run(uid);
    db.prepare(
      "UPDATE chat_sessions SET deleted_at = datetime('now', '+8 hours') WHERE user_id = ? AND deleted_at IS NULL"
    ).run(uid);
    db.prepare(
      "UPDATE guestbook SET deleted_at = datetime('now', '+8 hours') WHERE user_id = ? AND deleted_at IS NULL"
    ).run(uid);

    db.prepare('DELETE FROM game_saves WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(uid);

    // 保留匿名化游戏成绩（昵称统一改为「已注销用户」）
    db.prepare("UPDATE game_scores SET nickname = '已注销用户' WHERE user_id = ?").run(uid);

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }

  clearSessionCookie(res);
  return res.json({
    ok: true,
    message: '账号已注销，个人数据已清理且所有会话已失效',
  });
});

export default router;
