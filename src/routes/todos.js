import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'critical']);
const VALID_STATUSES = new Set(['todo', 'doing', 'done']);

function parseSubtasks(raw) {
  if (Array.isArray(raw)) return normalizeSubtasks(raw);
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? normalizeSubtasks(parsed) : [];
  } catch {
    return [];
  }
}

function normalizeSubtasks(list) {
  return list
    .slice(0, 30)
    .map((item, idx) => ({
      id: String(item?.id || `st-${Date.now()}-${idx}`).slice(0, 40),
      title: String(item?.title || '').trim().slice(0, 120),
      done: Boolean(item?.done),
    }))
    .filter((item) => item.title.length > 0);
}

function hydrateTodo(row) {
  if (!row) return null;
  const status = VALID_STATUSES.has(row.status)
    ? row.status
    : row.completed
      ? 'done'
      : 'todo';
  return {
    ...row,
    status,
    completed: status === 'done' ? 1 : 0,
    subtasks: parseSubtasks(row.subtasks),
    pomodoros: Number(row.pomodoros || 0),
  };
}

function getTodayStr() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

router.use(requireUser);

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM todos WHERE user_id = ? ORDER BY completed ASC, id DESC')
    .all(req.user.id)
    .map(hydrateTodo);

  const today = getTodayStr();
  const total = rows.length;
  const done = rows.filter((t) => t.status === 'done').length;
  const doing = rows.filter((t) => t.status === 'doing').length;
  const active = total - done;
  const todayCount = rows.filter(
    (t) => t.status !== 'done' && (t.due_date === today || t.due_date === '今天' || t.priority === 'critical')
  ).length;
  const highCount = rows.filter(
    (t) => t.status !== 'done' && (t.priority === 'critical' || t.priority === 'high')
  ).length;
  const totalPomodoros = rows.reduce((sum, t) => sum + (t.pomodoros || 0), 0);

  const categoryMap = {};
  for (const t of rows) {
    const cat = t.category || '日常';
    if (!categoryMap[cat]) categoryMap[cat] = { name: cat, total: 0, active: 0 };
    categoryMap[cat].total += 1;
    if (t.status !== 'done') categoryMap[cat].active += 1;
  }

  // 支持按智能清单/分类/关键词过滤
  const list = String(req.query.list || req.query.status || 'all');
  const category = String(req.query.category || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();

  let filtered = rows;
  if (list === 'active') {
    filtered = filtered.filter((t) => t.status !== 'done');
  } else if (list === 'done') {
    filtered = filtered.filter((t) => t.status === 'done');
  } else if (list === 'doing') {
    filtered = filtered.filter((t) => t.status === 'doing');
  } else if (list === 'today') {
    filtered = filtered.filter(
      (t) => t.status !== 'done' && (t.due_date === today || t.due_date === '今天' || t.priority === 'critical')
    );
  } else if (list === 'high') {
    filtered = filtered.filter(
      (t) => t.status !== 'done' && (t.priority === 'critical' || t.priority === 'high')
    );
  }

  if (category) {
    filtered = filtered.filter((t) => (t.category || '日常') === category);
  }
  if (q) {
    filtered = filtered.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        String(t.note || '').toLowerCase().includes(q) ||
        String(t.category || '').toLowerCase().includes(q)
    );
  }

  return res.json({
    todos: filtered,
    summary: {
      total,
      active,
      doing,
      done,
      todayCount,
      highCount,
      totalPomodoros,
      todayDate: today,
    },
    categories: Object.values(categoryMap),
  });
});

router.post('/', (req, res) => {
  const title = String(req.body?.title || '').trim();
  const note = String(req.body?.note || '').trim().slice(0, 500);
  const priorityRaw = String(req.body?.priority || 'medium').toLowerCase();
  const priority = VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : 'medium';
  const statusRaw = String(req.body?.status || 'todo').toLowerCase();
  const status = VALID_STATUSES.has(statusRaw) ? statusRaw : 'todo';
  const completed = status === 'done' ? 1 : 0;
  const category = String(req.body?.category || '日常').trim().slice(0, 20) || '日常';
  const due_date = String(req.body?.due_date || '').trim().slice(0, 32);
  const subtasks = JSON.stringify(parseSubtasks(req.body?.subtasks || []));

  if (!title || title.length > 120) {
    return res.status(400).json({ error: '待办标题必填且不超过 120 字' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO todos (user_id, title, note, priority, category, due_date, completed, status, subtasks, pomodoros)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(req.user.id, title, note, priority, category, due_date, completed, status, subtasks);

  const todo = hydrateTodo(db.prepare('SELECT * FROM todos WHERE id = ?').get(info.lastInsertRowid));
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
  const note = String(req.body?.note ?? existing.note).trim().slice(0, 500);
  const priorityRaw = String(req.body?.priority ?? existing.priority).toLowerCase();
  const priority = VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : existing.priority;
  const category = String(req.body?.category ?? existing.category).trim().slice(0, 20) || '日常';
  const due_date = String(req.body?.due_date ?? existing.due_date).trim().slice(0, 32);

  let status = existing.status || (existing.completed ? 'done' : 'todo');
  if (req.body?.status && VALID_STATUSES.has(String(req.body.status).toLowerCase())) {
    status = String(req.body.status).toLowerCase();
  } else if (req.body?.completed !== undefined) {
    status = req.body.completed ? 'done' : status === 'done' ? 'todo' : status;
  }
  const completed = status === 'done' ? 1 : 0;

  const subtasks =
    req.body?.subtasks !== undefined
      ? JSON.stringify(parseSubtasks(req.body.subtasks))
      : existing.subtasks || '[]';

  let pomodoros = Number(existing.pomodoros || 0);
  if (req.body?.incrementPomodoro) {
    pomodoros += 1;
  } else if (req.body?.pomodoros !== undefined) {
    pomodoros = Math.max(0, Number.parseInt(req.body.pomodoros, 10) || 0);
  }

  if (!title || title.length > 120) {
    return res.status(400).json({ error: '待办标题不能为空' });
  }

  db.prepare(
    `UPDATE todos
     SET title = ?, note = ?, priority = ?, category = ?, due_date = ?,
         completed = ?, status = ?, subtasks = ?, pomodoros = ?,
         updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(title, note, priority, category, due_date, completed, status, subtasks, pomodoros, id, req.user.id);

  const todo = hydrateTodo(db.prepare('SELECT * FROM todos WHERE id = ?').get(id));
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
