import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { ROOT_DIR } from '../config.js';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  checkIpRateLimit,
  clientFingerprint,
  validateAndSanitizeImageBuffer,
} from '../utils/security.js';
import {
  OSS_CATEGORIES,
  OSS_CATEGORY_SET,
  OSS_SLUG_RE,
  normalizeSlug,
  parseGithubRepoUrl,
  parseOssGallery,
  parseOssTags,
  sliceChars,
  validateLocalImageUrl,
  validateSafeHttpUrl,
} from '../utils/oss.js';

export { OSS_CATEGORIES, normalizeSlug, parseGithubRepoUrl, validateLocalImageUrl, validateSafeHttpUrl };

const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');
const SLUG_RE = OSS_SLUG_RE;

const likeRateMap = new Map();
const fetchRateMap = new Map();

const router = Router();

function currentShDay() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

const parseTags = parseOssTags;
const parseGallery = parseOssGallery;

function safeJsonArray(raw) {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatProjectRow(row, likedSet = null, includeDetail = false) {
  const tags = safeJsonArray(row.tags).map((t) => String(t)).slice(0, 10);
  const gallery = safeJsonArray(row.gallery_json).map((u) => String(u)).slice(0, 6);
  const gh = parseGithubRepoUrl(row.repo_url);
  const base = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline || '',
    repo_url: row.repo_url,
    repo_path: gh ? gh.repoPath : '',
    homepage_url: row.homepage_url || '',
    cover_url: row.cover_url || '',
    gallery,
    category: row.category || '开发效率',
    tags,
    language: row.language || '',
    license: row.license || '',
    stars_count: Number(row.stars_count || 0),
    featured: Number(row.featured || 0),
    sort_order: Number(row.sort_order ?? 100),
    views: Number(row.views || 0),
    likes: Number(row.likes || 0),
    liked_by_me: likedSet ? likedSet.has(row.id) : false,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (includeDetail) {
    base.description_md = row.description_md || '';
  }
  return base;
}

function validateProjectPayload(body, existing = null) {
  const name = sliceChars(body?.name ?? existing?.name ?? '', 80);
  if (!name) {
    throw new Error('请填写项目名称');
  }

  const rawSlug = body?.slug !== undefined ? body.slug : existing?.slug || '';
  const slug = normalizeSlug(rawSlug, name);
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error('Slug 必须为 2–60 位小写字母、数字或短横线（如 open-webui）');
  }

  const tagline = sliceChars(body?.tagline ?? existing?.tagline ?? '', 160);
  const description_md = sliceChars(body?.description_md ?? existing?.description_md ?? '', 12000);
  const repo_url = validateSafeHttpUrl(body?.repo_url ?? existing?.repo_url ?? '', {
    required: true,
    label: '仓库地址',
  });
  const homepage_url = validateSafeHttpUrl(body?.homepage_url ?? existing?.homepage_url ?? '', {
    required: false,
    label: '官网 / 文档地址',
  });

  const cover_url = validateLocalImageUrl(body?.cover_url ?? existing?.cover_url ?? '', '封面图地址');
  const galleryArr =
    body?.gallery !== undefined
      ? parseGallery(body.gallery)
      : body?.gallery_json !== undefined
        ? parseGallery(body.gallery_json)
        : existing
          ? safeJsonArray(existing.gallery_json)
          : [];

  const categoryRaw = String(body?.category ?? existing?.category ?? '开发效率').trim();
  const category = OSS_CATEGORY_SET.has(categoryRaw) ? categoryRaw : '开发效率';
  if (body?.category !== undefined && !OSS_CATEGORY_SET.has(categoryRaw)) {
    throw new Error(`不支持的分类：${categoryRaw}`);
  }

  const tagsArr =
    body?.tags !== undefined
      ? parseTags(body.tags)
      : existing
        ? safeJsonArray(existing.tags)
        : [];

  const language = sliceChars(body?.language ?? existing?.language ?? '', 40);
  const license = sliceChars(body?.license ?? existing?.license ?? '', 40);

  const rawStars = body?.stars_count !== undefined ? Number(body.stars_count) : Number(existing?.stars_count ?? 0);
  const stars_count = Number.isFinite(rawStars) ? Math.max(0, Math.min(10_000_000, Math.round(rawStars))) : 0;

  const featured =
    body?.featured !== undefined
      ? body.featured === true || body.featured === 1 || body.featured === '1'
        ? 1
        : 0
      : Number(existing?.featured || 0);

  const rawSort = body?.sort_order !== undefined ? Number(body.sort_order) : Number(existing?.sort_order ?? 100);
  const sort_order = Number.isFinite(rawSort) ? Math.max(0, Math.min(99999, Math.round(rawSort))) : 100;

  return {
    slug,
    name,
    tagline,
    description_md,
    repo_url,
    homepage_url,
    cover_url,
    gallery_json: JSON.stringify(galleryArr),
    category,
    tags: JSON.stringify(tagsArr),
    language,
    license,
    stars_count,
    featured,
    sort_order,
  };
}

function saveOssDataUrlImage(dataUrl) {
  const str = String(dataUrl || '').trim();
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(str);
  if (!match) {
    throw new Error('仅支持有效的 Base64 图片数据');
  }
  const cleanB64 = match[1].replace(/\s+/g, '');
  const rawBuf = Buffer.from(cleanB64, 'base64');
  if (rawBuf.length === 0) {
    throw new Error('图片数据为空');
  }
  if (rawBuf.length > 5 * 1024 * 1024) {
    throw new Error('单张图片不能超过 5 MB');
  }
  const { ext, buffer, width, height } = validateAndSanitizeImageBuffer(rawBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `oss-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return { url: `/uploads/${filename}`, width: width || 0, height: height || 0, sizeBytes: buffer.length };
}

/* ==================== 1. 公开列表与筛选分面 GET /api/oss ==================== */
router.get('/', (req, res) => {
  const db = getDb();
  const category = String(req.query.category || '').trim();
  const tag = String(req.query.tag || '').trim().replace(/^#+/, '');
  const lang = String(req.query.lang || '').trim();
  const q = String(req.query.q || '').trim();
  const sort = String(req.query.sort || 'featured').trim();
  const limit = Math.max(1, Math.min(60, Number.parseInt(req.query.limit ?? '24', 10) || 24));
  const offset = Math.max(0, Number.parseInt(req.query.offset ?? '0', 10) || 0);

  const where = ['deleted_at IS NULL'];
  const params = [];

  if (category && OSS_CATEGORY_SET.has(category)) {
    where.push('category = ?');
    params.push(category);
  }
  if (lang) {
    where.push('LOWER(language) = LOWER(?)');
    params.push(lang);
  }
  if (tag) {
    where.push('LOWER(tags) LIKE LOWER(?)');
    params.push(`%"${tag.replace(/[%_\\]/g, '')}"%`);
  }
  if (q) {
    const like = `%${q.slice(0, 80)}%`;
    where.push('(name LIKE ? OR tagline LIKE ? OR tags LIKE ? OR language LIKE ? OR repo_url LIKE ?)');
    params.push(like, like, like, like, like);
  }

  let orderBy = 'featured DESC, sort_order ASC, id DESC';
  if (sort === 'stars') {
    orderBy = 'stars_count DESC, featured DESC, id DESC';
  } else if (sort === 'latest') {
    orderBy = 'id DESC';
  } else if (sort === 'popular') {
    orderBy = 'likes DESC, views DESC, stars_count DESC, id DESC';
  } else if (sort === 'name') {
    orderBy = 'name COLLATE NOCASE ASC, id ASC';
  }

  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS c FROM oss_projects WHERE ${whereSql}`).get(...params)?.c || 0;
  const rows = db
    .prepare(
      `SELECT id, slug, name, tagline, repo_url, homepage_url, cover_url, gallery_json,
              category, tags, language, license, stars_count, featured, sort_order,
              views, likes, created_at, updated_at
       FROM oss_projects
       WHERE ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  // 顶部 Steam 精选横屏舞台数据（Top 5 精选/高星，不受当前分页影响）
  const featuredRows = db
    .prepare(
      `SELECT id, slug, name, tagline, repo_url, homepage_url, cover_url, gallery_json,
              category, tags, language, license, stars_count, featured, sort_order,
              views, likes, created_at, updated_at
       FROM oss_projects
       WHERE deleted_at IS NULL
       ORDER BY featured DESC, stars_count DESC, likes DESC, id DESC
       LIMIT 5`
    )
    .all();

  const fp = clientFingerprint(req);
  const likedSet = new Set();
  const allReturnedIds = Array.from(new Set([...rows.map((r) => r.id), ...featuredRows.map((r) => r.id)]));
  if (allReturnedIds.length) {
    const placeholders = allReturnedIds.map(() => '?').join(',');
    const likedRows = db
      .prepare(`SELECT project_id FROM oss_likes WHERE fingerprint = ? AND project_id IN (${placeholders})`)
      .all(fp, ...allReturnedIds);
    for (const lr of likedRows) likedSet.add(lr.project_id);
  }

  // 全量活跃项目的分类计数、语言、热门标签与总星数
  const allActive = db
    .prepare('SELECT category, language, tags, stars_count FROM oss_projects WHERE deleted_at IS NULL')
    .all();

  const catCountMap = new Map(OSS_CATEGORIES.map((c) => [c, 0]));
  const langCountMap = new Map();
  const tagCountMap = new Map();
  let totalStars = 0;

  for (const row of allActive) {
    totalStars += Number(row.stars_count || 0);
    if (catCountMap.has(row.category)) {
      catCountMap.set(row.category, catCountMap.get(row.category) + 1);
    }
    const lg = String(row.language || '').trim();
    if (lg) langCountMap.set(lg, (langCountMap.get(lg) || 0) + 1);
    for (const t of safeJsonArray(row.tags)) {
      const k = String(t || '').trim();
      if (k) tagCountMap.set(k, (tagCountMap.get(k) || 0) + 1);
    }
  }

  const facets = {
    totalAll: allActive.length,
    totalStars,
    categories: OSS_CATEGORIES.map((name) => ({ name, count: catCountMap.get(name) || 0 })),
    languages: Array.from(langCountMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    tags: Array.from(tagCountMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 20),
  };

  return res.json({
    projects: rows.map((r) => formatProjectRow(r, likedSet, false)),
    featuredTop: featuredRows.map((r) => formatProjectRow(r, likedSet, false)),
    total,
    hasMore: offset + rows.length < total,
    facets,
  });
});

/* ==================== 2. 站长图片上传 POST /api/oss/upload-image ==================== */
router.post('/upload-image', requireAdmin, (req, res) => {
  const imageData = String(req.body?.imageData || '').trim();
  if (!imageData) {
    return res.status(400).json({ error: '缺少图片数据' });
  }
  try {
    const saved = saveOssDataUrlImage(imageData);
    return res.status(201).json(saved);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

/* ==================== 3. 站长一键抓取 GitHub 元数据（严格防 SSRF） ==================== */
router.post('/fetch-github', requireAdmin, async (req, res) => {
  const ipKey = req.ip || req.socket?.remoteAddress || 'unknown';
  const rate = checkIpRateLimit(fetchRateMap, ipKey, 20, 60 * 1000);
  if (!rate.allowed) {
    return res.status(429).json({ error: `抓取请求过于频繁，请 ${rate.waitSec} 秒后再试` });
  }

  const parsed = parseGithubRepoUrl(req.body?.repoUrl);
  if (!parsed) {
    return res.status(400).json({
      error: '仅支持标准 GitHub 仓库地址（如 https://github.com/owner/repo），已拒绝非 GitHub 或非法链接',
    });
  }

  // 严格锁定唯一上游主机 api.github.com，绝不请求用户输入域名
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'personal-site-oss-radar/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${String(process.env.GITHUB_TOKEN).trim()}`;
  }

  let upstream;
  try {
    upstream = await fetch(apiUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return res.status(502).json({
      error: `无法连接 GitHub API（${err?.name === 'TimeoutError' ? '请求超时' : '网络异常'}），请手动填写项目信息`,
    });
  }

  if (upstream.status === 404) {
    return res.status(404).json({ error: `GitHub 仓库 ${parsed.repoPath} 不存在或为私有仓库，请检查地址或手动填写` });
  }
  if (upstream.status === 403 || upstream.status === 429) {
    return res.status(429).json({
      error: 'GitHub API 当前触发匿名速率限制（可在服务端配置 GITHUB_TOKEN 提升额度），你可先手动填写项目信息',
    });
  }
  if (!upstream.ok) {
    return res.status(502).json({ error: `GitHub API 返回异常状态 (${upstream.status})，请稍后重试或手动填写` });
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return res.status(502).json({ error: 'GitHub API 响应解析失败，请手动填写' });
  }

  let safeHomepage = '';
  if (typeof data.homepage === 'string' && data.homepage.trim()) {
    try {
      safeHomepage = validateSafeHttpUrl(data.homepage.trim(), { required: false });
    } catch {
      safeHomepage = '';
    }
  }

  const spdx = data.license?.spdx_id && data.license.spdx_id !== 'NOASSERTION'
    ? String(data.license.spdx_id)
    : data.license?.name && data.license.name !== 'Other'
      ? String(data.license.name)
      : '';

  const tags = parseTags(Array.isArray(data.topics) ? data.topics : []);

  return res.json({
    meta: {
      name: sliceChars(data.name || parsed.repo, 80),
      slug: normalizeSlug(data.name || parsed.repo, `${parsed.owner}-${parsed.repo}`),
      tagline: sliceChars(data.description || '', 160),
      repo_url: parsed.canonicalUrl,
      homepage_url: safeHomepage,
      language: sliceChars(data.language || '', 40),
      license: sliceChars(spdx, 40),
      stars_count: Math.max(0, Number(data.stargazers_count || 0)),
      tags,
    },
  });
});

/* ==================== 4. 项目详情（支持数字 id 或 slug） GET /api/oss/:idOrSlug ==================== */
router.get('/:idOrSlug', (req, res) => {
  const key = String(req.params.idOrSlug || '').trim();
  const db = getDb();
  let row = null;

  if (/^\d+$/.test(key)) {
    row = db.prepare('SELECT * FROM oss_projects WHERE id = ? AND deleted_at IS NULL').get(Number(key));
  } else if (SLUG_RE.test(key.toLowerCase())) {
    row = db
      .prepare('SELECT * FROM oss_projects WHERE slug = ? AND deleted_at IS NULL')
      .get(key.toLowerCase());
  } else {
    return res.status(400).json({ error: '无效的项目标识' });
  }

  if (!row) {
    return res.status(404).json({ error: '开源项目不存在或已下架' });
  }

  // 按天 + 指纹去重记录浏览量
  const fp = clientFingerprint(req);
  const day = currentShDay();
  const inserted = db
    .prepare('INSERT OR IGNORE INTO oss_views (project_id, fingerprint, day) VALUES (?, ?, ?)')
    .run(row.id, fp, day).changes;
  if (inserted > 0) {
    db.prepare('UPDATE oss_projects SET views = views + 1 WHERE id = ?').run(row.id);
    row.views = Number(row.views || 0) + 1;
  }

  const liked = db
    .prepare('SELECT 1 FROM oss_likes WHERE project_id = ? AND fingerprint = ?')
    .get(row.id, fp);
  const likedSet = liked ? new Set([row.id]) : new Set();

  return res.json({ project: formatProjectRow(row, likedSet, true) });
});

/* ==================== 5. 推荐点赞（每人指纹限赞一次） POST /api/oss/:id/like ==================== */
router.post('/:id/like', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的项目 ID' });
  }

  const ipKey = req.ip || req.socket?.remoteAddress || 'unknown';
  const rate = checkIpRateLimit(likeRateMap, ipKey, 40, 60 * 1000);
  if (!rate.allowed) {
    return res.status(429).json({ error: `操作太快，请 ${rate.waitSec} 秒后再试` });
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, likes FROM oss_projects WHERE id = ? AND deleted_at IS NULL')
    .get(id);
  if (!existing) {
    return res.status(404).json({ error: '开源项目不存在' });
  }

  const fp = clientFingerprint(req);
  const inserted = db
    .prepare('INSERT OR IGNORE INTO oss_likes (project_id, fingerprint) VALUES (?, ?)')
    .run(id, fp).changes;

  if (inserted > 0) {
    db.prepare('UPDATE oss_projects SET likes = likes + 1 WHERE id = ?').run(id);
    return res.json({
      likes: Number(existing.likes || 0) + 1,
      alreadyLiked: false,
      liked_by_me: true,
    });
  }

  return res.json({
    likes: Number(existing.likes || 0),
    alreadyLiked: true,
    liked_by_me: true,
  });
});

/* ==================== 6. 站长新增 / 编辑 / 软删 ==================== */
router.post('/', requireAdmin, (req, res) => {
  let payload;
  try {
    payload = validateProjectPayload(req.body, null);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const db = getDb();
  const conflict = db.prepare('SELECT id, deleted_at FROM oss_projects WHERE slug = ?').get(payload.slug);
  if (conflict) {
    return res.status(409).json({
      error: conflict.deleted_at
        ? `Slug「${payload.slug}」已被已删除项目占用，请更换一个短标识`
        : `Slug「${payload.slug}」已存在，请更换一个短标识`,
    });
  }

  const info = db
    .prepare(
      `INSERT INTO oss_projects (
         slug, name, tagline, description_md, repo_url, homepage_url, cover_url,
         gallery_json, category, tags, language, license, stars_count, featured, sort_order
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      payload.slug,
      payload.name,
      payload.tagline,
      payload.description_md,
      payload.repo_url,
      payload.homepage_url,
      payload.cover_url,
      payload.gallery_json,
      payload.category,
      payload.tags,
      payload.language,
      payload.license,
      payload.stars_count,
      payload.featured,
      payload.sort_order
    );

  const row = db.prepare('SELECT * FROM oss_projects WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ project: formatProjectRow(row, null, true) });
});

router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的项目 ID' });
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM oss_projects WHERE id = ? AND deleted_at IS NULL')
    .get(id);
  if (!existing) {
    return res.status(404).json({ error: '开源项目不存在' });
  }

  let payload;
  try {
    payload = validateProjectPayload(req.body, existing);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const conflict = db
    .prepare('SELECT id FROM oss_projects WHERE slug = ? AND id != ?')
    .get(payload.slug, id);
  if (conflict) {
    return res.status(409).json({ error: `Slug「${payload.slug}」已被其他项目使用` });
  }

  db.prepare(
    `UPDATE oss_projects
     SET slug = ?, name = ?, tagline = ?, description_md = ?, repo_url = ?, homepage_url = ?,
         cover_url = ?, gallery_json = ?, category = ?, tags = ?, language = ?, license = ?,
         stars_count = ?, featured = ?, sort_order = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ?`
  ).run(
    payload.slug,
    payload.name,
    payload.tagline,
    payload.description_md,
    payload.repo_url,
    payload.homepage_url,
    payload.cover_url,
    payload.gallery_json,
    payload.category,
    payload.tags,
    payload.language,
    payload.license,
    payload.stars_count,
    payload.featured,
    payload.sort_order,
    id
  );

  const row = db.prepare('SELECT * FROM oss_projects WHERE id = ?').get(id);
  return res.json({ project: formatProjectRow(row, null, true) });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的项目 ID' });
  }

  const db = getDb();
  const changes = db
    .prepare(
      `UPDATE oss_projects
       SET deleted_at = datetime('now', '+8 hours'), updated_at = datetime('now', '+8 hours')
       WHERE id = ? AND deleted_at IS NULL`
    )
    .run(id).changes;

  if (!changes) {
    return res.status(404).json({ error: '开源项目不存在或已删除' });
  }
  return res.json({ ok: true, undoKind: 'oss', undoId: id });
});

export default router;
