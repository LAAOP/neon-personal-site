import { $, api, escapeHtml, parseQuickTodoInput, showToast, timeTagHtml } from '../api.js';

let initialized = false;

export async function loadTodayCockpit(user) {
  if (!user) return;

  const greetingHour = new Date().getHours();
  const period =
    greetingHour < 6
      ? '深夜巡航中'
      : greetingHour < 12
        ? '早安'
        : greetingHour < 18
          ? '午后好'
          : '晚上好';
  $('#todayGreeting').textContent = `${period}，${user.nickname}`;

  const [todoData, sparkData, randomData, trpgData, worksData] = await Promise.all([
    api('/api/todos?list=today'),
    api('/api/sparks'),
    api('/api/sparks/random'),
    api('/api/trpg/rooms'),
    api('/api/works?limit=1').catch(() => ({ facets: { weekCount: 0 } })),
  ]);

  const sum = todoData.summary || {};
  $('#todayKpiActive').textContent = sum.active ?? 0;
  $('#todayKpiOverdue').textContent = sum.overdueCount ?? 0;
  $('#todayKpiFocus').textContent = `${sum.focusMinutes ?? 0}m`;
  $('#todayKpiSparks').textContent = sparkData.stats?.total ?? 0;
  const worksWeekEl = $('#todayKpiWorksWeek');
  if (worksWeekEl) {
    worksWeekEl.textContent = `${worksData?.facets?.weekCount ?? 0} 件`;
  }

  // 1. 今日与逾期焦点待办
  const focusList = $('#todayTodoList');
  const items = (todoData.todos || []).slice(0, 6);
  if (!items.length) {
    focusList.innerHTML =
      '<div class="empty-hint">🎉 今日焦点与逾期队列已清空！在上方输入新计划，或去跑一局剧本吧。</div>';
  } else {
    focusList.innerHTML = items
      .map(
        (t) => `
        <div class="cockpit-todo-row">
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;min-width:0;flex:1;">
            <input type="checkbox" class="todo-check" data-cockpit-check="${t.id}" />
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${escapeHtml(t.title)}</span>
          </label>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
            ${t.due_date ? `<span class="badge ${t.due_date < sum.todayDate ? 'badge-danger' : ''}">${escapeHtml(t.due_date)}</span>` : ''}
            <span class="badge">#${escapeHtml(t.category || '日常')}</span>
          </div>
        </div>
      `
      )
      .join('');
  }

  // 2. 随机漫步旧灵感
  const revEl = $('#todayRandomSpark');
  if (randomData.spark) {
    revEl.innerHTML = `
      <div style="margin-bottom:4px;">${timeTagHtml(randomData.spark.created_at)}</div>
      <div style="color:var(--fg-1);font-size:0.9rem;">${escapeHtml(randomData.spark.content.slice(0, 160))}${randomData.spark.content.length > 160 ? '…' : ''}</div>
    `;
  } else {
    revEl.innerHTML = '<span style="color:var(--fg-3);">还没有灵感碎片，在上方随手记下第一个念头吧。</span>';
  }

  // 3. 活跃跑团战局
  const roomsEl = $('#todayActiveRooms');
  const rooms = (trpgData.rooms || []).slice(0, 3);
  if (!rooms.length) {
    roomsEl.innerHTML = '<div class="empty-hint">暂无活跃房间</div>';
  } else {
    roomsEl.innerHTML = rooms
      .map(
        (r) => `
        <div class="cockpit-todo-row">
          <div style="min-width:0;">
            <div style="font-weight:700;color:var(--fg-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(r.title)}</div>
            <div class="gb-time">${escapeHtml(r.room_type)} · 第 ${r.current_act || 1} 幕 · 角色 ${r.player_count}/${r.max_players}</div>
          </div>
          <button class="btn btn-sm btn-ghost" data-cockpit-room="${r.id}" type="button">入座 →</button>
        </div>
      `
      )
      .join('');
  }
}

export function initTodayCockpit(getUser, onSwitchView, onEnterRoom) {
  if (initialized) return;
  initialized = true;

  $('#todayQuickTodoForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('#todayQuickTodoInput').value.trim();
    if (!raw) return;
    const parsed = parseQuickTodoInput(raw);
    if (!parsed.due_date) {
      parsed.due_date = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    }
    try {
      await api('/api/todos', { method: 'POST', body: JSON.stringify(parsed) });
      $('#todayQuickTodoInput').value = '';
      showToast('✅ 已加入今日待办', 'ok');
      await loadTodayCockpit(getUser());
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#todayTodoList')?.addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-cockpit-check]');
    if (!chk) return;
    try {
      await api(`/api/todos/${chk.dataset.cockpitCheck}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'done' }),
      });
      showToast('🎉 已完成一项今日任务！', 'ok');
      await loadTodayCockpit(getUser());
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#todayQuickSparkForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = $('#todayQuickSparkInput').value.trim();
    if (!content) return;
    try {
      await api('/api/sparks', {
        method: 'POST',
        body: JSON.stringify({ content, color: 'cyan' }),
      });
      $('#todayQuickSparkInput').value = '';
      showToast('⚡ 灵感已归档', 'ok', {
        label: '查看灵感 →',
        onClick: () => onSwitchView('sparks'),
      });
      await loadTodayCockpit(getUser());
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#todayShuffleSparkBtn')?.addEventListener('click', () => loadTodayCockpit(getUser()));

  $('#todayActiveRooms')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cockpit-room]');
    if (btn && onEnterRoom) {
      onEnterRoom(Number(btn.dataset.cockpitRoom));
    }
  });
}
