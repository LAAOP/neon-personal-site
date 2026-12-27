import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  readFileAsDataUrl,
  setNotice,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import { pauseParticlesForModal, resumeParticlesAfterModal } from './fx.js';
import { renderOssMarkdown } from './markdown.js';

const OSS_CATEGORIES = [
  'AI 工具',
  '开发效率',
  '自托管',
  '影音创作',
  '系统工具',
  '网络安全',
  '游戏与引擎',
  '其他精选',
];

const VALID_SORTS = new Set(['featured', 'stars', 'latest', 'popular', 'name']);
const OSS_PAGE_SIZE_KEY = 'neon_oss_page_size';
const VALID_OSS_PAGE_SIZES = [8, 12, 20];
const MAX_VISIBLE_OSS_CATS = 7;
const MAX_VISIBLE_OSS_TAGS = 10;

const state = {
  category: '',
  lang: '',
  tag: '',
  q: '',
  sort: 'featured',
  page: 1,
  pageSize: (() => {
    try {
      const saved = Number(localStorage.getItem(OSS_PAGE_SIZE_KEY));
      return VALID_OSS_PAGE_SIZES.includes(saved) ? saved : 8;
    } catch {
      return 8;
    }
  })(),
  total: 0,
  hasMore: false,
  loading: false,
  items: [],
  featuredTop: [],
  featuredIndex: 0,
  featuredPaused: false,
  previewSlug: '',
  showAllCats: false,
  showAllTags: false,
  facets: null,
  activeDetail: null,
  detailImages: [],
  detailImgIdx: 0,
  editingId: null,
  drawerCoverUrl: '',
  drawerGallery: [],
  drawerSlugTouched: false,
};

let initialized = false;
let getUserFn = () => null;
let searchDebounceTimer = null;
let detailModalParticlesPaused = false;
let openAdminMenuId = null;
let featuredTimer = null;

function formatStars(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function getLangTone(lang) {
  const l = String(lang || '').toLowerCase();
  if (['typescript', 'go', 'c', 'c++', 'docker', 'shell'].includes(l)) return 'primary';
  if (['python', 'javascript', 'html', 'zig'].includes(l)) return 'highlight';
  if (['rust', 'ruby', 'swift', 'java'].includes(l)) return 'danger';
  if (['vue', 'svelte', 'shell', 'bash', 'nix'].includes(l)) return 'success';
  if (['c#', 'kotlin', 'elixir', 'css', 'php'].includes(l)) return 'private';
  return 'accent';
}

function sanitizeSafeExternalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return '';
  }
  return '';
}

function sanitizeLocalImg(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\/(?:uploads|images|media\/works)\/[A-Za-z0-9._/%-]+$/.test(s) && !s.includes('..')) {
    return s;
  }
  return '';
}

function extractRepoShortPath(repoUrl, fallback = '') {
  if (fallback) return fallback;
  const s = String(repoUrl || '').trim();
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/?#]+)/i.exec(s);
  if (m) return m[1].replace(/\.git$/i, '');
  try {
    const u = new URL(s);
    return `${u.hostname}${u.pathname}`.replace(/\/$/, '').slice(0, 42);
  } catch {
    return 'open-source/repo';
  }
}

function slugifyName(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

function buildPageNumbers(page, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = [1];
  const left = Math.max(2, page - 1);
  const right = Math.min(totalPages - 1, page + 1);
  if (left > 2) pages.push('…');
  for (let i = left; i <= right; i++) pages.push(i);
  if (right < totalPages - 1) pages.push('…');
  pages.push(totalPages);
  return pages;
}

/* ==================== URL Hash 筛选状态同步 ==================== */
function readFiltersFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#oss?')) return false;
  const params = new URLSearchParams(h.slice('#oss?'.length));
  const cat = params.get('category') || '';
  state.category = OSS_CATEGORIES.includes(cat) ? cat : '';
  state.lang = String(params.get('lang') || '').trim();
  state.tag = String(params.get('tag') || '').trim();
  state.q = String(params.get('q') || '').trim();
  const s = params.get('sort') || 'featured';
  state.sort = VALID_SORTS.has(s) ? s : 'featured';
  const p = Number.parseInt(params.get('page') || '1', 10);
  state.page = Number.isInteger(p) && p >= 1 ? p : 1;
  return true;
}

function buildFilterHash() {
  const params = new URLSearchParams();
  if (state.category) params.set('category', state.category);
  if (state.lang) params.set('lang', state.lang);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  if (state.sort && state.sort !== 'featured') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  const qs = params.toString();
  return qs ? `#oss?${qs}` : '#oss';
}

function syncFilterHashToUrl() {
  if (state.activeDetail) return;
  const target = buildFilterHash();
  if (window.location.hash !== target) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

function renderSortTabs() {
  $$('#ossSortTabs [data-oss-sort]').forEach((btn) => {
    const isAct = btn.dataset.ossSort === state.sort;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

function renderActiveFiltersBar() {
  const bar = $('#ossActiveFiltersBar');
  if (!bar) return;

  const pills = [];
  if (state.category) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-oss-clear="category" aria-label="清除分类筛选">
        <span>分类: ${escapeHtml(state.category)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (state.tag) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-oss-clear="tag" aria-label="清除标签筛选">
        <span>#${escapeHtml(state.tag)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (state.lang) {
    pills.push(`
      <button class="arcade-active-pill is-creator" type="button" data-oss-clear="lang" aria-label="清除语言筛选">
        <span>语言: ${escapeHtml(state.lang)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }

  if (!pills.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  bar.style.display = 'flex';
  bar.innerHTML = `
    <span class="arcade-active-label">已选条件：</span>
    ${pills.join('')}
    <button class="arcade-clear-all-link" type="button" data-oss-clear="all">清除全部筛选</button>
  `;
}

function syncToolbarControls() {
  const searchInput = $('#ossSearchInput');
  if (searchInput && searchInput.value !== state.q) searchInput.value = state.q;
  const langSel = $('#ossLangSelect');
  if (langSel) langSel.value = state.lang;
  renderSortTabs();
  renderActiveFiltersBar();
}

/* ==================== Steam 风格：顶部开源精选大横幅舞台 ==================== */
function stopFeaturedAutoplay() {
  if (featuredTimer) {
    clearInterval(featuredTimer);
    featuredTimer = null;
  }
}

function startFeaturedAutoplay() {
  stopFeaturedAutoplay();
  if (state.featuredTop.length <= 1 || state.featuredPaused || prefersReducedMotionOrLowFx()) {
    return;
  }
  featuredTimer = setInterval(() => {
    const viewEl = $('#view-oss');
    if (state.featuredPaused || !viewEl?.classList.contains('active') || document.hidden) return;
    state.featuredIndex = (state.featuredIndex + 1) % state.featuredTop.length;
    renderFeaturedStage(false);
  }, 6000);
}

function buildOssVisualHtml(p, { size = 'row' } = {}) {
  const safeCover = sanitizeLocalImg(p.cover_url);
  if (safeCover) {
    const cls = size === 'hero' ? 'arcade-hero-img' : '';
    return `<img ${cls ? `class="${cls}" ` : ''}src="${escapeHtml(safeCover)}" alt="${escapeHtml(p.name)}" ${size === 'hero' ? '' : 'loading="lazy" '}decoding="async" />`;
  }
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  return `
    <div class="oss-cover-terminal oss-term-${size}" data-lang-tone="${escapeHtml(tone)}">
      <div class="oss-term-top">
        <span class="oss-term-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="oss-term-path">${escapeHtml(shortPath)}</span>
      </div>
      <div class="oss-term-center">
        <strong class="oss-term-name">${escapeHtml(p.name)}</strong>
        <div class="oss-term-meta">
          ${p.language ? `<span>${escapeHtml(p.language)}</span>` : '<span>OPEN SOURCE</span>'}
          <span>★ ${escapeHtml(formatStars(p.stars_count))}</span>
        </div>
      </div>
    </div>
  `;
}

function renderFeaturedStage(restartTimer = true) {
  const stage = $('#ossFeaturedStage');
  if (!stage) return;

  if (!state.featuredTop.length) {
    stage.style.display = 'none';
    stage.innerHTML = '';
    stopFeaturedAutoplay();
    return;
  }

  if (state.featuredIndex < 0 || state.featuredIndex >= state.featuredTop.length) {
    state.featuredIndex = 0;
  }

  const p = state.featuredTop[state.featuredIndex];
  const rankNo = state.featuredIndex + 1;
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tagsHtml = (p.tags || [])
    .slice(0, 5)
    .map(
      (t) =>
        `<button class="arcade-tag-chip" type="button" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    )
    .join('');

  const thumbsHtml = state.featuredTop
    .map((item, idx) => {
      const act = idx === state.featuredIndex ? 'active' : '';
      const thumbImg = sanitizeLocalImg(item.cover_url);
      return `
        <button class="arcade-hero-thumb ${act}" type="button" data-oss-hero-idx="${idx}" aria-label="切换到第 ${idx + 1} 个精选：${escapeHtml(item.name)}" aria-pressed="${idx === state.featuredIndex}">
          <div class="arcade-hero-thumb-media">
            ${
              thumbImg
                ? `<img src="${escapeHtml(thumbImg)}" alt="${escapeHtml(item.name)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">📦</span>`
            }
            <span class="arcade-hero-thumb-rank">#${idx + 1}</span>
          </div>
          <span class="arcade-hero-thumb-title">${escapeHtml(item.name)}</span>
        </button>
      `;
    })
    .join('');

  stage.style.display = 'block';
  stage.innerHTML = `
    <div class="arcade-featured-head">
      <div class="arcade-sub-kicker">FEATURED REPOS // 精选开源推荐</div>
      <div class="arcade-featured-meta-right">
        <span class="arcade-featured-hint">悬停大封面查看推荐简介</span>
        <span class="arcade-featured-counter">${String(rankNo).padStart(2, '0')} / ${String(state.featuredTop.length).padStart(2, '0')}</span>
      </div>
    </div>

    <div class="arcade-hero-viewport" tabindex="0" data-oss-open="${escapeHtml(p.slug)}">
      ${buildOssVisualHtml(p, { size: 'hero' })}
      <div class="arcade-hero-vignette" aria-hidden="true"></div>
      <span class="arcade-hud-corner tl" aria-hidden="true"></span>
      <span class="arcade-hud-corner tr" aria-hidden="true"></span>
      <span class="arcade-hud-corner bl" aria-hidden="true"></span>
      <span class="arcade-hud-corner br" aria-hidden="true"></span>

      ${
        state.featuredTop.length > 1
          ? `
            <button class="arcade-hero-nav prev" type="button" data-oss-hero-step="-1" aria-label="上一个精选项目">‹</button>
            <button class="arcade-hero-nav next" type="button" data-oss-hero-step="1" aria-label="下一个精选项目">›</button>
          `
          : ''
      }

      <div class="arcade-hero-minimal">
        <div class="arcade-hero-minimal-badges">
          <span class="arcade-rank-pill">★ 开源精选 #${rankNo}</span>
          <span class="arcade-hero-mp-pill">★ ${escapeHtml(formatStars(p.stars_count))}</span>
          ${p.language ? `<span class="arcade-hero-play-pill">${escapeHtml(p.language)}</span>` : ''}
        </div>
        <h3 class="arcade-hero-minimal-title">${escapeHtml(p.name)}</h3>
      </div>

      <div class="arcade-hero-hover-card">
        <div class="arcade-hero-hover-top">
          <span class="arcade-rank-pill">★ 开源精选 #${rankNo}</span>
          <span class="arcade-hero-genre-tag">${escapeHtml(p.category)}</span>
          ${p.language ? `<button class="arcade-creator-chip" type="button" data-oss-lang-pick="${escapeHtml(p.language)}">✦ ${escapeHtml(p.language)}</button>` : ''}
        </div>
        <div class="arcade-hero-hover-title-block">
          <h3 class="arcade-hero-hover-title">${escapeHtml(p.name)}</h3>
          <span class="arcade-hero-subtitle-en">${escapeHtml(shortPath)}</span>
        </div>
        <p class="arcade-hero-hover-summary">${escapeHtml(p.tagline || '点击查看详细介绍、截图画廊与部署指南。')}</p>
        ${tagsHtml ? `<div class="arcade-hero-hover-tags">${tagsHtml}</div>` : ''}
        <div class="arcade-hero-hover-stats">
          <span>★ ${escapeHtml(formatStars(p.stars_count))} Stars</span>
          ${p.license ? `<span>⚖ ${escapeHtml(p.license)}</span>` : ''}
          <span>♥ ${Number(p.likes || 0)} 推荐</span>
        </div>
        <div class="arcade-hero-hover-actions">
          <button class="btn btn-primary btn-sm" type="button" data-oss-open="${escapeHtml(p.slug)}">📖 查看详情</button>
          ${
            safeRepo
              ? `<a class="btn btn-ghost-accent btn-sm" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer" data-stop-open="1">🐙 GitHub ↗</a>`
              : ''
          }
        </div>
      </div>
    </div>

    <div class="arcade-hero-touch-bar">
      <div class="arcade-hero-touch-info">
        <div class="arcade-hero-touch-head">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="badge">★ ${escapeHtml(formatStars(p.stars_count))}</span>
        </div>
        <p>${escapeHtml(p.tagline || shortPath)}</p>
      </div>
      <div class="arcade-hero-touch-actions">
        <button class="btn btn-ghost-accent btn-sm" type="button" data-oss-open="${escapeHtml(p.slug)}">详情</button>
        ${
          safeRepo
            ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
            : ''
        }
      </div>
    </div>

    ${state.featuredTop.length > 1 ? `<div class="arcade-hero-thumbs">${thumbsHtml}</div>` : ''}
  `;

  if (restartTimer) startFeaturedAutoplay();
}

/* ==================== 渲染统计、动态分类芯片、热门标签与语言下拉 ==================== */
function renderHeaderAndFacets() {
  const isAdmin = getUserFn()?.role === 'admin';
  const addBtn = $('#ossAddProjectBtn');
  if (addBtn) addBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const facets = state.facets;
  const statsEl = $('#ossHeaderStats');
  if (statsEl && facets) {
    statsEl.textContent = `${facets.totalAll || 0} 个精选项目 · 累计 ★ ${formatStars(facets.totalStars || 0)}`;
  }

  const catBar = $('#ossCategoryChips');
  if (catBar && facets) {
    const rawCats = facets.categories || [];
    const activeCats = rawCats.filter((c) => Number(c.count || 0) > 0 || c.name === state.category);
    const listCats = activeCats.length ? activeCats : rawCats;
    const hasOverflow = listCats.length > MAX_VISIBLE_OSS_CATS;
    const visible = state.showAllCats ? listCats : listCats.slice(0, MAX_VISIBLE_OSS_CATS);
    if (!state.showAllCats && state.category && !visible.some((c) => c.name === state.category)) {
      const chosen = listCats.find((c) => c.name === state.category);
      if (chosen) visible.push(chosen);
    }

    const chips = [
      `<button type="button" class="chip-btn oss-cat-chip ${state.category === '' ? 'active' : ''}" data-oss-cat=""><span>全部</span> <span class="arcade-chip-cnt">${facets.totalAll || 0}</span></button>`,
    ];
    for (const c of visible) {
      chips.push(
        `<button type="button" class="chip-btn oss-cat-chip ${state.category === c.name ? 'active' : ''}" data-oss-cat="${escapeHtml(c.name)}"><span>${escapeHtml(c.name)}</span> <span class="arcade-chip-cnt">${c.count || 0}</span></button>`
      );
    }
    if (hasOverflow) {
      const rest = listCats.length - MAX_VISIBLE_OSS_CATS;
      chips.push(
        `<button type="button" class="chip-btn arcade-more-toggle-chip" data-oss-toggle-cats="1">${state.showAllCats ? '收起分类 ▲' : `更多分类 +${rest} ▾`}</button>`
      );
    }
    catBar.innerHTML = chips.join('');
  }

  const hotTagsRow = $('#ossHotTagsRow');
  const hotTagsBar = $('#ossHotTagsBar');
  if (hotTagsRow && hotTagsBar && facets) {
    const allTags = facets.tags || [];
    if (!allTags.length) {
      hotTagsRow.style.display = 'none';
      hotTagsBar.innerHTML = '';
    } else {
      hotTagsRow.style.display = 'flex';
      const hasOverflow = allTags.length > MAX_VISIBLE_OSS_TAGS;
      const visibleTags = state.showAllTags ? allTags : allTags.slice(0, MAX_VISIBLE_OSS_TAGS);
      const html = visibleTags.map((t) => {
        const isAct = state.tag && state.tag.toLowerCase() === String(t.name).toLowerCase();
        return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-oss-tag="${escapeHtml(t.name)}">#${escapeHtml(t.name)} <span class="arcade-chip-cnt">${t.count}</span></button>`;
      });
      if (hasOverflow) {
        const rest = allTags.length - MAX_VISIBLE_OSS_TAGS;
        html.push(
          `<button type="button" class="arcade-tag-chip arcade-more-toggle-chip" data-oss-toggle-tags="1">${state.showAllTags ? '收起 ▲' : `更多标签 +${rest} ▾`}</button>`
        );
      }
      hotTagsBar.innerHTML = html.join('');
    }
  }

  const langSel = $('#ossLangSelect');
  if (langSel && facets) {
    const prev = state.lang;
    const opts = ['<option value="">全部语言</option>'];
    for (const l of facets.languages || []) {
      opts.push(
        `<option value="${escapeHtml(l.name)}"${l.name === prev ? ' selected' : ''}>${escapeHtml(l.name)} (${l.count})</option>`
      );
    }
    if (prev && !(facets.languages || []).some((l) => l.name === prev)) {
      opts.push(`<option value="${escapeHtml(prev)}" selected>${escapeHtml(prev)}</option>`);
    }
    langSel.innerHTML = opts.join('');
  }
}

/* ==================== Steam 风格：横向条目 + 右侧实时悬停预览 + 分页 ==================== */
function buildProjectRowHtml(p, isAdmin) {
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  const isPreviewing = p.slug === state.previewSlug;

  const tagsHtml = (p.tags || [])
    .slice(0, 5)
    .map((t) => {
      const isAct = state.tag && state.tag.toLowerCase() === String(t).toLowerCase();
      return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-stop-open="1" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  const adminMenuHtml = isAdmin
    ? `
      <div class="oss-admin-menu-wrap dropdown-wrap" data-stop-open="1">
        <button type="button" class="icon-act-btn oss-admin-menu-btn" data-oss-admin-trigger="${p.id}" aria-label="站长管理菜单" title="编辑或删除">⋯</button>
        <div class="cyber-dropdown oss-admin-dropdown ${openAdminMenuId === p.id ? 'open' : ''}" data-oss-admin-menu="${p.id}">
          <button type="button" class="dropdown-item" data-oss-edit="${p.id}">✎ 编辑项目</button>
          <button type="button" class="dropdown-item danger" data-oss-delete="${p.id}">🗑 软删除</button>
        </div>
      </div>
    `
    : '';

  return `
    <article class="arcade-row oss-row ${isPreviewing ? 'is-previewing' : ''}" tabindex="0" data-oss-row-slug="${escapeHtml(p.slug)}" data-oss-open="${escapeHtml(p.slug)}" aria-label="${escapeHtml(p.name)}">
      <div class="arcade-row-thumb oss-row-thumb">
        ${buildOssVisualHtml(p, { size: 'row' })}
        <span class="oss-row-star-badge" title="GitHub Stars">★ ${escapeHtml(formatStars(p.stars_count))}</span>
      </div>

      <div class="arcade-row-main">
        <div class="arcade-row-title-line">
          <h3 class="arcade-row-title">${escapeHtml(p.name)}</h3>
          ${p.featured ? '<span class="arcade-featured-star">⭐ 精选</span>' : ''}
          ${
            p.language
              ? `<span class="oss-lang-pill"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}" aria-hidden="true"></i>${escapeHtml(p.language)}</span>`
              : ''
          }
          ${p.license ? `<span class="oss-license-pill">${escapeHtml(p.license)}</span>` : ''}
        </div>

        <div class="arcade-row-tags-line" data-stop-open="1">
          <span class="oss-row-cat-pill">${escapeHtml(p.category)}</span>
          ${tagsHtml}
        </div>

        <div class="arcade-row-meta-line">
          <span class="oss-row-repo-mono">${escapeHtml(shortPath)}</span>
          <span class="arcade-meta-dot" aria-hidden="true">·</span>
          <span>👁 ${Number(p.views || 0)} 浏览</span>
          <span class="arcade-meta-dot" aria-hidden="true">·</span>
          <span>♥ ${Number(p.likes || 0)} 推荐</span>
        </div>

        <p class="arcade-row-compact-summary">${escapeHtml(p.tagline || '点击查看详细介绍与部署指南。')}</p>
      </div>

      <div class="arcade-row-actions oss-row-actions" data-stop-open="1">
        <div class="arcade-row-btn-stack">
          <button type="button" class="btn btn-sm btn-ghost-accent arcade-row-act-btn" data-oss-open="${escapeHtml(p.slug)}">📖 详情</button>
          ${
            safeRepo
              ? `<a class="btn btn-sm btn-ghost arcade-row-act-btn" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
              : ''
          }
        </div>
        <div class="oss-row-side-tools">
          <button type="button" class="like-btn oss-like-btn ${p.liked_by_me ? 'liked' : ''}" data-oss-like="${p.id}" title="点赞推荐">♥ <span>${Number(p.likes || 0)}</span></button>
          ${adminMenuHtml}
        </div>
      </div>
    </article>
  `;
}

function renderHoverPreview(slug) {
  const panel = $('#ossHoverPreview');
  if (!panel) return;

  const p = state.items.find((it) => it.slug === slug) || state.items[0] || null;
  if (!p) {
    panel.innerHTML = `
      <div class="arcade-preview-empty">
        <div class="arcade-preview-empty-ico">📦</div>
        <strong>暂无可预览项目</strong>
        <p class="gb-time">调整上方分类、语言或搜索条件以浏览开源项目。</p>
      </div>
    `;
    return;
  }

  state.previewSlug = p.slug;
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const safeHome = sanitizeSafeExternalUrl(p.homepage_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  const tagsHtml = (p.tags || [])
    .map((t) => {
      const isAct = state.tag && state.tag.toLowerCase() === String(t).toLowerCase();
      return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  panel.innerHTML = `
    <div class="arcade-preview-head">
      <div class="arcade-preview-title-wrap">
        <h3 class="arcade-preview-title">${escapeHtml(p.name)}</h3>
        <div class="arcade-preview-subtitle">${escapeHtml(shortPath)}</div>
      </div>
      <div class="arcade-preview-badges">
        <span class="arcade-preview-mp-pill">★ ${escapeHtml(formatStars(p.stars_count))}</span>
        <span class="arcade-preview-stat-pill">${escapeHtml(p.category)}</span>
      </div>
    </div>

    <div class="arcade-preview-cover oss-preview-cover" data-oss-open="${escapeHtml(p.slug)}" role="button" tabindex="0" title="点击打开完整详情与评测笔记">
      ${buildOssVisualHtml(p, { size: 'preview' })}
    </div>

    <p class="arcade-preview-summary">${escapeHtml(p.tagline || '点击下方按钮查看完整推荐理由、截图画廊与部署指南。')}</p>

    <div class="arcade-preview-taxo">
      ${tagsHtml ? `<div class="arcade-preview-tags">${tagsHtml}</div>` : ''}
      <div class="arcade-preview-creator-row">
        ${
          p.language
            ? `<button class="arcade-creator-chip ${state.lang && state.lang.toLowerCase() === p.language.toLowerCase() ? 'active' : ''}" type="button" data-oss-lang-pick="${escapeHtml(p.language)}"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}" aria-hidden="true"></i> ${escapeHtml(p.language)}</button>`
            : ''
        }
        ${p.license ? `<span class="arcade-preview-genre-meta">协议：${escapeHtml(p.license)}</span>` : ''}
      </div>
    </div>

    <div class="arcade-preview-scores">
      <div class="arcade-preview-score-box">
        <span>👁 累计浏览</span>
        <strong>${Number(p.views || 0)}</strong>
      </div>
      <div class="arcade-preview-score-box">
        <span>♥ 站友推荐</span>
        <strong>${Number(p.likes || 0)}</strong>
      </div>
    </div>

    <div class="arcade-preview-actions">
      <button type="button" class="btn btn-ghost-accent arcade-preview-cta" data-oss-open="${escapeHtml(p.slug)}">📖 查看完整详情</button>
      ${
        safeRepo
          ? `<a class="btn btn-ghost arcade-preview-cta" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">🐙 GitHub ↗</a>`
          : ''
      }
      ${
        safeHome
          ? `<a class="btn btn-ghost arcade-preview-cta" href="${escapeHtml(safeHome)}" target="_blank" rel="noopener noreferrer">🌐 官网 ↗</a>`
          : ''
      }
    </div>
  `;
}

function updatePreviewSelection(slug) {
  if (!slug || slug === state.previewSlug) return;
  state.previewSlug = slug;
  $$('#ossProjectsGrid .oss-row').forEach((row) => {
    row.classList.toggle('is-previewing', row.dataset.ossRowSlug === slug);
  });
  renderHoverPreview(slug);
}

function renderPaginationBar() {
  const bar = $('#ossPaginationBar');
  if (!bar) return;

  const total = state.total;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  if (total === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  const startIdx = (state.page - 1) * state.pageSize + 1;
  const endIdx = Math.min(total, state.page * state.pageSize);
  const nums = buildPageNumbers(state.page, totalPages);

  const pagesHtml =
    totalPages > 1
      ? `
        <div class="steam-page-btns" role="navigation" aria-label="开源项目分页">
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-oss-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''} aria-label="上一页">‹ 上一页</button>
          ${nums
            .map((n) =>
              n === '…'
                ? '<span class="steam-page-ellipsis" aria-hidden="true">…</span>'
                : `<button class="btn btn-sm ${n === state.page ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-oss-page="${n}" ${n === state.page ? 'aria-current="page"' : ''}>${n}</button>`
            )
            .join('')}
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-oss-page="${state.page + 1}" ${state.page >= totalPages ? 'disabled' : ''} aria-label="下一页">下一页 ›</button>
        </div>
      `
      : '';

  const sizeOpts = VALID_OSS_PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${sz === state.pageSize ? ' selected' : ''}>每页 ${sz} 项</option>`
  ).join('');

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 项 · 共 <strong>${total}</strong> 项</span>
      <select class="steam-page-size-sel" id="ossPageSizeSelect" aria-label="每页显示数量">${sizeOpts}</select>
    </div>
    ${pagesHtml}
  `;
}

function renderGrid() {
  const grid = $('#ossProjectsGrid');
  if (!grid) return;

  const isAdmin = getUserFn()?.role === 'admin';
  if (!state.items.length) {
    state.previewSlug = '';
    const hasFilter = Boolean(state.category || state.lang || state.tag || state.q);
    grid.innerHTML = `
      <div class="cyber-card oss-empty-state">
        <div class="section-kicker">RADAR_EMPTY // 暂无匹配项</div>
        <p>${hasFilter ? '当前筛选条件下未找到开源项目，可以清空筛选后再试。' : '开源兵器库尚未收录项目，站长可点击右上角「+ 推荐项目」一键抓取 GitHub 仓库入库。'}</p>
        ${hasFilter ? '<button type="button" class="btn btn-sm btn-ghost" id="ossResetFiltersBtn">重置全部筛选</button>' : ''}
      </div>
    `;
    renderPaginationBar();
    renderHoverPreview('');
    return;
  }

  if (!state.items.some((p) => p.slug === state.previewSlug)) {
    state.previewSlug = state.items[0].slug;
  }

  grid.innerHTML = state.items.map((p) => buildProjectRowHtml(p, isAdmin)).join('');
  renderPaginationBar();
  renderHoverPreview(state.previewSlug);
}

async function fetchProjects({ resetPage = false } = {}) {
  if (state.loading) return;
  if (resetPage) state.page = 1;
  state.loading = true;

  try {
    const offset = Math.max(0, (state.page - 1) * state.pageSize);
    const params = new URLSearchParams();
    if (state.category) params.set('category', state.category);
    if (state.lang) params.set('lang', state.lang);
    if (state.tag) params.set('tag', state.tag);
    if (state.q) params.set('q', state.q);
    params.set('sort', state.sort);
    params.set('limit', String(state.pageSize));
    params.set('offset', String(offset));

    const res = await api(`/api/oss?${params.toString()}`);
    const total = Number(res.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    if (state.page > totalPages && total > 0) {
      state.page = totalPages;
      state.loading = false;
      syncFilterHashToUrl();
      return fetchProjects({ resetPage: false });
    }

    state.items = res.projects || [];
    state.featuredTop = res.featuredTop || state.featuredTop;
    state.total = total;
    state.hasMore = Boolean(res.hasMore);
    state.facets = res.facets || state.facets;

    renderFeaturedStage(true);
    renderHeaderAndFacets();
    syncToolbarControls();
    renderGrid();
  } catch (err) {
    showToast(err.message || '加载开源项目失败', 'err');
  } finally {
    state.loading = false;
  }
}

/* ==================== 项目详情检视弹窗（支持 #oss/<slug> 深链） ==================== */
function renderDetailGallery() {
  const wrap = $('#ossDetailGallery');
  if (!wrap) return;
  const imgs = state.detailImages;
  if (!imgs.length) {
    wrap.style.display = 'none';
    wrap.innerHTML = '';
    return;
  }
  state.detailImgIdx = Math.max(0, Math.min(state.detailImgIdx, imgs.length - 1));
  const mainUrl = imgs[state.detailImgIdx];
  wrap.style.display = 'block';
  wrap.innerHTML = `
    <div class="oss-detail-stage" id="ossDetailMainImgBtn" role="button" tabindex="0" title="点击全屏放大查看">
      <img src="${escapeHtml(mainUrl)}" alt="项目截图预览" />
      <span class="oss-detail-zoom-hint">⛶ 点击放大 (${state.detailImgIdx + 1}/${imgs.length})</span>
    </div>
    ${
      imgs.length > 1
        ? `<div class="oss-detail-thumbs">${imgs
            .map(
              (u, i) => `
                <button type="button" class="oss-detail-thumb ${i === state.detailImgIdx ? 'active' : ''}" data-oss-thumb-idx="${i}">
                  <img src="${escapeHtml(u)}" alt="截图 ${i + 1}" loading="lazy" />
                </button>
              `
            )
            .join('')}</div>`
        : ''
    }
  `;
}

function openOssLightbox(idx) {
  if (!state.detailImages.length) return;
  state.detailImgIdx = (idx + state.detailImages.length) % state.detailImages.length;
  const img = $('#ossLightboxImg');
  const counter = $('#ossLightboxCounter');
  if (img) img.src = state.detailImages[state.detailImgIdx];
  if (counter) counter.textContent = `${state.detailImgIdx + 1} / ${state.detailImages.length}`;
  openModal('ossLightboxModal');
}

function renderDetailModal(project) {
  state.activeDetail = project;
  const isAdmin = getUserFn()?.role === 'admin';
  const safeRepo = sanitizeSafeExternalUrl(project.repo_url);
  const safeHome = sanitizeSafeExternalUrl(project.homepage_url);
  const imgs = [];
  const c = sanitizeLocalImg(project.cover_url);
  if (c) imgs.push(c);
  for (const g of project.gallery || []) {
    const s = sanitizeLocalImg(g);
    if (s && !imgs.includes(s)) imgs.push(s);
  }
  state.detailImages = imgs;
  state.detailImgIdx = 0;

  $('#ossDetailTitle').textContent = project.name;
  const featBadge = $('#ossDetailFeaturedBadge');
  if (featBadge) featBadge.style.display = project.featured ? 'inline-flex' : 'none';
  $('#ossDetailTagline').textContent = project.tagline || '';

  const tone = getLangTone(project.language);
  const metaEl = $('#ossDetailMeta');
  if (metaEl) {
    metaEl.innerHTML = [
      `<span class="badge">${escapeHtml(project.category)}</span>`,
      project.language
        ? `<span class="oss-lang-pill"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}"></i>${escapeHtml(project.language)}</span>`
        : '',
      project.license ? `<span class="oss-license-pill">${escapeHtml(project.license)}</span>` : '',
      `<span class="badge badge-primary">★ ${escapeHtml(formatStars(project.stars_count))}</span>`,
      `<span class="oss-views-pill">👁 ${Number(project.views || 0)} 浏览</span>`,
      project.updated_at ? timeTagHtml(project.updated_at) : '',
    ]
      .filter(Boolean)
      .join('');
  }

  const actionsEl = $('#ossDetailActions');
  if (actionsEl) {
    actionsEl.innerHTML = `
      ${
        safeRepo
          ? `<a class="btn btn-sm btn-primary" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">🐙 打开 GitHub 仓库 ↗</a>`
          : ''
      }
      ${
        safeHome
          ? `<a class="btn btn-sm btn-ghost-accent" href="${escapeHtml(safeHome)}" target="_blank" rel="noopener noreferrer">🌐 官网 / 文档 ↗</a>`
          : ''
      }
      <button type="button" class="btn btn-sm btn-ghost" id="ossDetailCopyShareBtn">🔗 复制分享链接</button>
      <button type="button" class="like-btn oss-like-btn ${project.liked_by_me ? 'liked' : ''}" id="ossDetailLikeBtn" data-oss-like="${project.id}">♥ <span>${Number(project.likes || 0)}</span> 推荐点赞</button>
      ${isAdmin ? `<button type="button" class="btn btn-sm btn-ghost" id="ossDetailAdminEditBtn" data-oss-edit="${project.id}">✎ 编辑</button>` : ''}
    `;
  }

  const tagsEl = $('#ossDetailTags');
  if (tagsEl) {
    tagsEl.innerHTML = (project.tags || [])
      .map((t) => `<span class="oss-tag-pill">#${escapeHtml(t)}</span>`)
      .join('');
  }

  renderDetailGallery();

  const mdEl = $('#ossDetailMarkdown');
  if (mdEl) {
    mdEl.innerHTML = renderOssMarkdown(project.description_md);
  }
}

export async function openOssDetail(idOrSlug, { updateHash = true } = {}) {
  try {
    const { project } = await api(`/api/oss/${encodeURIComponent(idOrSlug)}`);
    if (!project) return;
    renderDetailModal(project);

    // 同步列表中的浏览量
    const idx = state.items.findIndex((it) => it.id === project.id);
    if (idx >= 0) {
      state.items[idx] = { ...state.items[idx], views: project.views, likes: project.likes, liked_by_me: project.liked_by_me };
      renderGrid();
    }

    if (!detailModalParticlesPaused) {
      pauseParticlesForModal();
      detailModalParticlesPaused = true;
    }
    openModal('ossDetailModal');

    if (updateHash && project.slug) {
      const targetHash = `#oss/${project.slug}`;
      if (window.location.hash !== targetHash) {
        history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
      }
    }
  } catch (err) {
    showToast(err.message || '项目不存在或加载失败', 'err');
  }
}

function closeOssDetail() {
  state.activeDetail = null;
  closeModal('ossLightboxModal');
  closeModal('ossDetailModal');
  if (detailModalParticlesPaused) {
    resumeParticlesAfterModal();
    detailModalParticlesPaused = false;
  }
  if (window.location.hash.startsWith('#oss/')) {
    const target = buildFilterHash();
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

/* ==================== 站长 560px 管理抽屉 ==================== */
function renderDrawerImages() {
  const coverBox = $('#ossDrawerCoverPreview');
  if (coverBox) {
    if (state.drawerCoverUrl) {
      coverBox.innerHTML = `
        <div class="oss-upload-thumb is-cover">
          <img src="${escapeHtml(state.drawerCoverUrl)}" alt="封面预览" />
          <span class="oss-upload-badge">主封面</span>
          <button type="button" class="oss-upload-del" id="ossClearCoverBtn" title="移除封面">×</button>
        </div>
      `;
    } else {
      coverBox.innerHTML = '<div class="oss-upload-empty">未上传封面（将展示赛博终端卡片样式）</div>';
    }
  }

  const galBox = $('#ossDrawerGalleryPreview');
  if (galBox) {
    if (!state.drawerGallery.length) {
      galBox.innerHTML = '<div class="oss-upload-empty">可上传最多 6 张项目截图（支持点击、拖放或 Ctrl+V 粘贴）</div>';
    } else {
      galBox.innerHTML = state.drawerGallery
        .map(
          (url, i) => `
          <div class="oss-upload-thumb">
            <img src="${escapeHtml(url)}" alt="截图 ${i + 1}" />
            <button type="button" class="oss-upload-set-cover" data-oss-set-cover="${i}" title="设为主封面">设封面</button>
            <button type="button" class="oss-upload-del" data-oss-del-gal="${i}" title="移除">×</button>
          </div>
        `
        )
        .join('');
    }
  }
}

function switchDrawerMdTab(mode) {
  const isPreview = mode === 'preview';
  $$('[data-oss-md-tab]').forEach((b) => b.classList.toggle('active', b.dataset.ossMdTab === mode));
  const ta = $('#ossFormDescMd');
  const prev = $('#ossFormDescPreview');
  if (ta) ta.style.display = isPreview ? 'none' : 'block';
  if (prev) {
    prev.style.display = isPreview ? 'block' : 'none';
    if (isPreview) prev.innerHTML = renderOssMarkdown(ta?.value || '');
  }
}

function resetDrawerForm() {
  state.editingId = null;
  state.drawerCoverUrl = '';
  state.drawerGallery = [];
  state.drawerSlugTouched = false;

  $('#ossDrawerHeading').textContent = '推荐开源项目';
  $('#ossDrawerSubmitBtn').textContent = '发布推荐项目';
  $('#ossFetchUrlInput').value = '';
  setNotice('#ossFetchNotice', '');
  setNotice('#ossDrawerNotice', '');

  $('#ossFormName').value = '';
  $('#ossFormSlug').value = '';
  $('#ossFormCategory').value = '开发效率';
  $('#ossFormRepoUrl').value = '';
  $('#ossFormHomepageUrl').value = '';
  $('#ossFormLanguage').value = '';
  $('#ossFormLicense').value = '';
  $('#ossFormStars').value = '0';
  $('#ossFormSortOrder').value = '100';
  $('#ossFormTags').value = '';
  $('#ossFormTagline').value = '';
  $('#ossFormDescMd').value = '';
  $('#ossFormFeatured').checked = false;

  switchDrawerMdTab('edit');
  renderDrawerImages();
}

export async function openOssPublishDrawer(editId = null) {
  if (getUserFn()?.role !== 'admin') return;
  resetDrawerForm();

  if (editId) {
    try {
      const { project } = await api(`/api/oss/${encodeURIComponent(editId)}`);
      state.editingId = project.id;
      state.drawerSlugTouched = true;
      state.drawerCoverUrl = sanitizeLocalImg(project.cover_url);
      state.drawerGallery = (project.gallery || []).map(sanitizeLocalImg).filter(Boolean).slice(0, 6);

      $('#ossDrawerHeading').textContent = `编辑开源项目 #${project.id}`;
      $('#ossDrawerSubmitBtn').textContent = '保存修改';
      $('#ossFetchUrlInput').value = project.repo_url || '';
      $('#ossFormName').value = project.name || '';
      $('#ossFormSlug').value = project.slug || '';
      $('#ossFormCategory').value = OSS_CATEGORIES.includes(project.category) ? project.category : '开发效率';
      $('#ossFormRepoUrl').value = project.repo_url || '';
      $('#ossFormHomepageUrl').value = project.homepage_url || '';
      $('#ossFormLanguage').value = project.language || '';
      $('#ossFormLicense').value = project.license || '';
      $('#ossFormStars').value = String(project.stars_count || 0);
      $('#ossFormSortOrder').value = String(project.sort_order ?? 100);
      $('#ossFormTags').value = (project.tags || []).join(', ');
      $('#ossFormTagline').value = project.tagline || '';
      $('#ossFormDescMd').value = project.description_md || '';
      $('#ossFormFeatured').checked = Boolean(project.featured);
      renderDrawerImages();
    } catch (err) {
      showToast(err.message || '加载项目编辑数据失败', 'err');
      return;
    }
  }

  openModal('ossPublishDrawer');
}

function closeOssPublishDrawer() {
  closeModal('ossPublishDrawer');
}

async function uploadImageFile(file, targetRole = 'auto') {
  if (!file || !file.type?.startsWith('image/')) {
    throw new Error('请选择有效的图片文件（PNG / JPG / WebP / GIF）');
  }
  const dataUrl = await readFileAsDataUrl(file, 1920);
  const res = await api('/api/oss/upload-image', {
    method: 'POST',
    body: JSON.stringify({ imageData: dataUrl }),
  });
  const url = sanitizeLocalImg(res.url);
  if (!url) throw new Error('上传返回地址异常');

  if (targetRole === 'cover' || (targetRole === 'auto' && !state.drawerCoverUrl)) {
    state.drawerCoverUrl = url;
  } else {
    if (state.drawerGallery.length >= 6) {
      throw new Error('最多只能上传 6 张项目截图');
    }
    state.drawerGallery.push(url);
  }
  renderDrawerImages();
}

async function handleImageFiles(files, targetRole = 'auto') {
  const arr = Array.from(files || []).filter((f) => f && f.type?.startsWith('image/'));
  if (!arr.length) return;
  setNotice('#ossDrawerNotice', `正在安全处理并上传 ${arr.length} 张图片（剥离 EXIF）…`);
  try {
    for (const f of arr) {
      await uploadImageFile(f, targetRole);
    }
    setNotice('#ossDrawerNotice', '✅ 图片上传并校验完成', 'ok');
  } catch (err) {
    setNotice('#ossDrawerNotice', err.message, 'err');
  }
}

/* ==================== 点赞与软删除 ==================== */
async function handleLike(id) {
  try {
    const res = await api(`/api/oss/${id}/like`, { method: 'POST' });
    const item = state.items.find((p) => p.id === id);
    if (item) {
      item.likes = res.likes;
      item.liked_by_me = true;
    }
    const feat = state.featuredTop.find((p) => p.id === id);
    if (feat) {
      feat.likes = res.likes;
      feat.liked_by_me = true;
    }
    if (state.activeDetail?.id === id) {
      state.activeDetail.likes = res.likes;
      state.activeDetail.liked_by_me = true;
    }
    $$(`[data-oss-like="${id}"]`).forEach((btn) => {
      btn.classList.add('liked');
      const span = btn.querySelector('span');
      if (span) span.textContent = String(res.likes);
    });
    if (item && state.previewSlug === item.slug) {
      renderHoverPreview(state.previewSlug);
    }
    if (res.alreadyLiked) {
      showToast('你已经推荐点亮过这个项目啦', 'ok');
    } else {
      showToast('♥ 感谢推荐！', 'ok');
    }
  } catch (err) {
    showToast(err.message || '点赞失败', 'err');
  }
}

async function handleSoftDelete(id) {
  try {
    const res = await api(`/api/oss/${id}`, { method: 'DELETE' });
    openAdminMenuId = null;
    if (state.activeDetail?.id === id) closeOssDetail();
    await fetchProjects({ resetPage: false });
    showUndoToast('开源项目', res.undoKind || 'oss', res.undoId || id, () => fetchProjects({ resetPage: false }));
  } catch (err) {
    showToast(err.message || '删除失败', 'err');
  }
}

/* ==================== 初始化事件绑定 ==================== */
export function initOss(getUser) {
  getUserFn = getUser;
  if (initialized) return;
  initialized = true;

  // 顶部精选大横幅交互（悬停暂停、左右切换、缩略图、筛选、打开详情）
  const featStage = $('#ossFeaturedStage');
  if (featStage) {
    featStage.addEventListener('pointerenter', () => {
      state.featuredPaused = true;
    });
    featStage.addEventListener('pointerleave', () => {
      state.featuredPaused = false;
    });
    featStage.addEventListener('click', (e) => {
      const stepBtn = e.target.closest('[data-oss-hero-step]');
      if (stepBtn && state.featuredTop.length > 1) {
        e.stopPropagation();
        const delta = Number(stepBtn.dataset.ossHeroStep) || 1;
        state.featuredIndex = (state.featuredIndex + delta + state.featuredTop.length) % state.featuredTop.length;
        renderFeaturedStage(true);
        return;
      }
      const thumb = e.target.closest('[data-oss-hero-idx]');
      if (thumb) {
        e.stopPropagation();
        const idx = Number(thumb.dataset.ossHeroIdx);
        if (idx >= 0 && idx < state.featuredTop.length) {
          state.featuredIndex = idx;
          renderFeaturedStage(true);
        }
        return;
      }
      const tagBtn = e.target.closest('[data-oss-tag]');
      if (tagBtn) {
        e.stopPropagation();
        const nextTag = tagBtn.dataset.ossTag || '';
        state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
        state.page = 1;
        syncFilterHashToUrl();
        fetchProjects({ resetPage: true });
        return;
      }
      const langBtn = e.target.closest('[data-oss-lang-pick]');
      if (langBtn) {
        e.stopPropagation();
        const nextLang = langBtn.dataset.ossLangPick || '';
        state.lang = state.lang.toLowerCase() === nextLang.toLowerCase() ? '' : nextLang;
        state.page = 1;
        syncFilterHashToUrl();
        fetchProjects({ resetPage: true });
        return;
      }
      if (e.target.closest('[data-stop-open]')) return;
      const openEl = e.target.closest('[data-oss-open]');
      if (openEl) {
        openOssDetail(openEl.dataset.ossOpen);
      }
    });
  }

  // Steam 排序分栏 Tab
  $('#ossSortTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-sort]');
    if (!btn) return;
    const v = btn.dataset.ossSort || 'featured';
    state.sort = VALID_SORTS.has(v) ? v : 'featured';
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 分类芯片筛选 & 更多分类展开
  $('#ossCategoryChips')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-oss-toggle-cats]')) {
      state.showAllCats = !state.showAllCats;
      renderHeaderAndFacets();
      return;
    }
    const btn = e.target.closest('[data-oss-cat]');
    if (!btn) return;
    state.category = btn.dataset.ossCat || '';
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 热门标签筛选 & 展开
  $('#ossHotTagsBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-oss-toggle-tags]')) {
      state.showAllTags = !state.showAllTags;
      renderHeaderAndFacets();
      return;
    }
    const btn = e.target.closest('[data-oss-tag]');
    if (!btn) return;
    const nextTag = btn.dataset.ossTag || '';
    state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 搜索（300ms 防抖）
  $('#ossSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      state.q = String(e.target.value || '').trim();
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
    }, 300);
  });

  // 语言筛选
  $('#ossLangSelect')?.addEventListener('change', (e) => {
    state.lang = String(e.target.value || '').trim();
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 已选筛选条件胶囊一键移除
  $('#ossActiveFiltersBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-clear]');
    if (!btn) return;
    const kind = btn.dataset.ossClear;
    if (kind === 'category') state.category = '';
    else if (kind === 'tag') state.tag = '';
    else if (kind === 'lang') state.lang = '';
    else {
      state.category = '';
      state.tag = '';
      state.lang = '';
      state.q = '';
    }
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 分页条（页码切换 + 每页数量切换）
  $('#ossPaginationBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.ossPage);
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (!Number.isInteger(next) || next < 1 || next > totalPages || next === state.page) return;
    state.page = next;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: false }).then(() => {
      $('#ossSortTabs')?.scrollIntoView({ behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth', block: 'start' });
    });
  });

  $('#ossPaginationBar')?.addEventListener('change', (e) => {
    if (e.target.id !== 'ossPageSizeSelect') return;
    const nextSize = Number(e.target.value);
    if (!VALID_OSS_PAGE_SIZES.includes(nextSize)) return;
    state.pageSize = nextSize;
    state.page = 1;
    try {
      localStorage.setItem(OSS_PAGE_SIZE_KEY, String(state.pageSize));
    } catch {
      // ignore
    }
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 站长新增按钮
  $('#ossAddProjectBtn')?.addEventListener('click', () => openOssPublishDrawer(null));

  // 左侧条目悬停 / 聚焦联动右侧预览面板
  $('#ossProjectsGrid')?.addEventListener('pointerover', (e) => {
    const row = e.target.closest('.oss-row[data-oss-row-slug]');
    if (row) updatePreviewSelection(row.dataset.ossRowSlug);
  });
  $('#ossProjectsGrid')?.addEventListener('focusin', (e) => {
    const row = e.target.closest('.oss-row[data-oss-row-slug]');
    if (row) updatePreviewSelection(row.dataset.ossRowSlug);
  });

  // 右侧悬停预览面板交互
  $('#ossHoverPreview')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('[data-oss-tag]');
    if (tagBtn) {
      const nextTag = tagBtn.dataset.ossTag || '';
      state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }
    const langBtn = e.target.closest('[data-oss-lang-pick]');
    if (langBtn) {
      const nextLang = langBtn.dataset.ossLangPick || '';
      state.lang = state.lang.toLowerCase() === nextLang.toLowerCase() ? '' : nextLang;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }
    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  // 项目条目列表事件委托
  $('#ossProjectsGrid')?.addEventListener('click', (e) => {
    const resetBtn = e.target.closest('#ossResetFiltersBtn');
    if (resetBtn) {
      state.category = '';
      state.lang = '';
      state.tag = '';
      state.q = '';
      state.sort = 'featured';
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }

    const adminTrigger = e.target.closest('[data-oss-admin-trigger]');
    if (adminTrigger) {
      e.stopPropagation();
      const id = Number(adminTrigger.dataset.ossAdminTrigger);
      openAdminMenuId = openAdminMenuId === id ? null : id;
      renderGrid();
      return;
    }

    const editBtn = e.target.closest('[data-oss-edit]');
    if (editBtn) {
      e.stopPropagation();
      openAdminMenuId = null;
      openOssPublishDrawer(Number(editBtn.dataset.ossEdit));
      return;
    }

    const delBtn = e.target.closest('[data-oss-delete]');
    if (delBtn) {
      e.stopPropagation();
      handleSoftDelete(Number(delBtn.dataset.ossDelete));
      return;
    }

    const likeBtn = e.target.closest('[data-oss-like]');
    if (likeBtn) {
      e.stopPropagation();
      handleLike(Number(likeBtn.dataset.ossLike));
      return;
    }

    const tagBtn = e.target.closest('[data-oss-tag]');
    if (tagBtn) {
      e.stopPropagation();
      const nextTag = tagBtn.dataset.ossTag || '';
      state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }

    if (e.target.closest('[data-stop-open]')) return;

    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  $('#ossProjectsGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      e.preventDefault();
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  // 点击空白关闭卡片管理下拉
  document.addEventListener('click', (e) => {
    if (openAdminMenuId !== null && !e.target.closest('.oss-admin-menu-wrap')) {
      openAdminMenuId = null;
      $$('.oss-admin-dropdown.open').forEach((d) => d.classList.remove('open'));
    }
  });

  // 详情弹窗事件
  $('#ossDetailCloseBtn')?.addEventListener('click', closeOssDetail);
  $('#ossDetailModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      closeOssDetail();
      return;
    }

    const thumb = e.target.closest('[data-oss-thumb-idx]');
    if (thumb) {
      state.detailImgIdx = Number(thumb.dataset.ossThumbIdx);
      renderDetailGallery();
      return;
    }

    if (e.target.closest('#ossDetailMainImgBtn')) {
      openOssLightbox(state.detailImgIdx);
      return;
    }

    if (e.target.closest('#ossDetailCopyShareBtn') && state.activeDetail?.slug) {
      const shareUrl = `${window.location.origin}/o/${encodeURIComponent(state.activeDetail.slug)}`;
      navigator.clipboard
        ?.writeText(shareUrl)
        .then(() => showToast('✅ 分享短链已复制到剪贴板', 'ok'))
        .catch(() => showToast(shareUrl, 'ok'));
      return;
    }

    const likeBtn = e.target.closest('[data-oss-like]');
    if (likeBtn) {
      handleLike(Number(likeBtn.dataset.ossLike));
      return;
    }

    const editBtn = e.target.closest('[data-oss-edit]');
    if (editBtn) {
      const id = Number(editBtn.dataset.ossEdit);
      closeOssDetail();
      openOssPublishDrawer(id);
      return;
    }

    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.oss-code-block')?.querySelector('pre code');
      if (codeEl) {
        navigator.clipboard
          ?.writeText(codeEl.textContent || '')
          .then(() => showToast('✅ 代码已复制', 'ok'))
          .catch(() => showToast('复制失败，请手动选中复制', 'err'));
      }
    }
  });

  // 详情灯箱事件
  $('#ossLightboxCloseBtn')?.addEventListener('click', () => closeModal('ossLightboxModal'));
  $('#ossLightboxPrevBtn')?.addEventListener('click', () => openOssLightbox(state.detailImgIdx - 1));
  $('#ossLightboxNextBtn')?.addEventListener('click', () => openOssLightbox(state.detailImgIdx + 1));

  // 站长抽屉事件
  $('#ossDrawerCloseBtn')?.addEventListener('click', closeOssPublishDrawer);
  $('#ossDrawerCancelBtn')?.addEventListener('click', closeOssPublishDrawer);
  $('#ossPublishDrawer')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeOssPublishDrawer();
  });

  // 名称变化自动生成 slug（仅新增且未手动改过 slug）
  $('#ossFormName')?.addEventListener('input', (e) => {
    if (!state.editingId && !state.drawerSlugTouched) {
      $('#ossFormSlug').value = slugifyName(e.target.value);
    }
  });
  $('#ossFormSlug')?.addEventListener('input', () => {
    state.drawerSlugTouched = true;
  });

  // GitHub 一键抓取
  $('#ossFetchGithubBtn')?.addEventListener('click', async () => {
    const repoUrl = String($('#ossFetchUrlInput')?.value || '').trim();
    if (!repoUrl) {
      setNotice('#ossFetchNotice', '请先粘贴 GitHub 仓库地址', 'err');
      return;
    }
    const btn = $('#ossFetchGithubBtn');
    if (btn) btn.disabled = true;
    setNotice('#ossFetchNotice', '⚡ 正在从 GitHub API 抓取仓库元数据…');
    try {
      const { meta } = await api('/api/oss/fetch-github', {
        method: 'POST',
        body: JSON.stringify({ repoUrl }),
      });
      if (meta) {
        $('#ossFormName').value = meta.name || '';
        if (!state.editingId || !$('#ossFormSlug').value.trim()) {
          $('#ossFormSlug').value = meta.slug || '';
        }
        $('#ossFormTagline').value = meta.tagline || '';
        $('#ossFormRepoUrl').value = meta.repo_url || repoUrl;
        if (meta.homepage_url) $('#ossFormHomepageUrl').value = meta.homepage_url;
        $('#ossFormLanguage').value = meta.language || '';
        $('#ossFormLicense').value = meta.license || '';
        $('#ossFormStars').value = String(meta.stars_count || 0);
        if (Array.isArray(meta.tags) && meta.tags.length) {
          $('#ossFormTags').value = meta.tags.join(', ');
        }
      }
      setNotice('#ossFetchNotice', '✅ 已抓取并回填 GitHub 元数据！可补充推荐理由与截图后发布。', 'ok');
    } catch (err) {
      setNotice('#ossFetchNotice', err.message || '抓取失败，请手动填写', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Markdown 编辑 / 实时预览切换
  $$('[data-oss-md-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchDrawerMdTab(btn.dataset.ossMdTab));
  });

  // 图片上传：点击 / 拖放 / Ctrl+V 粘贴
  $('#ossCoverFileInput')?.addEventListener('change', (e) => {
    handleImageFiles(e.target.files, 'cover');
    e.target.value = '';
  });
  $('#ossGalleryFileInput')?.addEventListener('change', (e) => {
    handleImageFiles(e.target.files, 'gallery');
    e.target.value = '';
  });

  const dropzone = $('#ossUploadDropzone');
  if (dropzone) {
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      handleImageFiles(e.dataTransfer?.files, 'auto');
    });
  }

  document.addEventListener('paste', (e) => {
    if (!$('#ossPublishDrawer')?.classList.contains('open')) return;
    const files = [];
    for (const item of e.clipboardData?.items || []) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      handleImageFiles(files, 'auto');
    }
  });

  $('#ossPublishDrawer')?.addEventListener('click', (e) => {
    if (e.target.closest('#ossClearCoverBtn')) {
      state.drawerCoverUrl = '';
      renderDrawerImages();
      return;
    }
    const delGal = e.target.closest('[data-oss-del-gal]');
    if (delGal) {
      state.drawerGallery.splice(Number(delGal.dataset.ossDelGal), 1);
      renderDrawerImages();
      return;
    }
    const setCover = e.target.closest('[data-oss-set-cover]');
    if (setCover) {
      const idx = Number(setCover.dataset.ossSetCover);
      const chosen = state.drawerGallery[idx];
      if (chosen) {
        const prevCover = state.drawerCoverUrl;
        state.drawerCoverUrl = chosen;
        state.drawerGallery.splice(idx, 1);
        if (prevCover && !state.drawerGallery.includes(prevCover) && state.drawerGallery.length < 6) {
          state.drawerGallery.unshift(prevCover);
        }
        renderDrawerImages();
      }
    }
  });

  // 表单提交保存
  $('#ossPublishForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#ossDrawerNotice', '正在保存项目…');
    const body = {
      name: $('#ossFormName').value.trim(),
      slug: $('#ossFormSlug').value.trim(),
      category: $('#ossFormCategory').value,
      repo_url: $('#ossFormRepoUrl').value.trim(),
      homepage_url: $('#ossFormHomepageUrl').value.trim(),
      language: $('#ossFormLanguage').value.trim(),
      license: $('#ossFormLicense').value.trim(),
      stars_count: Number($('#ossFormStars').value || 0),
      sort_order: Number($('#ossFormSortOrder').value || 100),
      tags: $('#ossFormTags').value.trim(),
      tagline: $('#ossFormTagline').value.trim(),
      description_md: $('#ossFormDescMd').value,
      featured: $('#ossFormFeatured').checked ? 1 : 0,
      cover_url: state.drawerCoverUrl,
      gallery: state.drawerGallery,
    };

    try {
      if (state.editingId) {
        await api(`/api/oss/${state.editingId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        showToast('✅ 开源项目已更新', 'ok');
      } else {
        await api('/api/oss', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        showToast('✅ 开源项目已发布推荐', 'ok');
      }
      closeOssPublishDrawer();
      await fetchProjects({ resetPage: false });
    } catch (err) {
      setNotice('#ossDrawerNotice', err.message || '保存失败', 'err');
    }
  });

  // Esc 清理详情模态粒子暂停态
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#ossLightboxModal')?.classList.contains('open')) {
        closeModal('ossLightboxModal');
      } else if ($('#ossDetailModal')?.classList.contains('open')) {
        closeOssDetail();
      }
    } else if ($('#ossLightboxModal')?.classList.contains('open')) {
      if (e.key === 'ArrowLeft') openOssLightbox(state.detailImgIdx - 1);
      if (e.key === 'ArrowRight') openOssLightbox(state.detailImgIdx + 1);
    }
  });
}

export async function loadOss(_user, options = {}) {
  if (options.reset !== true) {
    readFiltersFromHash();
  } else {
    state.page = 1;
  }
  await fetchProjects({ resetPage: false });
  if (options.deepLinkSlug) {
    await openOssDetail(options.deepLinkSlug, { updateHash: false });
  }
}
