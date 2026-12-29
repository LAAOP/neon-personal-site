import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { ROOT_DIR } from '../config.js';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  checkIpRateLimit,
  clientFingerprint,
  getClientIp,
  inspectAndSanitizeUploadedWorkFile,
} from '../utils/security.js';

export const WORK_KINDS = new Set(['image', 'video', 'model', 'audio', 'script']);
export const ASSET_ROLES = new Set([
  'main',
  'gallery',
  'preview',
  'source',
  'thumb',
  'poster',
  'extra',
]);
export const VISIBILITY_VALUES = new Set(['public', 'unlisted', 'private']);

// 集中定义流式上传字节上限常量
export const UPLOAD_SIZE_LIMITS = Object.freeze({
  image: 25 * 1024 * 1024, // 25 MB
  video: 400 * 1024 * 1024, // 400 MB
  model: 120 * 1024 * 1024, // 120 MB（3D 预览格式）
  gltfJson: 20 * 1024 * 1024, // 20 MB（glTF JSON 专项上限）
  audio: 60 * 1024 * 1024, // 60 MB
  script: 2 * 1024 * 1024, // 2 MB
  source: 300 * 1024 * 1024, // 300 MB（工程源文件）
  extra: 300 * 1024 * 1024, // 300 MB（附加下载包）
});

const MAX_GEN_META_BYTES = 16 * 1024; // 16 KB
const MAX_WAVEFORM_BYTES = 16 * 1024;
const MAX_STATS_BYTES = 8 * 1024;
const MAX_TAGS_COUNT = 12;
const MAX_TAG_CHARS = 16;
const MAX_SUMMARY_CHARS = 200;
const MAX_TITLE_CHARS = 120;
const MAX_BODY_MD_CHARS = 200000;

export const WORKS_DATA_DIR = process.env.WORKS_DATA_DIR
  ? path.resolve(process.env.WORKS_DATA_DIR)
  : path.join(ROOT_DIR, 'data', 'works');
const WORKS_TMP_DIR = path.join(WORKS_DATA_DIR, '.tmp');
const STORAGE_NAME_RE = /^\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f]{16,32}\.[a-z0-9]{1,8}$/;

// 内存暂存已上传但尚未绑定作品的文件记录（配合磁盘双重校验）
const stagedUploads = new Map();
const likeIpRateMap = new Map();

const router = Router();
export const worksMediaRouter = Router();
export const worksOgRouter = Router();

function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sliceCodePoints(str, maxChars) {
  return Array.from(String(str || '')).slice(0, maxChars).join('');
}

function resolveUploadLimitBytes(kind, role) {
  if (role === 'source' || role === 'extra') {
    return UPLOAD_SIZE_LIMITS[role];
  }
  if (role === 'thumb' || role === 'poster') {
    return UPLOAD_SIZE_LIMITS.image;
  }
  return UPLOAD_SIZE_LIMITS[kind] || UPLOAD_SIZE_LIMITS.image;
}

function decodeOriginalFilename(headerVal) {
  const raw = String(headerVal || '').trim();
  if (!raw) return 'unnamed';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const base = path
    .basename(decoded)
    .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  return sliceCodePoints(base, 180) || 'unnamed';
}

function resolveSafeStoragePath(storageName) {
  const norm = String(storageName || '').trim();
  if (!STORAGE_NAME_RE.test(norm)) return null;
  const rootResolved = path.resolve(WORKS_DATA_DIR);
  const absPath = path.resolve(rootResolved, norm);
  if (!absPath.startsWith(rootResolved + path.sep)) return null;
  return absPath;
}

function buildAssetSlug(originalName, storageName) {
  const candidate = path.basename(String(originalName || storageName || 'asset'));
  const cleaned = candidate.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '');
  return sliceCodePoints(cleaned || 'asset', 80);
}

export function buildMediaUrl(asset) {
  const slug = encodeURIComponent(buildAssetSlug(asset.original_name, asset.storage_name));
  return `/media/works/${asset.id}/${slug}`;
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseTagsArray(rawTags) {
  let arr = [];
  if (Array.isArray(rawTags)) {
    arr = rawTags;
  } else if (typeof rawTags === 'string') {
    const trimmed = rawTags.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) arr = parsed;
      } catch {
        arr = [];
      }
    } else if (trimmed) {
      arr = trimmed.split(/[,，]/);
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const t = sliceCodePoints(String(item || '').trim().replace(/^#+/, ''), MAX_TAG_CHARS);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_TAGS_COUNT) break;
  }
  return out;
}

function encodeCursor(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function decodeCursor(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    return { id: Number(s) };
  }
  try {
    const obj = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function currentShDay() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function drainAndCloseExceededUpload(req, res, message) {
  res.setHeader('Connection', 'close');
  // 排空少量在途缓冲字节（上限 32MB 或 1.5s），避免 Windows TCP 发送 RST 导致客户端收不到 413 响应体
  let drained = 0;
  const maxDrain = 32 * 1024 * 1024;
  const hardTimer = setTimeout(() => {
    if (!req.complete) req.destroy();
  }, 1500);
  hardTimer.unref?.();

  const onData = (chunk) => {
    drained += chunk.length;
    if (drained > maxDrain) {
      req.off('data', onData);
      req.destroy();
    }
  };
  req.on('data', onData);
  req.once('end', () => clearTimeout(hardTimer));
  req.once('close', () => clearTimeout(hardTimer));
  req.resume();

  return res.status(413).json({ error: message });
}

/* ==================== 1. 流式二进制上传 POST /api/works/upload ==================== */
router.post('/upload', requireAdmin, async (req, res) => {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/octet-stream')) {
    return res
      .status(415)
      .json({ error: '上传请求必须使用 Content-Type: application/octet-stream 二进制流' });
  }

  const kind = String(req.query.kind || '').trim();
  const role = String(req.query.role || 'main').trim();
  if (!WORK_KINDS.has(kind)) {
    return res.status(400).json({ error: '无效的作品类型参数 kind' });
  }
  if (!ASSET_ROLES.has(role)) {
    return res.status(400).json({ error: '无效的资源角色参数 role' });
  }

  const originalName = decodeOriginalFilename(req.headers['x-file-name']);
  const maxBytes = resolveUploadLimitBytes(kind, role);
  const maxMbLabel = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;

  // 若请求头已声明超限 Content-Length，零落盘直接返回 413
  const declaredLen = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return drainAndCloseExceededUpload(
      req,
      res,
      `文件大小超出上限（${kind}/${role} 最大允许 ${maxMbLabel} MB）`
    );
  }

  await fs.promises.mkdir(WORKS_TMP_DIR, { recursive: true });
  const tmpFile = path.join(
    WORKS_TMP_DIR,
    `upload-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.part`
  );

  let receivedBytes = 0;
  let exceededLimit = false;

  const byteMeter = new Transform({
    transform(chunk, _encoding, callback) {
      receivedBytes += chunk.length;
      if (receivedBytes > maxBytes) {
        exceededLimit = true;
        req.unpipe(byteMeter);
        // 立即结束写入流以确保文件句柄关闭并删除临时文件
        this.push(null);
        callback();
        return;
      }
      callback(null, chunk);
    },
  });

  const onReqError = (err) => byteMeter.destroy(err);
  req.on('error', onReqError);
  req.pipe(byteMeter);

  try {
    await pipeline(byteMeter, fs.createWriteStream(tmpFile, { flags: 'wx' }));
  } catch (err) {
    req.off('error', onReqError);
    await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    return res.status(400).json({ error: `上传流中断: ${err.message}` });
  }
  req.off('error', onReqError);

  if (exceededLimit) {
    await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    return drainAndCloseExceededUpload(
      req,
      res,
      `文件大小超出上限（${kind}/${role} 最大允许 ${maxMbLabel} MB）`
    );
  }

  // 魔数白名单校验 + 图片 EXIF/工作流块剥离
  let inspected;
  try {
    inspected = await inspectAndSanitizeUploadedWorkFile(tmpFile, {
      kind,
      role,
      originalName,
      gltfMaxBytes: UPLOAD_SIZE_LIMITS.gltfJson,
    });
  } catch (err) {
    await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    return res.status(415).json({ error: err.message });
  }

  // 移动到 data/works/<yyyy>/<mm>/<随机16位hex>.<安全扩展名>
  const shNow = new Date(Date.now() + 8 * 3600 * 1000);
  const yyyy = String(shNow.getUTCFullYear());
  const mm = String(shNow.getUTCMonth() + 1).padStart(2, '0');
  const hex16 = crypto.randomBytes(8).toString('hex');
  const safeFilename = `${hex16}.${inspected.ext}`;
  const storageName = `${yyyy}/${mm}/${safeFilename}`;
  const targetDir = path.join(WORKS_DATA_DIR, yyyy, mm);
  const targetPath = path.join(targetDir, safeFilename);

  try {
    await fs.promises.mkdir(targetDir, { recursive: true });
    if (inspected.sanitizedBuffer) {
      await fs.promises.writeFile(targetPath, inspected.sanitizedBuffer);
      await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    } else {
      await fs.promises.rename(tmpFile, targetPath);
    }
  } catch (err) {
    await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    return res.status(500).json({ error: `保存媒体文件失败: ${err.message}` });
  }

  stagedUploads.set(storageName, {
    storageName,
    mime: inspected.mime,
    sizeBytes: inspected.sizeBytes,
    originalName,
    width: inspected.width || 0,
    height: inspected.height || 0,
    createdAt: Date.now(),
  });

  return res.status(201).json({
    storageName,
    mime: inspected.mime,
    sizeBytes: inspected.sizeBytes,
    originalName,
    width: inspected.width || 0,
    height: inspected.height || 0,
  });
});

/* ==================== 2. 列表查询 + 游标分页 + Facets GET /api/works ==================== */
router.get('/', (req, res) => {
  const db = getDb();
  const isAdmin = Boolean(req.admin);
  const fp = clientFingerprint(req);

  const kind = String(req.query.kind || '').trim();
  const tag = String(req.query.tag || '').trim();
  const q = String(req.query.q || '').trim();
  const sort = ['latest', 'featured', 'popular'].includes(req.query.sort)
    ? req.query.sort
    : 'latest';
  const rawLimit = req.query.pageSize || req.query.limit || '24';
  const limit = Math.min(Math.max(Number.parseInt(rawLimit, 10) || 24, 1), 60);
  const cursor = decodeCursor(req.query.cursor);
  const rawPage = Number.parseInt(String(req.query.page || ''), 10);
  const useOffsetPage = !cursor && Number.isInteger(rawPage) && rawPage >= 1;

  const baseWhere = ['w.deleted_at IS NULL'];
  const baseParams = [];

  if (!isAdmin) {
    baseWhere.push("w.visibility = 'public'");
  }
  if (kind && WORK_KINDS.has(kind)) {
    baseWhere.push('w.kind = ?');
    baseParams.push(kind);
  }
  if (tag) {
    baseWhere.push(
      "EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(w.tags) THEN w.tags ELSE '[]' END) WHERE json_each.value = ?)"
    );
    baseParams.push(tag);
  }
  if (q) {
    const escapedLike = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    baseWhere.push(
      "(w.title LIKE ? ESCAPE '\\' OR w.summary LIKE ? ESCAPE '\\' OR w.ai_tool LIKE ? ESCAPE '\\' OR w.tags LIKE ? ESCAPE '\\')"
    );
    baseParams.push(escapedLike, escapedLike, escapedLike, escapedLike);
  }

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS c FROM works w WHERE ${baseWhere.join(' AND ')}`)
    .get(...baseParams);
  const total = Number(totalRow?.c || 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const currentPage = useOffsetPage ? Math.min(rawPage, totalPages) : 1;
  const offset = useOffsetPage ? (currentPage - 1) * limit : 0;

  const where = [...baseWhere];
  const params = [...baseParams];

  // 游标分页条件
  let orderSql = 'w.id DESC';
  if (sort === 'featured') {
    orderSql = 'w.featured DESC, w.sort_order ASC, w.id DESC';
    if (
      cursor &&
      typeof cursor.f === 'number' &&
      typeof cursor.o === 'number' &&
      typeof cursor.id === 'number'
    ) {
      where.push(
        '(w.featured < ? OR (w.featured = ? AND w.sort_order > ?) OR (w.featured = ? AND w.sort_order = ? AND w.id < ?))'
      );
      params.push(cursor.f, cursor.f, cursor.o, cursor.f, cursor.o, cursor.id);
    }
  } else if (sort === 'popular') {
    orderSql = 'w.likes DESC, w.views DESC, w.id DESC';
    if (
      cursor &&
      typeof cursor.l === 'number' &&
      typeof cursor.v === 'number' &&
      typeof cursor.id === 'number'
    ) {
      where.push(
        '(w.likes < ? OR (w.likes = ? AND w.views < ?) OR (w.likes = ? AND w.views = ? AND w.id < ?))'
      );
      params.push(cursor.l, cursor.l, cursor.v, cursor.l, cursor.v, cursor.id);
    }
  } else if (cursor && typeof cursor.id === 'number') {
    where.push('w.id < ?');
    params.push(cursor.id);
  }

  const sql = `
    SELECT w.id, w.kind, w.title, w.summary, w.cover_url, w.tags,
           CASE WHEN w.kind = 'script' THEN SUBSTR(w.body_md, 1, 240) ELSE '' END AS body_excerpt,
           w.ai_tool, w.gen_meta, w.is_ai_generated,
           w.width, w.height, w.duration_sec, w.waveform_json, w.stats_json,
           w.visibility, w.featured, w.allow_download, w.license, w.sort_order,
           w.views, w.likes, w.created_at, w.updated_at,
           EXISTS(SELECT 1 FROM work_likes wl WHERE wl.work_id = w.id AND wl.fingerprint = ?) AS liked_by_me
    FROM works w
    WHERE ${where.join(' AND ')}
    ORDER BY ${orderSql}
    LIMIT ? OFFSET ?
  `;

  const rows = db.prepare(sql).all(fp, ...params, limit + 1, offset);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  // 批量读取当前页作品的首选展示资源（用于默认封面兜底与卡片轻量预览）
  const assetMap = new Map();
  if (pageRows.length) {
    const placeholders = pageRows.map(() => '?').join(',');
    const assetRows = db
      .prepare(
        `SELECT id, work_id, role, storage_name, original_name, mime, width, height
         FROM work_assets
         WHERE work_id IN (${placeholders}) AND role IN ('poster', 'thumb', 'preview', 'main')
         ORDER BY sort_order ASC, id ASC`
      )
      .all(...pageRows.map((r) => r.id));

    for (const a of assetRows) {
      if (!assetMap.has(a.work_id)) assetMap.set(a.work_id, []);
      assetMap.get(a.work_id).push(a);
    }
  }

  const works = pageRows.map((r) => {
    const parsedMeta = safeJsonParse(r.gen_meta, {});
    const promptSummary = sliceCodePoints(String(parsedMeta.prompt || '').trim(), 120);
    const workAssets = assetMap.get(r.id) || [];
    const thumbAsset = workAssets.find((a) => a.role === 'thumb') || null;
    const coverAsset =
      workAssets.find((a) => a.role === 'poster') ||
      thumbAsset ||
      workAssets.find((a) => String(a.mime || '').startsWith('image/'));
    const mainImageAsset =
      workAssets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('image/')) ||
      workAssets.find((a) => a.role === 'preview' && String(a.mime || '').startsWith('image/')) ||
      null;

    let mainAsset = null;
    if (r.kind === 'video') {
      mainAsset =
        workAssets.find((a) => a.role === 'preview' && String(a.mime || '').startsWith('video/')) ||
        workAssets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('video/')) ||
        workAssets.find((a) => String(a.mime || '').startsWith('video/')) ||
        null;
    } else if (r.kind === 'audio') {
      mainAsset =
        workAssets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('audio/')) ||
        workAssets.find((a) => String(a.mime || '').startsWith('audio/')) ||
        null;
    } else {
      mainAsset =
        workAssets.find((a) => a.role === 'preview') ||
        workAssets.find((a) => a.role === 'main') ||
        null;
    }

    const item = {
      id: r.id,
      kind: r.kind,
      title: r.title,
      summary: r.summary,
      body_excerpt: r.body_excerpt || '',
      cover_url: r.cover_url || (mainImageAsset ? buildMediaUrl(mainImageAsset) : coverAsset ? buildMediaUrl(coverAsset) : ''),
      thumb_url: thumbAsset ? buildMediaUrl(thumbAsset) : '',
      main_media_url: mainAsset ? buildMediaUrl(mainAsset) : '',
      main_media_mime: mainAsset ? mainAsset.mime : '',
      tags: safeJsonParse(r.tags, []),
      ai_tool: r.ai_tool,
      is_ai_generated: Number(r.is_ai_generated) === 1,
      // 列表卡片精简 gen_meta：仅返回 ai_tool 与 prompt 前 120 字摘要
      gen_meta: {
        ai_tool: r.ai_tool,
        prompt: promptSummary,
      },
      width: r.width,
      height: r.height,
      duration_sec: r.duration_sec,
      waveform_json: r.waveform_json,
      stats: safeJsonParse(r.stats_json, {}),
      featured: Number(r.featured) === 1,
      allow_download: Number(r.allow_download) === 1,
      license: r.license,
      sort_order: r.sort_order,
      views: r.views,
      likes: r.likes,
      liked_by_me: Boolean(r.liked_by_me),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
    if (isAdmin) {
      item.visibility = r.visibility;
    }
    return item;
  });

  let nextCursor = null;
  if (hasMore && pageRows.length) {
    const last = pageRows[pageRows.length - 1];
    if (sort === 'featured') {
      nextCursor = encodeCursor({ f: last.featured, o: last.sort_order, id: last.id });
    } else if (sort === 'popular') {
      nextCursor = encodeCursor({ l: last.likes, v: last.views, id: last.id });
    } else {
      nextCursor = encodeCursor({ id: last.id });
    }
  }

  // Facets：各 kind 数量 + 热门标签前 20
  const facetVisWhere = isAdmin
    ? 'w.deleted_at IS NULL'
    : "w.deleted_at IS NULL AND w.visibility = 'public'";
  const kindRows = db
    .prepare(`SELECT w.kind, COUNT(*) AS c FROM works w WHERE ${facetVisWhere} GROUP BY w.kind`)
    .all();

  const kindsFacet = { all: 0, image: 0, video: 0, model: 0, audio: 0, script: 0 };
  for (const kr of kindRows) {
    if (WORK_KINDS.has(kr.kind)) {
      kindsFacet[kr.kind] = kr.c;
      kindsFacet.all += kr.c;
    }
  }

  const tagFacetRows = db
    .prepare(
      `SELECT je.value AS name, COUNT(*) AS count
       FROM works w, json_each(CASE WHEN json_valid(w.tags) THEN w.tags ELSE '[]' END) AS je
       WHERE ${facetVisWhere} AND TRIM(je.value) != ''
       GROUP BY je.value
       ORDER BY count DESC, name ASC
       LIMIT 20`
    )
    .all();

  const latestRow = db
    .prepare(`SELECT MAX(w.updated_at) AS latest_updated_at FROM works w WHERE ${facetVisWhere}`)
    .get();

  const weekAgo = new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  const weekRow = db
    .prepare(`SELECT COUNT(*) AS c FROM works w WHERE ${facetVisWhere} AND w.created_at >= ?`)
    .get(weekAgo);

  return res.json({
    works,
    total,
    page: currentPage,
    pageSize: limit,
    totalPages,
    nextCursor,
    hasMore,
    facets: {
      kinds: kindsFacet,
      tags: tagFacetRows,
      latestUpdatedAt: latestRow?.latest_updated_at || '',
      weekCount: Number(weekRow?.c || 0),
    },
  });
});

/* ==================== 3. 排序 PUT /api/works/reorder ==================== */
router.put('/reorder', requireAdmin, (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (!ids.length) {
    return res.status(400).json({ error: '缺少排序作品 ID 列表' });
  }

  const db = getDb();
  const stmt = db.prepare(
    `UPDATE works SET sort_order = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`
  );
  db.exec('BEGIN');
  try {
    ids.forEach((id, index) => {
      stmt.run(index + 1, id);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `更新排序失败: ${err.message}` });
  }

  return res.json({ ok: true, count: ids.length });
});

/* ==================== 4. 作品详情 GET /api/works/:id ==================== */
router.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).json({ error: '作品不存在' });
  }

  const db = getDb();
  const isAdmin = Boolean(req.admin);
  const work = db
    .prepare('SELECT * FROM works WHERE id = ? AND deleted_at IS NULL')
    .get(id);

  // private 仅站长可见，访客一律返回 404 防止枚举探测
  if (!work || (work.visibility === 'private' && !isAdmin)) {
    return res.status(404).json({ error: '作品不存在' });
  }

  // views 按指纹 + 天去重计数
  const fp = clientFingerprint(req);
  const day = currentShDay();
  const viewInsert = db
    .prepare('INSERT OR IGNORE INTO work_views (work_id, fingerprint, view_day) VALUES (?, ?, ?)')
    .run(id, fp, day);
  if (viewInsert.changes > 0) {
    db.prepare('UPDATE works SET views = views + 1 WHERE id = ?').run(id);
    work.views += 1;
  }

  const canSeeDownloads = isAdmin || Number(work.allow_download) === 1;
  const rawAssets = db
    .prepare('SELECT * FROM work_assets WHERE work_id = ? ORDER BY sort_order ASC, id ASC')
    .all(id);

  const assets = rawAssets
    .filter((a) => canSeeDownloads || (a.role !== 'source' && a.role !== 'extra'))
    .map((a) => {
      const item = {
        id: a.id,
        work_id: a.work_id,
        role: a.role,
        original_name: a.original_name,
        mime: a.mime,
        size_bytes: a.size_bytes,
        width: a.width,
        height: a.height,
        sort_order: a.sort_order,
        created_at: a.created_at,
        url: buildMediaUrl(a),
      };
      if (isAdmin) {
        item.storage_name = a.storage_name;
      }
      return item;
    });

  const coverAsset =
    rawAssets.find((a) => a.role === 'poster' || a.role === 'thumb') ||
    rawAssets.find((a) => String(a.mime || '').startsWith('image/'));

  const likedRow = db
    .prepare('SELECT 1 FROM work_likes WHERE work_id = ? AND fingerprint = ?')
    .get(id, fp);

  const detail = {
    id: work.id,
    kind: work.kind,
    title: work.title,
    summary: work.summary,
    body_md: work.body_md,
    cover_url: work.cover_url || (coverAsset ? buildMediaUrl(coverAsset) : ''),
    tags: safeJsonParse(work.tags, []),
    ai_tool: work.ai_tool,
    gen_meta: safeJsonParse(work.gen_meta, {}),
    is_ai_generated: Number(work.is_ai_generated) === 1,
    width: work.width,
    height: work.height,
    duration_sec: work.duration_sec,
    waveform_json: work.waveform_json,
    stats: safeJsonParse(work.stats_json, {}),
    featured: Number(work.featured) === 1,
    allow_download: Number(work.allow_download) === 1,
    license: work.license,
    sort_order: work.sort_order,
    views: work.views,
    likes: work.likes,
    liked_by_me: Boolean(likedRow),
    source_spark_id: work.source_spark_id,
    created_at: work.created_at,
    updated_at: work.updated_at,
    assets,
  };
  if (isAdmin || work.visibility !== 'public') {
    detail.visibility = work.visibility;
  }

  return res.json({ work: detail });
});

/* ==================== 5. 创建与更新作品 POST / PUT /api/works ==================== */
function normalizeAndValidateWorkPayload(body, existing = null) {
  const kind = String(body?.kind ?? existing?.kind ?? '').trim();
  if (!WORK_KINDS.has(kind)) {
    throw new Error('作品类型 kind 必须为 image / video / model / audio / script 之一');
  }

  const title = sliceCodePoints(String(body?.title ?? existing?.title ?? '').trim(), MAX_TITLE_CHARS);
  if (!title) {
    throw new Error('作品标题不能为空');
  }

  const summary = sliceCodePoints(
    String(body?.summary ?? existing?.summary ?? '').trim(),
    MAX_SUMMARY_CHARS
  );
  const body_md = sliceCodePoints(
    String(body?.body_md ?? existing?.body_md ?? ''),
    MAX_BODY_MD_CHARS
  );

  const cover_url = sliceCodePoints(
    String(body?.cover_url ?? existing?.cover_url ?? '').trim(),
    300
  );
  if (
    cover_url &&
    !cover_url.startsWith('/media/works/') &&
    !cover_url.startsWith('/uploads/') &&
    !cover_url.startsWith('/images/') &&
    !/^https?:\/\//i.test(cover_url)
  ) {
    throw new Error('cover_url 必须为站内受管媒体路径或合法的 http/https 链接');
  }

  const tagsArr =
    body?.tags !== undefined ? parseTagsArray(body.tags) : safeJsonParse(existing?.tags, []);
  const tags = JSON.stringify(tagsArr);

  const ai_tool = sliceCodePoints(String(body?.ai_tool ?? existing?.ai_tool ?? '').trim(), 80);

  let genMetaObj = {};
  if (body?.gen_meta !== undefined) {
    if (typeof body.gen_meta === 'string') {
      genMetaObj = safeJsonParse(body.gen_meta, {});
    } else if (body.gen_meta && typeof body.gen_meta === 'object' && !Array.isArray(body.gen_meta)) {
      genMetaObj = body.gen_meta;
    }
  } else if (existing) {
    genMetaObj = safeJsonParse(existing.gen_meta, {});
  }
  const gen_meta = JSON.stringify(genMetaObj);
  if (Buffer.byteLength(gen_meta, 'utf8') > MAX_GEN_META_BYTES) {
    throw new Error('生成参数 gen_meta 序列化后不能超过 16 KB');
  }

  const is_ai_generated =
    body?.is_ai_generated !== undefined
      ? body.is_ai_generated === false || Number(body.is_ai_generated) === 0
        ? 0
        : 1
      : existing
        ? Number(existing.is_ai_generated)
        : 1;

  const width = Math.max(0, Math.min(65535, Number.parseInt(body?.width ?? existing?.width ?? 0, 10) || 0));
  const height = Math.max(
    0,
    Math.min(65535, Number.parseInt(body?.height ?? existing?.height ?? 0, 10) || 0)
  );
  const rawDur = Number(body?.duration_sec ?? existing?.duration_sec ?? 0);
  const duration_sec = Number.isFinite(rawDur) && rawDur >= 0 ? Math.min(86400, rawDur) : 0;

  let waveform_json = existing?.waveform_json ?? '';
  if (body?.waveform_json !== undefined) {
    waveform_json =
      typeof body.waveform_json === 'string'
        ? body.waveform_json.trim()
        : JSON.stringify(body.waveform_json);
    if (Buffer.byteLength(waveform_json, 'utf8') > MAX_WAVEFORM_BYTES) {
      throw new Error('音频波形数据 waveform_json 超出 16 KB 上限');
    }
  }

  let statsObj = existing ? safeJsonParse(existing.stats_json, {}) : {};
  if (body?.stats_json !== undefined || body?.stats !== undefined) {
    const rawStats = body.stats_json !== undefined ? body.stats_json : body.stats;
    if (typeof rawStats === 'string') {
      statsObj = safeJsonParse(rawStats, {});
    } else if (rawStats && typeof rawStats === 'object' && !Array.isArray(rawStats)) {
      statsObj = rawStats;
    }
  }
  if (kind === 'script' && body_md && statsObj.wordCount === undefined) {
    const wordCount = body_md.replace(/\s+/g, '').length;
    statsObj = {
      ...statsObj,
      wordCount,
      readingMinutes: Math.max(1, Math.ceil(wordCount / 400)),
    };
  }
  const stats_json = JSON.stringify(statsObj);
  if (Buffer.byteLength(stats_json, 'utf8') > MAX_STATS_BYTES) {
    throw new Error('媒体统计信息 stats_json 超出 8 KB 上限');
  }

  const visibility = String(body?.visibility ?? existing?.visibility ?? 'public').trim();
  if (!VISIBILITY_VALUES.has(visibility)) {
    throw new Error('visibility 必须为 public / unlisted / private 之一');
  }

  const featured =
    body?.featured !== undefined
      ? body.featured === true || Number(body.featured) === 1
        ? 1
        : 0
      : existing
        ? Number(existing.featured)
        : 0;

  const allow_download =
    body?.allow_download !== undefined
      ? body.allow_download === true || Number(body.allow_download) === 1
        ? 1
        : 0
      : existing
        ? Number(existing.allow_download)
        : 0;

  const license =
    sliceCodePoints(String(body?.license ?? existing?.license ?? 'CC BY-NC 4.0').trim(), 64) ||
    'CC BY-NC 4.0';

  const sort_order = Number.isFinite(Number(body?.sort_order))
    ? Number.parseInt(body.sort_order, 10)
    : existing
      ? Number(existing.sort_order)
      : 100;

  const rawSparkId = body?.source_spark_id !== undefined ? body.source_spark_id : existing?.source_spark_id;
  const source_spark_id =
    rawSparkId !== null && rawSparkId !== '' && Number.isInteger(Number(rawSparkId)) && Number(rawSparkId) > 0
      ? Number(rawSparkId)
      : null;

  // 校验引用的资产列表（若提供 assets 数组）
  let validatedAssets = null;
  if (body?.assets !== undefined) {
    if (!Array.isArray(body.assets)) {
      throw new Error('assets 字段必须为数组');
    }
    if (body.assets.length > 40) {
      throw new Error('单个作品最多关联 40 个媒体附件');
    }

    validatedAssets = body.assets.map((rawAsset, idx) => {
      const role = String(rawAsset?.role || 'main').trim();
      if (!ASSET_ROLES.has(role)) {
        throw new Error(`第 ${idx + 1} 个附件的 role 无效`);
      }
      const storageName = String(rawAsset?.storageName || rawAsset?.storage_name || '').trim();
      const absPath = resolveSafeStoragePath(storageName);
      if (!absPath) {
        throw new Error(`第 ${idx + 1} 个附件的 storageName 格式非法`);
      }

      const staged = stagedUploads.get(storageName);
      const existsOnDisk = fs.existsSync(absPath);
      if (!staged && !existsOnDisk) {
        throw new Error(`引用的媒体文件不存在或已过期: ${storageName}`);
      }
      if (!existsOnDisk) {
        throw new Error(`媒体文件在磁盘上缺失: ${storageName}`);
      }

      const diskStat = fs.statSync(absPath);
      const original_name = sliceCodePoints(
        String(
          rawAsset?.originalName ?? rawAsset?.original_name ?? staged?.originalName ?? path.basename(storageName)
        ).trim(),
        180
      );
      const mime = sliceCodePoints(
        String(rawAsset?.mime ?? staged?.mime ?? 'application/octet-stream').trim(),
        100
      );
      const aWidth = Math.max(
        0,
        Number.parseInt(rawAsset?.width ?? staged?.width ?? 0, 10) || 0
      );
      const aHeight = Math.max(
        0,
        Number.parseInt(rawAsset?.height ?? staged?.height ?? 0, 10) || 0
      );
      const aSort = Number.isFinite(Number(rawAsset?.sort_order))
        ? Number.parseInt(rawAsset.sort_order, 10)
        : idx;

      return {
        role,
        storage_name: storageName,
        original_name,
        mime,
        size_bytes: diskStat.size,
        width: aWidth,
        height: aHeight,
        sort_order: aSort,
      };
    });
  }

  return {
    kind,
    title,
    summary,
    body_md,
    cover_url,
    tags,
    ai_tool,
    gen_meta,
    is_ai_generated,
    width,
    height,
    duration_sec,
    waveform_json,
    stats_json,
    visibility,
    featured,
    allow_download,
    license,
    sort_order,
    source_spark_id,
    validatedAssets,
  };
}

router.post('/', requireAdmin, (req, res) => {
  let clean;
  try {
    clean = normalizeAndValidateWorkPayload(req.body, null);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const db = getDb();
  let workId = 0;

  db.exec('BEGIN');
  try {
    const info = db
      .prepare(
        `INSERT INTO works (
          kind, title, summary, body_md, cover_url, tags,
          ai_tool, gen_meta, is_ai_generated,
          width, height, duration_sec, waveform_json, stats_json,
          visibility, featured, allow_download, license, sort_order, source_spark_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        clean.kind,
        clean.title,
        clean.summary,
        clean.body_md,
        clean.cover_url,
        clean.tags,
        clean.ai_tool,
        clean.gen_meta,
        clean.is_ai_generated,
        clean.width,
        clean.height,
        clean.duration_sec,
        clean.waveform_json,
        clean.stats_json,
        clean.visibility,
        clean.featured,
        clean.allow_download,
        clean.license,
        clean.sort_order,
        clean.source_spark_id
      );

    workId = Number(info.lastInsertRowid);

    if (clean.validatedAssets?.length) {
      const insAsset = db.prepare(
        `INSERT INTO work_assets (
          work_id, role, storage_name, original_name, mime, size_bytes, width, height, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      let autoCoverUrl = clean.cover_url;
      let autoWidth = clean.width;
      let autoHeight = clean.height;

      for (const a of clean.validatedAssets) {
        const aInfo = insAsset.run(
          workId,
          a.role,
          a.storage_name,
          a.original_name,
          a.mime,
          a.size_bytes,
          a.width,
          a.height,
          a.sort_order
        );
        stagedUploads.delete(a.storage_name);

        if (
          !autoCoverUrl &&
          (a.role === 'poster' || a.role === 'thumb' || a.mime.startsWith('image/'))
        ) {
          autoCoverUrl = buildMediaUrl({
            id: Number(aInfo.lastInsertRowid),
            original_name: a.original_name,
            storage_name: a.storage_name,
          });
        }
        if (!autoWidth && a.width > 0 && (a.role === 'main' || a.role === 'poster')) {
          autoWidth = a.width;
          autoHeight = a.height;
        }
      }

      if (autoCoverUrl !== clean.cover_url || autoWidth !== clean.width) {
        db.prepare('UPDATE works SET cover_url = ?, width = ?, height = ? WHERE id = ?').run(
          autoCoverUrl,
          autoWidth,
          autoHeight,
          workId
        );
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `创建作品失败: ${err.message}` });
  }

  const created = db.prepare('SELECT * FROM works WHERE id = ?').get(workId);
  const assets = db
    .prepare('SELECT * FROM work_assets WHERE work_id = ? ORDER BY sort_order ASC, id ASC')
    .all(workId)
    .map((a) => ({ ...a, url: buildMediaUrl(a) }));

  return res.status(201).json({
    work: {
      ...created,
      tags: safeJsonParse(created.tags, []),
      gen_meta: safeJsonParse(created.gen_meta, {}),
      stats: safeJsonParse(created.stats_json, {}),
      is_ai_generated: Number(created.is_ai_generated) === 1,
      featured: Number(created.featured) === 1,
      allow_download: Number(created.allow_download) === 1,
      assets,
    },
  });
});

router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的作品 ID' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM works WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!existing) {
    return res.status(404).json({ error: '作品不存在' });
  }

  let clean;
  try {
    clean = normalizeAndValidateWorkPayload(req.body, existing);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE works SET
        kind = ?, title = ?, summary = ?, body_md = ?, cover_url = ?, tags = ?,
        ai_tool = ?, gen_meta = ?, is_ai_generated = ?,
        width = ?, height = ?, duration_sec = ?, waveform_json = ?, stats_json = ?,
        visibility = ?, featured = ?, allow_download = ?, license = ?,
        sort_order = ?, source_spark_id = ?, updated_at = datetime('now', '+8 hours')
       WHERE id = ?`
    ).run(
      clean.kind,
      clean.title,
      clean.summary,
      clean.body_md,
      clean.cover_url,
      clean.tags,
      clean.ai_tool,
      clean.gen_meta,
      clean.is_ai_generated,
      clean.width,
      clean.height,
      clean.duration_sec,
      clean.waveform_json,
      clean.stats_json,
      clean.visibility,
      clean.featured,
      clean.allow_download,
      clean.license,
      clean.sort_order,
      clean.source_spark_id,
      id
    );

    if (clean.validatedAssets !== null) {
      db.prepare('DELETE FROM work_assets WHERE work_id = ?').run(id);
      const insAsset = db.prepare(
        `INSERT INTO work_assets (
          work_id, role, storage_name, original_name, mime, size_bytes, width, height, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      let autoCoverUrl = clean.cover_url;
      for (const a of clean.validatedAssets) {
        const aInfo = insAsset.run(
          id,
          a.role,
          a.storage_name,
          a.original_name,
          a.mime,
          a.size_bytes,
          a.width,
          a.height,
          a.sort_order
        );
        stagedUploads.delete(a.storage_name);
        if (
          !autoCoverUrl &&
          (a.role === 'poster' || a.role === 'thumb' || a.mime.startsWith('image/'))
        ) {
          autoCoverUrl = buildMediaUrl({
            id: Number(aInfo.lastInsertRowid),
            original_name: a.original_name,
            storage_name: a.storage_name,
          });
        }
      }
      if (autoCoverUrl && autoCoverUrl !== clean.cover_url) {
        db.prepare('UPDATE works SET cover_url = ? WHERE id = ?').run(autoCoverUrl, id);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `更新作品失败: ${err.message}` });
  }

  const updated = db.prepare('SELECT * FROM works WHERE id = ?').get(id);
  const assets = db
    .prepare('SELECT * FROM work_assets WHERE work_id = ? ORDER BY sort_order ASC, id ASC')
    .all(id)
    .map((a) => ({ ...a, url: buildMediaUrl(a) }));

  return res.json({
    work: {
      ...updated,
      tags: safeJsonParse(updated.tags, []),
      gen_meta: safeJsonParse(updated.gen_meta, {}),
      stats: safeJsonParse(updated.stats_json, {}),
      is_ai_generated: Number(updated.is_ai_generated) === 1,
      featured: Number(updated.featured) === 1,
      allow_download: Number(updated.allow_download) === 1,
      assets,
    },
  });
});

/* ==================== 6. 软删除 DELETE /api/works/:id ==================== */
router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的作品 ID' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `UPDATE works
       SET deleted_at = datetime('now', '+8 hours'), updated_at = datetime('now', '+8 hours')
       WHERE id = ? AND deleted_at IS NULL`
    )
    .run(id);

  if (info.changes === 0) {
    return res.status(404).json({ error: '作品不存在' });
  }

  return res.json({ ok: true, undoKind: 'work', undoId: id });
});

/* ==================== 7. 指纹限赞 + IP 速率限制 POST /api/works/:id/like ==================== */
router.post('/:id/like', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的作品 ID' });
  }

  const ip = getClientIp(req);
  const rate = checkIpRateLimit(likeIpRateMap, ip, 20, 60 * 1000);
  if (!rate.allowed) {
    return res
      .status(429)
      .json({ error: `点赞请求过于频繁，请 ${rate.waitSec} 秒后再试` });
  }

  const db = getDb();
  const work = db
    .prepare('SELECT id, likes, visibility FROM works WHERE id = ? AND deleted_at IS NULL')
    .get(id);

  if (!work || (work.visibility === 'private' && !req.admin)) {
    return res.status(404).json({ error: '作品不存在' });
  }

  const fp = clientFingerprint(req);
  const ins = db
    .prepare('INSERT OR IGNORE INTO work_likes (work_id, fingerprint) VALUES (?, ?)')
    .run(id, fp);

  if (ins.changes === 0) {
    return res.status(409).json({
      error: '同一访客指纹仅可为该作品点赞一次',
      id,
      likes: work.likes,
      alreadyLiked: true,
    });
  }

  db.prepare('UPDATE works SET likes = likes + 1 WHERE id = ?').run(id);
  const latest = db.prepare('SELECT likes FROM works WHERE id = ?').get(id);

  return res.json({
    ok: true,
    id,
    likes: latest?.likes ?? work.likes + 1,
    alreadyLiked: false,
  });
});

/* ==================== 8. 带权限与 Range 的媒体输出 GET /media/works/:assetId/:slug? ==================== */
worksMediaRouter.get('/:assetId/:slug?', (req, res) => {
  const assetId = Number(req.params.assetId);
  if (!Number.isInteger(assetId) || assetId <= 0) {
    return res.status(404).end();
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT a.id, a.work_id, a.role, a.storage_name, a.original_name, a.mime, a.size_bytes,
              w.visibility, w.allow_download, w.deleted_at
       FROM work_assets a
       JOIN works w ON w.id = a.work_id
       WHERE a.id = ?`
    )
    .get(assetId);

  if (!row || row.deleted_at !== null) {
    return res.status(404).end();
  }

  const isAdmin = Boolean(req.admin);
  // private 作品仅站长可见，访客返回 404 不暴露存在性
  if (row.visibility === 'private' && !isAdmin) {
    return res.status(404).end();
  }

  const isDownloadAttachment = row.role === 'source' || row.role === 'extra';
  if (isDownloadAttachment && !isAdmin && Number(row.allow_download) !== 1) {
    return res.status(403).json({ error: '该作品未开放源文件或附件下载' });
  }

  // 严格仅通过数据库中的 storage_name 映射磁盘路径，彻底忽略用户路径输入
  const absPath = resolveSafeStoragePath(row.storage_name);
  if (!absPath || !fs.existsSync(absPath)) {
    return res.status(404).end();
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (row.mime) {
    res.setHeader('Content-Type', row.mime);
  }

  if (row.visibility === 'public') {
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  } else if (row.visibility === 'private') {
    res.setHeader('Cache-Control', 'private, no-store');
  } else {
    res.setHeader('Cache-Control', 'private, max-age=3600');
  }

  if (isDownloadAttachment) {
    const rawDownloadName =
      path.basename(String(row.original_name || row.storage_name)).replace(/[\x00-\x1f"\\]/g, '_') ||
      'attachment';
    const asciiFallback = rawDownloadName.replace(/[^\x20-\x7E]/g, '_') || 'attachment';
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(rawDownloadName)}`
    );
  }

  return res.sendFile(absPath, {
    acceptRanges: true,
    cacheControl: false,
    dotfiles: 'deny',
  });
});

/* ==================== 9. 独立分享卡片路由 GET /w/:id (OG + meta refresh，零内联脚本) ==================== */
worksOgRouter.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).type('html').send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>作品不存在</body></html>');
  }

  const db = getDb();
  const work = db
    .prepare(
      `SELECT id, kind, title, summary, body_md, cover_url, ai_tool, visibility
       FROM works
       WHERE id = ? AND deleted_at IS NULL AND visibility IN ('public', 'unlisted')`
    )
    .get(id);

  if (!work) {
    return res.status(404).type('html').send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>作品不存在或未公开</body></html>');
  }

  let coverPath = work.cover_url || '';
  if (!coverPath) {
    const asset = db
      .prepare(
        `SELECT id, original_name, storage_name, role, mime
         FROM work_assets
         WHERE work_id = ? AND mime LIKE 'image/%'
         ORDER BY CASE role WHEN 'poster' THEN 0 WHEN 'thumb' THEN 1 WHEN 'preview' THEN 2 ELSE 3 END, id ASC
         LIMIT 1`
      )
      .get(id);
    if (asset) coverPath = buildMediaUrl(asset);
  }

  const origin = `${req.protocol}://${req.get('host')}`;
  const shareUrl = `${origin}/w/${work.id}`;
  const targetHashUrl = `/#works/${work.id}`;
  const ogImage = coverPath
    ? /^https?:\/\//i.test(coverPath)
      ? coverPath
      : `${origin}${coverPath.startsWith('/') ? '' : '/'}${coverPath}`
    : '';

  const kindNames = {
    image: '图像作品',
    video: '视频影像',
    model: '3D 模型',
    audio: '音频音乐',
    script: '剧本文字',
  };
  const fallbackDesc =
    work.summary ||
    sliceCodePoints(String(work.body_md || '').replace(/\s+/g, ' ').trim(), 140) ||
    `${kindNames[work.kind] || 'AI 造物'}${work.ai_tool ? ` · ${work.ai_tool}` : ''} — WORKS ARCHIVE`;

  const safeTitle = escapeHtmlAttr(`${work.title} // WORKS ARCHIVE`);
  const safeDesc = escapeHtmlAttr(fallbackDesc);
  const safeUrl = escapeHtmlAttr(shareUrl);
  const safeImage = escapeHtmlAttr(ogImage);
  const safeTarget = escapeHtmlAttr(targetHashUrl);

  res.setHeader(
    'Cache-Control',
    work.visibility === 'public' ? 'public, max-age=300' : 'private, no-store'
  );
  return res.type('html').send(
    `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:description" content="${safeDesc}" />
  <meta property="og:url" content="${safeUrl}" />
  ${safeImage ? `<meta property="og:image" content="${safeImage}" />` : ''}
  <meta name="twitter:card" content="${safeImage ? 'summary_large_image' : 'summary'}" />
  <meta name="twitter:title" content="${safeTitle}" />
  <meta name="twitter:description" content="${safeDesc}" />
  ${safeImage ? `<meta name="twitter:image" content="${safeImage}" />` : ''}
  <meta http-equiv="refresh" content="0;url=${safeTarget}" />
</head>
<body>
  <p>正在进入成果展示检视舱… <a href="${safeTarget}">如果未自动跳转，请点击此处</a></p>
</body>
</html>`
  );
});

/* ==================== 9. 孤儿临时文件与 30 天软删过期物理清理 ==================== */
export async function cleanupWorksStorage() {
  const now = Date.now();
  const orphanThresholdMs = 24 * 3600 * 1000; // 24 小时

  for (const [k, rec] of stagedUploads.entries()) {
    if (now - rec.createdAt > orphanThresholdMs) {
      stagedUploads.delete(k);
    }
  }

  await fs.promises.mkdir(WORKS_DATA_DIR, { recursive: true });

  // 1) 清理 .tmp 目录下超过 24 小时的残留临时文件
  if (fs.existsSync(WORKS_TMP_DIR)) {
    const tmpEntries = await fs.promises.readdir(WORKS_TMP_DIR, { withFileTypes: true });
    for (const ent of tmpEntries) {
      if (!ent.isFile()) continue;
      const p = path.join(WORKS_TMP_DIR, ent.name);
      const st = await fs.promises.stat(p).catch(() => null);
      if (st && now - st.mtimeMs > orphanThresholdMs) {
        await fs.promises.rm(p, { force: true }).catch(() => {});
      }
    }
  }

  const db = getDb();

  // 2) 物理删除软删超过 30 天的作品及其不再被其他作品引用的磁盘文件
  const expiredWorks = db
    .prepare(
      `SELECT id FROM works
       WHERE deleted_at IS NOT NULL
         AND datetime(deleted_at) < datetime('now', '+8 hours', '-30 days')`
    )
    .all();

  if (expiredWorks.length) {
    for (const w of expiredWorks) {
      const assets = db
        .prepare('SELECT storage_name FROM work_assets WHERE work_id = ?')
        .all(w.id);
      db.prepare('DELETE FROM works WHERE id = ?').run(w.id);
      for (const a of assets) {
        const stillUsed = db
          .prepare('SELECT 1 FROM work_assets WHERE storage_name = ? LIMIT 1')
          .get(a.storage_name);
        if (!stillUsed) {
          const abs = resolveSafeStoragePath(a.storage_name);
          if (abs) await fs.promises.rm(abs, { force: true }).catch(() => {});
        }
      }
    }
  }

  // 3) 扫描 data/works/<yyyy>/<mm>/ 下超过 24 小时且未被任何 work_assets 引用的孤儿文件
  const referencedSet = new Set(
    db
      .prepare('SELECT DISTINCT storage_name FROM work_assets')
      .all()
      .map((r) => r.storage_name)
  );

  const years = await fs.promises.readdir(WORKS_DATA_DIR, { withFileTypes: true });
  for (const yDir of years) {
    if (!yDir.isDirectory() || !/^\d{4}$/.test(yDir.name)) continue;
    const yPath = path.join(WORKS_DATA_DIR, yDir.name);
    const months = await fs.promises.readdir(yPath, { withFileTypes: true });
    for (const mDir of months) {
      if (!mDir.isDirectory() || !/^(?:0[1-9]|1[0-2])$/.test(mDir.name)) continue;
      const mPath = path.join(yPath, mDir.name);
      const files = await fs.promises.readdir(mPath, { withFileTypes: true });
      for (const f of files) {
        if (!f.isFile()) continue;
        const relKey = `${yDir.name}/${mDir.name}/${f.name}`;
        if (referencedSet.has(relKey)) continue;
        const fullPath = path.join(mPath, f.name);
        const st = await fs.promises.stat(fullPath).catch(() => null);
        if (st && now - st.mtimeMs > orphanThresholdMs) {
          await fs.promises.rm(fullPath, { force: true }).catch(() => {});
        }
      }
    }
  }

  // 4) 顺带清理 14 天以前的去重浏览指纹日志
  db.prepare(
    `DELETE FROM work_views WHERE view_day < date('now', '+8 hours', '-14 days')`
  ).run();
}

export function scheduleWorksCleanup() {
  setTimeout(() => {
    cleanupWorksStorage().catch((err) => console.error('[WorksCleanup]', err));
  }, 2000).unref();

  setInterval(() => {
    cleanupWorksStorage().catch((err) => console.error('[WorksCleanup]', err));
  }, 24 * 3600 * 1000).unref();
}

export default router;
