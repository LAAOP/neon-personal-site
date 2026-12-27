import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { ROOT_DIR } from '../config.js';
import { requireUser } from '../middleware/auth.js';
import { validateAndSanitizeImageBuffer } from '../utils/security.js';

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
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) {
    throw new Error('仅支持有效的 Base64 图片数据');
  }
  const rawBuf = Buffer.from(match[1], 'base64');
  if (rawBuf.length > 4 * 1024 * 1024) {
    throw new Error('附件图片不能超过 4 MB');
  }
  const { ext, buffer } = validateAndSanitizeImageBuffer(rawBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `spark-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

function buildHeatmapAndStats(rows) {
  const dayCounts = {};
  const tagCounts = {};
  const colorCounts = {};
  for (const s of rows) {
    const day = String(s.created_at || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      dayCounts[day] = (dayCounts[day] || 0) + 1;
    }
    const c = s.color || 'cyan';
    colorCounts[c] = (colorCounts[c] || 0) + 1;
    String(s.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => {
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      });
  }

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
    colorCounts,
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
  const color = String(req.query.color || '').trim();
  const pinnedOnly = req.query.pinned === '1';

  // 左连接待办与孵化作品，实时带回双向关联状态（灵感 ↔ 待办 & 灵感 ↔ 造物）
  const allRows = db
    .prepare(
      `SELECT s.*,
              t.id AS todo_exists_id,
              t.title AS linked_todo_title,
              t.status AS linked_todo_status,
              (SELECT w.id FROM works w WHERE w.source_spark_id = s.id AND w.deleted_at IS NULL ORDER BY w.id DESC LIMIT 1) AS linked_work_id,
              (SELECT w.title FROM works w WHERE w.source_spark_id = s.id AND w.deleted_at IS NULL ORDER BY w.id DESC LIMIT 1) AS linked_work_title
       FROM sparks s
       LEFT JOIN todos t ON t.id = s.linked_todo_id AND t.deleted_at IS NULL
       WHERE s.user_id = ? AND s.deleted_at IS NULL
       ORDER BY s.pinned DESC, s.id DESC`
    )
    .all(req.user.id);

  const meta = buildHeatmapAndStats(allRows);

  let sparks = allRows;
  if (pinnedOnly) sparks = sparks.filter((s) => s.pinned === 1);
  if (date) sparks = sparks.filter((s) => String(s.created_at || '').startsWith(date));
  if (color && VALID_COLORS.has(color)) sparks = sparks.filter((s) => s.color === color);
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
    .prepare('SELECT * FROM sparks WHERE user_id = ? AND deleted_at IS NULL ORDER BY RANDOM() LIMIT 1')
    .get(req.user.id);
  return res.json({ spark: spark || null });
});

router.post('/', (req, res) => {
  const content = String(req.body?.content || '').trim();
  const tags = extractInlineTags(content, req.body?.tags || '');
  const colorRaw = String(req.body?.color || 'cyan').toLowerCase();
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : 'cyan';
  const rawClientId = String(req.body?.client_id ?? '').trim();
  let clientId = null;
  if (rawClientId) {
    if (rawClientId.length > 64 || !/^[A-Za-z0-9_.:-]+$/.test(rawClientId)) {
      return res.status(400).json({ error: '无效的 client_id 格式' });
    }
    clientId = rawClientId;
  }
  let image_url = '';

  if (!content || content.length > 3000) {
    return res.status(400).json({ error: '灵感内容必填且不超过 3000 字' });
  }

  const db = getDb();
  // 离线补交 / 重试幂等：若同用户已存在相同 client_id，直接返回既有记录
  if (clientId) {
    const existing = db
      .prepare('SELECT * FROM sparks WHERE user_id = ? AND client_id = ? LIMIT 1')
      .get(req.user.id, clientId);
    if (existing) {
      return res.status(200).json({ spark: existing, deduplicated: true });
    }
  }

  const imageData = String(req.body?.imageData || '').trim();
  if (imageData) {
    try {
      image_url = saveSparkImage(imageData);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  try {
    const info = db
      .prepare('INSERT INTO sparks (user_id, content, tags, color, image_url, client_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.user.id, content, tags, color, image_url, clientId);

    const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(info.lastInsertRowid);
    return res.status(201).json({ spark, deduplicated: false });
  } catch (err) {
    if (clientId && String(err?.message || '').includes('UNIQUE')) {
      const existing = db
        .prepare('SELECT * FROM sparks WHERE user_id = ? AND client_id = ? LIMIT 1')
        .get(req.user.id, clientId);
      if (existing) {
        return res.status(200).json({ spark: existing, deduplicated: true });
      }
    }
    throw err;
  }
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }

  const content = String(req.body?.content ?? existing.content).trim();
  const explicitTags = req.body?.tags !== undefined ? req.body.tags : existing.tags;
  const tags =
    req.body?.content !== undefined || req.body?.tags !== undefined
      ? extractInlineTags(content, explicitTags)
      : existing.tags;
  const colorRaw = String(req.body?.color ?? existing.color).toLowerCase();
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : existing.color;
  const pinned = req.body?.pinned === undefined ? existing.pinned : req.body.pinned ? 1 : 0;

  let isPublic = Number(existing.is_public || 0);
  if (req.body?.is_public !== undefined) {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: '仅站长可将灵感发布到数字花园' });
    }
    isPublic = req.body.is_public ? 1 : 0;
  }

  if (!content) {
    return res.status(400).json({ error: '灵感内容不能为空' });
  }

  db.prepare(
    `UPDATE sparks
     SET content = ?, tags = ?, color = ?, pinned = ?, is_public = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(content, tags, color, pinned, isPublic, id, req.user.id);

  const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(id);
  return res.json({ spark });
});

// 站长快捷切换灵感是否公开到数字花园
router.put('/:id/public', (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: '仅站长可将灵感发布到数字花园' });
  }
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }
  const isPublic = req.body?.is_public ? 1 : 0;
  db.prepare(
    `UPDATE sparks SET is_public = ?, updated_at = datetime('now', '+8 hours') WHERE id = ? AND user_id = ?`
  ).run(isPublic, id, req.user.id);
  const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(id);
  return res.json({ spark });
});

// 双向链接转待办：写入 todos.source_spark_id 并回写 sparks.linked_todo_id
router.post('/:id/to-todo', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const spark = db
    .prepare('SELECT * FROM sparks WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!spark) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }

  // 若已绑定一个未删除的待办，直接返回它避免重复建单
  if (spark.linked_todo_id) {
    const existingTodo = db
      .prepare('SELECT * FROM todos WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
      .get(spark.linked_todo_id, req.user.id);
    if (existingTodo) {
      return res.json({ todo: existingTodo, alreadyLinked: true });
    }
  }

  const title =
    spark.content
      .replace(/#[\p{L}\p{N}_/-]+/gu, '')
      .trim()
      .split(/\r?\n/)[0]
      .slice(0, 80) || spark.content.slice(0, 80);

  const info = db
    .prepare(
      `INSERT INTO todos (user_id, title, note, priority, category, status, source_spark_id)
       VALUES (?, ?, ?, 'medium', '灵感转化', 'todo', ?)`
    )
    .run(req.user.id, title, spark.content.slice(0, 500), id);

  const todoId = Number(info.lastInsertRowid);
  db.prepare('UPDATE sparks SET linked_todo_id = ? WHERE id = ?').run(todoId, id);

  const todo = db.prepare('SELECT * FROM todos WHERE id = ?').get(todoId);
  return res.status(201).json({ todo, alreadyLinked: false });
});

// 软删除（5 秒可撤销恢复）
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const info = db
    .prepare(
      `UPDATE sparks SET deleted_at = datetime('now', '+8 hours')
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL`
    )
    .run(id, req.user.id);
  if (!info.changes) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }
  return res.json({ ok: true, undoKind: 'spark', undoId: id });
});

export default router;
