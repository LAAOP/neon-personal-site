import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();
const VALID_COLORS = new Set(['cyan', 'magenta', 'yellow', 'purple', 'green']);

router.use(requireUser);

router.get('/', (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim().toLowerCase();
  const tag = String(req.query.tag || '').trim();

  let sparks = db
    .prepare('SELECT * FROM sparks WHERE user_id = ? ORDER BY pinned DESC, id DESC')
    .all(req.user.id);

  if (q) {
    sparks = sparks.filter(
      (s) =>
        s.content.toLowerCase().includes(q) ||
        String(s.tags || '').toLowerCase().includes(q)
    );
  }
  if (tag) {
    sparks = sparks.filter((s) =>
      String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .includes(tag)
    );
  }

  return res.json({ sparks });
});

router.post('/', (req, res) => {
  const content = String(req.body?.content || '').trim();
  const tags = String(req.body?.tags || '').trim().replaceAll('，', ',').slice(0, 100);
  const colorRaw = String(req.body?.color || 'cyan').toLowerCase();
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : 'cyan';

  if (!content || content.length > 2000) {
    return res.status(400).json({ error: '灵感内容必填且不超过 2000 字' });
  }

  const db = getDb();
  const info = db
    .prepare('INSERT INTO sparks (user_id, content, tags, color) VALUES (?, ?, ?, ?)')
    .run(req.user.id, content, tags, color);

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
  const tags = String(req.body?.tags ?? existing.tags).trim().replaceAll('，', ',').slice(0, 100);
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

  const title = spark.content.split(/\r?\n/)[0].slice(0, 80);
  const info = db
    .prepare(
      `INSERT INTO todos (user_id, title, note, priority, category)
       VALUES (?, ?, ?, 'medium', '灵感转化')`
    )
    .run(req.user.id, title, spark.content.slice(0, 300));

  const todo = db.prepare('SELECT * FROM todos WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ todo });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const info = db
    .prepare('DELETE FROM sparks WHERE id = ? AND user_id = ?')
    .run(id, req.user.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '灵感记录不存在' });
  }
  return res.json({ ok: true });
});

export default router;
