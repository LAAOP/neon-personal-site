import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'critical']);

router.use(requireUser);

router.get('/', (req, res) => {
  const db = getDb();
  const status = String(req.query.status || 'all');
  const priority = String(req.query.priority || 'all');

  let sql = 'SELECT * FROM todos WHERE user_id = ?';
  const params = [req.user.id];

  if (status === 'active') {
    sql += ' AND completed = 0';
  } else if (status === 'done') {
    sql += ' AND completed = 1';
  }
  if (VALID_PRIORITIES.has(priority)) {
    sql += ' AND priority = ?';
    params.push(priority);
  }
  sql += ' ORDER BY completed ASC, id DESC';

  const todos = db.prepare(sql).all(...params);
  const summary = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END), 0) AS done
       FROM todos WHERE user_id = ?`
    )
    .get(req.user.id);

  return res.json({ todos, summary });
});

router.post('/', (req, res) => {
  const title = String(req.body?.title || '').trim();
  const note = String(req.body?.note || '').trim().slice(0, 300);
  const priorityRaw = String(req.body?.priority || 'medium').toLowerCase();
  const priority = VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : 'medium';
  const category = String(req.body?.category || '日常').trim().slice(0, 20) || '日常';
  const due_date = String(req.body?.due_date || '').trim().slice(0, 32);

  if (!title || title.length > 120) {
    return res.status(400).json({ error: '待办标题必填且不超过 120 字' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO todos (user_id, title, note, priority, category, due_date)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(req.user.id, title, note, priority, category, due_date);

  const todo = db.prepare('SELECT * FROM todos WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ todo });
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的待办 ID' });
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM todos WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '待办事项不存在' });
  }

  const title = String(req.body?.title ?? existing.title).trim();
  const note = String(req.body?.note ?? existing.note).trim().slice(0, 300);
  const priorityRaw = String(req.body?.priority ?? existing.priority).toLowerCase();
  const priority = VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : existing.priority;
  const category = String(req.body?.category ?? existing.category).trim().slice(0, 20) || '日常';
  const due_date = String(req.body?.due_date ?? existing.due_date).trim().slice(0, 32);
  const completed =
    req.body?.completed === undefined ? existing.completed : req.body.completed ? 1 : 0;

  if (!title || title.length > 120) {
    return res.status(400).json({ error: '待办标题不能为空' });
  }

  db.prepare(
    `UPDATE todos
     SET title = ?, note = ?, priority = ?, category = ?, due_date = ?, completed = ?,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(title, note, priority, category, due_date, completed, id, req.user.id);

  const todo = db.prepare('SELECT * FROM todos WHERE id = ?').get(id);
  return res.json({ todo });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的待办 ID' });
  }

  const db = getDb();
  const info = db
    .prepare('DELETE FROM todos WHERE id = ? AND user_id = ?')
    .run(id, req.user.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '待办事项不存在' });
  }
  return res.json({ ok: true });
});

export default router;
