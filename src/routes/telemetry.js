import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';
import { checkIpRateLimit, getClientIp } from '../utils/security.js';
import { beijingDateString } from '../utils/arcade.js';

const router = Router();

const MAX_MESSAGE_CHARS = 300;
const MAX_STACK_BYTES = 2048; // 2 KB
const MAX_SOURCE_CHARS = 64;
const MAX_ROUTE_CHARS = 80;
const ERROR_RATE_MAX_PER_MIN = 20;
const PV_RATE_MAX_PER_MIN = 60;
const RATE_WINDOW_MS = 60 * 1000;
const PV_FLUSH_INTERVAL_MS = 60 * 1000;
const CLEANUP_INTERVAL_MS = 6 * 3600 * 1000;
const ALLOWED_TOP_ROUTES = new Set([
  'home',
  'today',
  'works',
  'oss',
  'arcade',
  'retro',
  'trpg',
  'lounge',
  'todos',
  'sparks',
  'chat',
  'garden',
  'mega',
  'u',
]);

const errorRateMap = new Map();
const pvRateMap = new Map();
let lastOpportunisticCleanupMs = 0;
let cleanupTimer = null;
let pvFlushTimer = null;

// 无 Cookie / 不落库 IP 的内存日盐与 UV 去重状态
let dailySaltDay = '';
let dailySalt = null; // Buffer(32)，仅驻留内存，跨天轮换，绝不写入数据库或磁盘
const seenVisitorsByRoute = new Map(); // Map<route, Set<ephemeralHash>>
const pendingPvMap = new Map(); // Map<`${day}|${route}`, { day, route, views, uniques }>

function truncateUtf8Bytes(str, maxBytes) {
  const s = String(str || '');
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const len = Buffer.byteLength(ch, 'utf8');
    if (bytes + len > maxBytes) break;
    out += ch;
    bytes += len;
  }
  return out;
}

export function extractUaFamily(rawUa) {
  const ua = String(rawUa || '');
  if (!ua) return 'Other';
  if (/EdgA?|EdgiOS/i.test(ua)) return 'Edge';
  if (/OPR|Opera/i.test(ua)) return 'Opera';
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox';
  if (/MicroMessenger/i.test(ua)) return 'WeChat';
  if (/Chrome|CriOS/i.test(ua)) return /Mobile/i.test(ua) ? 'Mobile Chrome' : 'Chrome';
  if (/Safari/i.test(ua)) return /Mobile|iPhone|iPad/i.test(ua) ? 'Mobile Safari' : 'Safari';
  return 'Other';
}

export function extractFirstStackLine(stack) {
  const lines = String(stack || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[0] ? lines[0].slice(0, 200) : '';
}

export function computeErrorFingerprint({ message, stack, source }) {
  const firstLine = extractFirstStackLine(stack);
  const raw = `${String(message || '').trim()}\n${firstLine}\n${String(source || 'window').trim()}`;
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
}

function sanitizeRoute(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .split('?')[0]
    .replace(/[^a-zA-Z0-9/_-]/g, '')
    .slice(0, MAX_ROUTE_CHARS);
  return cleaned || 'home';
}

/**
 * 归一化访问统计路由：仅保留一级板块，以及作品(works/<id>)、游戏(arcade/<slug>)、开源(oss/<slug>)详情标识
 */
export function normalizePvRoute(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .replace(/^\/+/, '')
    .split('?')[0]
    .toLowerCase();
  if (!cleaned) return 'home';

  const parts = cleaned.split('/').filter(Boolean);
  const head = parts[0] || 'home';
  if (!ALLOWED_TOP_ROUTES.has(head)) return 'home';

  if (head === 'works' && parts[1] && /^\d{1,12}$/.test(parts[1])) {
    return `works/${parts[1]}`;
  }
  if (head === 'arcade' && parts[1] && parts[1] !== 'room' && /^[a-z0-9-]{2,40}$/.test(parts[1])) {
    return `arcade/${parts[1]}`;
  }
  if (head === 'oss' && parts[1] && /^[a-z0-9-]{2,60}$/.test(parts[1])) {
    return `oss/${parts[1]}`;
  }
  if (head === 'mega' && parts[1] && /^[a-z0-9-]{2,40}$/.test(parts[1])) {
    return `mega/${parts[1]}`;
  }
  return head;
}

function sanitizeSource(raw) {
  const cleaned = String(raw || 'window')
    .trim()
    .replace(/[^a-zA-Z0-9:_./@-]/g, '')
    .slice(0, MAX_SOURCE_CHARS);
  return cleaned || 'window';
}

function ensureDailySalt(day) {
  if (dailySaltDay === day && dailySalt) return dailySalt;
  if (dailySaltDay && pendingPvMap.size > 0) {
    try {
      flushPendingPageViews(getDb());
    } catch {
      // ignore flush failure on rollover
    }
  }
  dailySaltDay = day;
  dailySalt = crypto.randomBytes(32);
  seenVisitorsByRoute.clear();
  return dailySalt;
}

function bumpPendingPv(day, route, visitorHash) {
  let seen = seenVisitorsByRoute.get(route);
  if (!seen) {
    seen = new Set();
    seenVisitorsByRoute.set(route, seen);
  }
  let isUnique = false;
  if (!seen.has(visitorHash)) {
    // 防极端刷量导致内存无限增长
    if (seen.size < 100_000) {
      seen.add(visitorHash);
    }
    isUnique = true;
  }

  const key = `${day}|${route}`;
  let entry = pendingPvMap.get(key);
  if (!entry) {
    entry = { day, route, views: 0, uniques: 0 };
    pendingPvMap.set(key, entry);
  }
  entry.views += 1;
  if (isUnique) entry.uniques += 1;
}

export function flushPendingPageViews(db = getDb()) {
  if (pendingPvMap.size === 0) return 0;
  const items = Array.from(pendingPvMap.values());
  pendingPvMap.clear();

  const stmt = db.prepare(
    `INSERT INTO page_views_daily (day, route, views, uniques)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(day, route) DO UPDATE SET
       views = page_views_daily.views + excluded.views,
       uniques = page_views_daily.uniques + excluded.uniques`
  );
  let flushed = 0;
  for (const it of items) {
    stmt.run(it.day, it.route, it.views, it.uniques);
    flushed += 1;
  }
  return flushed;
}

export function resetInMemoryPvStateForTest() {
  dailySaltDay = '';
  dailySalt = null;
  seenVisitorsByRoute.clear();
  pendingPvMap.clear();
}

export function cleanupOldClientErrors(db = getDb()) {
  const info = db
    .prepare("DELETE FROM client_errors WHERE last_seen < datetime('now', '+8 hours', '-30 days')")
    .run();
  return Number(info.changes || 0);
}

export function scheduleTelemetryCleanup() {
  if (!cleanupTimer) {
    try {
      cleanupOldClientErrors(getDb());
    } catch (err) {
      console.warn('[Telemetry] 初始清理旧错误记录失败:', err?.message || err);
    }
    cleanupTimer = setInterval(() => {
      try {
        cleanupOldClientErrors(getDb());
      } catch (err) {
        console.warn('[Telemetry] 定期清理旧错误记录失败:', err?.message || err);
      }
    }, CLEANUP_INTERVAL_MS);
    cleanupTimer.unref?.();
  }

  if (!pvFlushTimer) {
    pvFlushTimer = setInterval(() => {
      try {
        flushPendingPageViews(getDb());
      } catch (err) {
        console.warn('[Telemetry] 批量刷新 PV 统计失败:', err?.message || err);
      }
    }, PV_FLUSH_INTERVAL_MS);
    pvFlushTimer.unref?.();
  }
}

/**
 * 1. 前端错误上报：POST /api/telemetry/error
 */
router.post('/error', (req, res) => {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return res.status(415).json({ error: '仅接受 application/json 格式上报' });
  }

  const ip = getClientIp(req);
  const limit = checkIpRateLimit(errorRateMap, ip, ERROR_RATE_MAX_PER_MIN, RATE_WINDOW_MS);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.waitSec));
    return res.status(429).json({
      error: `上报过于频繁，请 ${limit.waitSec} 秒后再试`,
      retryAfterSec: limit.waitSec,
    });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: '无效的 JSON 上报载荷' });
  }

  const message = String(req.body.message || '').trim().slice(0, MAX_MESSAGE_CHARS);
  if (!message) {
    return res.status(400).json({ error: '错误信息不能为空' });
  }

  const stack = truncateUtf8Bytes(String(req.body.stack || '').trim(), MAX_STACK_BYTES);
  const source = sanitizeSource(req.body.source);
  const route = sanitizeRoute(req.body.route);
  const uaFamily = extractUaFamily(req.headers['user-agent']);
  const fingerprint = computeErrorFingerprint({ message, stack, source });

  const db = getDb();
  db.prepare(
    `INSERT INTO client_errors (fingerprint, message, stack, source, route, ua_family, count, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, NULL)
     ON CONFLICT(fingerprint) DO UPDATE SET
       count = client_errors.count + 1,
       stack = CASE WHEN excluded.stack != '' THEN excluded.stack ELSE client_errors.stack END,
       route = excluded.route,
       ua_family = excluded.ua_family,
       resolved_at = NULL,
       last_seen = datetime('now', '+8 hours')`
  ).run(fingerprint, message, stack, source, route, uaFamily);

  const now = Date.now();
  if (now - lastOpportunisticCleanupMs > 3600 * 1000) {
    lastOpportunisticCleanupMs = now;
    try {
      cleanupOldClientErrors(db);
    } catch {
      // ignore cleanup failures
    }
  }

  return res.status(202).json({ ok: true, fingerprint });
});

/**
 * 2. 无 Cookie / 不存 IP 的自托管访问统计：POST /api/telemetry/pv
 * - 用每日轮换的内存随机盐计算 HMAC(当日盐, IP + UA) 在内存里去重 UV，盐与指纹绝不落库
 * - 先在进程内攒批，每 60 秒或进程退出前写入 page_views_daily
 */
router.post('/pv', (req, res) => {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return res.status(415).json({ error: '仅接受 application/json 格式上报' });
  }

  const ip = getClientIp(req);
  const limit = checkIpRateLimit(pvRateMap, ip, PV_RATE_MAX_PER_MIN, RATE_WINDOW_MS);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.waitSec));
    return res.status(429).json({ error: '访问统计上报过于频繁' });
  }

  const route = normalizePvRoute(req.body?.route);
  const day = beijingDateString();
  const salt = ensureDailySalt(day);
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const visitorHash = crypto
    .createHmac('sha256', salt)
    .update(`${ip}|${ua}`, 'utf8')
    .digest('hex')
    .slice(0, 16);

  bumpPendingPv(day, route, visitorHash);
  bumpPendingPv(day, '__site__', visitorHash);

  return res.status(202).json({ ok: true, route });
});

/**
 * 3. 站长控制台「📈 数据」聚合接口：GET /api/telemetry/admin/analytics
 */
router.get('/admin/analytics', requireAdmin, (_req, res) => {
  const db = getDb();
  flushPendingPageViews(db);

  const today = beijingDateString();
  const days30 = [];
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (let i = 29; i >= 0; i -= 1) {
    days30.push(new Date(todayMs - i * 86400000).toISOString().slice(0, 10));
  }
  const startDay = days30[0];

  const pvRows = db
    .prepare(
      `SELECT day, route, views, uniques
       FROM page_views_daily
       WHERE day >= ?`
    )
    .all(startDay);

  const dayMap = new Map(days30.map((d) => [d, { day: d, views: 0, uniques: 0, _hasSite: false }]));
  const routeAgg = new Map();

  for (const r of pvRows) {
    const slot = dayMap.get(r.day);
    if (r.route === '__site__') {
      if (slot) {
        slot.uniques = Number(r.uniques || 0);
        slot._hasSite = true;
      }
      continue;
    }
    const v = Number(r.views || 0);
    const u = Number(r.uniques || 0);
    if (slot) {
      slot.views += v;
      if (!slot._hasSite) {
        slot.uniques = Math.max(slot.uniques, u);
      }
    }
    const prev = routeAgg.get(r.route) || { route: r.route, views: 0, uniques: 0 };
    prev.views += v;
    prev.uniques += u;
    routeAgg.set(r.route, prev);
  }

  const dailySeries = days30.map((d) => {
    const it = dayMap.get(d);
    return { day: it.day, views: it.views, uniques: it.uniques };
  });

  const totalViews30d = dailySeries.reduce((s, d) => s + d.views, 0);
  const totalUniques30d = dailySeries.reduce((s, d) => s + d.uniques, 0);
  const todayItem = dailySeries[dailySeries.length - 1] || { views: 0, uniques: 0 };

  const topRoutes = Array.from(routeAgg.values())
    .sort((a, b) => b.views - a.views || b.uniques - a.uniques)
    .slice(0, 12);

  // 游戏游玩 Top 10（近 30 天 game_plays + 总 play_count）
  const topGames = db
    .prepare(
      `SELECT g.slug, g.title, g.genre, g.play_count,
              COALESCE(p.recent_plays, 0) AS plays_30d
       FROM games g
       LEFT JOIN (
         SELECT game_id, COUNT(*) AS recent_plays
         FROM game_plays
         WHERE day >= ?
         GROUP BY game_id
       ) p ON p.game_id = g.id
       WHERE g.deleted_at IS NULL AND g.status = 'published'
       ORDER BY plays_30d DESC, g.play_count DESC, g.id ASC
       LIMIT 10`
    )
    .all(startDay)
    .map((g) => ({
      slug: g.slug,
      title: g.title,
      genre: g.genre,
      plays30d: Number(g.plays_30d || 0),
      totalPlays: Number(g.play_count || 0),
    }));

  // 作品浏览 Top 10
  const topWorks = db
    .prepare(
      `SELECT id, title, kind, views, likes
       FROM works
       WHERE deleted_at IS NULL
       ORDER BY views DESC, likes DESC, id DESC
       LIMIT 10`
    )
    .all()
    .map((w) => ({
      id: Number(w.id),
      title: w.title,
      kind: w.kind,
      views: Number(w.views || 0),
      likes: Number(w.likes || 0),
    }));

  // 新注册用户数（排除临时游客）
  const day7 = days30[days30.length - 7] || startDay;
  const newUsers7d =
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM users
         WHERE COALESCE(is_guest, 0) = 0 AND substr(created_at, 1, 10) >= ?`
      )
      .get(day7)?.c || 0;
  const newUsers30d =
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM users
         WHERE COALESCE(is_guest, 0) = 0 AND substr(created_at, 1, 10) >= ?`
      )
      .get(startDay)?.c || 0;
  const totalUsers =
    db.prepare('SELECT COUNT(*) AS c FROM users WHERE COALESCE(is_guest, 0) = 0').get()?.c || 0;

  // 前端错误 Top 10（未处理优先，按发生次数降序）
  const unresolvedErrors =
    db.prepare('SELECT COUNT(*) AS c FROM client_errors WHERE resolved_at IS NULL').get()?.c || 0;
  const errors = db
    .prepare(
      `SELECT fingerprint, message, stack, source, route, ua_family, count, resolved_at, first_seen, last_seen
       FROM client_errors
       ORDER BY CASE WHEN resolved_at IS NULL THEN 0 ELSE 1 END ASC, count DESC, last_seen DESC
       LIMIT 10`
    )
    .all();

  return res.json({
    summary: {
      totalViews30d,
      totalUniques30d,
      todayViews: todayItem.views,
      todayUniques: todayItem.uniques,
      newUsers7d,
      newUsers30d,
      totalUsers,
      unresolvedErrors,
    },
    dailySeries,
    topRoutes,
    topGames,
    topWorks,
    errors,
  });
});

/**
 * 4. 站长标记 / 重开前端错误：POST /api/telemetry/admin/errors/:fingerprint/resolve
 */
router.post('/admin/errors/:fingerprint/resolve', requireAdmin, (req, res) => {
  const fp = String(req.params.fingerprint || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(fp)) {
    return res.status(400).json({ error: '无效的错误指纹' });
  }
  const resolved = req.body?.resolved !== false;
  const db = getDb();
  const info = resolved
    ? db
        .prepare("UPDATE client_errors SET resolved_at = datetime('now', '+8 hours') WHERE fingerprint = ?")
        .run(fp)
    : db.prepare('UPDATE client_errors SET resolved_at = NULL WHERE fingerprint = ?').run(fp);

  if (!info.changes) {
    return res.status(404).json({ error: '未找到对应的错误记录' });
  }
  const row = db.prepare('SELECT * FROM client_errors WHERE fingerprint = ?').get(fp);
  return res.json({ ok: true, error: row });
});

export default router;
