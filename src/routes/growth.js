import { Router } from 'express';
import { getDb } from '../db/index.js';
import { SLUG_REGEX } from '../utils/arcade.js';

export const gardenApiRouter = Router();
export const seoFeedRouter = Router();
export const gameOgRouter = Router();
export const ossOgRouter = Router();

function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function getRequestOrigin(req) {
  const host = req.get('host') || 'localhost:9000';
  return `${req.protocol}://${host}`;
}

function toRfc822Date(rawStr) {
  const s = String(rawStr || '').trim();
  if (!s) return new Date().toUTCString();
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}+08:00`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
}

function toIsoDateOnly(rawStr) {
  const s = String(rawStr || '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : new Date().toISOString().slice(0, 10);
}

function extractSparkTitle(content) {
  const plain = String(content || '')
    .replace(/#[\p{L}\p{N}_/-]+/gu, '')
    .replace(/[*_`>#]/g, '')
    .trim();
  const firstLine = plain.split(/\r?\n/).find((l) => l.trim()) || plain || '数字花园笔记';
  return Array.from(firstLine.trim()).slice(0, 48).join('');
}

function safeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return '';
  }
  return '';
}

function buildIntelMeta(payloadJson, scoresJson) {
  if (!payloadJson) return null;
  let payload;
  try {
    payload = JSON.parse(payloadJson);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;

  let scores = {};
  try {
    scores = JSON.parse(scoresJson || '{}') || {};
  } catch {
    scores = {};
  }

  const starsRaw = Number(payload.stars ?? scores.stars ?? 0);
  const stars = Number.isInteger(starsRaw) ? Math.min(5, Math.max(1, starsRaw)) : 3;
  const quotes = Array.isArray(payload.quotes)
    ? payload.quotes
        .slice(0, 5)
        .map((q) => ({
          text: String(q?.text || '').slice(0, 400),
          from: String(q?.from || '').slice(0, 120),
        }))
        .filter((q) => q.text)
    : [];

  return {
    stars,
    category: String(payload.category || '').slice(0, 32),
    one_liner: String(payload.one_liner || '').slice(0, 240),
    why_it_matters: String(payload.why_it_matters || '').slice(0, 600),
    key_points: Array.isArray(payload.key_points)
      ? payload.key_points.slice(0, 8).map((pt) => String(pt || '').slice(0, 200)).filter(Boolean)
      : [],
    how_to_try: String(payload.how_to_try || '').slice(0, 400),
    quotes,
    source_url: safeHttpUrl(payload.source_url),
    is_weekly: Boolean(payload.is_weekly),
    verifiedBadge: '🤖 AI 整理 · 已人工审核',
  };
}

/* ==========================================================================
   1. 公开数字花园接口：GET /api/garden（公开、分页、按标签与情报元数据筛选）
   ========================================================================== */
gardenApiRouter.get('/', (req, res) => {
  const db = getDb();
  const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '20', 10) || 20, 1), 50);
  const tagFilter = String(req.query.tag || '').trim();
  const minStarsRaw = Number.parseInt(String(req.query.minStars || ''), 10);
  const minStars = Number.isInteger(minStarsRaw) && minStarsRaw >= 1 && minStarsRaw <= 5 ? minStarsRaw : 0;
  const categoryFilter = String(req.query.category || '').trim();
  const rangeRaw = String(req.query.range || 'all').trim().toLowerCase();
  const range = rangeRaw === '7d' || rangeRaw === '30d' ? rangeRaw : 'all';

  const allPublic = db
    .prepare(
      `SELECT s.id, s.content, s.tags, s.color, s.image_url, s.created_at, s.updated_at,
              u.nickname AS author_nickname, u.username AS author_username,
              fd.payload_json AS intel_payload_json, fd.scores_json AS intel_scores_json
       FROM sparks s
       INNER JOIN users u ON u.id = s.user_id
       LEFT JOIN foundry_drafts fd
         ON fd.published_ref = ('spark:' || s.id)
        AND fd.kind = 'intel_card'
        AND fd.status = 'published'
       WHERE s.is_public = 1
         AND s.deleted_at IS NULL
         AND u.role = 'admin'
       ORDER BY s.pinned DESC, s.id DESC`
    )
    .all();

  const tagCounts = new Map();
  const intelCategoryCounts = new Map();
  const enriched = allPublic.map((s) => {
    String(s.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => tagCounts.set(t, (tagCounts.get(t) || 0) + 1));

    const intel = buildIntelMeta(s.intel_payload_json, s.intel_scores_json);
    if (intel?.category) {
      intelCategoryCounts.set(intel.category, (intelCategoryCounts.get(intel.category) || 0) + 1);
    }
    return { ...s, intel };
  });

  const tags = Array.from(tagCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const intelCategories = Array.from(intelCategoryCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  let cutoffStr = '';
  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30;
    cutoffStr = new Date(Date.now() + (8 - days * 24) * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
  }

  let filtered = enriched;
  if (tagFilter) {
    filtered = filtered.filter((s) =>
      String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .some((t) => t === tagFilter || t.startsWith(`${tagFilter}/`))
    );
  }
  if (minStars > 0) {
    filtered = filtered.filter((s) => s.intel && s.intel.stars >= minStars);
  }
  if (categoryFilter) {
    filtered = filtered.filter(
      (s) => s.intel && s.intel.category.toLowerCase() === categoryFilter.toLowerCase()
    );
  }
  if (cutoffStr) {
    filtered = filtered.filter((s) => String(s.created_at || '') >= cutoffStr);
  }

  const total = filtered.length;
  const offset = (page - 1) * limit;
  const sparks = filtered.slice(offset, offset + limit).map((s) => ({
    id: Number(s.id),
    content: s.content,
    tags: String(s.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean),
    color: s.color || 'cyan',
    image_url: s.image_url || '',
    author_nickname: s.author_nickname || '站长',
    author_username: s.author_username || '',
    created_at: s.created_at,
    updated_at: s.updated_at,
    intel: s.intel || null,
  }));

  return res.json({
    sparks,
    tags,
    intelCategories,
    pagination: {
      page,
      limit,
      total,
      hasMore: offset + sparks.length < total,
    },
  });
});

/* ==========================================================================
   2. RSS 2.0 订阅源：GET /feed.xml（最近 30 条公开灵感、新作品、新游戏，全量 XML 转义）
   ========================================================================== */
seoFeedRouter.get('/feed.xml', (req, res) => {
  const db = getDb();
  const origin = getRequestOrigin(req);
  const profile = db.prepare('SELECT site_title, display_name, tagline FROM site_profile WHERE id = 1').get();
  const siteTitle = profile?.site_title || 'NEON // 个人赛博空间';
  const siteDesc = profile?.tagline || '个人赛博空间 · 造物展厅、数字花园、霓虹游戏厅与开源推荐';

  const items = [];

  // 公开灵感
  const sparks = db
    .prepare(
      `SELECT s.id, s.content, s.tags, s.created_at
       FROM sparks s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.is_public = 1 AND s.deleted_at IS NULL AND u.role = 'admin'
       ORDER BY s.id DESC LIMIT 30`
    )
    .all();
  for (const s of sparks) {
    items.push({
      guid: `spark-${s.id}`,
      title: `🌱 ${extractSparkTitle(s.content)}`,
      link: `${origin}/#garden`,
      description: String(s.content || '').slice(0, 500),
      category: '数字花园',
      sortAt: s.created_at || '',
    });
  }

  // 公开新作品
  const works = db
    .prepare(
      `SELECT id, title, summary, body_md, kind, created_at
       FROM works
       WHERE visibility = 'public' AND deleted_at IS NULL
       ORDER BY id DESC LIMIT 30`
    )
    .all();
  for (const w of works) {
    items.push({
      guid: `work-${w.id}`,
      title: `🧬 ${w.title}`,
      link: `${origin}/w/${w.id}`,
      description: String(w.summary || w.body_md || w.title).slice(0, 500),
      category: '成果展示',
      sortAt: w.created_at || '',
    });
  }

  // 已上架游戏
  const games = db
    .prepare(
      `SELECT slug, title, summary, genre, created_at, updated_at
       FROM games
       WHERE status = 'published' AND deleted_at IS NULL
       ORDER BY id DESC LIMIT 30`
    )
    .all();
  for (const g of games) {
    items.push({
      guid: `game-${g.slug}`,
      title: `🕹 ${g.title}`,
      link: `${origin}/g/${encodeURIComponent(g.slug)}`,
      description: String(g.summary || g.title).slice(0, 500),
      category: '霓虹游戏厅',
      sortAt: g.created_at || g.updated_at || '',
    });
  }

  items.sort((a, b) => String(b.sortAt).localeCompare(String(a.sortAt)));
  const top30 = items.slice(0, 30);

  const itemsXml = top30
    .map(
      (it) => `    <item>
      <title>${escapeXml(it.title)}</title>
      <link>${escapeXml(it.link)}</link>
      <guid isPermaLink="false">${escapeXml(it.guid)}</guid>
      <category>${escapeXml(it.category)}</category>
      <pubDate>${escapeXml(toRfc822Date(it.sortAt))}</pubDate>
      <description>${escapeXml(it.description)}</description>
    </item>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(siteTitle)}</title>
    <link>${escapeXml(origin)}/</link>
    <description>${escapeXml(siteDesc)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${escapeXml(new Date().toUTCString())}</lastBuildDate>
    <atom:link href="${escapeXml(origin)}/feed.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>`;

  res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.send(xml);
});

/* ==========================================================================
   3. SEO：GET /robots.txt 与 动态 GET /sitemap.xml
   ========================================================================== */
seoFeedRouter.get('/robots.txt', (req, res) => {
  const origin = getRequestOrigin(req);
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /media/',
    'Disallow: /play/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.send(body);
});

seoFeedRouter.get('/sitemap.xml', (req, res) => {
  const db = getDb();
  const origin = getRequestOrigin(req);
  const today = new Date().toISOString().slice(0, 10);

  const urls = [
    { loc: `${origin}/`, lastmod: today, priority: '1.0' },
    { loc: `${origin}/#garden`, lastmod: today, priority: '0.8' },
  ];

  const works = db
    .prepare(
      `SELECT id, updated_at, created_at FROM works
       WHERE visibility = 'public' AND deleted_at IS NULL
       ORDER BY id DESC`
    )
    .all();
  for (const w of works) {
    urls.push({
      loc: `${origin}/w/${w.id}`,
      lastmod: toIsoDateOnly(w.updated_at || w.created_at),
      priority: '0.8',
    });
  }

  const games = db
    .prepare(
      `SELECT slug, updated_at, created_at FROM games
       WHERE status = 'published' AND deleted_at IS NULL
       ORDER BY sort_order ASC, id DESC`
    )
    .all();
  for (const g of games) {
    urls.push({
      loc: `${origin}/g/${encodeURIComponent(g.slug)}`,
      lastmod: toIsoDateOnly(g.updated_at || g.created_at),
      priority: '0.8',
    });
  }

  const ossList = db
    .prepare(
      `SELECT slug, updated_at, created_at FROM oss_projects
       WHERE deleted_at IS NULL AND COALESCE(status, 'published') = 'published'
       ORDER BY sort_order ASC, id DESC`
    )
    .all();
  for (const o of ossList) {
    urls.push({
      loc: `${origin}/o/${encodeURIComponent(o.slug)}`,
      lastmod: toIsoDateOnly(o.updated_at || o.created_at),
      priority: '0.7',
    });
  }

  const urlNodes = urls
    .map(
      (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
    <priority>${escapeXml(u.priority)}</priority>
  </url>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlNodes}
</urlset>`;

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=600');
  return res.send(xml);
});

/* ==========================================================================
   4. 游戏分享短链落地页：GET /g/:slug（OG + meta refresh，严格零内联脚本）
   ========================================================================== */
gameOgRouter.get('/:slug', (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    return res
      .status(404)
      .type('html')
      .send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>游戏不存在</body></html>');
  }

  const db = getDb();
  const game = db
    .prepare(
      `SELECT slug, title, summary, genre, cover_url, players
       FROM games
       WHERE slug = ? AND deleted_at IS NULL AND status = 'published'`
    )
    .get(slug);

  if (!game) {
    return res
      .status(404)
      .type('html')
      .send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>游戏不存在或尚未发布</body></html>');
  }

  const origin = getRequestOrigin(req);
  const shareUrl = `${origin}/g/${encodeURIComponent(game.slug)}`;
  const targetHashUrl = `/#arcade/${encodeURIComponent(game.slug)}`;
  const ogImage = game.cover_url
    ? /^https?:\/\//i.test(game.cover_url)
      ? game.cover_url
      : `${origin}${game.cover_url.startsWith('/') ? '' : '/'}${game.cover_url}`
    : '';

  const safeTitle = escapeHtmlAttr(`${game.title} // NEON ARCADE`);
  const safeDesc = escapeHtmlAttr(game.summary || `在 NEON ARCADE 体验《${game.title}》小游戏！`);
  const safeUrl = escapeHtmlAttr(shareUrl);
  const safeImage = escapeHtmlAttr(ogImage);
  const safeTarget = escapeHtmlAttr(targetHashUrl);

  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.type('html').send(
    `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}" />
  <meta property="og:type" content="website" />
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
<body style="margin:0;padding:32px;background:#05050A;color:#E2F1F8;font-family:system-ui,sans-serif;">
  <p>正在启动 NEON ARCADE 机台：<strong>${escapeHtmlAttr(game.title)}</strong>…</p>
  <p><a href="${safeTarget}" style="color:#00F3FF;">如果未自动跳转，请点击进入机台 →</a></p>
</body>
</html>`
  );
});

/* ==========================================================================
   5. 开源推荐分享短链落地页：GET /o/:slug（OG + meta refresh，严格零内联脚本）
   ========================================================================== */
ossOgRouter.get('/:slug', (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) {
    return res
      .status(404)
      .type('html')
      .send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>开源项目不存在</body></html>');
  }

  const db = getDb();
  const project = db
    .prepare(
      `SELECT slug, name, tagline, category, language, cover_url, stars_count
       FROM oss_projects
       WHERE slug = ? AND deleted_at IS NULL AND COALESCE(status, 'published') = 'published'`
    )
    .get(slug);

  if (!project) {
    return res
      .status(404)
      .type('html')
      .send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><body>开源项目不存在</body></html>');
  }

  const origin = getRequestOrigin(req);
  const shareUrl = `${origin}/o/${encodeURIComponent(project.slug)}`;
  const targetHashUrl = `/#oss/${encodeURIComponent(project.slug)}`;
  const ogImage = project.cover_url
    ? /^https?:\/\//i.test(project.cover_url)
      ? project.cover_url
      : `${origin}${project.cover_url.startsWith('/') ? '' : '/'}${project.cover_url}`
    : '';

  const safeTitle = escapeHtmlAttr(`${project.name} // OPEN SOURCE RADAR`);
  const safeDesc = escapeHtmlAttr(
    project.tagline ||
      `${project.category || '开源精选'}${project.language ? ` · ${project.language}` : ''} · ★ ${Number(project.stars_count || 0)}`
  );
  const safeUrl = escapeHtmlAttr(shareUrl);
  const safeImage = escapeHtmlAttr(ogImage);
  const safeTarget = escapeHtmlAttr(targetHashUrl);

  res.setHeader('Cache-Control', 'public, max-age=300');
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
<body style="margin:0;padding:32px;background:#05050A;color:#E2F1F8;font-family:system-ui,sans-serif;">
  <p>正在打开开源推荐：<strong>${escapeHtmlAttr(project.name)}</strong>…</p>
  <p><a href="${safeTarget}" style="color:#00F3FF;">如果未自动跳转，请点击查看详情 →</a></p>
</body>
</html>`
  );
});
