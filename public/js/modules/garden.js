import { $, api, escapeHtml, showToast, timeTagHtml } from '../api.js';
import { renderSparkMarkdown } from './markdown.js';

let initialized = false;
let activeTag = '';
let intelMode = false;
let minStars = '';
let intelCategory = '';
let intelRange = 'all';
let currentPage = 1;
let loadedSparks = [];
let intelCategories = [];
let hasMore = false;
const expandedIntelIds = new Set();

function safeExternalHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function extractSourceHost(rawUrl) {
  const safe = safeExternalHttpUrl(rawUrl);
  if (!safe) return '';
  try {
    return new URL(safe).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function renderIntelBar() {
  const modeBtn = $('#gardenIntelModeBtn');
  const bar = $('#gardenIntelBar');
  const isOn = intelMode || activeTag === '情报' || Boolean(minStars || intelCategory || intelRange !== 'all');
  if (modeBtn) {
    modeBtn.classList.toggle('active', isOn);
    modeBtn.setAttribute('aria-pressed', String(isOn));
  }
  if (bar) {
    bar.style.display = isOn ? 'flex' : 'none';
  }
  const starsSel = $('#gardenIntelStars');
  if (starsSel) starsSel.value = minStars;
  const rangeSel = $('#gardenIntelRange');
  if (rangeSel) rangeSel.value = intelRange;

  const catSel = $('#gardenIntelCategory');
  if (catSel) {
    const opts = ['<option value="">全部分类</option>'];
    for (const c of intelCategories) {
      opts.push(
        `<option value="${escapeHtml(c.name)}"${c.name === intelCategory ? ' selected' : ''}>${escapeHtml(c.name)} (${Number(c.count || 0)})</option>`
      );
    }
    if (intelCategory && !intelCategories.some((c) => c.name === intelCategory)) {
      opts.push(`<option value="${escapeHtml(intelCategory)}" selected>${escapeHtml(intelCategory)}</option>`);
    }
    catSel.innerHTML = opts.join('');
  }
}

function renderTagCloud(tags = [], total = 0) {
  const cloud = $('#gardenTagCloud');
  const countEl = $('#gardenCountText');
  if (countEl) {
    const parts = [];
    if (activeTag) parts.push(`#${activeTag}`);
    if (minStars) parts.push(`≥${minStars}星`);
    if (intelCategory) parts.push(intelCategory);
    if (intelRange !== 'all') parts.push(intelRange === '7d' ? '近7天' : '近30天');
    countEl.textContent = parts.length
      ? `筛选：${parts.join(' · ')} · 共 ${total} 篇`
      : `共 ${total} 篇公开笔记`;
  }
  if (!cloud) return;

  const chips = [
    `<button type="button" class="chip-btn ${!activeTag ? 'active' : ''}" data-garden-tag="">全部</button>`,
    ...tags.map(
      (t) => `
      <button type="button" class="chip-btn ${activeTag === t.name ? 'active' : ''}" data-garden-tag="${escapeHtml(t.name)}">
        #${escapeHtml(t.name)} <small>(${Number(t.count || 0)})</small>
      </button>
    `
    ),
  ];
  cloud.innerHTML = chips.join('');
}

function renderIntelCardHtml(s, tagsHtml) {
  const intel = s.intel;
  const stars = Math.min(5, Math.max(1, Number(intel.stars) || 3));
  const starsStr = `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}`;
  const safeUrl = safeExternalHttpUrl(intel.source_url);
  const host = extractSourceHost(intel.source_url);
  const isExpanded = expandedIntelIds.has(s.id);
  const firstLineTitle =
    String(s.content || '')
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.replace(/^\*\*|\*\*\s*·.*$/g, '')
      .replace(/[*_`>#]/g, '')
      .trim() || 'NEON 情报卡';

  const pointsHtml = (intel.key_points || []).length
    ? `<ul class="garden-intel-points">${intel.key_points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}</ul>`
    : '';
  const quotesHtml = (intel.quotes || []).length
    ? `<div class="garden-intel-quotes">${intel.quotes
        .map((q) => `<blockquote>“${escapeHtml(q.text)}” <cite>—— ${escapeHtml(q.from)}</cite></blockquote>`)
        .join('')}</div>`
    : '';

  return `
    <article class="cyber-card garden-note-card garden-intel-card c-${escapeHtml(s.color || 'cyan')}">
      <div class="garden-note-head">
        <div class="garden-note-meta">
          <span class="badge ${intel.is_weekly ? 'badge-highlight' : 'badge-primary'}">${intel.is_weekly ? '📰 NEON 周刊' : '📡 情报卡'}</span>
          <span class="badge garden-intel-stars" title="评分 ${stars} 星">${escapeHtml(starsStr)}</span>
          ${intel.category ? `<span class="badge">${escapeHtml(intel.category)}</span>` : ''}
          ${host ? `<span class="garden-intel-source">来源：${escapeHtml(host)}</span>` : ''}
          ${timeTagHtml(s.created_at)}
        </div>
        <span class="badge badge-success garden-intel-verified">${escapeHtml(intel.verifiedBadge || '🤖 AI 整理 · 已人工审核')}</span>
      </div>

      <div class="garden-intel-summary-row">
        <div class="garden-intel-title-col">
          <h3 class="garden-intel-title">${escapeHtml(firstLineTitle)}</h3>
          ${intel.one_liner ? `<p class="garden-intel-oneliner">${escapeHtml(intel.one_liner)}</p>` : ''}
        </div>
        <div class="garden-intel-actions">
          <button type="button" class="btn btn-sm btn-ghost-accent" data-intel-toggle="${s.id}" aria-expanded="${isExpanded}">
            ${isExpanded ? '收起要点 ▲' : '展开要点 ▾'}
          </button>
          ${
            safeUrl
              ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">🔗 原文 ↗</a>`
              : ''
          }
        </div>
      </div>

      <div class="garden-intel-details" style="display:${isExpanded ? 'flex' : 'none'};">
        ${
          intel.why_it_matters
            ? `<div class="garden-intel-block"><strong>为什么重要</strong><p>${escapeHtml(intel.why_it_matters)}</p></div>`
            : ''
        }
        ${pointsHtml ? `<div class="garden-intel-block"><strong>核心要点</strong>${pointsHtml}</div>` : ''}
        ${
          intel.how_to_try
            ? `<div class="garden-intel-block"><strong>如何体验</strong><p>${escapeHtml(intel.how_to_try)}</p></div>`
            : ''
        }
        ${quotesHtml ? `<div class="garden-intel-block"><strong>原文摘录</strong>${quotesHtml}</div>` : ''}
      </div>

      ${tagsHtml ? `<div class="garden-note-tags">${tagsHtml}</div>` : ''}
    </article>
  `;
}

function renderStream() {
  const el = $('#gardenStream');
  const moreWrap = $('#gardenMoreWrap');
  if (moreWrap) moreWrap.style.display = hasMore ? 'flex' : 'none';
  if (!el) return;

  if (!loadedSparks.length) {
    el.innerHTML = `
      <div class="cyber-card garden-empty-card">
        <div class="bento-code">GARDEN_IDLE // 暂无公开笔记</div>
        <p class="gb-time">${activeTag || minStars || intelCategory ? '当前筛选条件下暂无公开内容，试试放宽筛选条件。' : '站长暂未将灵感发布到数字花园，敬请期待 🌱'}</p>
      </div>
    `;
    return;
  }

  el.innerHTML = loadedSparks
    .map((s) => {
      const tagsHtml = (s.tags || [])
        .map(
          (t) =>
            `<button type="button" class="inline-hashtag" data-garden-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
        )
        .join(' ');
      if (s.intel) {
        return renderIntelCardHtml(s, tagsHtml);
      }
      return `
        <article class="cyber-card garden-note-card c-${escapeHtml(s.color || 'cyan')}">
          <div class="garden-note-head">
            <div class="garden-note-meta">
              <span class="badge badge-success">🌱 公开笔记</span>
              ${timeTagHtml(s.created_at)}
            </div>
            <span class="gb-time">by ${escapeHtml(s.author_nickname || '站长')}</span>
          </div>
          <div class="spark-md-body garden-note-body">${renderSparkMarkdown(s.content)}</div>
          ${
            s.image_url
              ? `<div class="garden-note-img-wrap"><img class="spark-attach-img" src="${escapeHtml(s.image_url)}" alt="笔记配图" loading="lazy" decoding="async" /></div>`
              : ''
          }
          ${tagsHtml ? `<div class="garden-note-tags">${tagsHtml}</div>` : ''}
        </article>
      `;
    })
    .join('');
}

async function fetchGardenPage({ append = false } = {}) {
  const params = new URLSearchParams();
  params.set('page', String(currentPage));
  params.set('limit', '20');
  if (activeTag) params.set('tag', activeTag);
  if (minStars) params.set('minStars', minStars);
  if (intelCategory) params.set('category', intelCategory);
  if (intelRange && intelRange !== 'all') params.set('range', intelRange);

  try {
    const res = await api(`/api/garden?${params.toString()}`);
    const list = Array.isArray(res.sparks) ? res.sparks : [];
    loadedSparks = append ? [...loadedSparks, ...list] : list;
    intelCategories = Array.isArray(res.intelCategories) ? res.intelCategories : [];
    hasMore = Boolean(res.pagination?.hasMore);
    renderIntelBar();
    renderTagCloud(res.tags || [], Number(res.pagination?.total || loadedSparks.length));
    renderStream();
  } catch (err) {
    showToast(err.message || '加载数字花园失败', 'err');
  }
}

export function initGarden() {
  if (initialized) return;
  initialized = true;

  $('#gardenIntelModeBtn')?.addEventListener('click', () => {
    const next = !intelMode && activeTag !== '情报';
    intelMode = next;
    if (next) {
      activeTag = '情报';
    } else {
      activeTag = '';
      minStars = '';
      intelCategory = '';
      intelRange = 'all';
    }
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenIntelStars')?.addEventListener('change', (e) => {
    minStars = e.target.value || '';
    intelMode = true;
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenIntelCategory')?.addEventListener('change', (e) => {
    intelCategory = e.target.value || '';
    intelMode = true;
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenIntelRange')?.addEventListener('change', (e) => {
    intelRange = e.target.value || 'all';
    intelMode = true;
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenIntelResetBtn')?.addEventListener('click', () => {
    minStars = '';
    intelCategory = '';
    intelRange = 'all';
    activeTag = intelMode ? '情报' : '';
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenTagCloud')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-garden-tag]');
    if (!btn) return;
    activeTag = btn.dataset.gardenTag || '';
    if (activeTag === '情报') intelMode = true;
    else if (!activeTag) intelMode = false;
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenStream')?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-intel-toggle]');
    if (toggleBtn) {
      const id = Number(toggleBtn.dataset.intelToggle);
      if (expandedIntelIds.has(id)) expandedIntelIds.delete(id);
      else expandedIntelIds.add(id);
      renderStream();
      return;
    }
    const tagBtn = e.target.closest('[data-garden-tag]');
    if (tagBtn) {
      activeTag = tagBtn.dataset.gardenTag || '';
      if (activeTag === '情报') intelMode = true;
      currentPage = 1;
      fetchGardenPage({ append: false });
      return;
    }
    const img = e.target.closest('.spark-attach-img');
    if (img?.src) {
      window.open(img.src, '_blank', 'noopener');
    }
  });

  $('#gardenLoadMoreBtn')?.addEventListener('click', () => {
    if (!hasMore) return;
    currentPage += 1;
    fetchGardenPage({ append: true });
  });
}

export async function loadGarden() {
  const hash = window.location.hash || '';
  if (hash.includes('intel')) {
    intelMode = true;
    if (!activeTag) activeTag = '情报';
  }
  currentPage = 1;
  await fetchGardenPage({ append: false });
}
