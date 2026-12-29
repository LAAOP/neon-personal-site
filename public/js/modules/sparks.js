import {
  $,
  $$,
  api,
  escapeHtml,
  readFileAsDataUrl,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import { renderSparkMarkdown } from './markdown.js';
import {
  listQueuedSparks,
  removeQueuedSpark,
  submitSparkWithOfflineFallback,
  syncOfflineSparks,
} from './spark-offline-queue.js';

let selectedColor = 'cyan';
let activeTag = '';
let activeDate = '';
let activeColorFilter = '';
let pinnedOnly = false;
let pendingImageData = '';
let editingSparkId = null;
let cachedSparks = [];
let queuedSparks = [];
let initialized = false;
let getUserRef = () => null;
let onDevelopWorkFn = null;
let onOpenWorkFn = null;

export const SPARK_COLOR_MEANINGS = {
  cyan: { label: '💡 点子', hex: '#00f0ff' },
  magenta: { label: '🎲 剧本', hex: '#ff2a6d' },
  yellow: { label: '📖 阅读', hex: '#fcee0a' },
  purple: { label: '🌙 随想', hex: '#b26bff' },
  green: { label: '💻 代码', hex: '#00ff9d' },
};

const TODO_STATUS_TEXT = {
  todo: '待办',
  doing: '进行中',
  done: '已完成',
};

// 单色相青色 4 档明度单调递增热力图 + 月份刻度（评审 3.3 #08）
function renderHeatmap(heatmap) {
  const days = heatmap || [];
  const monthsEl = $('#sparkHeatmapMonths');
  if (monthsEl && days.length) {
    const labels = [];
    let lastMonth = '';
    for (let col = 0; col < 12; col++) {
      const d = days[col * 7]?.date || '';
      const m = d.slice(5, 7);
      if (m && m !== lastMonth) {
        labels.push(`<span>${Number(m)}月</span>`);
        lastMonth = m;
      } else {
        labels.push('<span></span>');
      }
    }
    monthsEl.innerHTML = labels.join('');
  }

  const grid = $('#sparkHeatmap');
  grid.innerHTML = days
    .map((day) => {
      const lv = day.count === 0 ? 0 : day.count === 1 ? 1 : day.count === 2 ? 2 : 3;
      const isSelected = activeDate === day.date;
      return `<i class="hm-cell lv-${lv} ${isSelected ? 'active-day' : ''}" data-hm-date="${day.date}" title="${day.date.slice(5)} · ${day.count} 条灵感"></i>`;
    })
    .join('');
}

function renderTagTree(tags, total, colorCounts = {}) {
  const tree = $('#sparkTagTree');
  const items = [
    `<button class="smart-item ${activeTag === '' && !activeColorFilter ? 'active' : ''}" data-spark-tag="" type="button"><span>全部灵感</span><span class="smart-badge">${total}</span></button>`,
    ...(tags || []).map(
      (t) => `
      <button class="smart-item ${activeTag === t.name ? 'active' : ''}" data-spark-tag="${escapeHtml(t.name)}" type="button">
        <span># ${escapeHtml(t.name)}</span>
        <span class="smart-badge">${t.count}</span>
      </button>
    `
    ),
  ];
  tree.innerHTML = items.join('');

  const colorNav = $('#sparkColorFilterNav');
  if (colorNav) {
    colorNav.innerHTML = Object.entries(SPARK_COLOR_MEANINGS)
      .map(
        ([key, meta]) => `
        <button class="badge ${activeColorFilter === key ? 'badge-primary' : ''}" data-filter-color="${key}" type="button" style="cursor:pointer;">
          <i style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${meta.hex};margin-right:4px;"></i>${meta.label} (${colorCounts[key] || 0})
        </button>
      `
      )
      .join('');
  }
}

function renderActiveFilters() {
  const chips = [];
  if (activeTag) {
    chips.push(`<button class="badge badge-primary" data-clear-filter="tag" type="button">#${escapeHtml(activeTag)} ×</button>`);
  }
  if (activeDate) {
    chips.push(`<button class="badge badge-primary" data-clear-filter="date" type="button">📅 ${escapeHtml(activeDate)} ×</button>`);
  }
  if (activeColorFilter) {
    chips.push(`<button class="badge badge-primary" data-clear-filter="color" type="button">${SPARK_COLOR_MEANINGS[activeColorFilter]?.label || activeColorFilter} ×</button>`);
  }
  if (pinnedOnly) {
    chips.push(`<button class="badge badge-highlight" data-clear-filter="pinned" type="button">📌 仅置顶 ×</button>`);
  }
  $('#sparkActiveFilters').innerHTML = chips.join('');
}

function renderSparksStream() {
  const grid = $('#sparksGrid');
  if (!cachedSparks.length && !queuedSparks.length) {
    grid.innerHTML =
      '<div class="cyber-card"><p style="margin:0;color:var(--fg-2);">这一刻大脑在待机 💤 —— 在上方输入并按 Ctrl+Enter 记下现在的念头。</p></div>';
    return;
  }

  const queuedHtml = queuedSparks
    .map((q) => {
      const colorMeta = SPARK_COLOR_MEANINGS[q.color] || SPARK_COLOR_MEANINGS.cyan;
      const isFailed = q.status === 'failed';
      return `
        <article class="spark-card-rich spark-card-queued c-${escapeHtml(q.color || 'cyan')}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              ${timeTagHtml(q.created_at)}
              <span class="badge">${colorMeta.label}</span>
              <span class="badge spark-pending-badge ${isFailed ? 'is-failed' : ''}">
                ${isFailed ? '⚠ 同步失败 · 待重试' : '⏳ 待同步'}
              </span>
            </div>
            <div class="spark-hover-tools" style="opacity:1;">
              <button class="btn btn-sm btn-ghost-accent" data-retry-queued-spark="${escapeHtml(q.client_id)}" type="button">↻ 立即同步</button>
              <button class="icon-act-btn danger" data-remove-queued-spark="${escapeHtml(q.client_id)}" type="button" title="移除本地待同步项">🗑</button>
            </div>
          </div>
          <div class="spark-md-body">${renderSparkMarkdown(q.content)}</div>
          ${q.imageData ? `<div><img class="spark-attach-img" src="${escapeHtml(q.imageData)}" alt="待同步配图" /></div>` : ''}
          ${isFailed && q.last_error ? `<div class="spark-queue-err">同步失败原因：${escapeHtml(q.last_error)}</div>` : ''}
        </article>
      `;
    })
    .join('');

  grid.innerHTML =
    queuedHtml +
    cachedSparks
    .map((s) => {
      if (editingSparkId === s.id) {
        return `
          <article class="spark-card-rich c-${escapeHtml(s.color)}">
            <div class="gb-time">正在编辑灵感 #${s.id}</div>
            <textarea id="editSparkText-${s.id}" style="min-height:110px;">${escapeHtml(s.content)}</textarea>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button class="btn btn-sm btn-ghost" data-cancel-edit-spark type="button">取消</button>
              <button class="btn btn-sm btn-primary" data-save-edit-spark="${s.id}" type="button">保存修改</button>
            </div>
          </article>
        `;
      }

      const inlineSet = new Set();
      const inlineRe = /(?:^|[\s\n])#([\p{L}\p{N}_/-]{1,24})/gu;
      let im;
      while ((im = inlineRe.exec(String(s.content || ''))) !== null) {
        inlineSet.add(im[1].replace(/^\/+|\/+$/g, ''));
      }

      const extraTags = String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter((t) => t && !inlineSet.has(t))
        .map((t) => `<span class="inline-hashtag" data-click-hashtag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`)
        .join(' ');

      const isAdmin = getUserRef?.()?.role === 'admin';
      const colorMeta = SPARK_COLOR_MEANINGS[s.color] || SPARK_COLOR_MEANINGS.cyan;
      const linkedHtml = s.todo_exists_id
        ? `<button class="badge badge-primary" data-jump-linked-todo="${s.todo_exists_id}" type="button" style="cursor:pointer;" title="点击前往日常待办查看">↗ 已转待办 · ${TODO_STATUS_TEXT[s.linked_todo_status] || '待办'}</button>`
        : `<button class="btn btn-sm btn-ghost" data-spark-to-todo="${s.id}" type="button">→ 待办</button>`;

      const linkedWorkBadge = s.linked_work_id
        ? `<button class="badge badge-success" data-jump-linked-work="${s.linked_work_id}" type="button" style="cursor:pointer;" title="点击打开作品检视舱：${escapeHtml(s.linked_work_title || '')}">🧬 已孵化为作品</button>`
        : '';

      const sparkToWorkBtn =
        isAdmin && !s.linked_work_id
          ? `<button class="btn btn-sm btn-ghost" data-spark-to-work="${s.id}" type="button" title="以此灵感为源头创建造物">🧬 发展为作品</button>`
          : '';

      const isPublicSpark = Number(s.is_public || 0) === 1;
      const publicBadge = isPublicSpark
        ? '<span class="badge badge-success">🌱 已发布到花园</span>'
        : '';
      const gardenMenuHtml = isAdmin
        ? `
          <div class="spark-more-wrap">
            <button class="icon-act-btn" type="button" data-spark-more-btn="${s.id}" aria-label="更多操作" title="更多操作">⋯</button>
            <div class="spark-more-menu" id="sparkMoreMenu-${s.id}">
              <button type="button" class="spark-more-item" data-toggle-garden-spark="${s.id}" data-is-public="${isPublicSpark ? '1' : '0'}">
                ${isPublicSpark ? '🔒 从数字花园撤回' : '🌱 发布到数字花园'}
              </button>
            </div>
          </div>
        `
        : '';

      return `
        <article class="spark-card-rich c-${escapeHtml(s.color)}" data-dbl-edit="${s.id}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              ${timeTagHtml(s.created_at)}
              <span class="badge">${colorMeta.label}</span>
              ${s.pinned ? '<span class="badge badge-highlight">📌 置顶</span>' : ''}
              ${publicBadge}
              ${linkedWorkBadge}
            </div>
            <!-- 悬停 / 触屏低噪工具条（评审 3.3 #08：告别 5 个常驻实心按钮） -->
            <div class="spark-hover-tools">
              ${linkedHtml}
              ${sparkToWorkBtn}
              <button class="icon-act-btn" data-edit-spark="${s.id}" type="button" title="编辑（也可双击正文）">✎</button>
              <button class="icon-act-btn" data-pin-spark="${s.id}" data-pinned="${s.pinned}" type="button" title="${s.pinned ? '取消置顶' : '置顶'}">📌</button>
              <button class="icon-act-btn" data-copy-spark="${s.id}" type="button" title="复制内容">📋</button>
              ${gardenMenuHtml}
              <button class="icon-act-btn danger" data-del-spark="${s.id}" type="button" title="删除">🗑</button>
            </div>
          </div>

          <div class="spark-md-body" title="双击可直接编辑">${renderSparkMarkdown(s.content)}</div>

          ${s.image_url ? `<div><img class="spark-attach-img" src="${escapeHtml(s.image_url)}" alt="灵感配图" data-zoom-img="${escapeHtml(s.image_url)}" /></div>` : ''}

          ${extraTags ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${extraTags}</div>` : ''}
        </article>
      `;
    })
    .join('');
}

async function loadDailyReview(totalCount) {
  const card = $('#sparkDailyReviewCard');
  const box = $('#sparkDailyReview');
  if (!card || !box) return;
  // 灵感少于 3 条时自动隐藏漫步卡，避免和旁边正文完全重复（评审 3.3 #08）
  if (totalCount < 3) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'block';
  try {
    const { spark } = await api('/api/sparks/random');
    if (!spark) return;
    const preview = spark.content.length > 160 ? `${spark.content.slice(0, 160)}...` : spark.content;
    box.innerHTML = `
      <div style="margin-bottom:4px;">${timeTagHtml(spark.created_at)}</div>
      <div class="spark-md-body">${renderSparkMarkdown(preview)}</div>
    `;
  } catch {
    box.textContent = '灵感漫步加载失败';
  }
}

export async function loadSparks(user) {
  const gate = $('#sparksGate');
  const app = $('#sparksApp');
  const tools = $('#sparksHeaderTools');
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    if (tools) tools.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'grid';
  if (tools) tools.style.display = 'flex';

  const q = ($('#sparkSearch')?.value || '').trim();
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (activeTag) params.set('tag', activeTag);
  if (activeDate) params.set('date', activeDate);
  if (activeColorFilter) params.set('color', activeColorFilter);
  if (pinnedOnly) params.set('pinned', '1');

  queuedSparks = await listQueuedSparks(user.id);

  try {
    const data = await api(`/api/sparks?${params.toString()}`);
    cachedSparks = data.sparks || [];

    const total = data.stats?.total ?? 0;
    $('#sparkStatTotal').textContent = total;
    $('#sparkStatDays').textContent = data.stats?.activeDays ?? 0;
    $('#sparkStatTags').textContent = data.stats?.tagCount ?? 0;

    renderTagTree(data.tags, total, data.colorCounts);
    renderHeatmap(data.heatmap);
    renderActiveFilters();
    renderSparksStream();
    await loadDailyReview(total);
  } catch (err) {
    renderActiveFilters();
    renderSparksStream();
    if (navigator.onLine === false) {
      showToast('📴 离线模式：当前显示本地待同步与已缓存灵感', 'ok');
    } else {
      showToast(err?.message || '加载灵感列表失败', 'err');
    }
  }
}

function setPendingImage(dataUrl) {
  pendingImageData = dataUrl || '';
  if (pendingImageData) {
    $('#sparkImgPreview').src = pendingImageData;
    $('#sparkImgPreviewWrap').style.display = 'flex';
  } else {
    $('#sparkImgPreview').src = '';
    $('#sparkImgPreviewWrap').style.display = 'none';
    $('#sparkImageFile').value = '';
  }
}

export function initSparks(getUser, onTodoCreated, deps = {}) {
  getUserRef = getUser;
  onDevelopWorkFn = deps?.onDevelopWork || null;
  onOpenWorkFn = deps?.onOpenWork || null;
  if (initialized) return;
  initialized = true;

  $('#sparkColorPicker').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-color]');
    if (!dot) return;
    selectedColor = dot.dataset.color;
    $$('#sparkColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
    const lbl = $('#sparkColorMeaningLabel');
    if (lbl) lbl.textContent = SPARK_COLOR_MEANINGS[selectedColor]?.label || '';
  });

  $$('[data-md-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ta = $('#sparkContent');
      const snippet = btn.dataset.mdInsert;
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + snippet + ta.value.slice(end);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = start + snippet.length;
    });
  });

  $('#sparkImageFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('配图不能超过 5 MB', 'err');
      return;
    }
    setPendingImage(await readFileAsDataUrl(file));
  });

  $('#sparkContent').addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type?.startsWith('image/')) {
        const file = item.getAsFile();
        if (file && file.size <= 5 * 1024 * 1024) {
          setPendingImage(await readFileAsDataUrl(file));
          showToast('📷 已粘贴配图（已自动剥离 EXIF 隐私元数据）', 'ok');
        }
        break;
      }
    }
  });

  $('#sparkImgRemoveBtn').addEventListener('click', () => setPendingImage(''));

  const submitSpark = async () => {
    const content = $('#sparkContent').value.trim();
    if (!content) return;
    const user = getUser();
    try {
      const res = await submitSparkWithOfflineFallback({
        user,
        content,
        color: selectedColor,
        imageData: pendingImageData,
      });
      $('#sparkContent').value = '';
      setPendingImage('');
      if (res.queued) {
        queuedSparks = await listQueuedSparks(user?.id);
        renderSparksStream();
        showToast('📴 离线模式：灵感已存入本地队列（待同步）', 'ok');
      } else {
        window.dispatchEvent(new CustomEvent('neon:pet-reward', { detail: { type: 'spark', label: '记录一条新灵感' } }));
        showToast('⚡ 灵感已捕捉归档', 'ok');
        await loadSparks(user);
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  window.addEventListener('neon:spark-queue-changed', async () => {
    const u = getUser();
    if (!u?.id) return;
    queuedSparks = await listQueuedSparks(u.id);
    if ($('#sparksGrid')) renderSparksStream();
  });

  window.addEventListener('neon:sparks-synced', () => {
    const u = getUser();
    if (u && $('#view-sparks')?.classList.contains('active')) {
      loadSparks(u).catch(() => {});
    }
  });

  $('#sparkForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitSpark();
  });

  $('#sparkContent').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitSpark();
    }
  });

  let searchTimer = null;
  $('#sparkSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadSparks(getUser()), 180);
  });

  $('#sparkPinnedToggle').addEventListener('click', () => {
    pinnedOnly = !pinnedOnly;
    $('#sparkPinnedToggle').classList.toggle('active', pinnedOnly);
    loadSparks(getUser());
  });

  $('#sparkExportMdBtn').addEventListener('click', () => {
    if (!cachedSparks.length) {
      showToast('当前没有可导出的灵感', 'err');
      return;
    }
    const md = cachedSparks
      .map(
        (s) =>
          `## ${s.created_at}${s.tags ? ` · ${s.tags.split(',').map((t) => `#${t}`).join(' ')}` : ''}\n\n${s.content}\n`
      )
      .join('\n---\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sparks-export-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`✅ 已导出 ${cachedSparks.length} 条灵感`, 'ok');
  });

  $('#sparkHeatmap').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-hm-date]');
    if (!cell) return;
    const d = cell.dataset.hmDate;
    activeDate = activeDate === d ? '' : d;
    loadSparks(getUser());
  });

  $('#sparkShuffleBtn')?.addEventListener('click', () => loadDailyReview(cachedSparks.length));

  $('#sparkTagTree').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-spark-tag]');
    if (!btn) return;
    activeTag = btn.dataset.sparkTag || '';
    if (!activeTag) activeColorFilter = '';
    loadSparks(getUser());
  });

  $('#sparkColorFilterNav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter-color]');
    if (!btn) return;
    const c = btn.dataset.filterColor;
    activeColorFilter = activeColorFilter === c ? '' : c;
    loadSparks(getUser());
  });

  $('#sparkActiveFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-filter]');
    if (!btn) return;
    if (btn.dataset.clearFilter === 'tag') activeTag = '';
    if (btn.dataset.clearFilter === 'date') activeDate = '';
    if (btn.dataset.clearFilter === 'color') activeColorFilter = '';
    if (btn.dataset.clearFilter === 'pinned') {
      pinnedOnly = false;
      $('#sparkPinnedToggle').classList.remove('active');
    }
    loadSparks(getUser());
  });

  // 双击正文直接进入编辑模式（评审 3.3 #08）
  $('#sparksGrid').addEventListener('dblclick', (e) => {
    if (e.target.closest('button, a, textarea, .inline-hashtag')) return;
    const card = e.target.closest('[data-dbl-edit]');
    if (!card) return;
    editingSparkId = Number(card.dataset.dblEdit);
    renderSparksStream();
  });

  $('#sparksGrid').addEventListener('click', async (e) => {
    const retryQueuedBtn = e.target.closest('[data-retry-queued-spark]');
    if (retryQueuedBtn) {
      const cid = retryQueuedBtn.dataset.retryQueuedSpark;
      retryQueuedBtn.disabled = true;
      const syncRes = await syncOfflineSparks(getUser, { clientId: cid });
      queuedSparks = await listQueuedSparks(getUser()?.id);
      if (syncRes.syncedCount > 0) {
        showToast('✅ 待同步灵感已补交成功', 'ok');
        await loadSparks(getUser());
      } else {
        renderSparksStream();
        showToast(navigator.onLine ? '同步仍未成功，请稍后再试' : '当前仍处于离线状态', 'err');
      }
      return;
    }

    const removeQueuedBtn = e.target.closest('[data-remove-queued-spark]');
    if (removeQueuedBtn) {
      const cid = removeQueuedBtn.dataset.removeQueuedSpark;
      await removeQueuedSpark(cid);
      queuedSparks = await listQueuedSparks(getUser()?.id);
      renderSparksStream();
      showToast('已从本地待同步队列移除', 'ok');
      return;
    }

    const tagClick = e.target.closest('[data-click-hashtag]');
    if (tagClick) {
      activeTag = tagClick.dataset.clickHashtag;
      await loadSparks(getUser());
      return;
    }

    const jumpWorkBtn = e.target.closest('[data-jump-linked-work]');
    if (jumpWorkBtn && onOpenWorkFn) {
      onOpenWorkFn(Number(jumpWorkBtn.dataset.jumpLinkedWork));
      return;
    }

    const toWorkBtn = e.target.closest('[data-spark-to-work]');
    if (toWorkBtn) {
      if (getUser()?.role !== 'admin') return;
      const spark = cachedSparks.find((s) => String(s.id) === toWorkBtn.dataset.sparkToWork);
      if (spark && onDevelopWorkFn) {
        const sparkTags = String(spark.tags || '')
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean);
        onDevelopWorkFn({
          source_spark_id: spark.id,
          summary: String(spark.content || '').replace(/\s+/g, ' ').trim().slice(0, 200),
          tags: sparkTags,
          step: 1,
        });
      }
      return;
    }

    if (e.target.closest('[data-jump-linked-todo]')) {
      if (onTodoCreated) onTodoCreated();
      return;
    }

    const zoomImg = e.target.closest('[data-zoom-img]');
    if (zoomImg) {
      window.open(zoomImg.dataset.zoomImg, '_blank', 'noopener');
      return;
    }

    const editBtn = e.target.closest('[data-edit-spark]');
    if (editBtn) {
      editingSparkId = Number(editBtn.dataset.editSpark);
      renderSparksStream();
      return;
    }

    if (e.target.closest('[data-cancel-edit-spark]')) {
      editingSparkId = null;
      renderSparksStream();
      return;
    }

    const saveBtn = e.target.closest('[data-save-edit-spark]');
    if (saveBtn) {
      const id = Number(saveBtn.dataset.saveEditSpark);
      const val = $(`#editSparkText-${id}`)?.value?.trim();
      if (!val) return;
      await api(`/api/sparks/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ content: val }),
      });
      editingSparkId = null;
      showToast('✅ 灵感已更新', 'ok');
      await loadSparks(getUser());
      return;
    }

    const copyBtn = e.target.closest('[data-copy-spark]');
    if (copyBtn) {
      const spark = cachedSparks.find((s) => String(s.id) === copyBtn.dataset.copySpark);
      if (spark && navigator.clipboard) {
        await navigator.clipboard.writeText(spark.content);
        showToast('📋 已复制灵感内容', 'ok');
      }
      return;
    }

    const pinBtn = e.target.closest('[data-pin-spark]');
    if (pinBtn) {
      const nextPin = pinBtn.dataset.pinned !== '1';
      await api(`/api/sparks/${pinBtn.dataset.pinSpark}`, {
        method: 'PUT',
        body: JSON.stringify({ pinned: nextPin }),
      });
      showToast(nextPin ? '📌 已置顶' : '已取消置顶', 'ok');
      await loadSparks(getUser());
      return;
    }

    const moreBtn = e.target.closest('[data-spark-more-btn]');
    if (moreBtn) {
      e.stopPropagation();
      const targetId = `sparkMoreMenu-${moreBtn.dataset.sparkMoreBtn}`;
      $$('.spark-more-menu.open').forEach((m) => {
        if (m.id !== targetId) m.classList.remove('open');
      });
      document.getElementById(targetId)?.classList.toggle('open');
      return;
    }

    const toggleGardenBtn = e.target.closest('[data-toggle-garden-spark]');
    if (toggleGardenBtn) {
      e.stopPropagation();
      $$('.spark-more-menu.open').forEach((m) => m.classList.remove('open'));
      const sparkId = toggleGardenBtn.dataset.toggleGardenSpark;
      const nextPub = toggleGardenBtn.dataset.isPublic !== '1';
      try {
        await api(`/api/sparks/${sparkId}/public`, {
          method: 'PUT',
          body: JSON.stringify({ is_public: nextPub }),
        });
        showToast(nextPub ? '🌱 已发布到数字花园' : '🔒 已从数字花园撤回', 'ok');
        await loadSparks(getUser());
      } catch (err) {
        showToast(err.message || '更新公开状态失败', 'err');
      }
      return;
    }

    const toTodoBtn = e.target.closest('[data-spark-to-todo]');
    if (toTodoBtn) {
      await api(`/api/sparks/${toTodoBtn.dataset.sparkToTodo}/to-todo`, { method: 'POST' });
      await loadSparks(getUser());
      showToast('✅ 已双向链接至「日常待办」', 'ok', {
        label: '前往待办 →',
        onClick: () => { if (onTodoCreated) onTodoCreated(); },
      });
      return;
    }

    const delBtn = e.target.closest('[data-del-spark]');
    if (delBtn) {
      const delId = Number(delBtn.dataset.delSpark);
      await api(`/api/sparks/${delId}`, { method: 'DELETE' });
      await loadSparks(getUser());
      showUndoToast('灵感', 'spark', delId, () => loadSparks(getUser()));
    }
  });
}
