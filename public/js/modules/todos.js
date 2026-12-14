import { $, $$, api, escapeHtml, setNotice } from '../api.js';

let currentStatus = 'all';
let initialized = false;

const PRIO_LABEL = {
  critical: { text: 'CRITICAL', cls: 'chip-danger' },
  high: { text: 'HIGH', cls: 'chip-magenta' },
  medium: { text: 'MEDIUM', cls: '' },
  low: { text: 'LOW', cls: 'chip-green' },
};

export async function loadTodos(user) {
  const gate = $('#todosGate');
  const app = $('#todosApp');
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'block';

  const { todos, summary } = await api(`/api/todos?status=${encodeURIComponent(currentStatus)}`);
  const total = summary?.total || 0;
  const done = summary?.done || 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  $('#todoProgressText').textContent = `${done} / ${total} (${pct}%)`;
  $('#todoProgressFill').style.width = `${pct}%`;

  const list = $('#todoList');
  if (!todos.length) {
    list.innerHTML = '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">当前视图下暂无待办任务，在上方新建一条吧。</p></div>';
    return;
  }

  list.innerHTML = todos
    .map((t) => {
      const p = PRIO_LABEL[t.priority] || PRIO_LABEL.medium;
      return `
        <div class="todo-item prio-${escapeHtml(t.priority)} ${t.completed ? 'done' : ''}">
          <div class="todo-left">
            <input class="todo-check" type="checkbox" data-toggle-todo="${t.id}" ${t.completed ? 'checked' : ''} />
            <div>
              <div class="todo-title">${escapeHtml(t.title)}</div>
              ${t.note ? `<div style="color:var(--text-muted);font-size:0.86rem;margin-top:3px;">${escapeHtml(t.note)}</div>` : ''}
              <div class="todo-meta">
                <span class="chip ${p.cls}">${p.text}</span>
                <span class="chip">${escapeHtml(t.category || '日常')}</span>
                ${t.due_date ? `<span class="chip chip-yellow">⏰ ${escapeHtml(t.due_date)}</span>` : ''}
                <span>${escapeHtml(t.created_at)}</span>
              </div>
            </div>
          </div>
          <button class="btn btn-sm btn-danger" data-del-todo="${t.id}" type="button">删除</button>
        </div>
      `;
    })
    .join('');
}

export function initTodos(getUser) {
  if (initialized) return;
  initialized = true;

  $('#todoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#todoNotice', '正在写入队列...');
    try {
      await api('/api/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#todoTitle').value,
          priority: $('#todoPriority').value,
          category: $('#todoCategory').value,
          due_date: $('#todoDue').value,
          note: $('#todoNote').value,
        }),
      });
      $('#todoTitle').value = '';
      $('#todoDue').value = '';
      $('#todoNote').value = '';
      setNotice('#todoNotice', '任务已同步至云端矩阵', 'ok');
      await loadTodos(getUser());
    } catch (err) {
      setNotice('#todoNotice', err.message, 'err');
    }
  });

  $$('[data-todo-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentStatus = btn.dataset.todoStatus;
      $$('[data-todo-status]').forEach((b) => b.classList.remove('btn-primary'));
      btn.classList.add('btn-primary');
      await loadTodos(getUser());
    });
  });

  $('#todoList').addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-toggle-todo]');
    if (!chk) return;
    await api(`/api/todos/${chk.dataset.toggleTodo}`, {
      method: 'PUT',
      body: JSON.stringify({ completed: chk.checked }),
    });
    await loadTodos(getUser());
  });

  $('#todoList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-todo]');
    if (!del) return;
    await api(`/api/todos/${del.dataset.delTodo}`, { method: 'DELETE' });
    await loadTodos(getUser());
  });
}
