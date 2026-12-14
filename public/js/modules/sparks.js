import { $, $$, api, escapeHtml, readFileAsDataUrl, setNotice, showToast } from '../api.js';

let selectedColor = 'cyan';
let activeTag = '';
let activeDate = '';
let pinnedOnly = false;
let pendingImageData = '';
let editingSparkId = null;
let cachedSparks = [];
let initialized = false;

function renderSparkMarkdown(text) {
  const escaped = escapeHtml(text);
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inList = false;
  let inCode = false;

  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(
        /(^|[\s])#([\p{L}\p{N}_/-]{1,24})/gu,
        '$1<span class="inline-hashtag" data-click-hashtag="$2">#$2</span>'
      );

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (inList) { out.push('</ul>'); inList = false; }
      if (!inCode) { out.push('<pre><code>'); inCode = true; }
      else { out.push('</code></pre>'); inCode = false; }
      continue;
    }
    if (inCode) {
      out.push(`${line}\n`);
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(line.slice(2))}</li>`);
    } else if (line.trim() === '') {
      if (inList) { out.push('</ul>'); inList = false; }
    } else {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

function renderHeatmap(heatmap) {
  const grid = $('#sparkHeatmap');
  grid.innerHTML = (heatmap || [])
    .map((day) => {
      const lv = day.count === 0 ? 0 : day.count === 1 ? 1 : day.count === 2 ? 2 : 3;
      const isSelected = activeDate === day.date;
      return `<i class="hm-cell lv-${lv} ${isSelected ? 'active-day' : ''}" data-hm-date="${day.date}" title="${day.date}：${day.count} 条灵感"></i>`;
    })
    .join('');
}

function renderTagTree(tags, total) {
  const tree = $('#sparkTagTree');
  const items = [
    `<button class="smart-item ${activeTag === '' ? 'active' : ''}" data-spark-tag="" type="button"><span>⚡ 全部灵感</span><span class="smart-badge">${total}</span></button>`,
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
}

function renderActiveFilters() {
  const chips = [];
  if (activeTag) {
    chips.push(
      `<button class="btn btn-sm btn-primary" data-clear-filter="tag" type="button">#${escapeHtml(activeTag)} ×</button>`
    );
  }
  if (activeDate) {
    chips.push(
      `<button class="btn btn-sm btn-yellow" data-clear-filter="date" type="button">📅 ${escapeHtml(activeDate)} ×</button>`
    );
  }
  if (pinnedOnly) {
    chips.push(
      `<button class="btn btn-sm btn-magenta" data-clear-filter="pinned" type="button">📌 仅置顶 ×</button>`
    );
  }
  $('#sparkActiveFilters').innerHTML = chips.join('');
}

function renderSparksStream() {
  const grid = $('#sparksGrid');
  if (!cachedSparks.length) {
    grid.innerHTML =
      '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">当前筛选下暂无灵感记录。在上方直接敲字并按 Ctrl+Enter 秒存吧！</p></div>';
    return;
  }

  grid.innerHTML = cachedSparks
    .map((s) => {
      if (editingSparkId === s.id) {
        return `
          <article class="spark-card-rich c-${escapeHtml(s.color)}">
            <div class="gb-time">正在编辑灵感 #${s.id}</div>
            <textarea id="editSparkText-${s.id}" style="min-height:110px;">${escapeHtml(s.content)}</textarea>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button class="btn btn-sm" data-cancel-edit-spark type="button">取消</button>
              <button class="btn btn-sm btn-primary" data-save-edit-spark="${s.id}" type="button">保存修改</button>
            </div>
          </article>
        `;
      }

      // 仅展示未在正文内联高亮过的额外标签，避免重复刷屏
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

      return `
        <article class="spark-card-rich c-${escapeHtml(s.color)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="gb-time">${escapeHtml(s.created_at)}</span>
            <div style="display:flex;gap:6px;align-items:center;">
              ${s.pinned ? '<span class="chip chip-yellow">📌 置顶</span>' : ''}
            </div>
          </div>

          <div class="spark-md-body">${renderSparkMarkdown(s.content)}</div>

          ${s.image_url ? `<div><img class="spark-attach-img" src="${escapeHtml(s.image_url)}" alt="灵感配图" data-zoom-img="${escapeHtml(s.image_url)}" /></div>` : ''}

          ${extraTags ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${extraTags}</div>` : ''}

          <div class="spark-foot">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-sm" data-edit-spark="${s.id}" type="button">编辑</button>
              <button class="btn btn-sm" data-pin-spark="${s.id}" data-pinned="${s.pinned}" type="button">${s.pinned ? '取消置顶' : '置顶'}</button>
              <button class="btn btn-sm" data-copy-spark="${s.id}" type="button">复制</button>
              <button class="btn btn-sm btn-yellow" data-spark-to-todo="${s.id}" type="button">→ 转待办</button>
            </div>
            <button class="btn btn-sm btn-danger" data-del-spark="${s.id}" type="button">删除</button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function loadDailyReview() {
  const box = $('#sparkDailyReview');
  try {
    const { spark } = await api('/api/sparks/random');
    if (!spark) {
      box.textContent = '暂无历史灵感，先写下几条，再来触发随机灵感碰撞吧！';
      return;
    }
    const preview = spark.content.length > 180 ? `${spark.content.slice(0, 180)}...` : spark.content;
    box.innerHTML = `
      <div class="gb-time" style="margin-bottom:4px;">${escapeHtml(spark.created_at)}</div>
      <div class="spark-md-body">${renderSparkMarkdown(preview)}</div>
    `;
  } catch {
    box.textContent = '灵感回顾加载失败';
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
  if (pinnedOnly) params.set('pinned', '1');

  const data = await api(`/api/sparks?${params.toString()}`);
  cachedSparks = data.sparks || [];

  $('#sparkStatTotal').textContent = data.stats?.total ?? 0;
  $('#sparkStatDays').textContent = data.stats?.activeDays ?? 0;
  $('#sparkStatTags').textContent = data.stats?.tagCount ?? 0;

  renderHeatmap(data.heatmap);
  renderTagTree(data.tags, data.stats?.total ?? 0);
  renderActiveFilters();
  renderSparksStream();
  await loadDailyReview();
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

export function initSparks(getUser, onTodoCreated) {
  if (initialized) return;
  initialized = true;

  // 色标选择
  $('#sparkColorPicker').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-color]');
    if (!dot) return;
    selectedColor = dot.dataset.color;
    $$('#sparkColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
  });

  // 快捷 Markdown 插入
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

  // 选择上传配图 & 剪贴板粘贴配图
  $('#sparkImageFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setNotice('#sparkNotice', '配图不能超过 4 MB', 'err');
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
        if (file && file.size <= 4 * 1024 * 1024) {
          setPendingImage(await readFileAsDataUrl(file));
          setNotice('#sparkNotice', '📷 已从剪贴板粘贴配图', 'ok');
        }
        break;
      }
    }
  });

  $('#sparkImgRemoveBtn').addEventListener('click', () => setPendingImage(''));

  // 提交新灵感
  const submitSpark = async () => {
    const content = $('#sparkContent').value.trim();
    if (!content) return;
    setNotice('#sparkNotice', '正在存档灵感脉冲...');
    try {
      await api('/api/sparks', {
        method: 'POST',
        body: JSON.stringify({
          content,
          color: selectedColor,
          imageData: pendingImageData,
        }),
      });
      $('#sparkContent').value = '';
      setPendingImage('');
      setNotice('#sparkNotice', '⚡ 灵感已永久封存（内联 #标签 已自动归类）', 'ok');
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

  // 搜索防抖
  let searchTimer = null;
  $('#sparkSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadSparks(getUser()), 180);
  });

  // 仅看置顶
  $('#sparkPinnedToggle').addEventListener('click', () => {
    pinnedOnly = !pinnedOnly;
    $('#sparkPinnedToggle').classList.toggle('btn-magenta', pinnedOnly);
    loadSparks(getUser());
  });

  // 导出 Markdown
  $('#sparkExportMdBtn').addEventListener('click', () => {
    if (!cachedSparks.length) {
      setNotice('#sparkNotice', '当前没有可导出的灵感', 'err');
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
    setNotice('#sparkNotice', `✅ 已导出 ${cachedSparks.length} 条灵感为 Markdown 文件`, 'ok');
  });

  // 热力图点击按日筛选
  $('#sparkHeatmap').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-hm-date]');
    if (!cell) return;
    const d = cell.dataset.hmDate;
    activeDate = activeDate === d ? '' : d;
    loadSparks(getUser());
  });

  // 随机漫步换一条
  $('#sparkShuffleBtn').addEventListener('click', loadDailyReview);

  // 标签树点击
  $('#sparkTagTree').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-spark-tag]');
    if (!btn) return;
    activeTag = btn.dataset.sparkTag || '';
    loadSparks(getUser());
  });

  // 清除筛选芯片
  $('#sparkActiveFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-filter]');
    if (!btn) return;
    if (btn.dataset.clearFilter === 'tag') activeTag = '';
    if (btn.dataset.clearFilter === 'date') activeDate = '';
    if (btn.dataset.clearFilter === 'pinned') {
      pinnedOnly = false;
      $('#sparkPinnedToggle').classList.remove('btn-magenta');
    }
    loadSparks(getUser());
  });

  // 灵感流卡片操作
  $('#sparksGrid').addEventListener('click', async (e) => {
    const tagClick = e.target.closest('[data-click-hashtag]');
    if (tagClick) {
      activeTag = tagClick.dataset.clickHashtag;
      await loadSparks(getUser());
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
      await loadSparks(getUser());
      return;
    }

    const copyBtn = e.target.closest('[data-copy-spark]');
    if (copyBtn) {
      const spark = cachedSparks.find((s) => String(s.id) === copyBtn.dataset.copySpark);
      if (spark && navigator.clipboard) {
        await navigator.clipboard.writeText(spark.content);
        showToast('📋 已复制该条灵感内容', 'ok');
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
      showToast(nextPin ? '📌 灵感已置顶' : '已取消置顶', 'ok');
      await loadSparks(getUser());
      return;
    }

    const toTodoBtn = e.target.closest('[data-spark-to-todo]');
    if (toTodoBtn) {
      await api(`/api/sparks/${toTodoBtn.dataset.sparkToTodo}/to-todo`, { method: 'POST' });
      showToast('✅ 已一键转化为「日常待办」', 'ok', {
        label: '前往待办 →',
        onClick: () => { if (onTodoCreated) onTodoCreated(); },
      });
      return;
    }

    const delBtn = e.target.closest('[data-del-spark]');
    if (delBtn && confirm('确定删除这条灵感吗？')) {
      await api(`/api/sparks/${delBtn.dataset.delSpark}`, { method: 'DELETE' });
      await loadSparks(getUser());
    }
  });
}
