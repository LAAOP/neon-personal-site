import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { ROOT_DIR } from '../config.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { COMPRESSIBLE_MIME_MAP, sendCompressedFile } from '../middleware/compress.js';
import {
  checkIpRateLimit,
  clientFingerprint,
  validateAndSanitizeImageBuffer,
} from '../utils/security.js';
import { notifyUser } from '../utils/notifications.js';
import {
  ALLOWED_PLAY_EXTENSIONS,
  BUILTIN_GAMES_DIR,
  PLAY_SECURITY_CSP,
  RESERVED_GAME_SLUGS,
  SLUG_REGEX,
  UPLOADED_GAMES_DIR,
  VALID_ASPECTS,
  VALID_GENRES,
  VALID_SCORE_ORDERS,
  VALID_STATUSES,
  beijingDateString,
  beijingIsoWeekString,
  computeDailySeed,
  escapeHtmlServer,
  isoWeekDateRange,
  lintGameHtml,
  normalizeAchievements,
  normalizeControls,
  normalizeMultiplayerMeta,
  normalizeTags,
  pickDailyFeaturedGame,
  sanitizeEntryFile,
} from '../utils/arcade.js';
import arcadeRoomsRouter, { scheduleArcadeRoomCleanup } from './arcade-rooms.js';
import arcadeRetroRouter, { scheduleRetroRoomCleanup } from './arcade-retro.js';

const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');
const MAX_HTML_BYTES = 3 * 1024 * 1024; // 3 MB
const MAX_SAVE_BYTES = 64 * 1024; // 64 KB
const MIN_SCORE_DURATION_MS = 3000;
const SLOT_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;
const LEADERBOARD_NOTICE = '娱乐榜单（前端计分，不做强防作弊）';

const scoreRateMap = new Map();
const achievementRateMap = new Map();

function computeAchievementPlayerBase(db, gameRow) {
  const distinctAchievers = db
    .prepare('SELECT COUNT(DISTINCT user_id) AS c FROM game_achievements WHERE game_id = ?')
    .get(gameRow.id)?.c || 0;
  const distinctScorers = db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE('u:' || CAST(user_id AS TEXT), 'g:' || lower(trim(nickname)))) AS c
       FROM game_scores WHERE game_id = ?`
    )
    .get(gameRow.id)?.c || 0;
  const distinctPlays = db
    .prepare('SELECT COUNT(DISTINCT fingerprint) AS c FROM game_plays WHERE game_id = ?')
    .get(gameRow.id)?.c || 0;
  return Math.max(1, distinctAchievers, distinctScorers, distinctPlays, Number(gameRow.play_count || 0));
}

/**
 * 按玩家身份（COALESCE(user_id, nickname)）去重排行榜：每人仅保留最佳一条（按 score_order 取高/低），再全局排序
 */
function queryDeduplicatedScores(
  db,
  { gameId, mode = null, weekAgo = null, scoreOrder = 'desc', limit = 10 }
) {
  const orderDir = scoreOrder === 'asc' ? 'ASC' : 'DESC';
  const where = ['game_id = ?'];
  const params = [gameId];
  if (mode) {
    where.push('mode = ?');
    params.push(mode);
  }
  if (weekAgo) {
    where.push('created_at >= ?');
    params.push(weekAgo);
  }

  return db
    .prepare(
      `WITH ranked AS (
         SELECT id, user_id, nickname, score, mode, duration_ms, created_at,
                ROW_NUMBER() OVER (
                  PARTITION BY COALESCE('u:' || CAST(user_id AS TEXT), 'g:' || lower(trim(nickname)))
                  ORDER BY score ${orderDir}, created_at ASC, id ASC
                ) AS rn
         FROM game_scores
         WHERE ${where.join(' AND ')}
       )
       SELECT r.id, r.user_id, r.nickname, r.score, r.mode, r.duration_ms, r.created_at,
              CASE WHEN u.id IS NOT NULL AND COALESCE(u.is_guest, 0) = 0 AND COALESCE(u.profile_public, 1) = 1
                   THEN u.username ELSE NULL END AS username
       FROM ranked r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.rn = 1
       ORDER BY r.score ${orderDir}, r.created_at ASC, r.id ASC
       LIMIT ?`
    )
    .all(...params, limit);
}

/**
 * 基于按玩家去重后的最佳成绩表，计算指定分数/ID 在同模式下的全局名次
 */
function computeDeduplicatedRank(db, { gameId, mode = 'default', scoreOrder = 'desc', score, rowId }) {
  const orderDir = scoreOrder === 'asc' ? 'ASC' : 'DESC';
  const cmp = scoreOrder === 'asc' ? '<' : '>';
  const better = db
    .prepare(
      `WITH ranked AS (
         SELECT id, score,
                ROW_NUMBER() OVER (
                  PARTITION BY COALESCE('u:' || CAST(user_id AS TEXT), 'g:' || lower(trim(nickname)))
                  ORDER BY score ${orderDir}, created_at ASC, id ASC
                ) AS rn
         FROM game_scores
         WHERE game_id = ? AND mode = ?
       )
       SELECT COUNT(*) AS c
       FROM ranked
       WHERE rn = 1 AND (score ${cmp} ? OR (score = ? AND id < ?))`
    )
    .get(gameId, mode, score, score, rowId).c;
  return better + 1;
}

function beijingToday() {
  return beijingDateString();
}

/**
 * 周赛榜聚合查询：从同一周（ISO 周 YYYY-Www）的每日挑战成绩 (daily:YYYY-MM-DD) 聚合得出，无需重复提交
 */
function queryWeeklyChallengeScores(db, { gameId, weekStr, scoreOrder = 'desc', limit = 50 }) {
  const dates = isoWeekDateRange(weekStr);
  if (!dates || !dates.length) return [];
  const dailyModes = dates.map((d) => `daily:${d}`);
  const placeholders = dailyModes.map(() => '?').join(', ');
  const isAsc = scoreOrder === 'asc';
  const orderDir = isAsc ? 'ASC' : 'DESC';
  const aggExpr = isAsc ? 'MIN(score)' : 'SUM(score)';

  return db
    .prepare(
      `WITH per_day AS (
         SELECT id, user_id, nickname, score, mode, duration_ms, created_at,
                COALESCE('u:' || CAST(user_id AS TEXT), 'g:' || lower(trim(nickname))) AS player_key,
                ROW_NUMBER() OVER (
                  PARTITION BY COALESCE('u:' || CAST(user_id AS TEXT), 'g:' || lower(trim(nickname))), mode
                  ORDER BY score ${orderDir}, created_at ASC, id ASC
                ) AS rn
         FROM game_scores
         WHERE game_id = ? AND mode IN (${placeholders})
       ),
       weekly AS (
         SELECT player_key,
                MAX(user_id) AS user_id,
                MAX(nickname) AS nickname,
                ${aggExpr} AS score,
                COUNT(*) AS days_played,
                SUM(duration_ms) AS duration_ms,
                MAX(created_at) AS created_at,
                MIN(id) AS id
         FROM per_day
         WHERE rn = 1
         GROUP BY player_key
       )
       SELECT w.id, w.user_id, w.nickname, w.score, w.days_played, w.duration_ms, w.created_at,
              CASE WHEN u.id IS NOT NULL AND COALESCE(u.is_guest, 0) = 0 AND COALESCE(u.profile_public, 1) = 1
                   THEN u.username ELSE NULL END AS username
       FROM weekly w
       LEFT JOIN users u ON u.id = w.user_id
       ORDER BY w.score ${orderDir}, w.days_played DESC, w.created_at ASC, w.id ASC
       LIMIT ?`
    )
    .all(gameId, ...dailyModes, limit);
}

function findMyDailyBest(db, { gameId, mode, scoreOrder, userId }) {
  if (!userId) return null;
  const orderDir = scoreOrder === 'asc' ? 'ASC' : 'DESC';
  const myRow = db
    .prepare(
      `SELECT id, score, duration_ms, created_at
       FROM game_scores
       WHERE game_id = ? AND user_id = ? AND mode = ?
       ORDER BY score ${orderDir}, created_at ASC, id ASC
       LIMIT 1`
    )
    .get(gameId, userId, mode);
  if (!myRow) return null;
  return {
    score: myRow.score,
    rank: computeDeduplicatedRank(db, {
      gameId,
      mode,
      scoreOrder,
      score: myRow.score,
      rowId: myRow.id,
    }),
    created_at: myRow.created_at,
  };
}

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function hydrateGame(row) {
  if (!row) return null;
  const tags = safeJsonParse(row.tags, []);
  const controls = safeJsonParse(row.controls_json, []);
  const achievements = normalizeAchievements(safeJsonParse(row.achievements_json, []));
  const currentVer = Number(row.current_version || 0);
  const playUrl =
    currentVer > 0 && row.status === 'published' ? `/play/${row.slug}/v${currentVer}/` : '';
  const mp = normalizeMultiplayerMeta(row);

  const creator = row.ai_credit || 'Gemini';

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle_en: row.subtitle_en || '',
    summary: row.summary || '',
    description_md: row.description_md || '',
    genre: row.genre,
    tags: Array.isArray(tags) ? tags : [],
    controls: Array.isArray(controls) ? controls : [],
    aspect: row.aspect || '16:9',
    supports_touch: Number(row.supports_touch) !== 0,
    players: row.players || '1',
    multiplayer_mode: mp.multiplayer_mode,
    min_players: mp.min_players,
    max_players: mp.max_players,
    recommended_players: mp.recommended_players,
    fixed_players: mp.fixed_players === 1,
    allow_bot_fill: mp.allow_bot_fill === 1,
    score_label: row.score_label || '分数',
    score_order: row.score_order === 'asc' ? 'asc' : 'desc',
    score_max: Number(row.score_max || 0),
    cover_url: row.cover_url || '',
    entry_file: row.entry_file || 'index.html',
    source: row.source,
    current_version: currentVer,
    status: row.status,
    featured: Number(row.featured) === 1,
    sort_order: Number(row.sort_order ?? 100),
    play_count: Number(row.play_count || 0),
    ai_credit: creator,
    creator,
    admin_edited: Number(row.admin_edited || 0) === 1,
    achievements,
    supports_daily: Number(row.supports_daily || 0) === 1,
    playUrl,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function findGameBySlug(db, slug, allowNonPublished = false) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!SLUG_REGEX.test(clean)) return null;
  const row = db
    .prepare('SELECT * FROM games WHERE slug = ? AND deleted_at IS NULL')
    .get(clean);
  if (!row) return null;
  if (!allowNonPublished && row.status !== 'published') return null;
  return row;
}

function saveCoverDataUrl(slug, dataUrl) {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || '').trim());
  if (!match) {
    throw new Error('仅支持有效的 Base64 图片 dataURL');
  }
  const rawBuf = Buffer.from(match[1], 'base64');
  if (rawBuf.length > 5 * 1024 * 1024) {
    throw new Error('封面图片不能超过 5 MB');
  }
  const { ext, buffer } = validateAndSanitizeImageBuffer(rawBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `game-cover-${slug}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

function isAllowedCoverUrl(url) {
  const s = String(url || '').trim();
  if (!s) return true;
  return /^\/(uploads|images|media\/works|games)\/[^\s"'<>]+$/.test(s);
}

/* ==========================================================================
   1. 隔离游戏文件托管路由：/play/:slug/:version/*
   必须在 server.js 中挂载在 express.static(public) 之前，并覆盖全局安全头
   ========================================================================== */
export const arcadePlayRouter = Router();

function hasRawTraversal(originalUrl) {
  const pathPart = String(originalUrl || '').split('?')[0];
  if (
    pathPart.includes('\0') ||
    pathPart.includes('\\') ||
    /%5c/i.test(pathPart) ||
    /%2e%2e/i.test(pathPart) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(pathPart)
  ) {
    return true;
  }
  return false;
}

function applyPlayHeaders(res, isDraft, mime) {
  res.setHeader('Content-Security-Policy', PLAY_SECURITY_CSP);
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', isDraft ? 'no-store' : 'public, max-age=31536000, immutable');
  if (mime) {
    res.setHeader('Content-Type', mime);
  }
}

function resolvePlayTarget(db, slugParam, versionParam) {
  const slug = String(slugParam || '').trim().toLowerCase();
  const verStr = String(versionParam || '').trim();
  if (!SLUG_REGEX.test(slug)) return null;

  const game = db
    .prepare('SELECT * FROM games WHERE slug = ? AND deleted_at IS NULL')
    .get(slug);
  if (!game) return null;

  const draftMatch = /^draft-([a-f0-9]{48})$/.exec(verStr);
  const pubMatch = /^v(\d+)$/.exec(verStr);

  if (draftMatch) {
    const token = draftMatch[1];
    const verRow = db
      .prepare('SELECT * FROM game_versions WHERE game_id = ? AND preview_token = ?')
      .get(game.id, token);
    if (!verRow) return null;

    const baseDir =
      game.source === 'builtin'
        ? path.resolve(BUILTIN_GAMES_DIR, game.slug)
        : path.resolve(UPLOADED_GAMES_DIR, game.slug, `v${verRow.version}`);
    const entryFile = game.source === 'builtin' ? sanitizeEntryFile(game.entry_file) : 'index.html';
    return { game, isDraft: true, baseDir, entryFile };
  }

  if (pubMatch) {
    if (game.status !== 'published') return null;
    const verNum = Number(pubMatch[1]);
    if (!Number.isInteger(verNum) || verNum <= 0) return null;

    if (game.source === 'builtin') {
      const hasVer =
        verNum === Number(game.current_version) ||
        Boolean(
          db.prepare('SELECT 1 FROM game_versions WHERE game_id = ? AND version = ?').get(game.id, verNum)
        );
      if (!hasVer) return null;
      return {
        game,
        isDraft: false,
        baseDir: path.resolve(BUILTIN_GAMES_DIR, game.slug),
        entryFile: sanitizeEntryFile(game.entry_file),
      };
    }

    const verRow = db
      .prepare('SELECT version FROM game_versions WHERE game_id = ? AND version = ?')
      .get(game.id, verNum);
    if (!verRow) return null;

    return {
      game,
      isDraft: false,
      baseDir: path.resolve(UPLOADED_GAMES_DIR, game.slug, `v${verNum}`),
      entryFile: 'index.html',
    };
  }

  return null;
}

function servePlayFile(req, res, rawSubPath) {
  if (hasRawTraversal(req.originalUrl)) {
    return res.status(404).end();
  }

  const db = getDb();
  const target = resolvePlayTarget(db, req.params.slug, req.params.version);
  if (!target) {
    return res.status(404).end();
  }

  let subPath = String(rawSubPath || '').trim();
  try {
    subPath = decodeURIComponent(subPath);
  } catch {
    return res.status(404).end();
  }

  if (subPath.includes('\0') || subPath.includes('\\')) {
    return res.status(404).end();
  }

  const relFile = subPath === '' || subPath === '/' ? target.entryFile : subPath.replace(/^\/+/, '');
  const resolvedBase = path.resolve(target.baseDir);
  const resolvedFile = path.resolve(resolvedBase, relFile);
  const relCheck = path.relative(resolvedBase, resolvedFile);

  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    return res.status(404).end();
  }

  const ext = path.extname(resolvedFile).toLowerCase();
  const mime = ALLOWED_PLAY_EXTENSIONS.get(ext);
  if (!mime) {
    return res.status(404).end();
  }

  let stat;
  try {
    stat = fs.statSync(resolvedFile);
  } catch {
    return res.status(404).end();
  }
  if (!stat.isFile()) {
    return res.status(404).end();
  }

  applyPlayHeaders(res, target.isDraft, mime);
  if (COMPRESSIBLE_MIME_MAP.has(ext) && !req.headers.range) {
    const handled = sendCompressedFile(req, res, resolvedFile, {
      contentType: mime,
      preserveCacheControl: true,
      mtimeMs: stat.mtimeMs,
      extraTag: target.isDraft ? 'draft' : 'pub',
    });
    if (handled) return;
  }
  return res.sendFile(resolvedFile, { dotfiles: 'deny', cacheControl: false });
}

arcadePlayRouter.get('/:slug/:version', (req, res) => {
  if (hasRawTraversal(req.originalUrl)) {
    return res.status(404).end();
  }
  const pathOnly = String(req.originalUrl || '').split('?')[0];
  if (pathOnly.endsWith('/')) {
    return servePlayFile(req, res, '');
  }
  const db = getDb();
  const target = resolvePlayTarget(db, req.params.slug, req.params.version);
  if (!target) {
    return res.status(404).end();
  }
  applyPlayHeaders(res, target.isDraft, null);
  return res.redirect(302, `/play/${target.game.slug}/${req.params.version}/`);
});

arcadePlayRouter.get('/:slug/:version/*', (req, res) => {
  return servePlayFile(req, res, req.params[0]);
});

/* ==========================================================================
   2. 游戏厅 REST API：/api/arcade
   ========================================================================== */
const router = Router();
router.use('/rooms', arcadeRoomsRouter);
router.use('/retro', arcadeRetroRouter);
scheduleArcadeRoomCleanup();
scheduleRetroRoomCleanup();

// 游戏列表（访客仅见 published，站长见全部未软删；支持 5 种排序与 tag/creator/playersMode 筛选）
router.get('/games', (req, res) => {
  const db = getDb();
  const isAdmin = Boolean(req.admin);
  const genre = String(req.query.genre || '').trim().toLowerCase();
  const tag = String(req.query.tag || '').trim().replace(/^#+/, '');
  const creator = String(req.query.creator || '').trim();
  const playersMode = String(req.query.playersMode || 'all').trim().toLowerCase();
  const q = String(req.query.q || '').trim().slice(0, 60);
  const sort = String(req.query.sort || 'popular').trim().toLowerCase();

  const where = ['deleted_at IS NULL'];
  const params = [];

  if (!isAdmin) {
    where.push("status = 'published'");
  }
  if (genre) {
    const genres = genre
      .split(',')
      .map((s) => s.trim())
      .filter((s) => VALID_GENRES.has(s));
    if (genres.length === 1) {
      where.push('genre = ?');
      params.push(genres[0]);
    } else if (genres.length > 1) {
      where.push(`genre IN (${genres.map(() => '?').join(', ')})`);
      params.push(...genres);
    }
  }
  if (creator) {
    where.push('LOWER(ai_credit) = LOWER(?)');
    params.push(creator);
  }
  if (playersMode === 'solo') {
    where.push("(multiplayer_mode IN ('solo', 'both') OR min_players <= 1)");
  } else if (playersMode === 'duel') {
    where.push("(multiplayer_mode IN ('online', 'both', 'local') AND min_players <= 2 AND max_players >= 2)");
  } else if (playersMode === 'party') {
    where.push('max_players >= 3');
  }
  if (q) {
    const like = `%${q}%`;
    where.push('(title LIKE ? OR subtitle_en LIKE ? OR summary LIKE ? OR tags LIKE ? OR slug LIKE ? OR ai_credit LIKE ?)');
    params.push(like, like, like, like, like, like);
  }

  let orderSql = 'play_count DESC, featured DESC, sort_order ASC, id DESC';
  if (sort === 'latest') {
    orderSql = 'created_at DESC, id DESC';
  } else if (sort === 'multiplayer') {
    orderSql = "(CASE WHEN multiplayer_mode IN ('online','both') THEN 1 ELSE 0 END) DESC, play_count DESC, id DESC";
  } else if (sort === 'featured') {
    orderSql = 'featured DESC, sort_order ASC, play_count DESC, id DESC';
  } else if (sort === 'name') {
    orderSql = 'title ASC, id ASC';
  }

  let rows = db
    .prepare(`SELECT * FROM games WHERE ${where.join(' AND ')} ORDER BY ${orderSql}`)
    .all(...params);

  // 按单个标签精确过滤（忽略大小写）
  if (tag) {
    const tagLower = tag.toLowerCase();
    rows = rows.filter((row) => {
      const arr = safeJsonParse(row.tags, []);
      return Array.isArray(arr) && arr.some((t) => String(t).trim().toLowerCase() === tagLower);
    });
  }

  if (sort === 'name') {
    rows.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
  }

  const uid = req.user?.id || null;
  const topDescStmt = db.prepare(
    `SELECT score, nickname, created_at FROM game_scores
     WHERE game_id = ? AND mode = 'default'
     ORDER BY score DESC, created_at ASC LIMIT 1`
  );
  const topAscStmt = db.prepare(
    `SELECT score, nickname, created_at FROM game_scores
     WHERE game_id = ? AND mode = 'default'
     ORDER BY score ASC, created_at ASC LIMIT 1`
  );
  const myDescStmt = db.prepare(
    `SELECT MAX(score) AS best FROM game_scores WHERE game_id = ? AND user_id = ? AND mode = 'default'`
  );
  const myAscStmt = db.prepare(
    `SELECT MIN(score) AS best FROM game_scores WHERE game_id = ? AND user_id = ? AND mode = 'default'`
  );
  const latestVerStmt = db.prepare(
    `SELECT version, preview_token FROM game_versions WHERE game_id = ? ORDER BY version DESC LIMIT 1`
  );

  const games = rows.map((row) => {
    const g = hydrateGame(row);
    const isAsc = g.score_order === 'asc';
    const topRow = isAsc ? topAscStmt.get(row.id) : topDescStmt.get(row.id);
    const myRow = uid ? (isAsc ? myAscStmt.get(row.id, uid) : myDescStmt.get(row.id, uid)) : null;

    const item = {
      id: g.id,
      slug: g.slug,
      title: g.title,
      subtitle_en: g.subtitle_en,
      summary: g.summary,
      genre: g.genre,
      tags: g.tags,
      controls: g.controls,
      aspect: g.aspect,
      supports_touch: g.supports_touch,
      players: g.players,
      multiplayer_mode: g.multiplayer_mode,
      min_players: g.min_players,
      max_players: g.max_players,
      recommended_players: g.recommended_players,
      fixed_players: g.fixed_players,
      allow_bot_fill: g.allow_bot_fill,
      score_label: g.score_label,
      score_order: g.score_order,
      score_max: g.score_max,
      cover_url: g.cover_url,
      source: g.source,
      current_version: g.current_version,
      featured: g.featured,
      sort_order: g.sort_order,
      play_count: g.play_count,
      ai_credit: g.ai_credit,
      creator: g.creator,
      admin_edited: g.admin_edited,
      playUrl: g.playUrl,
      topScore: topRow ? { score: topRow.score, nickname: topRow.nickname, created_at: topRow.created_at } : null,
      myBest: myRow && myRow.best !== null && myRow.best !== undefined ? Number(myRow.best) : null,
      created_at: g.created_at,
      updated_at: g.updated_at,
    };

    if (isAdmin) {
      item.status = g.status;
      const latestVer = latestVerStmt.get(row.id);
      item.latestVersion = latestVer?.version || 0;
      item.latestPreviewUrl = latestVer?.preview_token
        ? `/play/${g.slug}/draft-${latestVer.preview_token}/`
        : '';
    }
    return item;
  });

  return res.json({ games, leaderboardNotice: LEADERBOARD_NOTICE });
});

// 今日挑战全局轮换卡片（从 supports_daily=1 的已发布游戏中按 UTC+8 日期确定性轮换 1 款）
router.get('/daily-challenge', (req, res) => {
  const db = getDb();
  const date = beijingToday();
  const week = beijingIsoWeekString(date);
  const dailyRows = db
    .prepare(
      `SELECT * FROM games
       WHERE deleted_at IS NULL AND status = 'published' AND COALESCE(supports_daily, 0) = 1
       ORDER BY slug ASC`
    )
    .all();

  const chosen = pickDailyFeaturedGame(dailyRows, date);
  if (!chosen) {
    return res.json({ date, week, challenge: null, leaderboardNotice: LEADERBOARD_NOTICE });
  }

  const mode = `daily:${date}`;
  const seed = computeDailySeed(chosen.slug, date);
  const top10 = queryDeduplicatedScores(db, {
    gameId: chosen.id,
    mode,
    scoreOrder: chosen.score_order,
    limit: 10,
  });
  const myBest = findMyDailyBest(db, {
    gameId: chosen.id,
    mode,
    scoreOrder: chosen.score_order,
    userId: req.user?.id || null,
  });

  return res.json({
    date,
    week,
    challenge: {
      date,
      week,
      seed,
      mode,
      game: hydrateGame(chosen),
      top10,
      myBest,
      totalDailyGames: dailyRows.length,
    },
    leaderboardNotice: LEADERBOARD_NOTICE,
  });
});

// 单款游戏的每日挑战种子与今日榜：GET /api/arcade/games/:slug/daily
router.get('/games/:slug/daily', (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在或尚未发布' });
  }
  const date = beijingToday();
  const week = beijingIsoWeekString(date);
  const seed = computeDailySeed(row.slug, date);
  const mode = `daily:${date}`;
  const top10 = queryDeduplicatedScores(db, {
    gameId: row.id,
    mode,
    scoreOrder: row.score_order,
    limit: 10,
  });
  const myBest = findMyDailyBest(db, {
    gameId: row.id,
    mode,
    scoreOrder: row.score_order,
    userId: req.user?.id || null,
  });

  return res.json({
    date,
    week,
    seed,
    mode,
    slug: row.slug,
    supportsDaily: Number(row.supports_daily || 0) === 1,
    top10,
    myBest,
    leaderboardNotice: LEADERBOARD_NOTICE,
  });
});

// 本周周赛榜（优先展示本周每日挑战聚合周榜 weekly:YYYY-Www；若本周尚无每日挑战成绩则回退到本周常规热门前 3 名）
router.get('/weekly-highlight', (_req, res) => {
  const db = getDb();
  const today = beijingToday();
  const week = beijingIsoWeekString(today);
  const weekDates = isoWeekDateRange(week) || [today];
  const dailyModes = weekDates.map((d) => `daily:${d}`);
  const modePlaceholders = dailyModes.map(() => '?').join(', ');

  // 1. 优先查本周每日挑战最热门的游戏并按周聚合前 3 名
  const hottestWeekly = db
    .prepare(
      `SELECT g.id, g.slug, g.title, g.genre, g.cover_url, g.score_label, g.score_order,
              COUNT(s.id) AS weekly_entries
       FROM games g
       INNER JOIN game_scores s ON s.game_id = g.id AND s.mode IN (${modePlaceholders})
       WHERE g.deleted_at IS NULL AND g.status = 'published'
       GROUP BY g.id
       ORDER BY weekly_entries DESC, g.play_count DESC, g.id ASC
       LIMIT 1`
    )
    .get(...dailyModes);

  if (hottestWeekly) {
    const weeklyTop3 = queryWeeklyChallengeScores(db, {
      gameId: hottestWeekly.id,
      weekStr: week,
      scoreOrder: hottestWeekly.score_order,
      limit: 3,
    });
    if (weeklyTop3.length) {
      return res.json({
        highlight: {
          isWeeklyChallenge: true,
          week,
          mode: `weekly:${week}`,
          game: {
            slug: hottestWeekly.slug,
            title: hottestWeekly.title,
            genre: hottestWeekly.genre,
            cover_url: hottestWeekly.cover_url || '',
            score_label: hottestWeekly.score_label || '分数',
            score_order: hottestWeekly.score_order || 'desc',
            weeklyEntries: Number(hottestWeekly.weekly_entries || 0),
          },
          top3: weeklyTop3,
        },
        leaderboardNotice: LEADERBOARD_NOTICE,
      });
    }
  }

  // 2. 若本周暂无每日挑战成绩，兼容回退到近 7 天常规热门榜单前 3 名
  const weekAgo = new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  const hottest = db
    .prepare(
      `SELECT g.id, g.slug, g.title, g.genre, g.cover_url, g.score_label, g.score_order,
              COUNT(s.id) AS weekly_entries
       FROM games g
       INNER JOIN game_scores s ON s.game_id = g.id AND s.created_at >= ? AND s.mode = 'default'
       WHERE g.deleted_at IS NULL AND g.status = 'published'
       GROUP BY g.id
       ORDER BY weekly_entries DESC, g.play_count DESC, g.id ASC
       LIMIT 1`
    )
    .get(weekAgo);

  if (!hottest) {
    return res.json({ highlight: null, week, leaderboardNotice: LEADERBOARD_NOTICE });
  }

  const top3 = queryDeduplicatedScores(db, {
    gameId: hottest.id,
    mode: 'default',
    weekAgo,
    scoreOrder: hottest.score_order,
    limit: 3,
  });

  if (!top3.length) {
    return res.json({ highlight: null, week, leaderboardNotice: LEADERBOARD_NOTICE });
  }

  return res.json({
    highlight: {
      isWeeklyChallenge: false,
      week,
      mode: 'default',
      game: {
        slug: hottest.slug,
        title: hottest.title,
        genre: hottest.genre,
        cover_url: hottest.cover_url || '',
        score_label: hottest.score_label || '分数',
        score_order: hottest.score_order || 'desc',
        weeklyEntries: Number(hottest.weekly_entries || 0),
      },
      top3,
    },
    leaderboardNotice: LEADERBOARD_NOTICE,
  });
});

// 游戏详情（controls、playUrl、前 10 排行、我的最佳；站长额外拿版本历史）
router.get('/games/:slug', (req, res) => {
  const db = getDb();
  const isAdmin = Boolean(req.admin);
  const row = findGameBySlug(db, req.params.slug, isAdmin);
  if (!row) {
    return res.status(404).json({ error: '游戏不存在或尚未发布' });
  }

  const game = hydrateGame(row);
  const orderDir = game.score_order === 'asc' ? 'ASC' : 'DESC';

  const leaderboard = queryDeduplicatedScores(db, {
    gameId: row.id,
    mode: 'default',
    scoreOrder: game.score_order,
    limit: 10,
  });

  let myBest = null;
  if (req.user) {
    const myRow = db
      .prepare(
        `SELECT id, score, duration_ms, created_at
         FROM game_scores
         WHERE game_id = ? AND user_id = ? AND mode = 'default'
         ORDER BY score ${orderDir}, created_at ASC, id ASC
         LIMIT 1`
      )
      .get(row.id, req.user.id);
    if (myRow) {
      myBest = {
        score: myRow.score,
        rank: computeDeduplicatedRank(db, {
          gameId: row.id,
          mode: 'default',
          scoreOrder: game.score_order,
          score: myRow.score,
          rowId: myRow.id,
        }),
        created_at: myRow.created_at,
      };
    }
  }

  const payload = {
    game,
    controls: game.controls,
    playUrl: game.playUrl,
    leaderboard,
    myBest,
    leaderboardNotice: LEADERBOARD_NOTICE,
  };

  if (isAdmin) {
    const vers = db
      .prepare('SELECT * FROM game_versions WHERE game_id = ? ORDER BY version DESC')
      .all(row.id);
    payload.versions = vers.map((v) => ({
      id: v.id,
      version: v.version,
      size_bytes: v.size_bytes,
      sha256: v.sha256,
      changelog: v.changelog,
      gen_prompt: v.gen_prompt,
      previewUrl: v.preview_token ? `/play/${game.slug}/draft-${v.preview_token}/` : '',
      lint: safeJsonParse(v.lint_report, null),
      created_at: v.created_at,
    }));
  }

  return res.json(payload);
});

// 游玩计数（按指纹 + 天去重）
router.post('/games/:slug/play', (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const fp = clientFingerprint(req);
  const day = beijingToday();
  const info = db
    .prepare('INSERT OR IGNORE INTO game_plays (game_id, fingerprint, day) VALUES (?, ?, ?)')
    .run(row.id, fp, day);

  if (info.changes > 0) {
    db.prepare('UPDATE games SET play_count = play_count + 1 WHERE id = ?').run(row.id);
  }

  const updated = db.prepare('SELECT play_count FROM games WHERE id = ?').get(row.id);
  return res.json({ ok: true, counted: info.changes > 0, playCount: updated?.play_count || 0 });
});

// 提交成绩（前端计算的娱乐榜单，不做强防作弊；支持游客昵称与登录用户，含基本合理性校验与 6 次/分限流）
router.post('/games/:slug/scores', (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在或尚未发布' });
  }

  const fp = clientFingerprint(req);
  const limitCheck = checkIpRateLimit(scoreRateMap, `${fp}:${row.id}`, 6, 60 * 1000);
  if (!limitCheck.allowed) {
    return res
      .status(429)
      .json({ error: `提交过于频繁，请 ${limitCheck.waitSec} 秒后再试`, retryAfterSec: limitCheck.waitSec });
  }

  // 校验昵称（登录用户直接用账号昵称；未登录游客必须带 ≤16 字昵称，均进行 escapeHtml 处理）
  let userId = null;
  let nickname = '';
  if (req.user) {
    userId = req.user.id;
    nickname = escapeHtmlServer(String(req.user.nickname || req.user.username || '玩家').trim().slice(0, 16));
  } else {
    const rawNick = String(req.body?.nickname || '').trim();
    if (!rawNick) {
      return res.status(400).json({ error: '游客提交成绩必须填写昵称（不超过 16 字）' });
    }
    if (rawNick.length > 16) {
      return res.status(400).json({ error: '昵称不能超过 16 个字符' });
    }
    nickname = escapeHtmlServer(rawNick);
  }

  // 校验分数
  const rawScore = req.body?.score;
  if (rawScore === undefined || rawScore === null || rawScore === '' || typeof rawScore === 'boolean') {
    return res.status(400).json({ error: '分数必须是大于等于 0 的整数' });
  }
  const score = Number(rawScore);
  if (!Number.isSafeInteger(score) || score < 0) {
    return res.status(400).json({ error: '分数必须是大于等于 0 的整数' });
  }
  const scoreMax = Number(row.score_max || 0);
  if (scoreMax > 0 && score > scoreMax) {
    return res.status(400).json({ error: `分数超出本游戏合理上限（最大 ${scoreMax}）` });
  }

  // 校验对局时长
  const durationMs = Number(req.body?.duration_ms);
  if (!Number.isFinite(durationMs) || durationMs < MIN_SCORE_DURATION_MS) {
    return res.status(400).json({ error: `对局时长过短（至少 ${MIN_SCORE_DURATION_MS}ms），成绩未计入` });
  }
  const safeDuration = Math.min(Math.round(durationMs), 24 * 3600 * 1000);

  const modeRaw = String(req.body?.mode || 'default').trim().slice(0, 24);
  if (modeRaw.startsWith('weekly:')) {
    return res.status(400).json({ error: '周赛榜由每日挑战成绩自动聚合，无需重复提交' });
  }

  let mode = 'default';
  let isDailyMode = false;
  if (modeRaw.startsWith('daily:')) {
    const dm = /^daily:(\d{4}-\d{2}-\d{2})$/.exec(modeRaw);
    if (!dm) {
      return res.status(400).json({ error: '每日挑战模式格式无效，应为 daily:YYYY-MM-DD' });
    }
    const today = beijingToday();
    if (dm[1] !== today) {
      return res.status(400).json({ error: `仅允许提交今日（${today}）的每日挑战成绩` });
    }
    mode = modeRaw;
    isDailyMode = true;
  } else if (/^[a-zA-Z0-9_-]{1,24}$/.test(modeRaw)) {
    mode = modeRaw;
  }

  const isAsc = row.score_order === 'asc';

  // 若提交的是每日挑战成绩，先记录当前周赛榜首以便检测「周榜第一被超越」通知
  const currentWeek = isDailyMode ? beijingIsoWeekString(mode.slice(6)) : '';
  const prevWeeklyLeader = isDailyMode
    ? queryWeeklyChallengeScores(db, {
        gameId: row.id,
        weekStr: currentWeek,
        scoreOrder: isAsc ? 'asc' : 'desc',
        limit: 1,
      })[0] || null
    : null;

  const checkWeeklyOvertakeAndNotify = () => {
    if (!isDailyMode || !prevWeeklyLeader?.user_id) return;
    const nextLeader =
      queryWeeklyChallengeScores(db, {
        gameId: row.id,
        weekStr: currentWeek,
        scoreOrder: isAsc ? 'asc' : 'desc',
        limit: 1,
      })[0] || null;
    if (
      nextLeader &&
      Number(nextLeader.user_id || 0) !== Number(prevWeeklyLeader.user_id) &&
      Number(prevWeeklyLeader.user_id) !== Number(userId || 0)
    ) {
      notifyUser(db, {
        userId: prevWeeklyLeader.user_id,
        kind: 'weekly_overtaken',
        title: '🏆 你的周赛榜首被超越！',
        body: `${nickname} 在《${row.title}》(${currentWeek}) 夺得了周赛第一名`,
        link: `#arcade/${row.slug}`,
        payload: { slug: row.slug, week: currentWeek },
      });
    }
  };

  // 每日挑战模式：每人每天仅保留最佳一条成绩（更优则覆盖，否则保留原最佳）
  if (isDailyMode) {
    const existingDaily = userId
      ? db
          .prepare(
            `SELECT * FROM game_scores
             WHERE game_id = ? AND user_id = ? AND mode = ?
             ORDER BY score ${isAsc ? 'ASC' : 'DESC'}, created_at ASC, id ASC
             LIMIT 1`
          )
          .get(row.id, userId, mode)
      : db
          .prepare(
            `SELECT * FROM game_scores
             WHERE game_id = ? AND user_id IS NULL AND lower(trim(nickname)) = lower(trim(?)) AND mode = ?
             ORDER BY score ${isAsc ? 'ASC' : 'DESC'}, created_at ASC, id ASC
             LIMIT 1`
          )
          .get(row.id, nickname, mode);

    if (existingDaily) {
      const isBetter = isAsc ? score < Number(existingDaily.score) : score > Number(existingDaily.score);
      let activeRow = existingDaily;
      if (isBetter) {
        db.prepare(
          `UPDATE game_scores
           SET score = ?, duration_ms = ?, nickname = ?, created_at = datetime('now', '+8 hours')
           WHERE id = ?`
        ).run(score, safeDuration, nickname, existingDaily.id);
        activeRow = db.prepare('SELECT * FROM game_scores WHERE id = ?').get(existingDaily.id);
        checkWeeklyOvertakeAndNotify();
      }
      const rank = computeDeduplicatedRank(db, {
        gameId: row.id,
        mode,
        scoreOrder: isAsc ? 'asc' : 'desc',
        score: Number(activeRow.score),
        rowId: Number(activeRow.id),
      });
      return res.status(200).json({
        score: activeRow,
        rank,
        isNewBest: isBetter,
        personalBest: Number(activeRow.score),
        mode,
        leaderboardNotice: LEADERBOARD_NOTICE,
      });
    }
  }

  const priorRow = userId
    ? db
        .prepare(
          `SELECT ${isAsc ? 'MIN' : 'MAX'}(score) AS best FROM game_scores
           WHERE game_id = ? AND user_id = ? AND mode = ?`
        )
        .get(row.id, userId, mode)
    : db
        .prepare(
          `SELECT ${isAsc ? 'MIN' : 'MAX'}(score) AS best FROM game_scores
           WHERE game_id = ? AND user_id IS NULL AND nickname = ? AND mode = ?`
        )
        .get(row.id, nickname, mode);
  const priorBest =
    priorRow && priorRow.best !== null && priorRow.best !== undefined ? Number(priorRow.best) : null;

  const info = db
    .prepare(
      `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(row.id, userId, nickname, score, mode, safeDuration);

  const insertedId = Number(info.lastInsertRowid);
  const inserted = db.prepare('SELECT * FROM game_scores WHERE id = ?').get(insertedId);
  if (isDailyMode) {
    checkWeeklyOvertakeAndNotify();
  }

  const rank = computeDeduplicatedRank(db, {
    gameId: row.id,
    mode,
    scoreOrder: isAsc ? 'asc' : 'desc',
    score,
    rowId: insertedId,
  });
  const isNewBest =
    priorBest === null || (isAsc ? score < priorBest : score > priorBest);
  const personalBest = isNewBest ? score : priorBest;

  return res.status(201).json({
    score: inserted,
    rank,
    isNewBest,
    personalBest,
    mode,
    leaderboardNotice: LEADERBOARD_NOTICE,
  });
});

// 排行榜查询（支持 mode=default | daily:YYYY-MM-DD | weekly:YYYY-Www 与 range=all|week|daily|weekly）
router.get('/games/:slug/scores', (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const rangeRaw = String(req.query.range || 'all').trim().toLowerCase();
  let modeRaw = String(req.query.mode || '').trim().slice(0, 24);
  if (!modeRaw) {
    if (rangeRaw === 'daily') modeRaw = `daily:${beijingToday()}`;
    else if (rangeRaw === 'weekly') modeRaw = `weekly:${beijingIsoWeekString()}`;
    else modeRaw = 'default';
  }

  // 周赛聚合榜（由同周每日挑战成绩聚合得出）
  const weeklyMatch = /^weekly:(\d{4}-W\d{2})$/.exec(modeRaw);
  if (weeklyMatch) {
    const weekStr = weeklyMatch[1];
    const scores = queryWeeklyChallengeScores(db, {
      gameId: row.id,
      weekStr,
      scoreOrder: row.score_order,
      limit: 50,
    });
    return res.json({
      scores,
      mode: modeRaw,
      week: weekStr,
      range: 'weekly',
      scoreLabel: row.score_label || '分数',
      scoreOrder: row.score_order === 'asc' ? 'asc' : 'desc',
      leaderboardNotice: LEADERBOARD_NOTICE,
    });
  }

  const mode =
    /^daily:\d{4}-\d{2}-\d{2}$/.test(modeRaw) || /^[a-zA-Z0-9_-]{1,24}$/.test(modeRaw)
      ? modeRaw
      : 'default';
  const range = rangeRaw === 'week' ? 'week' : mode.startsWith('daily:') ? 'daily' : 'all';
  const weekAgo =
    range === 'week'
      ? new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19)
      : null;

  const scores = queryDeduplicatedScores(db, {
    gameId: row.id,
    mode,
    weekAgo,
    scoreOrder: row.score_order,
    limit: 50,
  });

  return res.json({
    scores,
    mode,
    range,
    scoreLabel: row.score_label || '分数',
    scoreOrder: row.score_order === 'asc' ? 'asc' : 'desc',
    leaderboardNotice: LEADERBOARD_NOTICE,
  });
});

// 游戏成就列表查询（公开；含当前用户是否已解锁与全站解锁率，未解锁隐藏成就脱敏为 ???）
router.get('/games/:slug/achievements', (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const whitelist = normalizeAchievements(safeJsonParse(row.achievements_json, []));
  const playerBase = computeAchievementPlayerBase(db, row);

  const countRows = db
    .prepare(
      'SELECT ach_id, COUNT(*) AS cnt FROM game_achievements WHERE game_id = ? GROUP BY ach_id'
    )
    .all(row.id);
  const countMap = new Map(countRows.map((r) => [r.ach_id, Number(r.cnt || 0)]));

  const myMap = new Map();
  if (req.user) {
    const mine = db
      .prepare('SELECT ach_id, unlocked_at FROM game_achievements WHERE game_id = ? AND user_id = ?')
      .all(row.id, req.user.id);
    for (const m of mine) {
      myMap.set(m.ach_id, m.unlocked_at);
    }
  }

  let unlockedCount = 0;
  const achievements = whitelist.map((def) => {
    const unlockedAt = myMap.get(def.id) || null;
    const unlocked = Boolean(unlockedAt);
    if (unlocked) unlockedCount += 1;
    const cnt = countMap.get(def.id) || 0;
    const unlockRate = Number(Math.min(100, (cnt / playerBase) * 100).toFixed(1));
    const masked = def.hidden && !unlocked;
    return {
      id: def.id,
      title: masked ? '???' : def.title,
      desc: masked ? '隐藏成就，达成特定条件后揭晓' : def.desc,
      icon: masked ? '❓' : def.icon,
      hidden: def.hidden,
      unlocked,
      unlocked_at: unlockedAt,
      unlockedUsers: cnt,
      unlockRate,
    };
  });

  return res.json({
    gameSlug: row.slug,
    total: achievements.length,
    unlockedCount,
    playerBase,
    achievements,
  });
});

// 成就持久化解锁（需要登录，游客账号也支持；严格白名单校验，完全忽略客户端标题/描述，10 次/分钟限流）
router.post('/games/:slug/achievements', requireUser, (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const rate = checkIpRateLimit(
    achievementRateMap,
    `${req.user.id}:${row.id}`,
    10,
    60 * 1000
  );
  if (!rate.allowed) {
    return res.status(429).json({
      error: `成就上报过于频繁，请 ${rate.waitSec} 秒后再试`,
      retryAfterSec: rate.waitSec,
    });
  }

  const rawAchId = String(req.body?.ach_id ?? req.body?.id ?? '').trim();
  if (!rawAchId) {
    return res.status(400).json({ error: '缺少成就 ID' });
  }

  const whitelist = normalizeAchievements(safeJsonParse(row.achievements_json, []));
  const def = whitelist.find((item) => item.id === rawAchId);
  if (!def) {
    return res.status(400).json({ error: '该成就不在游戏白名单中，已拒绝入库' });
  }

  const ins = db
    .prepare(
      `INSERT OR IGNORE INTO game_achievements (game_id, user_id, ach_id, title, desc)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(row.id, req.user.id, def.id, def.title, def.desc);

  const saved = db
    .prepare(
      'SELECT ach_id, title, desc, unlocked_at FROM game_achievements WHERE game_id = ? AND user_id = ? AND ach_id = ?'
    )
    .get(row.id, req.user.id, def.id);

  const playerBase = computeAchievementPlayerBase(db, row);
  const unlockCount =
    db
      .prepare('SELECT COUNT(*) AS c FROM game_achievements WHERE game_id = ? AND ach_id = ?')
      .get(row.id, def.id)?.c || 1;
  const unlockRate = Number(Math.min(100, (unlockCount / playerBase) * 100).toFixed(1));
  const isFirstUnlock = ins.changes > 0;

  if (isFirstUnlock && unlockRate < 5) {
    notifyUser(db, {
      userId: req.user.id,
      kind: 'rare_achievement',
      title: '✨ 解锁稀有成就！',
      body: `你在《${row.title}》解锁了「${def.title}」（全站解锁率仅 ${unlockRate}%）`,
      link: `#u/${req.user.username}`,
      payload: { slug: row.slug, achId: def.id, unlockRate },
    });
  }

  const already = ins.changes === 0;
  return res.status(already ? 200 : 201).json({
    ok: true,
    already,
    achievement: {
      id: def.id,
      title: def.title,
      desc: def.desc,
      icon: def.icon,
      hidden: def.hidden,
      unlocked: true,
      unlocked_at: saved?.unlocked_at || '',
      unlockRate,
    },
  });
});

// 云存档读写（要求登录，游客账号 is_guest=1 同样支持；单槽位 ≤64KB）
router.get('/games/:slug/saves/:slot', requireUser, (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }
  const slot = String(req.params.slot || '').trim();
  if (!SLOT_REGEX.test(slot)) {
    return res.status(400).json({ error: '无效的存档槽位名称（仅允许 1–32 位字母/数字/_/-）' });
  }

  const saveRow = db
    .prepare('SELECT data_json, updated_at FROM game_saves WHERE user_id = ? AND game_id = ? AND slot = ?')
    .get(req.user.id, row.id, slot);

  if (!saveRow) {
    return res.json({ slot, data: null, updatedAt: null });
  }
  return res.json({
    slot,
    data: safeJsonParse(saveRow.data_json, {}),
    updatedAt: saveRow.updated_at,
  });
});

router.put('/games/:slug/saves/:slot', requireUser, (req, res) => {
  const db = getDb();
  const row = findGameBySlug(db, req.params.slug, Boolean(req.admin));
  if (!row) {
    return res.status(404).json({ error: '游戏不存在' });
  }
  const slot = String(req.params.slot || '').trim();
  if (!SLOT_REGEX.test(slot)) {
    return res.status(400).json({ error: '无效的存档槽位名称（仅允许 1–32 位字母/数字/_/-）' });
  }

  const payload = req.body && Object.prototype.hasOwnProperty.call(req.body, 'data') ? req.body.data : req.body;
  let serialized;
  try {
    serialized = JSON.stringify(payload ?? {});
  } catch {
    return res.status(400).json({ error: '存档数据无法序列化为 JSON' });
  }
  const sizeBytes = Buffer.byteLength(serialized, 'utf8');
  if (sizeBytes > MAX_SAVE_BYTES) {
    return res.status(413).json({ error: '存档数据超出 64 KB 限制' });
  }

  db.prepare(
    `INSERT INTO game_saves (user_id, game_id, slot, data_json, updated_at)
     VALUES (?, ?, ?, ?, datetime('now', '+8 hours'))
     ON CONFLICT(user_id, game_id, slot) DO UPDATE SET
       data_json = excluded.data_json,
       updated_at = datetime('now', '+8 hours')`
  ).run(req.user.id, row.id, slot, serialized);

  const saved = db
    .prepare('SELECT updated_at FROM game_saves WHERE user_id = ? AND game_id = ? AND slot = ?')
    .get(req.user.id, row.id, slot);

  return res.json({ ok: true, slot, sizeBytes, updatedAt: saved?.updated_at || null });
});

/* ==================== 站长管理接口（requireAdmin） ==================== */

router.get('/check-slug', requireAdmin, (req, res) => {
  const slug = String(req.query.slug || '').trim().toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    return res.json({
      slug,
      valid: false,
      available: false,
      reason: '仅允许 2–40 位小写字母、数字和连字符',
    });
  }
  if (RESERVED_GAME_SLUGS.has(slug)) {
    return res.json({
      slug,
      valid: false,
      available: false,
      reason: '该 slug 为游戏厅系统保留路由，请更换名称',
    });
  }
  const db = getDb();
  const exists = db.prepare('SELECT id, deleted_at FROM games WHERE slug = ?').get(slug);
  if (exists) {
    return res.json({
      slug,
      valid: true,
      available: false,
      reason: exists.deleted_at ? '该 slug 已被软删记录占用' : '该 slug 已被占用',
    });
  }
  return res.json({ slug, valid: true, available: true, reason: '可用' });
});

router.get('/games/:slug/versions/:version/source', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }
  const version = Number.parseInt(req.params.version, 10);
  if (!Number.isInteger(version) || version <= 0) {
    return res.status(400).json({ error: '无效的版本号' });
  }
  const verRow = db
    .prepare('SELECT * FROM game_versions WHERE game_id = ? AND version = ?')
    .get(existing.id, version);
  if (!verRow) {
    return res.status(404).json({ error: `版本 v${version} 不存在` });
  }

  const filePath =
    existing.source === 'builtin'
      ? path.resolve(BUILTIN_GAMES_DIR, existing.slug, sanitizeEntryFile(existing.entry_file))
      : path.resolve(UPLOADED_GAMES_DIR, existing.slug, `v${version}`, 'index.html');

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return res.status(404).json({ error: '该版本源码文件不存在' });
  }

  const html = fs.readFileSync(filePath, 'utf8');
  return res.json({
    version,
    html,
    size_bytes: verRow.size_bytes,
    sha256: verRow.sha256,
    changelog: verRow.changelog,
    gen_prompt: verRow.gen_prompt,
    lint: safeJsonParse(verRow.lint_report, null),
    created_at: verRow.created_at,
  });
});

router.post('/games', requireAdmin, (req, res) => {
  const slug = String(req.body?.slug || '').trim().toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    return res.status(400).json({ error: 'slug 格式不合法（仅允许 2–40 位小写字母、数字和连字符）' });
  }
  if (RESERVED_GAME_SLUGS.has(slug)) {
    return res.status(400).json({ error: '该 slug 为游戏厅系统保留路径，请更换其他 slug' });
  }

  const title = String(req.body?.title || '').trim().slice(0, 60);
  if (!title) {
    return res.status(400).json({ error: '游戏标题不能为空' });
  }

  const db = getDb();
  const exists = db.prepare('SELECT id, deleted_at FROM games WHERE slug = ?').get(slug);
  if (exists) {
    return res.status(409).json({ error: '该 slug 已被占用（含已软删记录，请更换 slug 或先恢复）' });
  }

  const subtitle_en = String(req.body?.subtitle_en || '').trim().slice(0, 60);
  const summary = String(req.body?.summary || '').trim().slice(0, 200);
  const description_md = String(req.body?.description_md || '').trim().slice(0, 8000);
  const genreRaw = String(req.body?.genre || 'arcade').trim().toLowerCase();
  const genre = VALID_GENRES.has(genreRaw) ? genreRaw : 'arcade';
  const tags = JSON.stringify(normalizeTags(req.body?.tags));
  const controls_json = JSON.stringify(normalizeControls(req.body?.controls ?? req.body?.controls_json));
  const achievements_json = JSON.stringify(
    normalizeAchievements(req.body?.achievements ?? req.body?.achievements_json)
  );
  const aspectRaw = String(req.body?.aspect || '16:9').trim();
  const aspect = VALID_ASPECTS.has(aspectRaw) ? aspectRaw : '16:9';
  const supports_touch =
    req.body?.supports_touch === false || Number(req.body?.supports_touch) === 0 ? 0 : 1;
  const players = String(req.body?.players || '1').trim().slice(0, 16) || '1';
  const mp = normalizeMultiplayerMeta(req.body || {});
  const score_label = String(req.body?.score_label || '分数').trim().slice(0, 24) || '分数';
  const orderRaw = String(req.body?.score_order || 'desc').trim().toLowerCase();
  const score_order = VALID_SCORE_ORDERS.has(orderRaw) ? orderRaw : 'desc';
  const score_max = Math.max(0, Number.parseInt(req.body?.score_max ?? 0, 10) || 0);
  const featured = req.body?.featured ? 1 : 0;
  const sort_order = Number.parseInt(req.body?.sort_order ?? 100, 10) || 100;
  const ai_credit = String(req.body?.ai_credit ?? req.body?.creator ?? 'Gemini').trim().slice(0, 32) || 'Gemini';
  const cover_url = String(req.body?.cover_url || '').trim().slice(0, 260);
  if (!isAllowedCoverUrl(cover_url)) {
    return res.status(400).json({ error: '封面路径必须为站内受管图片路径' });
  }

  const info = db
    .prepare(
      `INSERT INTO games (
         slug, title, subtitle_en, summary, description_md, genre, tags, controls_json, aspect,
         supports_touch, players, multiplayer_mode, min_players, max_players,
         recommended_players, fixed_players, allow_bot_fill,
         score_label, score_order, score_max, cover_url,
         source, current_version, status, featured, sort_order, ai_credit, admin_edited,
         achievements_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploaded', 0, 'draft', ?, ?, ?, 1, ?)`
    )
    .run(
      slug,
      title,
      subtitle_en,
      summary,
      description_md,
      genre,
      tags,
      controls_json,
      aspect,
      supports_touch,
      players,
      mp.multiplayer_mode,
      mp.min_players,
      mp.max_players,
      mp.recommended_players,
      mp.fixed_players,
      mp.allow_bot_fill,
      score_label,
      score_order,
      score_max,
      cover_url,
      featured,
      sort_order,
      ai_credit,
      achievements_json
    );

  const created = db.prepare('SELECT * FROM games WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ game: hydrateGame(created) });
});

router.put('/games/:slug', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const title = String(req.body?.title ?? existing.title).trim().slice(0, 60);
  if (!title) {
    return res.status(400).json({ error: '游戏标题不能为空' });
  }

  const subtitle_en = String(req.body?.subtitle_en ?? existing.subtitle_en ?? '').trim().slice(0, 60);
  const summary = String(req.body?.summary ?? existing.summary).trim().slice(0, 200);
  const description_md = String(req.body?.description_md ?? existing.description_md).trim().slice(0, 8000);
  const genreRaw = String(req.body?.genre ?? existing.genre).trim().toLowerCase();
  const genre = VALID_GENRES.has(genreRaw) ? genreRaw : existing.genre;
  const tags =
    req.body?.tags !== undefined ? JSON.stringify(normalizeTags(req.body.tags)) : existing.tags;
  const controls_json =
    req.body?.controls !== undefined || req.body?.controls_json !== undefined
      ? JSON.stringify(normalizeControls(req.body.controls ?? req.body.controls_json))
      : existing.controls_json;
  const achievements_json =
    req.body?.achievements !== undefined || req.body?.achievements_json !== undefined
      ? JSON.stringify(normalizeAchievements(req.body.achievements ?? req.body.achievements_json))
      : existing.achievements_json || '[]';
  const aspectRaw = String(req.body?.aspect ?? existing.aspect).trim();
  const aspect = VALID_ASPECTS.has(aspectRaw) ? aspectRaw : existing.aspect;
  const supports_touch =
    req.body?.supports_touch !== undefined
      ? req.body.supports_touch === false || Number(req.body.supports_touch) === 0
        ? 0
        : 1
      : existing.supports_touch;
  const players = String(req.body?.players ?? existing.players).trim().slice(0, 16) || '1';
  const mp = normalizeMultiplayerMeta(req.body || {}, existing);
  const score_label = String(req.body?.score_label ?? existing.score_label).trim().slice(0, 24) || '分数';
  const orderRaw = String(req.body?.score_order ?? existing.score_order).trim().toLowerCase();
  const score_order = VALID_SCORE_ORDERS.has(orderRaw) ? orderRaw : existing.score_order;
  const score_max =
    req.body?.score_max !== undefined
      ? Math.max(0, Number.parseInt(req.body.score_max, 10) || 0)
      : existing.score_max;
  const statusRaw = String(req.body?.status ?? existing.status).trim().toLowerCase();
  const status = VALID_STATUSES.has(statusRaw) ? statusRaw : existing.status;
  if (status === 'published' && Number(existing.current_version || 0) <= 0) {
    return res.status(400).json({ error: '请先上传代码版本并通过 /publish 接口发布' });
  }
  const featured =
    req.body?.featured !== undefined ? (req.body.featured ? 1 : 0) : existing.featured;
  const sort_order =
    req.body?.sort_order !== undefined
      ? Number.parseInt(req.body.sort_order, 10) || 100
      : existing.sort_order;
  const ai_credit =
    String(req.body?.ai_credit ?? req.body?.creator ?? existing.ai_credit ?? 'Gemini').trim().slice(0, 32) || 'Gemini';
  const cover_url = String(req.body?.cover_url ?? existing.cover_url).trim().slice(0, 260);
  if (!isAllowedCoverUrl(cover_url)) {
    return res.status(400).json({ error: '封面路径必须为站内受管图片路径' });
  }

  db.prepare(
    `UPDATE games
     SET title = ?, subtitle_en = ?, summary = ?, description_md = ?, genre = ?, tags = ?, controls_json = ?,
         aspect = ?, supports_touch = ?, players = ?,
         multiplayer_mode = ?, min_players = ?, max_players = ?,
         recommended_players = ?, fixed_players = ?, allow_bot_fill = ?,
         score_label = ?, score_order = ?,
         score_max = ?, cover_url = ?, status = ?, featured = ?, sort_order = ?, ai_credit = ?,
         achievements_json = ?,
         admin_edited = 1,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(
    title,
    subtitle_en,
    summary,
    description_md,
    genre,
    tags,
    controls_json,
    aspect,
    supports_touch,
    players,
    mp.multiplayer_mode,
    mp.min_players,
    mp.max_players,
    mp.recommended_players,
    mp.fixed_players,
    mp.allow_bot_fill,
    score_label,
    score_order,
    score_max,
    cover_url,
    status,
    featured,
    sort_order,
    ai_credit,
    achievements_json,
    existing.id
  );

  const updated = db.prepare('SELECT * FROM games WHERE id = ?').get(existing.id);
  return res.json({ game: hydrateGame(updated) });
});

router.post('/games/:slug/versions', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const rawHtml = req.body?.html;
  if (typeof rawHtml !== 'string' || !rawHtml.trim()) {
    return res.status(400).json({ error: '请提供游戏 HTML 代码' });
  }

  const htmlBuf = Buffer.from(rawHtml, 'utf8');
  if (htmlBuf.length > MAX_HTML_BYTES) {
    return res.status(413).json({ error: '单文件 HTML 体积不能超过 3 MB' });
  }

  let html;
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(htmlBuf);
  } catch {
    return res.status(400).json({ error: 'HTML 内容不是合法的 UTF-8 编码' });
  }

  if (!/<(?:html|canvas|body)\b/i.test(html)) {
    return res.status(400).json({ error: '代码内容缺少基本 HTML/Canvas 结构（需包含 <html、<canvas 或 <body）' });
  }

  const changelog = String(req.body?.changelog || '').trim().slice(0, 500);
  const gen_prompt = String(req.body?.gen_prompt || '').trim().slice(0, 12000);

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS maxVer FROM game_versions WHERE game_id = ?')
    .get(existing.id);
  const nextVersion = Number(maxRow?.maxVer || 0) + 1;

  const verDir = path.resolve(UPLOADED_GAMES_DIR, existing.slug, `v${nextVersion}`);
  fs.mkdirSync(verDir, { recursive: true });
  fs.writeFileSync(path.join(verDir, 'index.html'), htmlBuf);

  const sha256 = crypto.createHash('sha256').update(htmlBuf).digest('hex');
  const previewToken = crypto.randomBytes(24).toString('hex');
  const lint = lintGameHtml(html, existing);

  db.prepare(
    `INSERT INTO game_versions (
       game_id, version, size_bytes, sha256, changelog, gen_prompt, preview_token, lint_report
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    existing.id,
    nextVersion,
    htmlBuf.length,
    sha256,
    changelog,
    gen_prompt,
    previewToken,
    JSON.stringify(lint)
  );

  // 若此前为 builtin 但站长上传了新版本，切为 uploaded 托管最新粘贴版
  if (existing.source === 'builtin') {
    db.prepare(
      "UPDATE games SET source = 'uploaded', updated_at = datetime('now', '+8 hours') WHERE id = ?"
    ).run(existing.id);
  } else {
    db.prepare("UPDATE games SET updated_at = datetime('now', '+8 hours') WHERE id = ?").run(existing.id);
  }

  return res.status(201).json({
    version: nextVersion,
    sizeBytes: htmlBuf.length,
    sha256,
    previewUrl: `/play/${existing.slug}/draft-${previewToken}/`,
    lint,
  });
});

router.post('/games/:slug/publish', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const version = Number.parseInt(req.body?.version, 10);
  if (!Number.isInteger(version) || version <= 0) {
    return res.status(400).json({ error: '请指定要发布的合法版本号' });
  }

  const verRow = db
    .prepare('SELECT * FROM game_versions WHERE game_id = ? AND version = ?')
    .get(existing.id, version);
  if (!verRow) {
    return res.status(404).json({ error: `版本 v${version} 不存在` });
  }

  const lint = safeJsonParse(verRow.lint_report, null);
  if (lint && Array.isArray(lint.errors) && lint.errors.length > 0) {
    return res.status(400).json({
      error: '静态体检存在阻断项（error），请修复外链或禁用标签后再发布',
      lint,
    });
  }

  db.prepare(
    `UPDATE games
     SET current_version = ?, status = 'published', updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(version, existing.id);

  const updated = db.prepare('SELECT * FROM games WHERE id = ?').get(existing.id);
  const game = hydrateGame(updated);
  return res.json({ ok: true, game, playUrl: game.playUrl });
});

router.post('/games/:slug/rollback', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const version = Number.parseInt(req.body?.version, 10);
  if (!Number.isInteger(version) || version <= 0) {
    return res.status(400).json({ error: '请指定要回滚的目标版本号' });
  }

  const verRow = db
    .prepare('SELECT * FROM game_versions WHERE game_id = ? AND version = ?')
    .get(existing.id, version);
  if (!verRow) {
    return res.status(404).json({ error: `版本 v${version} 不存在` });
  }

  const lint = safeJsonParse(verRow.lint_report, null);
  if (lint && Array.isArray(lint.errors) && lint.errors.length > 0) {
    return res.status(400).json({
      error: '目标版本存在静态体检阻断项（error），无法回滚上线',
      lint,
    });
  }

  db.prepare(
    `UPDATE games SET current_version = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`
  ).run(version, existing.id);

  const updated = db.prepare('SELECT * FROM games WHERE id = ?').get(existing.id);
  const game = hydrateGame(updated);
  return res.json({ ok: true, game, playUrl: game.playUrl });
});

router.post('/games/:slug/cover', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const imageData = String(req.body?.imageData || req.body?.dataUrl || '').trim();
  if (!imageData) {
    return res.status(400).json({ error: '请提供封面图片的 dataURL' });
  }

  let coverUrl;
  try {
    coverUrl = saveCoverDataUrl(existing.slug, imageData);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  db.prepare(
    `UPDATE games SET cover_url = ?, admin_edited = 1, updated_at = datetime('now', '+8 hours') WHERE id = ?`
  ).run(coverUrl, existing.id);

  const updated = db.prepare('SELECT * FROM games WHERE id = ?').get(existing.id);
  return res.json({ ok: true, cover_url: coverUrl, game: hydrateGame(updated) });
});

router.delete('/games/:slug', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  db.prepare(
    `UPDATE games SET deleted_at = datetime('now', '+8 hours'), updated_at = datetime('now', '+8 hours') WHERE id = ?`
  ).run(existing.id);

  return res.json({ ok: true, undoKind: 'game', undoId: existing.id });
});

router.delete('/games/:slug/scores/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const existing = findGameBySlug(db, req.params.slug, true);
  if (!existing) {
    return res.status(404).json({ error: '游戏不存在' });
  }

  const scoreId = Number(req.params.id);
  if (!Number.isInteger(scoreId) || scoreId <= 0) {
    return res.status(400).json({ error: '无效的成绩 ID' });
  }

  const info = db
    .prepare('DELETE FROM game_scores WHERE id = ? AND game_id = ?')
    .run(scoreId, existing.id);
  if (!info.changes) {
    return res.status(404).json({ error: '成绩记录不存在' });
  }
  return res.json({ ok: true });
});

export default router;
