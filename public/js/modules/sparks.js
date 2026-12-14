import { $, $$, api, escapeHtml, setNotice } from '../api.js';

let selectedColor = 'cyan';
let activeTag = '';
let allSparks = [];
let initialized = false;

function renderSparkTags() {
  const set = new Set();
  for (const s of allSparks) {
    String(s.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => set.add(t));
  }
  const el = $('#sparkTagFilters');
  const tags = Array.from(set);
  if (!tags.length) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = [
    `<button type="button" class="btn btn-sm ${activeTag === '' ? 'btn-primary' : ''}" data-spark-tag="">全部</button>`,
    ...tags.map(
      (t) =>
        `<button type="button" class="btn btn-sm ${activeTag === t ? 'btn-primary' : ''}" data-spark-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    ),
  ].join('');
}

function renderSparksGrid() {
  const q = ($('#sparkSearch')?.value || '').trim().toLowerCase();
  let list = allSparks;
  if (activeTag) {
    list = list.filter((s) =>
      String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .includes(activeTag)
    );
  }
  if (q) {
    list = list.filter(
      (s) =>
        s.content.toLowerCase().includes(q) ||
        String(s.tags || '').toLowerCase().includes(q)
    );
  }

  const grid = $('#sparksGrid');
  if (!list.length) {
    grid.innerHTML = '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">暂无匹配的灵感碎片，快在上方捕捉第一条脑洞！</p></div>';
    return;
  }

  grid.innerHTML = list
    .map((s) => {
      const tags = String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => `<span class="chip">#${escapeHtml(t)}</span>`)
        .join('');
      return `
        <article class="spark-card c-${escapeHtml(s.color)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="gb-time">${escapeHtml(s.created_at)}</span>
            ${s.pinned ? '<span class="chip chip-yellow">📌 已置顶</span>' : ''}
          </div>
          <p class="spark-content">${escapeHtml(s.content)}</p>
          ${tags ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${tags}</div>` : ''}
          <div class="spark-foot">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-sm" data-pin-spark="${s.id}" data-pinned="${s.pinned}" type="button">${s.pinned ? '取消置顶' : '置顶'}</button>
              <button class="btn btn-sm btn-yellow" data-spark-to-todo="${s.id}" type="button">→ 转待办</button>
            </div>
            <button class="btn btn-sm btn-danger" data-del-spark="${s.id}" type="button">删除</button>
          </div>
        </article>
      `;
    })
    .join('');
}

export async function loadSparks(user) {
  const gate = $('#sparksGate');
  const app = $('#sparksApp');
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'block';

  const { sparks } = await api('/api/sparks');
  allSparks = sparks;
  renderSparkTags();
  renderSparksGrid();
}

export function initSparks(getUser, onTodoCreated) {
  if (initialized) return;
  initialized = true;

  $('#sparkColorPicker').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-color]');
    if (!dot) return;
    selectedColor = dot.dataset.color;
    $$('#sparkColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
  });

  const submitSpark = async () => {
    const content = $('#sparkContent').value.trim();
    if (!content) return;
    setNotice('#sparkNotice', '正在存档灵感脉冲...');
    try {
      await api('/api/sparks', {
        method: 'POST',
        body: JSON.stringify({
          content,
          tags: $('#sparkTags').value,
          color: selectedColor,
        }),
      });
      $('#sparkContent').value = '';
      $('#sparkTags').value = '';
      setNotice('#sparkNotice', '⚡ 灵感已永久封存', 'ok');
      await loadSparks(getUser());
    } catch (err) {
      setNotice('#sparkNotice', err.message, 'err');
    }
  };

  $('#sparkForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitSpark();
  });

  $('#sparkContent').addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      submitSpark();
    }
  });

  $('#sparkSearch').addEventListener('input', renderSparksGrid);

  $('#sparkTagFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-spark-tag]');
    if (!btn) return;
    activeTag = btn.dataset.sparkTag || '';
    renderSparkTags();
    renderSparksGrid();
  });

  $('#sparksGrid').addEventListener('click', async (e) => {
    const pinBtn = e.target.closest('[data-pin-spark]');
    if (pinBtn) {
      const nextPinned = pinBtn.dataset.pinned !== '1';
      await api(`/api/sparks/${pinBtn.dataset.pinSpark}`, {
        method: 'PUT',
        body: JSON.stringify({ pinned: nextPinned }),
      });
      await loadSparks(getUser());
      return;
    }

    const toTodoBtn = e.target.closest('[data-spark-to-todo]');
    if (toTodoBtn) {
      await api(`/api/sparks/${toTodoBtn.dataset.sparkToTodo}/to-todo`, { method: 'POST' });
      setNotice('#sparkNotice', '✅ 已成功转化为一条「日常待办」！', 'ok');
      if (onTodoCreated) onTodoCreated();
      return;
    }

    const delBtn = e.target.closest('[data-del-spark]');
    if (delBtn) {
      await api(`/api/sparks/${delBtn.dataset.delSpark}`, { method: 'DELETE' });
      await loadSparks(getUser());
    }
  });
}
