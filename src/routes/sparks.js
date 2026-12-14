import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { ROOT_DIR } from '../config.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();
const VALID_COLORS = new Set(['cyan', 'magenta', 'yellow', 'purple', 'green']);
const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');

function extractInlineTags(content, explicitTags = '') {
  const set = new Set();
  String(explicitTags || '')
    .split(/[,，\s]+/)
    .map((t) => t.replace(/^#/, '').trim())
    .filter((t) => t && t.length <= 24)
    .forEach((t) => set.add(t));

  const regex = /(?:^|[\s\n])#([\p{L}\p{N}_/-]{1,24})/gu;
  let m;
  while ((m = regex.exec(String(content || ''))) !== null) {
    const tag = m[1].replace(/^\/+|\/+$/g, '');
    if (tag) set.add(tag);
  }
  return Array.from(set).slice(0, 10).join(',');
}

function saveSparkImage(dataUrl) {
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    throw new Error('仅支持 PNG / JPG / WebP / GIF 格式图片');
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) {
    throw new Error('附件图片不能超过 4 MB');
  }
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `spark-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf);
  return `/uploads/${filename}`;
}

function buildHeatmapAndStats(rows) {
  const dayCounts = {};
  const tagCounts = {};
  for (const s of rows) {
    const day = String(s.created_at || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      dayCounts[day] = (dayCounts[day] || 0) + 1;
    }
    String(s.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => {
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      });
  }

  // 生成近 84 天（12 周）热力图序列（按东八区）
  const heatmap = [];
  const nowMs = Date.now() + 8 * 3600 * 1000;
  for (let i = 83; i >= 0; i--) {
    const d = new Date(nowMs - i * 86400 * 1000).toISOString().slice(0, 10);
    heatmap.push({ date: d, count: dayCounts[d] || 0 });
  }

  const tags = Object.entries(tagCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    heatmap,
    tags,
    stats: {
      total: rows.length,
      activeDays: Object.keys(dayCounts).length,
      tagCount: tags.length,
      pinnedCount: rows.filter((s) => s.pinned).length,
    },
  };
}

router.use(requireUser);

router.get('/', (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim().toLowerCase();
  const tag = String(req.query.tag || '').trim();
  const date = String(req.query.date || '').trim();
  const pinnedOnly = req.query.pinned === '1';

  const allRows = db
    .prepare('SELECT * FROM sparks WHERE user_id = ? ORDER BY pinned DESC, id DESC')
    .all(req.user.id);

  const meta = buildHeatmapAndStats(allRows);

  let sparks = allRows;
  if (pinnedOnly) {
    sparks = sparks.filter((s) => s.pinned === 1);
  }
  if (date) {
    sparks = sparks.filter((s) => String(s.created_at || '').startsWith(date));
  }
  if (tag) {
    sparks = sparks.filter((s) =>
      String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .some((t) => t === tag || t.startsWith(`${tag}/`))
    );
  }
  if (q) {
    sparks = sparks.filter(
      (s) =>
        s.content.toLowerCase().includes(q) ||
        String(s.tags || '').toLowerCase().includes(q)
    );
  }

  return res.json({ sparks, ...meta });
});

router.get('/random', (req, res) => {
  const db = getDb();
  const spark = db
    .prepare('SELECT * FROM sparks WHERE user_id = ? ORDER BY RANDOM() LIMIT 1')
    .get(req.user.id);
  return res.json({ spark: spark || null });
});

router.post('/', (req, res) => {
  const content = String(req.body?.content || '').trim();
  const tags = extractInlineTags(content, req.body?.tags || '');
  const colorRaw = String(req.body?.color || 'cyan').toLowerCase();
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : 'cyan';
  let image_url = '';

  if (!content || content.length > 3000) {
    return res.status(400).json({ error: '灵感内容必填且不超过 3000 字' });
  }

  const imageData = String(req.body?.imageData || '').trim();
  if (imageData) {
    try {
      image_url = saveSparkImage(imageData);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO sparks (user_id, content, tags, color, image_url) VALUES (?, ?, ?, ?, ?)'
    )
    .run(req.user.id, content, tags, color, image_url);

  const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ spark });
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }

  const content = String(req.body?.content ?? existing.content).trim();
  const explicitTags = req.body?.tags !== undefined ? req.body.tags : existing.tags;
  const tags = req.body?.content !== undefined || req.body?.tags !== undefined
    ? extractInlineTags(content, explicitTags)
    : existing.tags;
  const colorRaw = String(req.body?.color ?? existing.color).toLowerCase();
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : existing.color;
  const pinned = req.body?.pinned === undefined ? existing.pinned : req.body.pinned ? 1 : 0;

  if (!content) {
    return res.status(400).json({ error: '灵感内容不能为空' });
  }

  db.prepare(
    `UPDATE sparks
     SET content = ?, tags = ?, color = ?, pinned = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(content, tags, color, pinned, id, req.user.id);

  const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(id);
  return res.json({ spark });
});

router.post('/:id/to-todo', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const spark = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!spark) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }

  const title = spark.content
    .replace(/#[\p{L}\p{N}_/-]+/gu, '')
    .trim()
    .split(/\r?\n/)[0]
    .slice(0, 80) || spark.content.slice(0, 80);

  const info = db
    .prepare(
      `INSERT INTO todos (user_id, title, note, priority, category, status)
       VALUES (?, ?, ?, 'medium', '灵感转化', 'todo')`
    )
    .run(req.user.id, title, spark.content.slice(0, 500));

  const todo = db.prepare('SELECT * FROM todos WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ todo });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }
  db.prepare('DELETE FROM sparks WHERE id = ? AND user_id = ?').run(id, req.user.id);
  if (existing.image_url?.startsWith('/uploads/')) {
    fs.rmSync(path.join(UPLOADS_DIR, path.basename(existing.image_url)), { force: true });
  }
  return res.json({ ok: true });
});

export default router;
