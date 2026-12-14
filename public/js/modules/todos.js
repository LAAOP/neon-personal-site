import { $, $$, api, escapeHtml, setNotice, showToast } from '../api.js';

let currentList = 'all';
let currentCategory = '';
let currentViewMode = 'list'; // 'list' | 'kanban'
let cachedTodos = [];
let selectedTodoId = null;
let initialized = false;

// 番茄专注钟状态
let pomoDurationSec = 25 * 60;
let pomoRemainSec = 25 * 60;
let pomoTimer = null;
let pomoRunning = false;

const PRIO_LABEL = {
  critical: { text: 'CRITICAL', cls: 'chip-danger' },
  high: { text: 'HIGH', cls: 'chip-magenta' },
  medium: { text: 'MEDIUM', cls: '' },
  low: { text: 'LOW', cls: 'chip-green' },
};

const STATUS_NEXT = {
  todo: { next: 'doing', label: '开始进行 →' },
  doing: { next: 'done', label: '标记完成 ✓' },
  done: { next: 'todo', label: '↺ 重开' },
};

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(520, ctx.currentTime + 0.35);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch {
    // 忽略浏览器静音策略
  }
}

function updatePomoUI() {
  const mm = String(Math.floor(pomoRemainSec / 60)).padStart(2, '0');
  const ss = String(pomoRemainSec % 60).padStart(2, '0');
  $('#pomoClockDisplay').textContent = `${mm}:${ss}`;
  const pct = pomoDurationSec > 0 ? Math.max(0, Math.min(100, (pomoRemainSec / pomoDurationSec) * 100)) : 0;
  $('#pomoBarFill').style.width = `${pct}%`;
  $('#pomoStartBtn').textContent = pomoRunning ? '⏸ 暂停' : '▶ 开始';

  const bound = cachedTodos.find((t) => t.id === selectedTodoId);
  $('#pomoBoundTask').textContent = bound
    ? `🎯 当前专注：${bound.title}`
    : '未绑定任务（点击左侧任务自动绑定）';
}

async function recordPomodoroComplete(getUser) {
  playBeep();
  if (!selectedTodoId) {
    showToast('🍅 本轮番茄专注结束！点击任意任务可绑定累计次数', 'ok');
    return;
  }
  try {
    await api(`/api/todos/${selectedTodoId}`, {
      method: 'PUT',
      body: JSON.stringify({ incrementPomodoro: true }),
    });
    showToast('🍅 专注完成！已为当前任务 +1 番茄', 'ok');
    await loadTodos(getUser());
  } catch (err) {
    showToast(err.message, 'err');
  }
}

function renderSubtaskMini(subtasks) {
  if (!Array.isArray(subtasks) || !subtasks.length) return '';
  const done = subtasks.filter((s) => s.done).length;
  const pct = Math.round((done / subtasks.length) * 100);
  return `
    <span class="subtask-mini-bar" title="子任务进度">
      <span>☑ ${done}/${subtasks.length}</span>
      <span class="subtask-mini-track"><span class="subtask-mini-fill" style="width:${pct}%"></span></span>
    </span>
  `;
}

function renderListView() {
  const list = $('#todoList');
  if (!cachedTodos.length) {
    list.innerHTML =
      '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">当前视图下暂无待办任务，在上方极速录入框写一条吧。</p></div>';
    return;
  }

  list.innerHTML = cachedTodos
    .map((t) => {
      const p = PRIO_LABEL[t.priority] || PRIO_LABEL.medium;
      const stAction = STATUS_NEXT[t.status] || STATUS_NEXT.todo;
      const isSelected = t.id === selectedTodoId;
      return `
        <div class="todo-item prio-${escapeHtml(t.priority)} ${t.status === 'done' ? 'done' : ''} ${isSelected ? 'selected' : ''}" data-select-todo="${t.id}">
          <div class="todo-left">
            <input class="todo-check" type="checkbox" data-toggle-todo="${t.id}" ${t.status === 'done' ? 'checked' : ''} />
            <div>
              <div class="todo-title">${escapeHtml(t.title)}</div>
              ${t.note ? `<div style="color:var(--text-muted);font-size:0.84rem;margin-top:2px;">${escapeHtml(t.note)}</div>` : ''}
              <div class="todo-meta">
                <span class="chip ${p.cls}">${p.text}</span>
                <span class="chip">${escapeHtml(t.category || '日常')}</span>
                ${t.status === 'doing' ? '<span class="chip chip-magenta">🔄 进行中</span>' : ''}
                ${t.due_date ? `<span class="chip chip-yellow">📅 ${escapeHtml(t.due_date)}</span>` : ''}
                ${t.pomodoros > 0 ? `<span class="chip chip-yellow">🍅 ${t.pomodoros}</span>` : ''}
                ${renderSubtaskMini(t.subtasks)}
              </div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button class="btn btn-sm" data-move-status="${t.id}" data-next-status="${stAction.next}" type="button">${stAction.label}</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderKanbanCard(t) {
  const p = PRIO_LABEL[t.priority] || PRIO_LABEL.medium;
  const isSelected = t.id === selectedTodoId;
  const prevBtn =
    t.status === 'doing'
      ? `<button class="btn btn-sm" draggable="false" data-move-status="${t.id}" data-next-status="todo" type="button" style="padding:3px 8px;">←</button>`
      : t.status === 'done'
        ? `<button class="btn btn-sm" draggable="false" data-move-status="${t.id}" data-next-status="doing" type="button" style="padding:3px 8px;">←</button>`
        : '';
  const nextBtn =
    t.status === 'todo'
      ? `<button class="btn btn-sm" draggable="false" data-move-status="${t.id}" data-next-status="doing" type="button" style="padding:3px 8px;">→</button>`
      : t.status === 'doing'
        ? `<button class="btn btn-sm btn-primary" draggable="false" data-move-status="${t.id}" data-next-status="done" type="button" style="padding:3px 8px;">✓</button>`
        : '';

  return `
    <div class="kanban-card prio-${escapeHtml(t.priority)} ${isSelected ? 'selected' : ''}" draggable="true" data-drag-todo="${t.id}" data-select-todo="${t.id}">
      <div style="font-weight:700;font-size:0.9rem;color:#fff;margin-bottom:6px;">${escapeHtml(t.title)}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;">
        <span class="chip ${p.cls}" style="font-size:0.68rem;">${p.text}</span>
        <span class="chip" style="font-size:0.68rem;">${escapeHtml(t.category || '日常')}</span>
        ${t.due_date ? `<span class="chip chip-yellow" style="font-size:0.68rem;">${escapeHtml(t.due_date)}</span>` : ''}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
        <div style="display:flex;gap:6px;align-items:center;">
          ${t.pomodoros > 0 ? `<span class="gb-time" style="color:var(--yellow);">🍅${t.pomodoros}</span>` : ''}
          ${renderSubtaskMini(t.subtasks)}
        </div>
        <div style="display:flex;gap:4px;">${prevBtn}${nextBtn}</div>
      </div>
    </div>
  `;
}

function renderKanbanView() {
  const cols = { todo: [], doing: [], done: [] };
  for (const t of cachedTodos) {
    (cols[t.status] || cols.todo).push(t);
  }
  $('#kbCountTodo').textContent = cols.todo.length;
  $('#kbCountDoing').textContent = cols.doing.length;
  $('#kbCountDone').textContent = cols.done.length;

  $('#kanbanColTodo').innerHTML = cols.todo.map(renderKanbanCard).join('') || '<div class="gb-time" style="text-align:center;padding:18px 0;">拖拽任务至此列</div>';
  $('#kanbanColDoing').innerHTML = cols.doing.map(renderKanbanCard).join('') || '<div class="gb-time" style="text-align:center;padding:18px 0;">拖拽任务至此列</div>';
  $('#kanbanColDone').innerHTML = cols.done.map(renderKanbanCard).join('') || '<div class="gb-time" style="text-align:center;padding:18px 0;">拖拽任务至此列</div>';
}

function renderInspector() {
  const todo = cachedTodos.find((t) => t.id === selectedTodoId);
  if (!todo) {
    $('#todoInspectorEmpty').style.display = 'block';
    $('#todoInspectorBody').style.display = 'none';
    updatePomoUI();
    return;
  }

  $('#todoInspectorEmpty').style.display = 'none';
  $('#todoInspectorBody').style.display = 'block';

  $('#inspTitle').value = todo.title;
  $('#inspStatus').value = todo.status;
  $('#inspPriority').value = todo.priority;
  $('#inspCategory').value = todo.category || '日常';
  $('#inspDue').value = /^\d{4}-\d{2}-\d{2}$/.test(todo.due_date || '') ? todo.due_date : '';
  $('#inspNote').value = todo.note || '';
  $('#inspPomoBadge').textContent = `🍅 ${todo.pomodoros || 0}`;

  const subtasks = Array.isArray(todo.subtasks) ? todo.subtasks : [];
  const doneCount = subtasks.filter((s) => s.done).length;
  $('#inspSubtaskStat').textContent = `${doneCount}/${subtasks.length}`;

  const subEl = $('#inspSubtasksList');
  if (!subtasks.length) {
    subEl.innerHTML = '<div class="gb-time">暂无子任务，在下方输入框拆解步骤。</div>';
  } else {
    subEl.innerHTML = subtasks
      .map(
        (s) => `
        <div class="subtask-row ${s.done ? 'done' : ''}">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1;min-width:0;">
            <input type="checkbox" data-toggle-sub="${escapeHtml(s.id)}" ${s.done ? 'checked' : ''} style="width:auto;accent-color:var(--green);" />
            <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(s.title)}</span>
          </label>
          <button class="btn btn-sm btn-danger" data-del-sub="${escapeHtml(s.id)}" type="button" style="padding:1px 6px;">×</button>
        </div>
      `
      )
      .join('');
  }
  updatePomoUI();
}

export async function loadTodos(user) {
  const gate = $('#todosGate');
  const app = $('#todosApp');
  const tools = $('#todosHeaderTools');
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    if (tools) tools.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'grid';
  if (tools) tools.style.display = 'flex';

  const q = ($('#todoSearch')?.value || '').trim();
  const params = new URLSearchParams();
  params.set('list', currentList);
  if (currentCategory) params.set('category', currentCategory);
  if (q) params.set('q', q);

  const { todos, summary, categories } = await api(`/api/todos?${params.toString()}`);
  cachedTodos = todos || [];

  // 侧栏智能清单角标
  $('#cntAll').textContent = summary.total;
  $('#cntToday').textContent = summary.todayCount;
  $('#cntHigh').textContent = summary.highCount;
  $('#cntDoing').textContent = summary.doing;
  $('#cntDone').textContent = summary.done;
  $('#todoPomoTotalBadge').textContent = `🍅 累计专注 ${summary.totalPomodoros} 次`;

  const pct = summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;
  $('#todoProgressText').textContent = `${summary.done} / ${summary.total} (${pct}%)`;
  $('#todoProgressFill').style.width = `${pct}%`;

  // 分类清单
  const catNav = $('#todoCategoryNav');
  catNav.innerHTML = [
    `<button class="smart-item ${currentCategory === '' ? 'active' : ''}" data-cat-filter="" type="button"><span>📁 全部分类</span><span class="smart-badge">${summary.total}</span></button>`,
    ...(categories || []).map(
      (c) => `
      <button class="smart-item ${currentCategory === c.name ? 'active' : ''}" data-cat-filter="${escapeHtml(c.name)}" type="button">
        <span># ${escapeHtml(c.name)}</span>
        <span class="smart-badge">${c.active}/${c.total}</span>
      </button>
    `
    ),
  ].join('');

  if (selectedTodoId && !cachedTodos.some((t) => t.id === selectedTodoId)) {
    selectedTodoId = cachedTodos[0]?.id || null;
  } else if (!selectedTodoId && cachedTodos.length) {
    selectedTodoId = cachedTodos[0].id;
  }

  if (currentViewMode === 'kanban') {
    $('#todoList').style.display = 'none';
    $('#todoKanban').style.display = 'grid';
    renderKanbanView();
  } else {
    $('#todoList').style.display = 'block';
    $('#todoKanban').style.display = 'none';
    renderListView();
  }
  renderInspector();
}

export function initTodos(getUser) {
  if (initialized) return;
  initialized = true;

  // 视图切换（清单 / 看板）
  $$('[data-todo-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentViewMode = btn.dataset.todoView;
      $$('[data-todo-view]').forEach((b) => b.classList.toggle('btn-primary', b === btn));
      loadTodos(getUser());
    });
  });

  // 智能清单切换
  $('#todoSmartNav').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-smart-list]');
    if (!btn) return;
    currentList = btn.dataset.smartList;
    $$('#todoSmartNav .smart-item').forEach((b) => b.classList.toggle('active', b === btn));
    loadTodos(getUser());
  });

  // 分类筛选
  $('#todoCategoryNav').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat-filter]');
    if (!btn) return;
    currentCategory = btn.dataset.catFilter || '';
    loadTodos(getUser());
  });

  // 搜索防抖
  let searchTimer = null;
  $('#todoSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadTodos(getUser()), 180);
  });

  // 极速新建任务
  $('#todoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#todoNotice', '正在写入队列...');
    try {
      const { todo } = await api('/api/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#todoTitle').value,
          priority: $('#todoPriority').value,
          category: $('#todoCategory').value,
          due_date: $('#todoDue').value,
          status: currentList === 'doing' ? 'doing' : 'todo',
        }),
      });
      $('#todoTitle').value = '';
      selectedTodoId = todo.id;
      setNotice('#todoNotice', '');
      showToast('✅ 任务已创建，可在详情面板拆解子任务或开启番茄钟', 'ok');
      await loadTodos(getUser());
    } catch (err) {
      setNotice('#todoNotice', err.message, 'err');
    }
  });

  // 防止看板内按钮在 mousedown 时触发父卡片 drag 导致首点无效
  $('#todoKanban').addEventListener('mousedown', (e) => {
    if (e.target.closest('button[data-move-status]')) {
      e.stopPropagation();
    }
  });

  // 清单/看板交互（选中、勾选完成、切换状态）
  const handleContainerClick = async (e) => {
    const moveBtn = e.target.closest('[data-move-status]');
    if (moveBtn) {
      e.stopPropagation();
      try {
        await api(`/api/todos/${moveBtn.dataset.moveStatus}`, {
          method: 'PUT',
          body: JSON.stringify({ status: moveBtn.dataset.nextStatus }),
        });
        await loadTodos(getUser());
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    if (e.target.closest('[data-toggle-todo]')) return;

    const card = e.target.closest('[data-select-todo]');
    if (card) {
      selectedTodoId = Number(card.dataset.selectTodo);
      if (currentViewMode === 'kanban') renderKanbanView();
      else renderListView();
      renderInspector();
    }
  };

  $('#todoList').addEventListener('click', handleContainerClick);
  $('#todoKanban').addEventListener('click', handleContainerClick);

  $('#todoList').addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-toggle-todo]');
    if (!chk) return;
    await api(`/api/todos/${chk.dataset.toggleTodo}`, {
      method: 'PUT',
      body: JSON.stringify({ status: chk.checked ? 'done' : 'todo' }),
    });
    await loadTodos(getUser());
  });

  // 看板 HTML5 拖拽
  let draggingId = null;
  $('#todoKanban').addEventListener('dragstart', (e) => {
    const card = e.target.closest('[data-drag-todo]');
    if (!card) return;
    draggingId = card.dataset.dragTodo;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggingId);
  });

  $$('[data-kanban-col]').forEach((col) => {
    col.addEventListener('dragover', (e) => {
      e.preventDefault();
      col.classList.add('drag-over');
    });
    col.addEventListener('dragleave', () => col.classList.remove('drag-over'));
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const id = e.dataTransfer.getData('text/plain') || draggingId;
      draggingId = null;
      if (!id) return;
      const newStatus = col.dataset.kanbanCol;
      await api(`/api/todos/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: newStatus }),
      });
      await loadTodos(getUser());
    });
  });

  // 右侧 Inspector 保存与删除
  $('#todoInspectorForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedTodoId) return;
    try {
      await api(`/api/todos/${selectedTodoId}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: $('#inspTitle').value,
          status: $('#inspStatus').value,
          priority: $('#inspPriority').value,
          category: $('#inspCategory').value,
          due_date: $('#inspDue').value,
          note: $('#inspNote').value,
        }),
      });
      setNotice('#inspNotice', '✅ 修改已保存', 'ok');
      await loadTodos(getUser());
    } catch (err) {
      setNotice('#inspNotice', err.message, 'err');
    }
  });

  $('#inspDeleteBtn').addEventListener('click', async () => {
    if (!selectedTodoId || !confirm('确定删除这条待办任务吗？')) return;
    await api(`/api/todos/${selectedTodoId}`, { method: 'DELETE' });
    selectedTodoId = null;
    await loadTodos(getUser());
  });

  // 子任务新增 / 勾选 / 删除
  $('#subtaskAddForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const todo = cachedTodos.find((t) => t.id === selectedTodoId);
    const title = $('#subtaskNewInput').value.trim();
    if (!todo || !title) return;
    const nextSubs = [
      ...(todo.subtasks || []),
      { id: `st-${Date.now().toString(36)}`, title, done: false },
    ];
    $('#subtaskNewInput').value = '';
    await api(`/api/todos/${todo.id}`, {
      method: 'PUT',
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    await loadTodos(getUser());
  });

  $('#inspSubtasksList').addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-toggle-sub]');
    const todo = cachedTodos.find((t) => t.id === selectedTodoId);
    if (!chk || !todo) return;
    const nextSubs = (todo.subtasks || []).map((s) =>
      s.id === chk.dataset.toggleSub ? { ...s, done: chk.checked } : s
    );
    await api(`/api/todos/${todo.id}`, {
      method: 'PUT',
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    await loadTodos(getUser());
  });

  $('#inspSubtasksList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-sub]');
    const todo = cachedTodos.find((t) => t.id === selectedTodoId);
    if (!del || !todo) return;
    const nextSubs = (todo.subtasks || []).filter((s) => s.id !== del.dataset.delSub);
    await api(`/api/todos/${todo.id}`, {
      method: 'PUT',
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    await loadTodos(getUser());
  });

  // 番茄钟控制
  $$('[data-pomo-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      clearInterval(pomoTimer);
      pomoRunning = false;
      pomoDurationSec = Number(btn.dataset.pomoMin) * 60;
      pomoRemainSec = pomoDurationSec;
      $('#pomoModeLabel').textContent = btn.dataset.pomoName;
      $$('[data-pomo-min]').forEach((b) => b.classList.toggle('btn-primary', b === btn));
      updatePomoUI();
    });
  });

  $('#pomoStartBtn').addEventListener('click', () => {
    if (pomoRunning) {
      clearInterval(pomoTimer);
      pomoRunning = false;
      updatePomoUI();
      return;
    }
    pomoRunning = true;
    updatePomoUI();
    pomoTimer = setInterval(() => {
      pomoRemainSec -= 1;
      if (pomoRemainSec <= 0) {
        clearInterval(pomoTimer);
        pomoRunning = false;
        pomoRemainSec = pomoDurationSec;
        updatePomoUI();
        recordPomodoroComplete(getUser);
        return;
      }
      updatePomoUI();
    }, 1000);
  });

  $('#pomoResetBtn').addEventListener('click', () => {
    clearInterval(pomoTimer);
    pomoRunning = false;
    pomoRemainSec = pomoDurationSec;
    updatePomoUI();
  });

  $('#pomoFinishNowBtn').addEventListener('click', () => {
    recordPomodoroComplete(getUser);
  });

  updatePomoUI();
}
