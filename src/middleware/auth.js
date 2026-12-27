import crypto from 'node:crypto';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

function signPayload(payloadBase64) {
  return crypto
    .createHmac('sha256', config.sessionSecret)
    .update(payloadBase64)
    .digest('base64url');
}

export function createSessionToken(user) {
  const payload = {
    id: user.id,
    username: user.username,
    role: user.role || 'user',
    tv: Number(user.token_version || 1),
    exp: Date.now() + config.sessionMaxAgeMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = signPayload(encoded);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function attachUser(req, _res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.cookieName];
  const decoded = verifySessionToken(token);
  if (decoded?.id) {
    const db = getDb();
    const user = db
      .prepare(
        'SELECT id, username, nickname, role, bio, avatar_color, token_version, is_guest, COALESCE(profile_public, 1) AS profile_public, created_at FROM users WHERE id = ?'
      )
      .get(decoded.id);
    if (user && Number(user.token_version || 1) === Number(decoded.tv || 1)) {
      req.user = user;
    } else {
      req.user = null;
    }
  } else {
    req.user = null;
  }
  req.admin = req.user?.role === 'admin' ? req.user : null;
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: '请先登录或注册账号以使用此功能' });
  }
  next();
}

export function requireRegisteredUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      error: '请先登录正式账号以使用赛博聊天室',
      code: 'AUTH_REQUIRED',
    });
  }
  if (Number(req.user.is_guest) === 1) {
    return res.status(403).json({
      error: '游客账号无法在聊天室发言，请注册正式账号后再加入',
      code: 'GUEST_FORBIDDEN',
    });
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: '需要管理员权限' });
  }
  next();
}

export function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(config.sessionMaxAgeMs / 1000);
  const secureFlag = config.cookieSecure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${config.cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secureFlag}`
  );
}

export function clearSessionCookie(res) {
  const secureFlag = config.cookieSecure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${config.cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`
  );
}
