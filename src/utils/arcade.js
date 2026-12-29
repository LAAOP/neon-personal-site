import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT_DIR } from '../config.js';

export const BUILTIN_GAMES_DIR = path.join(ROOT_DIR, 'public', 'games');
export const UPLOADED_GAMES_DIR = path.join(ROOT_DIR, 'data', 'games');

export const SLUG_REGEX = /^[a-z0-9-]{2,40}$/;
export const RESERVED_GAME_SLUGS = new Set(['retro', 'room', 'rooms', 'games', 'daily-challenge', 'check-slug']);
export const VALID_GENRES = new Set([
  'board',
  'card',
  'party',
  'puzzle',
  'arcade',
  'action',
  'strategy',
  'casual',
  'rpg',
  'text',
  'racing',
  'music',
  'sim',
  'coop',
  'experimental',
]);
export const VALID_ASPECTS = new Set(['16:9', '4:3', '1:1', '9:16']);
export const VALID_SCORE_ORDERS = new Set(['desc', 'asc']);
export const VALID_STATUSES = new Set(['draft', 'published', 'hidden']);
export const VALID_MULTIPLAYER_MODES = new Set(['solo', 'local', 'online', 'both']);

function clampInt(raw, min, max, fallback) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function toFlagInt(raw, fallback = 0) {
  if (raw === undefined || raw === null) return fallback ? 1 : 0;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return 1;
    if (s === 'false' || s === '0' || s === 'no' || s === '') return 0;
  }
  return Number(raw) ? 1 : 0;
}

/**
 * 规范化游戏联机配置字段，保证所有范围约束在 DB 与接口层完全一致
 */
export function normalizeMultiplayerMeta(input = {}, fallback = null) {
  const base = fallback || {
    multiplayer_mode: 'solo',
    min_players: 1,
    max_players: 1,
    recommended_players: 2,
    fixed_players: 0,
    allow_bot_fill: 0,
  };

  const rawMode =
    input.multiplayer_mode !== undefined ? String(input.multiplayer_mode).trim().toLowerCase() : base.multiplayer_mode;
  const multiplayer_mode = VALID_MULTIPLAYER_MODES.has(rawMode) ? rawMode : 'solo';
  const isOnline = multiplayer_mode === 'online' || multiplayer_mode === 'both';

  const fixed_players = toFlagInt(
    input.fixed_players !== undefined ? input.fixed_players : base.fixed_players,
    0
  );
  const allow_bot_fill = toFlagInt(
    input.allow_bot_fill !== undefined ? input.allow_bot_fill : base.allow_bot_fill,
    0
  );

  let min_players;
  let max_players;
  let recommended_players;

  if (isOnline) {
    const rawMin = input.min_players !== undefined ? input.min_players : base.min_players;
    const rawMax = input.max_players !== undefined ? input.max_players : base.max_players;
    min_players = clampInt(rawMin, 2, 6, 2);
    max_players = clampInt(rawMax, 2, 6, Math.max(min_players, 2));
    if (max_players < min_players) max_players = min_players;
    if (fixed_players === 1) {
      min_players = max_players;
      recommended_players = max_players;
    } else {
      const rawRec =
        input.recommended_players !== undefined ? input.recommended_players : base.recommended_players;
      recommended_players = clampInt(rawRec, min_players, max_players, Math.min(max_players, Math.max(min_players, 2)));
    }
  } else {
    const rawMin = input.min_players !== undefined ? input.min_players : base.min_players;
    const rawMax = input.max_players !== undefined ? input.max_players : base.max_players;
    const defaultMin = 1;
    const defaultMax = multiplayer_mode === 'local' ? 2 : 1;
    min_players = clampInt(rawMin, 1, 6, defaultMin);
    max_players = clampInt(rawMax, 1, 6, Math.max(min_players, defaultMax));
    if (max_players < min_players) max_players = min_players;
    if (fixed_players === 1) {
      min_players = max_players;
      recommended_players = max_players;
    } else {
      const rawRec =
        input.recommended_players !== undefined ? input.recommended_players : base.recommended_players;
      recommended_players = clampInt(rawRec, min_players, max_players, min_players);
    }
  }

  return {
    multiplayer_mode,
    min_players,
    max_players,
    recommended_players,
    fixed_players,
    allow_bot_fill,
  };
}

export const ALLOWED_PLAY_EXTENSIONS = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.mp3', 'audio/mpeg'],
  ['.ogg', 'audio/ogg'],
  ['.wav', 'audio/wav'],
  ['.json', 'application/json; charset=utf-8'],
  ['.woff2', 'font/woff2'],
]);

export const PLAY_SECURITY_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; worker-src blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

export function escapeHtmlServer(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeTags(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = trimmed.split(/[,，\s]+/);
      }
    } else {
      list = trimmed.split(/[,，\s]+/);
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || '')
      .replace(/^#+/, '')
      .trim()
      .slice(0, 16);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= 12) break;
    }
  }
  return out;
}

export function normalizeControls(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return [];
    }
  }
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const keys = String(item.keys || '').trim().slice(0, 24);
    const desc = String(item.desc || '').trim().slice(0, 60);
    if (keys && desc) {
      out.push({ keys, desc });
      if (out.length >= 12) break;
    }
  }
  return out;
}

export function sanitizeEntryFile(raw) {
  const cleaned = String(raw || 'index.html').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) return 'index.html';
  const ext = path.extname(cleaned).toLowerCase();
  if (ext !== '.html') return 'index.html';
  return cleaned;
}

/**
 * 静态体检 lintGameHtml(html)
 * - error: 阻断发布（外链 src/href、iframe/object/embed、meta refresh）
 * - warn: 仅提示不阻断（网络 API、浏览器存储、原生弹窗、未引 SDK、未调 NeonGame.ready）
 * - info: 文件大小、script 数量、是否含 requestAnimationFrame
 */
export function lintGameHtml(html, options = {}) {
  const text = String(html || '');
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  const errors = [];
  const warnings = [];

  // 1. error 级检测（阻断发布）
  const externalAttrRegex = /\b(?:src|href)\s*=\s*(?:"\s*((?:https?:\/\/|\/\/)[^"]+)"|'\s*((?:https?:\/\/|\/\/)[^']+)'|((?:https?:\/\/|\/\/)[^\s>]+))/gi;
  const externalMatches = [];
  let m;
  while ((m = externalAttrRegex.exec(text)) !== null) {
    const url = m[1] || m[2] || m[3] || '';
    if (url) externalMatches.push(url.slice(0, 120));
    if (externalMatches.length >= 5) break;
  }
  if (externalMatches.length) {
    errors.push({
      code: 'EXTERNAL_RESOURCE',
      message: `检测到外部资源引用（禁止 CDN 或外链资源）：${externalMatches.join(', ')}`,
    });
  }

  if (/<(?:iframe|object|embed)\b/i.test(text)) {
    errors.push({
      code: 'FORBIDDEN_EMBED_TAG',
      message: '包含禁止使用的嵌入式标签（<iframe> / <object> / <embed>）',
    });
  }

  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?/i.test(text)) {
    errors.push({
      code: 'META_REFRESH',
      message: '包含禁止使用的 <meta http-equiv="refresh"> 自动跳转标签',
    });
  }

  // 2. warn 级检测（提示但不阻断发布）
  const netHits = [];
  if (/\bfetch\s*\(/.test(text)) netHits.push('fetch()');
  if (/\bXMLHttpRequest\b/.test(text)) netHits.push('XMLHttpRequest');
  if (/\bWebSocket\b/.test(text)) netHits.push('WebSocket');
  if (/\bEventSource\b/.test(text)) netHits.push('EventSource');
  if (netHits.length) {
    warnings.push({
      code: 'NETWORK_API',
      message: `检测到网络请求接口（${netHits.join(' / ')}），运行环境 CSP (connect-src 'none') 会拦截所有网络请求`,
    });
  }

  const storageHits = [];
  if (/\blocalStorage\b/.test(text)) storageHits.push('localStorage');
  if (/\bsessionStorage\b/.test(text)) storageHits.push('sessionStorage');
  if (/\bindexedDB\b/.test(text)) storageHits.push('indexedDB');
  if (/\bdocument\.cookie\b/.test(text)) storageHits.push('document.cookie');
  if (storageHits.length) {
    warnings.push({
      code: 'OPAQUE_STORAGE',
      message: `检测到浏览器存储接口（${storageHits.join(' / ')}），无 allow-same-origin 沙箱下会抛异常，请改用 NeonGame.save / load`,
    });
  }

  const dialogHits = [];
  if (/(?<![.\w$])\balert\s*\(/.test(text)) dialogHits.push('alert()');
  if (/(?<![.\w$])\bconfirm\s*\(/.test(text)) dialogHits.push('confirm()');
  if (/(?<![.\w$])\bprompt\s*\(/.test(text)) dialogHits.push('prompt()');
  if (dialogHits.length) {
    warnings.push({
      code: 'BLOCKED_DIALOG',
      message: `检测到原生阻塞弹窗（${dialogHits.join(' / ')}），iframe 沙箱内已被禁用，请改用游戏内 UI`,
    });
  }

  if (!/\/games\/_sdk\/neon-game-sdk\.js/i.test(text)) {
    warnings.push({
      code: 'MISSING_SDK_SCRIPT',
      message: '未引入宿主 SDK（/games/_sdk/neon-game-sdk.js），将无法使用排行榜、存档与主题同步能力',
    });
  }

  if (!/\bNeonGame\s*\.\s*ready\b/.test(text)) {
    warnings.push({
      code: 'MISSING_SDK_READY',
      message: '未检测到 NeonGame.ready 调用，宿主加载遮罩可能需要等待超时后才淡出',
    });
  }

  const usesMultiplayerSdk = /\bNeonGame\s*(?:\?\.)?\s*\.\s*room\b/.test(text);
  const mpMode = String(options?.multiplayer_mode || '').toLowerCase();
  if ((mpMode === 'online' || mpMode === 'both') && !usesMultiplayerSdk) {
    warnings.push({
      code: 'MISSING_MP_SDK',
      message: '该游戏声明支持联机，但代码中未检测到 NeonGame.room 联机 SDK 调用',
    });
  }

  // 3. info 信息
  const scriptMatches = text.match(/<script\b/gi);
  const scriptCount = scriptMatches ? scriptMatches.length : 0;
  const hasRequestAnimationFrame = /\brequestAnimationFrame\b/.test(text);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    info: {
      sizeBytes,
      sizeKB: Math.round((sizeBytes / 1024) * 10) / 10,
      scriptCount,
      hasRequestAnimationFrame,
      usesMultiplayerSdk,
    },
  };
}

const ACH_ID_REGEX = /^[a-z0-9_-]{1,40}$/i;

export function beijingDateString(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function beijingIsoWeekString(dateStr = beijingDateString()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function isoWeekDateRange(weekStr) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(weekStr || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  const startMon = new Date(week1Mon.getTime() + (week - 1) * 7 * 86400000);
  const dates = [];
  for (let i = 0; i < 7; i += 1) {
    dates.push(new Date(startMon.getTime() + i * 86400000).toISOString().slice(0, 10));
  }
  return dates;
}

export function computeDailySeed(slug, dateStr = beijingDateString(), secret = config.sessionSecret) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  const cleanDate = String(dateStr || '').trim();
  return crypto
    .createHmac('sha256', String(secret || ''))
    .update(`${cleanSlug}${cleanDate}`)
    .digest('hex')
    .slice(0, 8);
}

export function pickDailyFeaturedGame(games = [], dateStr = beijingDateString()) {
  if (!Array.isArray(games) || !games.length) return null;
  const sorted = [...games].sort((a, b) => String(a.slug || '').localeCompare(String(b.slug || '')));
  const dayMs = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(dayMs)) return sorted[0];
  const dayIndex = Math.floor(dayMs / 86400000);
  return sorted[((dayIndex % sorted.length) + sorted.length) % sorted.length];
}

export function normalizeAchievements(raw) {
  let arr = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      arr = [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!ACH_ID_REGEX.test(id)) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const title = String(item.title || id).trim().slice(0, 40) || id;
    const desc = String(item.desc || '').trim().slice(0, 120);
    const icon = String(item.icon || '🏆').trim().slice(0, 8) || '🏆';
    const hidden = Boolean(item.hidden);
    out.push({ id, title, desc, icon, hidden });
    if (out.length >= 32) break;
  }
  return out;
}

/**
 * 启动时扫描 public/games/<slug>/manifest.json（跳过 _ 开头目录），自动 upsert 内置游戏
 */
export function syncBuiltinGames(db, gamesDir = BUILTIN_GAMES_DIR) {
  let added = 0;
  let updated = 0;

  if (!fs.existsSync(gamesDir)) {
    console.log('[arcade] builtin games sync: added=0, updated=0 (directory not present)');
    return { added, updated };
  }

  const entries = fs.readdirSync(gamesDir, { withFileTypes: true });
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    const dirName = dirent.name;
    if (dirName.startsWith('_')) continue;

    const manifestPath = path.join(gamesDir, dirName, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;

    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      console.warn(`[arcade] failed to parse manifest for ${dirName}:`, err.message);
      continue;
    }

    const slug = String(manifest.slug || dirName).trim().toLowerCase();
    if (!SLUG_REGEX.test(slug)) {
      console.warn(`[arcade] invalid builtin slug skipped: ${slug}`);
      continue;
    }

    const title = String(manifest.title || slug).trim().slice(0, 60) || slug;
    const subtitle_en = String(manifest.subtitle_en || '').trim().slice(0, 60);
    const summary = String(manifest.summary || '').trim().slice(0, 200);
    const description_md = String(manifest.description_md || '').trim().slice(0, 8000);
    const genre = VALID_GENRES.has(manifest.genre) ? manifest.genre : 'arcade';
    const tags = JSON.stringify(normalizeTags(manifest.tags));
    const controls_json = JSON.stringify(normalizeControls(manifest.controls_json ?? manifest.controls));
    const aspect = VALID_ASPECTS.has(manifest.aspect) ? manifest.aspect : '16:9';
    const supports_touch = manifest.supports_touch === false || Number(manifest.supports_touch) === 0 ? 0 : 1;
    const players = String(manifest.players || '1').trim().slice(0, 16) || '1';
    const mpMeta = normalizeMultiplayerMeta(manifest);
    const score_label = String(manifest.score_label || '分数').trim().slice(0, 24) || '分数';
    const score_order = VALID_SCORE_ORDERS.has(manifest.score_order) ? manifest.score_order : 'desc';
    const score_max = Math.max(0, Number.parseInt(manifest.score_max ?? 0, 10) || 0);
    const cover_url = String(manifest.cover_url || '').trim().slice(0, 260);
    const entry_file = sanitizeEntryFile(manifest.entry || 'index.html');
    const current_version = Math.max(1, Number.parseInt(manifest.current_version ?? manifest.version ?? 1, 10) || 1);
    const status = VALID_STATUSES.has(manifest.status) ? manifest.status : 'published';
    const featured = manifest.featured ? 1 : 0;
    const sort_order = Number.parseInt(manifest.sort_order ?? 100, 10) || 100;
    const ai_credit = String(manifest.ai_credit || 'Gemini').trim().slice(0, 32) || 'Gemini';
    const achievements_json = JSON.stringify(
      normalizeAchievements(manifest.achievements ?? manifest.achievements_json)
    );
    const supports_daily =
      manifest.supportsDaily === true || Number(manifest.supports_daily || 0) === 1 ? 1 : 0;

    const existing = db
      .prepare('SELECT id, source, admin_edited, cover_url, achievements_json, supports_daily FROM games WHERE slug = ?')
      .get(slug);
    let gameId;
    if (!existing) {
      const info = db
        .prepare(
          `INSERT INTO games (
             slug, title, subtitle_en, summary, description_md, genre, tags, controls_json, aspect,
             supports_touch, players, multiplayer_mode, min_players, max_players,
             recommended_players, fixed_players, allow_bot_fill,
             score_label, score_order, score_max, cover_url,
             entry_file, source, current_version, status, featured, sort_order, ai_credit, admin_edited,
             achievements_json, supports_daily
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'builtin', ?, ?, ?, ?, ?, 0, ?, ?)`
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
          mpMeta.multiplayer_mode,
          mpMeta.min_players,
          mpMeta.max_players,
          mpMeta.recommended_players,
          mpMeta.fixed_players,
          mpMeta.allow_bot_fill,
          score_label,
          score_order,
          score_max,
          cover_url,
          entry_file,
          current_version,
          status,
          featured,
          sort_order,
          ai_credit,
          achievements_json,
          supports_daily
        );
      gameId = Number(info.lastInsertRowid);
      added += 1;
    } else if (existing.source === 'builtin') {
      if (Number(existing.admin_edited || 0) === 1) {
        // 站长已手工修改过元数据：保留站长编辑，仅同步底层入口文件与兜底缺失的空封面/空成就白名单
        const nextCover = existing.cover_url ? existing.cover_url : cover_url;
        const hasExistingAch = normalizeAchievements(existing.achievements_json).length > 0;
        const nextAchJson = hasExistingAch ? existing.achievements_json : achievements_json;
        const nextSupportsDaily = Number(existing.supports_daily || 0) ? 1 : supports_daily;
        db.prepare(
          `UPDATE games
           SET entry_file = ?, current_version = ?, cover_url = ?, achievements_json = ?, supports_daily = ?,
               updated_at = datetime('now', '+8 hours')
           WHERE id = ?`
        ).run(entry_file, current_version, nextCover, nextAchJson, nextSupportsDaily, existing.id);
      } else {
        db.prepare(
          `UPDATE games
           SET title = ?, subtitle_en = ?, summary = ?, description_md = ?, genre = ?, tags = ?, controls_json = ?,
               aspect = ?, supports_touch = ?, players = ?,
               multiplayer_mode = ?, min_players = ?, max_players = ?,
               recommended_players = ?, fixed_players = ?, allow_bot_fill = ?,
               score_label = ?, score_order = ?,
               score_max = ?, cover_url = ?, entry_file = ?, current_version = ?, status = ?,
               featured = ?, sort_order = ?, ai_credit = ?, achievements_json = ?, supports_daily = ?, deleted_at = NULL,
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
          mpMeta.multiplayer_mode,
          mpMeta.min_players,
          mpMeta.max_players,
          mpMeta.recommended_players,
          mpMeta.fixed_players,
          mpMeta.allow_bot_fill,
          score_label,
          score_order,
          score_max,
          cover_url,
          entry_file,
          current_version,
          status,
          featured,
          sort_order,
          ai_credit,
          achievements_json,
          supports_daily,
          existing.id
        );
      }
      gameId = existing.id;
      updated += 1;
    } else {
      continue;
    }

    // 同步内置游戏入口文件版本元信息
    const entryPath = path.resolve(gamesDir, dirName, entry_file);
    let sizeBytes = 0;
    let sha256 = '';
    let lintReport = '{}';
    if (fs.existsSync(entryPath) && fs.statSync(entryPath).isFile()) {
      const buf = fs.readFileSync(entryPath);
      sizeBytes = buf.length;
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      lintReport = JSON.stringify(lintGameHtml(buf.toString('utf8'), mpMeta));
    }

    const verRow = db
      .prepare('SELECT id, preview_token FROM game_versions WHERE game_id = ? AND version = ?')
      .get(gameId, current_version);
    if (!verRow) {
      const token = crypto.randomBytes(24).toString('hex');
      db.prepare(
        `INSERT INTO game_versions (game_id, version, size_bytes, sha256, changelog, gen_prompt, preview_token, lint_report)
         VALUES (?, ?, ?, ?, ?, '', ?, ?)`
      ).run(gameId, current_version, sizeBytes, sha256, String(manifest.changelog || '内置版本同步').slice(0, 300), token, lintReport);
    } else {
      db.prepare(
        `UPDATE game_versions SET size_bytes = ?, sha256 = ?, lint_report = ? WHERE id = ?`
      ).run(sizeBytes, sha256, lintReport, verRow.id);
    }
  }

  console.log(`[arcade] builtin games sync: added=${added}, updated=${updated}`);
  return { added, updated };
}
