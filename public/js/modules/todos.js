import {
  $,
  $$,
  api,
  escapeHtml,
  parseQuickTodoInput,
  showToast,
  showUndoToast,
} from '../api.js';
import { setLowNeonMode, syncSceneWithActivity } from './fx.js';

let currentList = 'all';
let currentCategory = '';
let currentViewMode = 'list'; // 'list' | 'kanban'
let cachedTodos = [];
let selectedTodoId = null;
let drawerOpen = false;
let initialized = false;
let baseDocTitle = document.title;

// 番茄专注钟状态
let pomoDurationSec = 25 * 60;
let pomoRemainSec = 25 * 60;
let pomoTimer = null;
let pomoRunning = false;
let pomoIsBreak = false;
let onOpenArcadeBreakCb = null;

/**
 * 供游戏厅读取番茄钟专注状态（可单独回退的轻量状态导出）
 */
export function getPomodoroStatus() {
  return {
    running: pomoRunning,
    isBreak: pomoIsBreak,
    remainSec: pomoRemainSec,
  };
}

function getRecentArcadeSlug() {
  try {
    const list = JSON.parse(localStorage.getItem('neon_arcade_recent') || '[]');
    if (Array.isArray(list) && list[0]?.slug) return String(list[0].slug);
  } catch {
    // ignore storage errors
  }
  return '';
}

function showBreakArcadeToast() {
  if (!onOpenArcadeBreakCb) return;
  const recentSlug = getRecentArcadeSlug();
  showToast('☕ 休息 5 分钟 · 来一局？', 'ok', {
    label: recentSlug ? '🕹 继续上次机台 →' : '🕹 前往游戏厅 →',
    onClick: () => onOpenArcadeBreakCb?.(recentSlug),
  });
}

const PRIO_LABEL = {
  critical: { text: '紧急', cls: 'badge-danger' },
  high: { text: '高优', cls: 'badge-accent' },
  medium: { text: '中等', cls: '' },
  low: { text: '低优', cls: 'badge-success' },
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
    // ignore
  }
}

function updatePomoUI() {
  const mm = String(Math.floor(pomoRemainSec / 60)).padStart(2, '0');
  const ss = String(pomoRemainSec % 60).padStart(2, '0');
  $('#pomoClockDisplay').textContent = `${mm}:${ss}`;
  const pct = pomoDurationSec > 0 ? Math.max(0, Math.min(100, (pomoRemainSec / pomoDurationSec) * 100)) : 0;
  $('#pomoBarFill').style.width = `${pct}%`;
  $('#pomoStartBtn').textContent = pomoRunning ? '⏸ 暂停' : '▶ 开始专注';

  if (pomoRunning) {
    document.title = `⏱ ${mm}:${ss} · NEON`;
  } else if (document.title.startsWith('⏱ ')) {
    document.title = baseDocTitle;
  }

  const bound = cachedTodos.find((t) => t.id === selectedTodoId);
  $('#pomoBoundTask').textContent = bound
    ? `🎯 当前绑定：${bound.title}`
    : '点击任意任务可绑定番茄统计';
}

async function recordPomodoroComplete(getUser) {
  playBeep();
  if (pomoIsBreak) {
    showToast('☕ 休息结束，准备好开启下一轮专注吧！', 'ok');
    syncSceneWithActivity('lofi');
    return;
  }
  syncSceneWithActivity('rain');
  if (!selectedTodoId) {
    window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'pomodoro', label: '完成番茄钟专注' } }));
    showToast('🍅 25 分钟专注完成！点击任意任务可绑定累计时长', 'ok');
    showBreakArcadeToast();
    return;
  }
  try {
    await api(`/api/todos/${selectedTodoId}`, {
      method: 'PUT',
      body: JSON.stringify({ incrementPomodoro: true }),
    });
    window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'pomodoro', label: '完成番茄钟专注' } }));
    showToast('🍅 专注完成！已累计 +25 分钟', 'ok');
    showBreakArcadeToast();
    await loadTodos(getUser());
  } catch (err) {
    showToast(err.message, 'err');
  }
}

function renderSubtaskMini(todo) {
  const subtasks = todo.subtasks;
  if (!Array.isArray(subtasks) || !subtasks.length) return '';
  const done = subtasks.filter((s) => s.done).length;
  const pct = Math.round((done / subtasks.length) * 100);
  const allSubsDone = done === subtasks.length && todo.status !== 'done';
  return `
    <span class="subtask-mini-bar" title="子任务进度">
      <span>☑ ${done}/${subtasks.length}</span>
      <span class="subtask-mini-track"><span class="subtask-mini-fill" style="width:${pct}%"></span></span>
    </span>
    ${allSubsDone ? `<button class="btn btn-sm btn-ghost-accent" data-complete-parent="${todo.id}" type="button" title="子任务已全部完成">全部子任务完成 · 标记完成 ✓</button>` : ''}
  `;
}

function renderListView(todayDate) {
  const list = $('#todoList');
  if (!cachedTodos.length) {
    list.innerHTML =
      '<div class="cyber-card"><p style="margin:0;color:var(--fg-2);">当前清单暂无任务 ✨ 在上方输入如「明天 整理作品集 #建站 !高」按回车即可智能创建。</p></div>';
    return;
  }

  list.innerHTML = cachedTodos
    .map((t) => {
      const p = PRIO_LABEL[t.priority] || PRIO_LABEL.medium;
      const isSelected = drawerOpen && t.id === selectedTodoId;
      const isOverdue = t.status !== 'done' && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date || '') && t.due_date < todayDate;
      const stepBtn =
        t.status === 'todo'
          ? `<button class="btn btn-sm btn-ghost todo-hover-act" data-move-status="${t.id}" data-next-status="doing" type="button" title="移至进行中">▶ 开始</button>`
          : t.status === 'doing'
            ? `<button class="btn btn-sm btn-ghost todo-hover-act" data-move-status="${t.id}" data-next-status="todo" type="button" title="退回待办">⏸ 暂停</button>`
            : '';

      return `
        <div class="todo-item prio-${escapeHtml(t.priority)} ${t.status === 'done' ? 'done' : ''} ${isSelected ? 'selected' : ''}" data-select-todo="${t.id}">
          <div class="todo-left">
            <input class="todo-check" type="checkbox" data-toggle-todo="${t.id}" ${t.status === 'done' ? 'checked' : ''} aria-label="完成任务" />
            <div style="min-width:0;">
              <div class="todo-title">${escapeHtml(t.title)}</div>
              ${t.note ? `<div class="todo-note-preview">${escapeHtml(t.note)}</div>` : ''}
              <div class="todo-meta">
                ${t.priority !== 'medium' ? `<span class="badge ${p.cls}">${p.text}</span>` : ''}
                <span class="badge">#${escapeHtml(t.category || '日常')}</span>
                ${t.status === 'doing' ? '<span class="badge badge-primary">进行中</span>' : ''}
                ${t.due_date ? `<span class="badge ${isOverdue ? 'badge-danger' : ''}">📅 ${escapeHtml(t.due_date)}${isOverdue ? ' 逾期' : ''}</span>` : ''}
                ${t.pomodoros > 0 ? `<span class="badge">🍅 ${t.pomodoros * 25}m</span>` : ''}
                ${t.source_spark_id ? `<span class="badge badge-private" title="源自灵感一闪">⚡ 源自灵感</span>` : ''}
                ${renderSubtaskMini(t)}
              </div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;align-items:center;">
            ${stepBtn}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderKanbanCard(t) {
  const p = PRIO_LABEL[t.priority] || PRIO_LABEL.medium;
  const isSelected = drawerOpen && t.id === selectedTodoId;
  const prevBtn =
    t.status === 'doing'
      ? `<button class="btn btn-sm btn-ghost kanban-step-btn" draggable="false" data-move-status="${t.id}" data-next-status="todo" type="button" title="退回待办 ([)">←</button>`
      : t.status === 'done'
        ? `<button class="btn btn-sm btn-ghost kanban-step-btn" draggable="false" data-move-status="${t.id}" data-next-status="doing" type="button" title="退回进行中 ([)">←</button>`
        : '';
  const nextBtn =
    t.status === 'todo'
      ? `<button class="btn btn-sm btn-ghost kanban-step-btn" draggable="false" data-move-status="${t.id}" data-next-status="doing" type="button" title="开始进行 (])">→</button>`
      : t.status === 'doing'
        ? `<button class="btn btn-sm btn-ghost-accent kanban-step-btn" draggable="false" data-move-status="${t.id}" data-next-status="done" type="button" title="标记完成 (])">✓</button>`
        : '';

  return `
    <div class="kanban-card prio-${escapeHtml(t.priority)} ${isSelected ? 'selected' : ''}" tabindex="0" draggable="true" data-drag-todo="${t.id}" data-select-todo="${t.id}">
      <div class="kanban-card-title">${escapeHtml(t.title)}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px;">
        ${t.priority !== 'medium' ? `<span class="badge ${p.cls}">${p.text}</span>` : ''}
        <span class="badge">#${escapeHtml(t.category || '日常')}</span>
        ${t.due_date ? `<span class="badge">${escapeHtml(t.due_date)}</span>` : ''}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;min-height:28px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${t.pomodoros > 0 ? `<span class="gb-time">🍅 ${t.pomodoros * 25}m</span>` : ''}
          ${renderSubtaskMini(t)}
        </div>
        <div class="kanban-hover-btns">${prevBtn}${nextBtn}</div>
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

  $('#kanbanColTodo').innerHTML =
    cols.todo.map(renderKanbanCard).join('') || '<div class="empty-hint">拖拽卡片至此列</div>';
  $('#kanbanColDoing').innerHTML =
    cols.doing.map(renderKanbanCard).join('') || '<div class="empty-hint">拖拽卡片至此列</div>';
  $('#kanbanColDone').innerHTML =
    cols.done.map(renderKanbanCard).join('') || '<div class="empty-hint">拖拽卡片至此列</div>';
}

function renderInspector(onJumpToSparks) {
  const drawer = $('#todoInspectorDrawer');
  const todo = cachedTodos.find((t) => t.id === selectedTodoId);
  if (!drawer) return;

  if (!drawerOpen || !todo) {
    drawer.classList.remove('open');
    updatePomoUI();
    return;
  }

  drawer.classList.add('open');
  $('#inspTitle').value = todo.title;
  $('#inspStatus').value = todo.status;
  $('#inspPriority').value = todo.priority;
  $('#inspCategory').value = todo.category || '日常';
  $('#inspDue').value = /^\d{4}-\d{2}-\d{2}$/.test(todo.due_date || '') ? todo.due_date : '';
  $('#inspNote').value = todo.note || '';
  $('#inspPomoBadge').textContent = `🍅 ${(todo.pomodoros || 0) * 25} min`;

  // 双向链接：来源灵感展示（评审 3.3 & 4.2.3）
  const srcBox = $('#inspSourceSparkBox');
  if (srcBox) {
    if (todo.source_spark_id) {
      srcBox.style.display = 'flex';
      $('#inspSourceSparkText').textContent = `⚡ 来源灵感：${todo.source_spark_preview || `#${todo.source_spark_id}`}`;
      srcBox.onclick = () => {
        if (onJumpToSparks) onJumpToSparks();
      };
    } else {
      srcBox.style.display = 'none';
    }
  }

  const subtasks = Array.isArray(todo.subtasks) ? todo.subtasks : [];
  const doneCount = subtasks.filter((s) => s.done).length;
  $('#inspSubtaskStat').textContent = `${doneCount}/${subtasks.length}`;

  const subEl = $('#inspSubtasksList');
  if (!subtasks.length) {
    subEl.innerHTML = '<div class="gb-time">暂无子步骤，在下方输入并按回车添加。</div>';
  } else {
    subEl.innerHTML = subtasks
      .map(
        (s) => `
        <div class="subtask-row ${s.done ? 'done' : ''}">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1;min-width:0;">
            <input type="checkbox" data-toggle-sub="${escapeHtml(s.id)}" ${s.done ? 'checked' : ''} style="width:auto;" />
            <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(s.title)}</span>
          </label>
          <button class="btn btn-sm btn-danger" data-del-sub="${escapeHtml(s.id)}" type="button" style="padding:2px 8px;min-height:26px;">×</button>
        </div>
      `
      )
      .join('');
  }
  updatePomoUI();
}

let jumpToSparksCb = null;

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

  // 看板视图自动收起左侧清单栏，腾出全宽横向空间（评审 3.2 #07）
  app.classList.toggle('kanban-mode', currentViewMode === 'kanban');

  const q = ($('#todoSearch')?.value || '').trim();
  const params = new URLSearchParams();
  params.set('list', currentList);
  if (currentCategory) params.set('category', currentCategory);
  if (q) params.set('q', q);

  const { todos, summary, categories } = await api(`/api/todos?${params.toString()}`);
  cachedTodos = todos || [];

  $('#cntAll').textContent = summary.total;
  $('#cntToday').textContent = summary.todayCount;
  $('#cntOverdue').textContent = summary.overdueCount || 0;
  $('#cntWeek').textContent = summary.weekCount || 0;
  $('#cntHigh').textContent = summary.highCount;
  $('#cntDoing').textContent = summary.doing;
  $('#cntDone').textContent = summary.done;
  $('#todoPomoTotalBadge').textContent = `专注 ${summary.focusMinutes || 0} min · 🍅×${summary.totalPomodoros}`;

  const pct = summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;
  $('#todoProgressText').textContent =
    summary.done === 0 && summary.total > 0
      ? `已完成 0 / ${summary.total} —— 先勾掉最小的一件事吧`
      : `已完成 ${summary.done} / ${summary.total} (${pct}%)`;
  $('#todoProgressFill').style.width = `${pct}%`;

  const catNav = $('#todoCategoryNav');
  catNav.innerHTML = [
    `<button class="smart-item ${currentCategory === '' ? 'active' : ''}" data-cat-filter="" type="button"><span>全部分类</span><span class="smart-badge">${summary.total}</span></button>`,
    ...(categories || []).map(
      (c) => `
      <button class="smart-item ${currentCategory === c.name ? 'active' : ''}" data-cat-filter="${escapeHtml(c.name)}" type="button">
        <span># ${escapeHtml(c.name)}</span>
        <span class="smart-badge">${c.active}/${c.total}</span>
      </button>
    `
    ),
  ].join('');

  if (currentViewMode === 'kanban') {
    $('#todoList').style.display = 'none';
    $('#todoKanban').style.display = 'grid';
    renderKanbanView();
  } else {
    $('#todoList').style.display = 'block';
    $('#todoKanban').style.display = 'none';
    renderListView(summary.todayDate);
  }
  renderInspector(jumpToSparksCb);
}

export function initTodos(getUser, onJumpToSparks, onOpenArcadeBreak = null) {
  jumpToSparksCb = onJumpToSparks;
  onOpenArcadeBreakCb = typeof onOpenArcadeBreak === 'function' ? onOpenArcadeBreak : null;
  if (initialized) return;
  initialized = true;
  baseDocTitle = document.title;

  // 自然语言实时解析芯片预览（评审 3.2 #06）
  const nlInput = $('#todoTitle');
  const previewEl = $('#todoParsePreview');
  const updateParsePreview = () => {
    const raw = nlInput.value.trim();
    if (!raw) {
      previewEl.innerHTML = '';
      return;
    }
    const p = parseQuickTodoInput(raw);
    const chips = [
      `<span class="badge">#${escapeHtml(p.category)}</span>`,
      `<span class="badge ${PRIO_LABEL[p.priority]?.cls || ''}">优先级: ${PRIO_LABEL[p.priority]?.text || '中等'}</span>`,
      p.due_date ? `<span class="badge">📅 ${escapeHtml(p.due_date)}</span>` : '',
    ].filter(Boolean);
    previewEl.innerHTML = chips.join('');
  };
  nlInput.addEventListener('input', updateParsePreview);

  // 视图切换
  $$('[data-todo-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentViewMode = btn.dataset.todoView;
      $$('[data-todo-view]').forEach((b) => b.classList.toggle('active', b === btn));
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

  $('#todoCategoryNav').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat-filter]');
    if (!btn) return;
    currentCategory = btn.dataset.catFilter || '';
    loadTodos(getUser());
  });

  let searchTimer = null;
  $('#todoSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadTodos(getUser()), 180);
  });

  // 极速单框新建任务
  $('#todoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = nlInput.value.trim();
    if (!raw) return;
    const parsed = parseQuickTodoInput(raw);
    try {
      const { todo } = await api('/api/todos', {
        method: 'POST',
        body: JSON.stringify({
          ...parsed,
          status: currentList === 'doing' ? 'doing' : 'todo',
        }),
      });
      nlInput.value = '';
      previewEl.innerHTML = '';
      selectedTodoId = todo.id;
      showToast('✅ 任务已创建（点击卡片可展开子任务与详情抽屉）', 'ok');
      await loadTodos(getUser());
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#todoKanban').addEventListener('mousedown', (e) => {
    if (e.target.closest('button[data-move-status]')) {
      e.stopPropagation();
    }
  });

  const handleContainerClick = async (e) => {
    const parentDoneBtn = e.target.closest('[data-complete-parent]');
    if (parentDoneBtn) {
      e.stopPropagation();
      await api(`/api/todos/${parentDoneBtn.dataset.completeParent}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'done' }),
      });
      window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
      showToast('🎉 任务已完成！', 'ok');
      await loadTodos(getUser());
      return;
    }

    const moveBtn = e.target.closest('[data-move-status]');
    if (moveBtn) {
      e.stopPropagation();
      try {
        await api(`/api/todos/${moveBtn.dataset.moveStatus}`, {
          method: 'PUT',
          body: JSON.stringify({ status: moveBtn.dataset.nextStatus }),
        });
        if (moveBtn.dataset.nextStatus === 'done') {
          window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
        }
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
      drawerOpen = true;
      if (currentViewMode === 'kanban') renderKanbanView();
      else renderListView();
      renderInspector(jumpToSparksCb);
    }
  };

  $('#todoList').addEventListener('click', handleContainerClick);
  $('#todoKanban').addEventListener('click', handleContainerClick);

  // 键盘 [ / ] 快速移列（评审 3.2 #07）
  $('#todoKanban').addEventListener('keydown', async (e) => {
    const card = e.target.closest('[data-select-todo]');
    if (!card || (e.key !== '[' && e.key !== ']')) return;
    const todo = cachedTodos.find((t) => t.id === Number(card.dataset.selectTodo));
    if (!todo) return;
    const order = ['todo', 'doing', 'done'];
    const idx = order.indexOf(todo.status);
    const nextIdx = e.key === ']' ? idx + 1 : idx - 1;
    if (nextIdx < 0 || nextIdx >= order.length) return;
    e.preventDefault();
    await api(`/api/todos/${todo.id}`, {
      method: 'PUT',
      body: JSON.stringify({ status: order[nextIdx] }),
    });
    if (order[nextIdx] === 'done') {
      window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
    }
    await loadTodos(getUser());
  });

  $('#todoList').addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-toggle-todo]');
    if (!chk) return;
    await api(`/api/todos/${chk.dataset.toggleTodo}`, {
      method: 'PUT',
      body: JSON.stringify({ status: chk.checked ? 'done' : 'todo' }),
    });
    if (chk.checked) {
      window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
    }
    await loadTodos(getUser());
  });

  // 看板拖拽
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
      const prevTodo = cachedTodos.find((t) => String(t.id) === String(id));
      await api(`/api/todos/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: col.dataset.kanbanCol }),
      });
      if (col.dataset.kanbanCol === 'done' && prevTodo?.status !== 'done') {
        window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
      }
      await loadTodos(getUser());
    });
  });

  // 抽屉关闭与失焦自动保存（评审 3.2 #06）
  $('#closeInspectorBtn')?.addEventListener('click', () => {
    drawerOpen = false;
    renderInspector(jumpToSparksCb);
  });

  const autoSaveInspector = async () => {
    if (!selectedTodoId || !drawerOpen) return;
    const title = $('#inspTitle').value.trim();
    if (!title) return;
    const prevTodo = cachedTodos.find((t) => t.id === selectedTodoId);
    const nextStatus = $('#inspStatus').value;
    try {
      await api(`/api/todos/${selectedTodoId}`, {
        method: 'PUT',
        body: JSON.stringify({
          title,
          status: nextStatus,
          priority: $('#inspPriority').value,
          category: $('#inspCategory').value,
          due_date: $('#inspDue').value,
          note: $('#inspNote').value,
        }),
      });
      if (nextStatus === 'done' && prevTodo?.status !== 'done') {
        window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'todo', label: '完成待办任务' } }));
      }
      const tag = $('#inspAutoSaveState');
      if (tag) {
        tag.textContent = '已自动保存 ✓';
        setTimeout(() => { tag.textContent = ''; }, 1800);
      }
      await loadTodos(getUser());
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  $('#todoInspectorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    autoSaveInspector();
  });

  ['#inspTitle', '#inspStatus', '#inspPriority', '#inspCategory', '#inspDue', '#inspNote'].forEach((sel) => {
    $(sel)?.addEventListener('change', autoSaveInspector);
  });

  // 软删除 + 5 秒撤销 Toast
  $('#inspDeleteBtn').addEventListener('click', async () => {
    if (!selectedTodoId) return;
    const delId = selectedTodoId;
    try {
      await api(`/api/todos/${delId}`, { method: 'DELETE' });
      drawerOpen = false;
      selectedTodoId = null;
      await loadTodos(getUser());
      showUndoToast('任务', 'todo', delId, () => loadTodos(getUser()));
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 子任务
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

  // 番茄专注钟（联动低霓虹专注模式 + 音景）
  $$('[data-pomo-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      clearInterval(pomoTimer);
      pomoRunning = false;
      const mins = Number(btn.dataset.pomoMin);
      pomoIsBreak = mins < 20;
      pomoDurationSec = mins * 60;
      pomoRemainSec = pomoDurationSec;
      $('#pomoModeLabel').textContent = btn.dataset.pomoName;
      $$('[data-pomo-min]').forEach((b) => b.classList.toggle('active', b === btn));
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
    baseDocTitle = document.title.startsWith('⏱ ') ? baseDocTitle : document.title;
    if (!pomoIsBreak) {
      setLowNeonMode(true);
      syncSceneWithActivity('lofi');
    } else {
      syncSceneWithActivity('rain');
      showBreakArcadeToast();
    }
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

  $('#pomoFinishNowBtn')?.addEventListener('click', () => {
    recordPomodoroComplete(getUser);
  });

  updatePomoUI();
}
