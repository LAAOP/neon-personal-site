import crypto from 'node:crypto';
import { Router } from 'express';
import { DEFAULT_ADMIN_PASSWORD } from '../config.js';
import { getDb } from '../db/index.js';
import { hashPassword, verifyPassword } from '../db/init.js';
import {
  clearSessionCookie,
  createSessionToken,
  requireAdmin,
  requireUser,
  setSessionCookie,
} from '../middleware/auth.js';
import {
  checkLoginRateLimit,
  checkUserLoginLock,
  clearLoginFailures,
  clearUserLoginFailures,
  getClientIp,
  recordLoginFailure,
  recordUserLoginFailure,
} from '../utils/security.js';

const router = Router();
const ALLOWED_COLORS = ['#00f0ff', '#ff2a6d', '#fcee0a', '#b26bff', '#00ff9d', '#fb923c', '#ff007f', '#a855f7', '#22c55e'];

function isAdminUsingDefaultPassword(db, user) {
  if (!user || user.role !== 'admin') return false;
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!row?.password_hash) return false;
  return verifyPassword(DEFAULT_ADMIN_PASSWORD, row.password_hash);
}

router.get('/me', (req, res) => {
  if (!req.user) {
    return res.json({ authenticated: false, user: null });
  }
  if (req.user.role === 'admin') {
    const mustChangePassword = isAdminUsingDefaultPassword(getDb(), req.user);
    return res.json({ authenticated: true, user: req.user, mustChangePassword });
  }
  return res.json({ authenticated: true, user: req.user });
});

router.post('/register', (req, res) => {
  if (req.body?.website) {
    return res.status(400).json({ error: '请求异常' });
  }
  const username = String(req.body?.username || '').trim().toLowerCase();
  const nickname = String(req.body?.nickname || '').trim() || username;
  const password = String(req.body?.password || '');

  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    return res.status(400).json({ error: '用户名需为 3–24 位小写字母、数字、下划线或连字符' });
  }
  if (nickname.length > 24) {
    return res.status(400).json({ error: '昵称不能超过 24 个字符' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: '密码至少需要 6 位' });
  }

  const db = getDb();
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) {
    return res.status(409).json({ error: '该用户名已被注册' });
  }

  const color = ALLOWED_COLORS[Math.floor(Math.random() * 5)];
  const info = db
    .prepare(
      `INSERT INTO users (username, nickname, password_hash, role, bio, avatar_color, token_version, is_guest)
       VALUES (?, ?, ?, 'user', ?, ?, 1, 0)`
    )
    .run(username, nickname, hashPassword(password), '新接入的赛博旅人', color);

  const user = db
    .prepare('SELECT id, username, nickname, role, bio, avatar_color, token_version, is_guest, COALESCE(profile_public, 1) AS profile_public, created_at FROM users WHERE id = ?')
    .get(info.lastInsertRowid);

  const token = createSessionToken(user);
  setSessionCookie(res, token);
  return res.status(201).json({ authenticated: true, user });
});

// 跑团邀请免注册快速游客通行证
router.post('/guest', (req, res) => {
  const nickname = String(req.body?.nickname || '').trim().slice(0, 20);
  if (!nickname) {
    return res.status(400).json({ error: '请输入你的临时访客昵称' });
  }
  const suffix = crypto.randomBytes(3).toString('hex');
  const username = `guest_${suffix}`;
  const randomPwd = crypto.randomBytes(12).toString('hex');

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO users (username, nickname, password_hash, role, bio, avatar_color, token_version, is_guest)
       VALUES (?, ?, ?, 'user', '受邀跑团访客', '#b26bff', 1, 1)`
    )
    .run(username, nickname, hashPassword(randomPwd));

  const user = db
    .prepare('SELECT id, username, nickname, role, bio, avatar_color, token_version, is_guest, COALESCE(profile_public, 1) AS profile_public, created_at FROM users WHERE id = ?')
    .get(info.lastInsertRowid);

  setSessionCookie(res, createSessionToken(user));
  return res.status(201).json({ authenticated: true, user });
});

router.post('/login', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const ip = getClientIp(req);
  const rateKey = `${ip}:${username}`;

  const userLock = checkUserLoginLock(username);
  if (!userLock.allowed) {
    res.setHeader('Retry-After', String(userLock.waitSec));
    return res.status(429).json({
      error: `该账号登录失败次数过多，已暂时锁定，请 ${userLock.waitSec} 秒后再试`,
      retryAfterSec: userLock.waitSec,
    });
  }

  const limit = checkLoginRateLimit(rateKey);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.waitSec));
    return res.status(429).json({
      error: `登录尝试过于频繁，请 ${limit.waitSec} 秒后再试`,
      retryAfterSec: limit.waitSec,
    });
  }

  if (!username || !password) {
    return res.status(400).json({ error: '请输入用户名和密码' });
  }

  const db = getDb();
  const user = db
    .prepare('SELECT * FROM users WHERE lower(username) = ?')
    .get(username);

  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFailure(rateKey);
    recordUserLoginFailure(username);
    return res.status(401).json({ error: '用户名或密码错误' });
  }

  clearLoginFailures(rateKey);
  clearUserLoginFailures(username);

  const safeUser = {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    role: user.role,
    bio: user.bio,
    avatar_color: user.avatar_color,
    token_version: user.token_version || 1,
    is_guest: user.is_guest || 0,
    profile_public: user.profile_public === undefined || user.profile_public === null ? 1 : Number(user.profile_public) ? 1 : 0,
    created_at: user.created_at,
  };

  setSessionCookie(res, createSessionToken(safeUser));
  if (safeUser.role === 'admin') {
    const mustChangePassword = verifyPassword(DEFAULT_ADMIN_PASSWORD, user.password_hash);
    return res.json({ authenticated: true, user: safeUser, mustChangePassword });
  }
  return res.json({ authenticated: true, user: safeUser });
});

router.post('/logout', (_req, res) => {
  clearSessionCookie(res);
  return res.json({ ok: true });
});

router.put('/me', requireUser, (req, res) => {
  const nickname = String(req.body?.nickname || '').trim();
  const bio = String(req.body?.bio || '').trim().slice(0, 200);
  const avatarColor = String(req.body?.avatar_color || '').trim();

  if (!nickname || nickname.length > 24) {
    return res.status(400).json({ error: '昵称必填且不超过 24 个字符' });
  }
  const color = ALLOWED_COLORS.includes(avatarColor) ? avatarColor : req.user.avatar_color;
  const profilePublic =
    req.body?.profile_public !== undefined
      ? req.body.profile_public === false || Number(req.body.profile_public) === 0
        ? 0
        : 1
      : Number(req.user.profile_public ?? 1)
        ? 1
        : 0;

  const db = getDb();
  db.prepare('UPDATE users SET nickname = ?, bio = ?, avatar_color = ?, profile_public = ? WHERE id = ?').run(
    nickname,
    bio,
    color,
    profilePublic,
    req.user.id
  );
  const user = db
    .prepare('SELECT id, username, nickname, role, bio, avatar_color, token_version, is_guest, COALESCE(profile_public, 1) AS profile_public, created_at FROM users WHERE id = ?')
    .get(req.user.id);
  return res.json({ user });
});

router.post('/password', requireUser, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const confirmPassword = req.body?.confirmPassword;

  if (newPassword.length < 6) {
    return res.status(400).json({ error: '新密码长度至少需要 6 位' });
  }
  if (confirmPassword !== undefined && newPassword !== String(confirmPassword)) {
    return res.status(400).json({ error: '两次输入的新密码不一致' });
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: '当前密码不正确' });
  }

  const nextTv = Number(user.token_version || 1) + 1;
  const nextHash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, token_version = ? WHERE id = ?').run(
    nextHash,
    nextTv,
    user.id
  );

  // 重新为当前设备签发新版本 Cookie，使其他设备会话立即失效
  setSessionCookie(
    res,
    createSessionToken({
      id: user.id,
      username: user.username,
      role: user.role,
      token_version: nextTv,
    })
  );
  const mustChangePassword =
    user.role === 'admin' ? verifyPassword(DEFAULT_ADMIN_PASSWORD, nextHash) : false;
  return res.json({
    ok: true,
    mustChangePassword,
    message: '密码已更新，其他设备会话已自动注销',
  });
});

// 导出个人全部数据 JSON（数据主权）
router.get('/export', requireUser, (req, res) => {
  const db = getDb();
  const uid = req.user.id;
  const todos = db.prepare('SELECT * FROM todos WHERE user_id = ? AND deleted_at IS NULL').all(uid);
  const sparks = db.prepare('SELECT * FROM sparks WHERE user_id = ? AND deleted_at IS NULL').all(uid);
  const sessions = db.prepare('SELECT * FROM chat_sessions WHERE user_id = ? AND deleted_at IS NULL').all(uid);
  return res.json({
    exportedAt: new Date().toISOString(),
    user: { username: req.user.username, nickname: req.user.nickname, bio: req.user.bio },
    todos,
    sparks,
    chatSessionsCount: sessions.length,
  });
});

router.get('/users', requireAdmin, (_req, res) => {
  const db = getDb();
  const users = db
    .prepare('SELECT id, username, nickname, role, bio, avatar_color, is_guest, created_at FROM users ORDER BY id DESC')
    .all();
  return res.json({ users });
});

export default router;
