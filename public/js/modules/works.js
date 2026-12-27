import {
  $,
  $$,
  api,
  escapeHtml,
  formatRelativeTime,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import { createWorksInspectBay } from './works-inspect.js';
import { createWorksPublishDrawer } from './works-publish.js';
import { claimActiveMedia, releaseActiveMedia } from './works-viewers/mediaBus.js';

const KIND_META = {
  image: {
    code: 'IMG',
    label: '图像',
    pavilion: '图像画廊',
    icon: '🖼',
    modeHint: '无框艺术画幅陈列 · 悬停浮现参数 · 点击进入高分对比检视舱',
  },
  video: {
    code: 'VID',
    label: '视频',
    pavilion: '放映影厅',
    icon: '🎬',
    modeHint: '16:9 宽银幕胶片陈列 · 桌面悬停 0.4s 静音预览 · 点击全屏放映',
  },
  model: {
    code: '3D',
    label: '3D 模型',
    pavilion: '3D 蓝图舱',
    icon: '🧊',
    modeHint: '全息网格工作台 · 标注三角面数与生成工具 · 点击进入 360° 立体检视',
  },
  audio: {
    code: 'AUD',
    label: '音频',
    pavilion: '黑胶音轨台',
    icon: '🎵',
    modeHint: '黑胶唱片 × 实时波形音轨条 · 支持列表直接试听与无缝切曲',
  },
  script: {
    code: 'DOC',
    label: '剧本',
    pavilion: '卷宗手稿架',
    icon: '📜',
    modeHint: '精装书脊 × 机密卷宗手稿卡 · 显示阅读时长与摘要 · 点击展开终端阅读',
  },
};

const VALID_KINDS = new Set(['', 'image', 'video', 'model', 'audio', 'script']);
const VALID_SORTS = new Set(['latest', 'featured', 'popular']);
const VALID_PAGE_SIZES = new Set([8, 12, 20]);

const state = {
  kind: '',
  tag: '',
  q: '',
  sort: 'latest',
  page: 1,
  pageSize: 12,
  total: 0,
  totalPages: 1,
  loading: false,
  items: [],
  spotlightItems: [],
  spotlightIndex: 0,
  facets: null,
  activeDetailId: null,
};

let initialized = false;
let getUserFn = () => null;
let moduleDeps = {};
let themeObserver = null;
let searchDebounceTimer = null;
let hoverVideoTimer = null;
let activeHoverVideo = null;
let previewAudioEl = null;
let previewAudioWorkId = null;
let previewAudioHandle = null;
let inspectBay = null;
let publishDrawer = null;
let openAdminMenuId = null;
let spotlightTimer = null;
let spotlightPaused = false;

export function openWorksPublishDrawer(options = {}) {
  if (getUserFn()?.role !== 'admin') return;
  if (options?.editId) {
    publishDrawer?.openForEdit(options.editId);
  } else {
    publishDrawer?.openForCreate(options || {});
  }
}

// 供外部模块注入的扩展钩子
const extHooks = {
  onOpenPublish: null,
  onOpenDetail: null,
  onPlayCardAudio: null,
};

export function registerWorksHooks(hooks = {}) {
  Object.assign(extHooks, hooks);
}

function sanitizeMediaUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function isTouchPrimary() {
  return typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches;
}

function isLowFxOrReducedMotion() {
  if (typeof document !== 'undefined' && document.documentElement.dataset.fx === 'low') {
    return true;
  }
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatPolycount(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return '3D MESH';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M Tris`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K Tris`;
  return `${Math.round(n)} Tris`;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRedactedExcerptHtml(rawText, workId) {
  const plain = String(rawText || '')
    .replace(/[#>*_`~[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const excerpt = Array.from(plain || '神经档案正文已加密存储，点击展开完整剧本阅读终端。')
    .slice(0, 128)
    .join('');

  const tokens =
    excerpt.match(/[\u4e00-\u9fff]{2,4}|[A-Za-z0-9_-]{3,}|[^\u4e00-\u9fffA-Za-z0-9_-]+|./g) || [];
  const rand = mulberry32((Number(workId) || 1) * 2654435761);
  let redactedCount = 0;

  return tokens
    .map((tok, idx) => {
      const candidate = tok.trim().length >= 2 && idx > 1 && idx < tokens.length - 1;
      if (candidate && redactedCount < 3 && rand() < 0.14) {
        redactedCount += 1;
        return '<span class="works-redacted" aria-hidden="true">████</span>';
      }
      return escapeHtml(tok);
    })
    .join('');
}

/* ==================== URL Hash 筛选与分页状态读写 ==================== */
function readFiltersFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#works?')) return false;
  const qs = h.slice('#works?'.length);
  const params = new URLSearchParams(qs);

  const k = params.get('kind') || '';
  const t = params.get('tag') || '';
  const q = params.get('q') || '';
  const s = params.get('sort') || 'latest';
  const p = Number.parseInt(params.get('page') || '1', 10);
  const ps = Number.parseInt(params.get('size') || '12', 10);

  state.kind = VALID_KINDS.has(k) ? k : '';
  state.tag = t.trim().slice(0, 16);
  state.q = q.trim().slice(0, 80);
  state.sort = VALID_SORTS.has(s) ? s : 'latest';
  state.page = Number.isInteger(p) && p >= 1 ? p : 1;
  state.pageSize = VALID_PAGE_SIZES.has(ps) ? ps : 12;
  return true;
}

function buildWorksFilterHash() {
  const params = new URLSearchParams();
  if (state.kind) params.set('kind', state.kind);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  if (state.sort && state.sort !== 'latest') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.pageSize !== 12) params.set('size', String(state.pageSize));
  const qs = params.toString();
  return qs ? `#works?${qs}` : '#works';
}

function syncHashWithFilters() {
  if (state.activeDetailId) return;
  const nextHash = buildWorksFilterHash();
  if (window.location.hash !== nextHash) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`);
  }
}

function syncControlsUI() {
  $$('#worksChannelBar .works-channel-btn').forEach((btn) => {
    const active = (btn.dataset.worksKind || '') === state.kind;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  $$('#worksSortCtrl [data-works-sort]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.worksSort === state.sort);
  });

  const inp = $('#worksSearchInput');
  if (inp && document.activeElement !== inp) {
    inp.value = state.q || (state.tag ? `#${state.tag}` : '');
  }

  const sizeSel = $('#worksPageSizeSelect');
  if (sizeSel) {
    sizeSel.value = String(state.pageSize);
  }
}

/* ==================== 顶部统计、Facets 与陈列模式提示 ==================== */
function renderModeBanner() {
  const el = $('#worksModeBanner');
  if (!el) return;
  const meta = state.kind ? KIND_META[state.kind] : null;
  const filterParts = [];
  if (state.tag) filterParts.push(`标签 #${state.tag}`);
  if (state.q) filterParts.push(`关键词「${state.q}」`);
  const filterSuffix = filterParts.length ? ` · 筛选：${filterParts.join(' / ')}` : '';

  if (meta) {
    el.innerHTML = `
      <div class="works-mode-banner-left">
        <span class="works-mode-pill" data-kind="${escapeHtml(state.kind)}">${meta.icon} ${meta.pavilion}</span>
        <span class="works-mode-desc">${escapeHtml(meta.modeHint)}${escapeHtml(filterSuffix)}</span>
      </div>
      <div class="works-mode-banner-right">共 <strong>${state.total}</strong> 件${meta.label}</div>
    `;
  } else {
    el.innerHTML = `
      <div class="works-mode-banner-left">
        <span class="works-mode-pill" data-kind="all">✦ 全馆五态画廊</span>
        <span class="works-mode-desc">图像画框 · 视频胶片 · 3D 蓝图舱 · 黑胶音轨台 · 卷宗手稿架 五种专属形态同屏呈献${escapeHtml(filterSuffix)}</span>
      </div>
      <div class="works-mode-banner-right">共 <strong>${state.total}</strong> 件造物</div>
    `;
  }
}

function renderFacetsAndStats(facets) {
  if (!facets) return;
  state.facets = facets;

  const kinds = facets.kinds || {};
  const setText = (sel, val) => {
    const el = $(sel);
    if (el) el.textContent = String(val ?? 0);
  };

  setText('#worksCntAll', kinds.all ?? 0);
  setText('#worksCntImage', kinds.image ?? 0);
  setText('#worksCntVideo', kinds.video ?? 0);
  setText('#worksCntModel', kinds.model ?? 0);
  setText('#worksCntAudio', kinds.audio ?? 0);
  setText('#worksCntScript', kinds.script ?? 0);

  const activeKindsCount = ['image', 'video', 'model', 'audio', 'script'].filter(
    (k) => (kinds[k] || 0) > 0
  ).length;
  const statsEl = $('#worksHeadStats');
  if (statsEl) {
    if ((kinds.all || 0) === 0) {
      statsEl.textContent = '0 件造物 · 等待首条神经信号同步';
    } else {
      const latestText = facets.latestUpdatedAt
        ? `最近同步 ${formatRelativeTime(facets.latestUpdatedAt)}`
        : '实时在线';
      statsEl.textContent = `${kinds.all} 件造物 · ${activeKindsCount} 大媒介 · ${latestText}`;
    }
  }

  const tagBar = $('#worksTagBar');
  if (tagBar) {
    const tags = (facets.tags || []).slice(0, 12);
    if (!tags.length && !state.tag) {
      tagBar.innerHTML = '';
    } else {
      const chips = tags.map(
        (t) => `
          <button
            class="chip-btn works-tag-chip ${state.tag === t.name ? 'active' : ''}"
            data-works-tag="${escapeHtml(t.name)}"
            type="button"
          >
            #${escapeHtml(t.name)} <span class="works-tag-num">${t.count}</span>
          </button>
        `
      );
      if (state.tag && !tags.some((t) => t.name === state.tag)) {
        chips.unshift(`
          <button
            class="chip-btn works-tag-chip active"
            data-works-tag="${escapeHtml(state.tag)}"
            type="button"
          >
            #${escapeHtml(state.tag)} ×
          </button>
        `);
      }
      tagBar.innerHTML = chips.join('');
    }
  }
}

/* ==================== 1. 顶部策展双屏焦点展台（左 36% 策展画册 + 右 64% 主屏） ==================== */
function stopSpotlightAutoplay() {
  if (spotlightTimer) {
    clearInterval(spotlightTimer);
    spotlightTimer = null;
  }
}

function startSpotlightAutoplay() {
  stopSpotlightAutoplay();
  if (
    state.spotlightItems.length <= 1 ||
    spotlightPaused ||
    isLowFxOrReducedMotion()
  ) {
    return;
  }
  spotlightTimer = setInterval(() => {
    const viewEl = $('#view-works');
    if (
      spotlightPaused ||
      state.activeDetailId ||
      !viewEl?.classList.contains('active') ||
      document.hidden ||
      state.spotlightItems.length <= 1
    ) {
      return;
    }
    state.spotlightIndex = (state.spotlightIndex + 1) % state.spotlightItems.length;
    renderSpotlight(false);
  }, 7200);
}

function renderSpotlight(restartTimer = true) {
  const section = $('#worksSpotlightSection');
  const stage = $('#worksSpotlightStage');
  const rail = $('#worksSpotlightRail');
  if (!section || !stage || !rail) return;

  // 当正在进行关键词或标签精确搜索时收起展台，让检索结果直达首屏
  if (state.q || state.tag || !state.spotlightItems.length) {
    section.style.display = 'none';
    stopSpotlightAutoplay();
    return;
  }

  section.style.display = 'block';
  if (state.spotlightIndex < 0 || state.spotlightIndex >= state.spotlightItems.length) {
    state.spotlightIndex = 0;
  }

  const w = state.spotlightItems[state.spotlightIndex];
  const meta = KIND_META[w.kind] || KIND_META.image;
  const coverSrc = sanitizeMediaUrl(w.cover_url || w.thumb_url);
  const safeTitle = escapeHtml(w.title);
  const tagsHtml = (Array.isArray(w.tags) ? w.tags : [])
    .slice(0, 4)
    .map((t) => `<span class="works-spot-tag">#${escapeHtml(t)}</span>`)
    .join('');

  const specItems = [];
  if (w.ai_tool) specItems.push(`<span>🛠 ${escapeHtml(w.ai_tool)}</span>`);
  if (w.kind === 'image' && w.width > 0 && w.height > 0) {
    specItems.push(`<span>📐 ${w.width}×${w.height}</span>`);
  }
  if ((w.kind === 'video' || w.kind === 'audio') && w.duration_sec > 0) {
    specItems.push(`<span>⏱ ${formatDuration(w.duration_sec)}</span>`);
  }
  if (w.kind === 'model') {
    const poly = w.stats?.triangles ?? w.stats?.polycount ?? w.gen_meta?.polycount ?? 0;
    specItems.push(`<span>🧊 ${escapeHtml(formatPolycount(poly))}</span>`);
  }
  if (w.kind === 'script') {
    const mins = Number(w.stats?.readingMinutes) || 1;
    specItems.push(`<span>📖 约 ${mins} 分钟阅读</span>`);
  }
  specItems.push(`<span>👁 ${Number(w.views || 0)}</span>`);

  const isPlayingThis = w.kind === 'audio' && previewAudioWorkId === w.id;

  let mediaCanvasHtml = '';
  if (coverSrc) {
    mediaCanvasHtml = `<img class="works-spot-img" src="${escapeHtml(coverSrc)}" alt="${safeTitle}" decoding="async" />`;
  } else if (w.kind === 'script') {
    mediaCanvasHtml = `
      <div class="works-spot-script-fallback">
        <div class="works-dossier-head">CURATED ARCHIVE // FILE-${String(w.id).padStart(4, '0')}</div>
        <p>${buildRedactedExcerptHtml(w.body_excerpt || w.summary, w.id)}</p>
      </div>
    `;
  } else {
    mediaCanvasHtml = `<div class="works-cover-placeholder"><span>${meta.icon} ${meta.pavilion}</span></div>`;
  }

  stage.innerHTML = `
    <div class="works-spot-grid" data-kind="${escapeHtml(w.kind)}">
      <div class="works-spot-editorial">
        <div class="works-spot-kicker-row">
          <span class="works-spot-kind-pill" data-kind="${escapeHtml(w.kind)}">${meta.icon} ${meta.pavilion}</span>
          ${w.featured ? '<span class="badge badge-highlight">★ 策展精选</span>' : ''}
          ${w.is_ai_generated ? '<span class="works-ai-badge">AI 生成</span>' : ''}
        </div>

        <h3 class="works-spot-title" title="${safeTitle}">${safeTitle}</h3>
        <p class="works-spot-summary">${escapeHtml(w.summary || w.gen_meta?.prompt || '点击进入全屏检视舱，体验高清预览与创作参数档案。')}</p>

        ${tagsHtml ? `<div class="works-spot-tags">${tagsHtml}</div>` : ''}

        <div class="works-spot-specs">${specItems.join('')}</div>

        <div class="works-spot-actions">
          <button class="btn btn-ghost-accent btn-sm" type="button" data-spot-open="${w.id}">🔍 进入检视舱 →</button>
          ${
            w.kind === 'audio'
              ? `<button class="btn btn-ghost btn-sm ${isPlayingThis ? 'active' : ''}" type="button" data-works-audio-toggle="${w.id}">${isPlayingThis ? '⏸ 暂停试听' : '▶ 立即试听'}</button>`
              : ''
          }
          <button class="works-like-btn ${w.liked_by_me ? 'liked' : ''}" type="button" data-works-like="${w.id}" aria-label="点赞该作品">
            ♥ <span data-like-count="${w.id}">${w.likes || 0}</span>
          </button>
        </div>
      </div>

      <div class="works-spot-media" data-spot-open="${w.id}" role="button" tabindex="0" aria-label="打开检视舱查看：${safeTitle}">
        ${mediaCanvasHtml}
        <div class="works-spot-vignette" aria-hidden="true"></div>
        <span class="arcade-hud-corner tl" aria-hidden="true"></span>
        <span class="arcade-hud-corner tr" aria-hidden="true"></span>
        <span class="arcade-hud-corner bl" aria-hidden="true"></span>
        <span class="arcade-hud-corner br" aria-hidden="true"></span>

        <div class="works-spot-media-top">
          <span class="works-spot-counter">${String(state.spotlightIndex + 1).padStart(2, '0')} / ${String(state.spotlightItems.length).padStart(2, '0')}</span>
          <span class="works-spot-code">${meta.code} // #${w.id}</span>
        </div>

        ${
          w.kind === 'video'
            ? '<span class="works-spot-center-badge" aria-hidden="true">▶ 放映预览</span>'
            : w.kind === 'model'
              ? '<span class="works-spot-center-badge" aria-hidden="true">⟳ 360° 立体模型</span>'
              : ''
        }

        ${
          state.spotlightItems.length > 1
            ? `
              <button class="arcade-hero-nav prev" type="button" data-spot-step="-1" aria-label="上一件焦点造物">‹</button>
              <button class="arcade-hero-nav next" type="button" data-spot-step="1" aria-label="下一件焦点造物">›</button>
            `
            : ''
        }
      </div>
    </div>
  `;

  if (state.spotlightItems.length > 1) {
    rail.style.display = 'grid';
    rail.dataset.count = String(state.spotlightItems.length);
    rail.innerHTML = state.spotlightItems
      .map((item, idx) => {
        const active = idx === state.spotlightIndex;
        const m = KIND_META[item.kind] || KIND_META.image;
        const thumb = sanitizeMediaUrl(item.thumb_url || item.cover_url);
        return `
          <button
            class="works-spot-rail-item ${active ? 'active' : ''}"
            type="button"
            role="option"
            aria-selected="${active}"
            data-spot-pick="${idx}"
            data-kind="${escapeHtml(item.kind)}"
          >
            <span class="works-spot-rail-thumb">
              ${
                thumb
                  ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" decoding="async" />`
                  : `<span class="works-spot-rail-ico">${m.icon}</span>`
              }
            </span>
            <span class="works-spot-rail-copy">
              <small>${m.icon} ${m.label}</small>
              <strong>${escapeHtml(item.title)}</strong>
            </span>
          </button>
        `;
      })
      .join('');
  } else {
    rail.style.display = 'none';
    rail.innerHTML = '';
  }

  if (restartTimer) startSpotlightAutoplay();
}

/* ==================== 骨架屏与三态空状态 ==================== */
function renderSkeletons() {
  const grid = $('#worksGrid');
  if (!grid) return;
  grid.dataset.layoutMode = state.kind || 'all';
  const count = Math.min(state.pageSize, 6);
  grid.innerHTML = Array.from({ length: count })
    .map(
      () => `
      <div class="works-skeleton-card works-skel-atelier" aria-hidden="true">
        <div class="works-skel-cover" style="aspect-ratio:16/10;"></div>
        <div class="works-skel-body">
          <div class="works-skel-line lg"></div>
          <div class="works-skel-line sm"></div>
        </div>
      </div>
    `
    )
    .join('');
  const pager = $('#worksPagination');
  if (pager) pager.style.display = 'none';
}

function renderEmptyState() {
  const grid = $('#worksGrid');
  if (!grid) return;
  const hasFilters = Boolean(state.kind || state.tag || state.q);
  const isAdmin = getUserFn()?.role === 'admin';
  const pager = $('#worksPagination');
  if (pager) pager.style.display = 'none';

  if (hasFilters) {
    grid.innerHTML = `
      <div class="cyber-card works-empty-card">
        <div class="works-empty-kicker">CHANNEL // NO_SIGNAL</div>
        <h3>该陈列馆暂无匹配作品</h3>
        <p>当前筛选条件下未检索到匹配的神经造物，可切换媒介陈列馆或清除筛选。</p>
        <button class="btn btn-ghost-accent btn-sm" id="worksClearFiltersBtn" type="button">清除筛选</button>
      </div>
    `;
    return;
  }

  if (isAdmin) {
    grid.innerHTML = `
      <div class="cyber-card works-empty-card works-empty-admin">
        <div class="works-empty-kicker">ARCHIVE_INIT // READY</div>
        <h3>上传你的第一件造物</h3>
        <p>选择任意创作媒介开启你的数字美术馆，支持图像、视频、3D 模型、音频与剧本。</p>
        <div class="works-empty-kind-row">
          ${Object.entries(KIND_META)
            .map(
              ([k, m]) => `
              <button class="works-empty-kind-btn" data-kind="${k}" data-quick-publish-kind="${k}" type="button">
                <span class="works-empty-kind-ico">${m.icon}</span>
                <span>${m.label}</span>
              </button>
            `
            )
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  grid.innerHTML = `
    <div class="cyber-card works-empty-card works-empty-visitor">
      <div class="works-sync-radar" aria-hidden="true">
        <span class="works-sync-ring"></span>
        <span class="works-sync-sweep"></span>
      </div>
      <div class="works-empty-kicker">SYNCING // STANDBY</div>
      <h3>数字美术馆正在布展中…</h3>
      <p>站长的新造物即将上线，稍后回来看看最新赛博影像、3D 模型、原声与剧本。</p>
    </div>
  `;
}

/* ==================== 2. 站长管理菜单共用组件 ==================== */
function buildAdminControlsHtml(work) {
  const isAdmin = getUserFn()?.role === 'admin';
  if (!isAdmin) return '';
  const adminMenuOpen = openAdminMenuId === work.id;
  const nextVisMap = { public: 'unlisted', unlisted: 'private', private: 'public' };
  const nextVisLabel = {
    public: '🔗 切换为仅链接可见',
    unlisted: '🔒 切换为私密',
    private: '🌐 切换为公开',
  };
  const curVis = work.visibility || 'public';

  return `
    <div class="works-card-admin-wrap ${adminMenuOpen ? 'is-open' : ''}">
      <button
        class="works-card-more-btn"
        data-works-admin-menu="${work.id}"
        type="button"
        aria-label="管理作品菜单"
        aria-expanded="${adminMenuOpen ? 'true' : 'false'}"
        title="站长管理操作"
      >⋯</button>
      <div class="works-card-admin-menu" role="menu">
        <button class="works-admin-menu-item" data-works-admin-act="edit" data-work-target="${work.id}" type="button" role="menuitem">✎ 编辑档案</button>
        <button class="works-admin-menu-item" data-works-admin-act="feature" data-work-target="${work.id}" type="button" role="menuitem">${work.featured ? '☆ 取消精选' : '★ 设为精选'}</button>
        <button class="works-admin-menu-item" data-works-admin-act="visibility" data-next-vis="${nextVisMap[curVis]}" data-work-target="${work.id}" type="button" role="menuitem">${nextVisLabel[curVis]}</button>
        <button class="works-admin-menu-item danger" data-works-admin-act="delete" data-work-target="${work.id}" type="button" role="menuitem">🗑 删除作品</button>
      </div>
    </div>
  `;
}

function buildVisibilityBadge(work) {
  if (getUserFn()?.role !== 'admin') return '';
  if (work.visibility === 'private') {
    return '<span class="works-vis-badge is-private" title="仅站长可见">🔒 私密</span>';
  }
  if (work.visibility === 'unlisted') {
    return '<span class="works-vis-badge is-unlisted" title="凭链接可见">🔗 不公开</span>';
  }
  return '';
}

function buildLikeBtnHtml(work) {
  return `
    <button
      class="works-like-btn ${work.liked_by_me ? 'liked' : ''}"
      data-works-like="${work.id}"
      type="button"
      aria-label="点赞该作品"
    >
      ♥ <span data-like-count="${work.id}">${work.likes || 0}</span>
    </button>
  `;
}

/* ==================== 3. 五种媒介专属卡片模板（一类一风格） ==================== */

// 3.1 图像：无边框画框画廊卡（干净留白、挂画质感、悬停轻浮参数）
function renderImageWorkCard(work, seqNum) {
  const safeTitle = escapeHtml(work.title);
  const imgSrc = sanitizeMediaUrl(work.thumb_url || work.cover_url);
  const resLabel = work.width > 0 && work.height > 0 ? `${work.width}×${work.height}` : '';

  return `
    <article
      class="works-card works-card-image"
      data-work-id="${work.id}"
      data-kind="image"
      tabindex="0"
      role="button"
      aria-label="查看图像作品：${safeTitle}"
    >
      ${buildAdminControlsHtml(work)}
      <div class="works-img-frame">
        ${
          imgSrc
            ? `<img class="works-cover-img" src="${escapeHtml(imgSrc)}" alt="${safeTitle}" loading="lazy" decoding="async" />`
            : '<div class="works-cover-placeholder"><span>🖼 ARTWORK</span></div>'
        }
        <div class="works-img-top-bar">
          <span class="works-corner-id">IMG // ${String(seqNum).padStart(2, '0')}</span>
          ${resLabel ? `<span class="works-corner-meta">${escapeHtml(resLabel)}</span>` : ''}
        </div>
        <div class="works-img-bottom-glass">
          <div class="works-img-caption-top">
            <h3 class="works-card-title" title="${safeTitle}">${safeTitle}</h3>
            ${buildVisibilityBadge(work)}
          </div>
          <div class="works-img-caption-meta">
            <div class="works-card-meta-left">
              ${work.ai_tool ? `<span class="works-tool-chip" title="${escapeHtml(work.ai_tool)}">${escapeHtml(work.ai_tool)}</span>` : ''}
              ${work.is_ai_generated ? '<span class="works-ai-badge">AI</span>' : ''}
              ${timeTagHtml(work.created_at)}
            </div>
            ${buildLikeBtnHtml(work)}
          </div>
        </div>
      </div>
    </article>
  `;
}

// 3.2 视频：16:9 宽银幕胶片放映卡（胶片齿孔 + 中央磨砂播放 + 悬停静音循环）
function renderVideoWorkCard(work, seqNum) {
  const safeTitle = escapeHtml(work.title);
  const safeCover = sanitizeMediaUrl(work.cover_url || work.thumb_url);
  const safeMain = sanitizeMediaUrl(work.main_media_url);
  const dur = formatDuration(work.duration_sec);

  return `
    <article
      class="cyber-card works-card works-card-video"
      data-work-id="${work.id}"
      data-kind="video"
      tabindex="0"
      role="button"
      aria-label="观看视频作品：${safeTitle}"
    >
      ${buildAdminControlsHtml(work)}
      <div class="works-reel-sprockets" aria-hidden="true">
        <span>REEL // ${String(seqNum).padStart(2, '0')}</span>
        <span>CINEMA 16:9</span>
      </div>
      <div class="works-video-screen">
        ${
          safeCover
            ? `<img class="works-cover-img" src="${escapeHtml(safeCover)}" alt="${safeTitle}" loading="lazy" decoding="async" />`
            : '<div class="works-cover-placeholder"><span>🎬 VIDEO REEL</span></div>'
        }
        ${
          safeMain
            ? `<video class="works-hover-video" muted loop playsinline preload="none" data-video-src="${escapeHtml(safeMain)}"></video>`
            : ''
        }
        <span class="works-video-center-play" aria-hidden="true">▶</span>
        <div class="works-video-badges">
          ${dur ? `<span class="works-corner-meta">⏱ ${escapeHtml(dur)}</span>` : ''}
          ${work.is_ai_generated ? '<span class="works-ai-badge">AI 视频</span>' : ''}
        </div>
      </div>
      <div class="works-video-foot">
        <div class="works-card-title-row">
          <h3 class="works-card-title" title="${safeTitle}">${safeTitle}</h3>
          ${buildVisibilityBadge(work)}
        </div>
        ${work.summary ? `<p class="works-card-brief">${escapeHtml(work.summary)}</p>` : ''}
        <div class="works-card-meta-row">
          <div class="works-card-meta-left">
            ${work.ai_tool ? `<span class="works-tool-chip" title="${escapeHtml(work.ai_tool)}">${escapeHtml(work.ai_tool)}</span>` : ''}
            <span class="works-mini-stat">👁 ${Number(work.views || 0)}</span>
            ${timeTagHtml(work.created_at)}
          </div>
          ${buildLikeBtnHtml(work)}
        </div>
      </div>
    </article>
  `;
}

// 3.3 3D 模型：全息蓝图工作台舱（坐标网格 + 四角准星 + 360° 悬浮环 + 三角面数）
function renderModelWorkCard(work, seqNum) {
  const safeTitle = escapeHtml(work.title);
  const safeCover = sanitizeMediaUrl(work.cover_url || work.thumb_url);
  const poly = work.stats?.triangles ?? work.stats?.polycount ?? work.gen_meta?.polycount ?? 0;

  return `
    <article
      class="cyber-card works-card works-card-model"
      data-work-id="${work.id}"
      data-kind="model"
      tabindex="0"
      role="button"
      aria-label="检视 3D 模型：${safeTitle}"
    >
      ${buildAdminControlsHtml(work)}
      <div class="works-blueprint-stage">
        <div class="works-blueprint-grid" aria-hidden="true"></div>
        <span class="arcade-hud-corner tl" aria-hidden="true"></span>
        <span class="arcade-hud-corner tr" aria-hidden="true"></span>
        <span class="arcade-hud-corner bl" aria-hidden="true"></span>
        <span class="arcade-hud-corner br" aria-hidden="true"></span>
        ${
          safeCover
            ? `<img class="works-cover-img" src="${escapeHtml(safeCover)}" alt="${safeTitle}" loading="lazy" decoding="async" />`
            : '<div class="works-cover-placeholder"><span>🧊 3D MESH</span></div>'
        }
        <div class="works-model-scan" aria-hidden="true"></div>
        <div class="works-cover-top">
          <span class="works-corner-id">3D // ${String(seqNum).padStart(2, '0')}</span>
          <span class="works-corner-meta">${escapeHtml(formatPolycount(poly))}</span>
        </div>
        <div class="works-model-orbit-pill">⟳ 360° 交互检视</div>
      </div>
      <div class="works-model-foot">
        <div class="works-card-title-row">
          <h3 class="works-card-title" title="${safeTitle}">${safeTitle}</h3>
          ${buildVisibilityBadge(work)}
        </div>
        ${work.summary ? `<p class="works-card-brief">${escapeHtml(work.summary)}</p>` : ''}
        <div class="works-card-meta-row">
          <div class="works-card-meta-left">
            ${work.ai_tool ? `<span class="works-tool-chip" title="${escapeHtml(work.ai_tool)}">${escapeHtml(work.ai_tool)}</span>` : ''}
            ${work.is_ai_generated ? '<span class="works-ai-badge">AI 3D</span>' : ''}
            ${timeTagHtml(work.created_at)}
          </div>
          ${buildLikeBtnHtml(work)}
        </div>
      </div>
    </article>
  `;
}

// 3.4 音频：黑胶唱片 × 宽幅音轨台（左侧旋转黑胶 + 中间宽幅波形与元信息 + 右侧直听控件）
function renderAudioWorkCard(work, seqNum) {
  const safeTitle = escapeHtml(work.title);
  const safeCover = sanitizeMediaUrl(work.cover_url || work.thumb_url);
  const isPlayingThis = previewAudioWorkId === work.id;
  const dur = formatDuration(work.duration_sec);
  const tagsHtml = (Array.isArray(work.tags) ? work.tags : [])
    .slice(0, 3)
    .map((t) => `<span class="works-inline-tag">#${escapeHtml(t)}</span>`)
    .join('');

  return `
    <article
      class="cyber-card works-card works-card-audio ${isPlayingThis ? 'is-playing' : ''}"
      data-work-id="${work.id}"
      data-kind="audio"
      tabindex="0"
      role="button"
      aria-label="收听音频作品：${safeTitle}"
    >
      ${buildAdminControlsHtml(work)}
      <div class="works-vinyl-deck">
        <div class="works-vinyl-wrap">
          <div class="works-vinyl-disc ${isPlayingThis ? 'spinning' : ''}">
            ${
              safeCover
                ? `<img src="${escapeHtml(safeCover)}" alt="" loading="lazy" decoding="async" />`
                : '<span class="works-vinyl-fallback">🎵</span>'
            }
            <span class="works-vinyl-hole" aria-hidden="true"></span>
          </div>
          <span class="works-vinyl-seq">TRK ${String(seqNum).padStart(2, '0')}</span>
        </div>

        <div class="works-vinyl-center">
          <div class="works-vinyl-header">
            <div class="works-card-title-row">
              <h3 class="works-card-title" title="${safeTitle}">${safeTitle}</h3>
              ${buildVisibilityBadge(work)}
            </div>
            <div class="works-card-meta-left">
              ${work.ai_tool ? `<span class="works-tool-chip" title="${escapeHtml(work.ai_tool)}">${escapeHtml(work.ai_tool)}</span>` : ''}
              ${dur ? `<span class="works-corner-meta">⏱ ${escapeHtml(dur)}</span>` : ''}
              ${tagsHtml}
            </div>
          </div>

          <div class="works-vinyl-wave-box">
            <canvas
              class="works-audio-wave works-vinyl-wave"
              data-wave-work-id="${work.id}"
              width="560"
              height="68"
              aria-hidden="true"
            ></canvas>
          </div>
        </div>

        <div class="works-vinyl-controls">
          <button
            class="btn btn-sm ${isPlayingThis ? 'btn-primary' : 'btn-ghost-accent'} works-vinyl-play-btn ${isPlayingThis ? 'playing' : ''}"
            data-works-audio-toggle="${work.id}"
            type="button"
            aria-label="${isPlayingThis ? '暂停试听' : '试听音频'}"
          >
            ${isPlayingThis ? '⏸ 暂停' : '▶ 试听'}
          </button>
          ${buildLikeBtnHtml(work)}
        </div>
      </div>
    </article>
  `;
}

// 3.5 剧本：精装书脊 × 机密卷宗手稿卡（左书脊装帧 + 封面/涂黑手稿 + 摘要与阅读时长）
function renderScriptWorkCard(work, seqNum) {
  const safeTitle = escapeHtml(work.title);
  const safeCover = sanitizeMediaUrl(work.cover_url || work.thumb_url);
  const mins = Number(work.stats?.readingMinutes) || 1;
  const words = Number(work.stats?.wordCount) || 0;
  const tagsHtml = (Array.isArray(work.tags) ? work.tags : [])
    .slice(0, 3)
    .map((t) => `<span class="works-inline-tag">#${escapeHtml(t)}</span>`)
    .join('');

  return `
    <article
      class="cyber-card works-card works-card-script"
      data-work-id="${work.id}"
      data-kind="script"
      tabindex="0"
      role="button"
      aria-label="阅读剧本档案：${safeTitle}"
    >
      ${buildAdminControlsHtml(work)}
      <div class="works-folio-layout">
        <div class="works-folio-spine" aria-hidden="true">
          <span class="works-folio-spine-code">DOC</span>
          <span class="works-folio-spine-num">${String(seqNum).padStart(2, '0')}</span>
          <span class="works-folio-spine-line"></span>
          <span class="works-folio-spine-tag">ARCHIVE</span>
        </div>

        <div class="works-folio-visual">
          ${
            safeCover
              ? `<img class="works-cover-img" src="${escapeHtml(safeCover)}" alt="${safeTitle}" loading="lazy" decoding="async" />`
              : `
                <div class="works-script-dossier works-folio-dossier">
                  <div class="works-dossier-head">FILE-${String(work.id).padStart(4, '0')}</div>
                  <p class="works-dossier-excerpt">${buildRedactedExcerptHtml(work.body_excerpt || work.summary, work.id)}</p>
                </div>
              `
          }
          <span class="works-folio-read-pill">📖 约 ${mins} min</span>
        </div>

        <div class="works-folio-content">
          <div class="works-card-title-row">
            <h3 class="works-card-title" title="${safeTitle}">${safeTitle}</h3>
            ${buildVisibilityBadge(work)}
          </div>
          <p class="works-folio-summary">${escapeHtml(work.summary || '点击展开剧本阅读终端，支持 Markdown 排版与一键开启跑团战局。')}</p>
          ${tagsHtml ? `<div class="works-folio-tags">${tagsHtml}</div>` : ''}
          <div class="works-card-meta-row">
            <div class="works-card-meta-left">
              ${work.ai_tool ? `<span class="works-tool-chip" title="${escapeHtml(work.ai_tool)}">${escapeHtml(work.ai_tool)}</span>` : ''}
              ${words > 0 ? `<span class="works-mini-stat">${words} 字</span>` : ''}
              ${timeTagHtml(work.created_at)}
            </div>
            ${buildLikeBtnHtml(work)}
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderWorkCardByKind(work, seqNum) {
  switch (work.kind) {
    case 'image':
      return renderImageWorkCard(work, seqNum);
    case 'video':
      return renderVideoWorkCard(work, seqNum);
    case 'model':
      return renderModelWorkCard(work, seqNum);
    case 'audio':
      return renderAudioWorkCard(work, seqNum);
    case 'script':
      return renderScriptWorkCard(work, seqNum);
    default:
      return renderImageWorkCard(work, seqNum);
  }
}

/* ==================== 音频卡片 Canvas 波形绘制 ==================== */
function parseWaveformPeaks(rawJson, workId, bars = 56) {
  if (rawJson) {
    try {
      const arr = JSON.parse(rawJson);
      if (Array.isArray(arr) && arr.length >= 4) {
        const maxVal = arr.reduce((m, x) => Math.max(m, Math.abs(Number(x) || 0)), 0);
        const divisor = maxVal > 1.05 ? 255 : 1;
        const out = [];
        for (let i = 0; i < bars; i++) {
          const idx = Math.min(arr.length - 1, Math.floor((i / bars) * arr.length));
          const val = Number(arr[idx]) / divisor;
          out.push(Number.isFinite(val) ? Math.min(1, Math.max(0.08, Math.abs(val))) : 0.25);
        }
        return out;
      }
    } catch {
      // fallback below
    }
  }
  const rand = mulberry32((Number(workId) || 7) * 982451653);
  return Array.from({ length: bars }, (_, i) => {
    const env = Math.sin((i / (bars - 1)) * Math.PI);
    return Math.min(0.95, Math.max(0.14, 0.2 + env * 0.52 + rand() * 0.26));
  });
}

function drawAllAudioWaveforms() {
  const canvases = $$('#worksGrid canvas[data-wave-work-id]');
  if (!canvases.length) return;

  for (const canvas of canvases) {
    const workId = Number(canvas.dataset.waveWorkId);
    const work = state.items.find((w) => w.id === workId);
    if (!work) continue;

    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    const card = canvas.closest('.works-card');
    const style = getComputedStyle(card || document.documentElement);
    const waveColor =
      style.getPropertyValue('--c-highlight').trim() ||
      style.getPropertyValue('--c-primary').trim() ||
      '#fcee0a';
    const accentColor = style.getPropertyValue('--c-primary').trim() || '#00f0ff';
    const isPlayingThis = previewAudioWorkId === workId;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(8, h / 2);
    ctx.lineTo(w - 8, h / 2);
    ctx.stroke();

    const peaks = parseWaveformPeaks(work.waveform_json, workId, 60);
    const padX = 10;
    const usableW = w - padX * 2;
    const step = usableW / peaks.length;
    const barW = Math.max(3, step * 0.54);
    const maxHalfH = h * 0.42;

    for (let i = 0; i < peaks.length; i++) {
      const amp = peaks[i] * maxHalfH;
      const x = padX + i * step;
      ctx.fillStyle = isPlayingThis
        ? i % 3 === 0
          ? accentColor
          : waveColor
        : i % 8 === 0
          ? accentColor
          : waveColor;
      ctx.globalAlpha = isPlayingThis ? 0.96 : 0.72;
      ctx.fillRect(x, h / 2 - amp, barW, amp * 2);
    }
    ctx.globalAlpha = 1;
  }
}

/* ==================== 4. Steam 风格数字分页渲染 ==================== */
function buildPageTokens(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = new Set([1, total, current, current - 1, current + 1]);
  const sorted = [...pages].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const tokens = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) tokens.push('…');
    tokens.push(sorted[i]);
  }
  return tokens;
}

function renderPagination() {
  const bar = $('#worksPagination');
  if (!bar) return;

  if (state.total <= 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  const startIdx = (state.page - 1) * state.pageSize + 1;
  const endIdx = Math.min(state.total, startIdx + state.items.length - 1);
  const tokens = buildPageTokens(state.page, state.totalPages);

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 件 · 共 <strong>${state.total}</strong> 件造物</span>
      <span class="steam-page-meta">第 ${state.page} / ${state.totalPages} 页</span>
    </div>
    ${
      state.totalPages > 1
        ? `
          <div class="steam-page-btns" role="navigation" aria-label="成果展示分页">
            <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-works-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>‹ 上一页</button>
            ${tokens
              .map((tok) =>
                tok === '…'
                  ? '<span class="steam-page-ellipsis">…</span>'
                  : `<button class="btn btn-sm ${tok === state.page ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-works-page="${tok}" ${tok === state.page ? 'aria-current="page"' : ''}>${tok}</button>`
              )
              .join('')}
            <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-works-page="${state.page + 1}" ${state.page >= state.totalPages ? 'disabled' : ''}>下一页 ›</button>
          </div>
        `
        : '<div class="steam-page-done">// ALL ITEMS DISPLAYED //</div>'
    }
  `;
}

/* ==================== 5. 网格渲染与服务端分页拉取 ==================== */
function renderGrid() {
  const grid = $('#worksGrid');
  if (!grid) return;

  grid.dataset.layoutMode = state.kind || 'all';
  renderModeBanner();

  if (!state.items.length) {
    renderEmptyState();
    return;
  }

  const baseIdx = (state.page - 1) * state.pageSize;
  grid.innerHTML = state.items
    .map((w, idx) => renderWorkCardByKind(w, baseIdx + idx + 1))
    .join('');

  drawAllAudioWaveforms();
  renderPagination();
}

async function fetchSpotlight() {
  if (state.q || state.tag) {
    state.spotlightItems = [];
    renderSpotlight(false);
    return;
  }
  const params = new URLSearchParams();
  if (state.kind) params.set('kind', state.kind);
  params.set('sort', 'featured');
  params.set('limit', '6');

  try {
    const data = await api(`/api/works?${params.toString()}`);
    state.spotlightItems = (data.works || []).slice(0, 6);
    state.spotlightIndex = 0;
    renderSpotlight(true);
  } catch {
    state.spotlightItems = [];
    renderSpotlight(false);
  }
}

async function fetchWorksPage(options = {}) {
  if (state.loading) return;
  state.loading = true;
  stopHoverVideo();
  renderSkeletons();

  const params = new URLSearchParams();
  if (state.kind) params.set('kind', state.kind);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  params.set('sort', state.sort);
  params.set('page', String(state.page));
  params.set('limit', String(state.pageSize));

  try {
    const data = await api(`/api/works?${params.toString()}`);
    state.items = data.works || [];
    state.total = Number(data.total ?? state.items.length);
    state.page = Number(data.page || state.page);
    state.totalPages = Math.max(1, Number(data.totalPages || Math.ceil(state.total / state.pageSize)));

    if (data.facets) {
      renderFacetsAndStats(data.facets);
    }
    renderGrid();

    if (options.refreshSpotlight !== false) {
      await fetchSpotlight();
    } else {
      renderSpotlight(false);
    }
  } catch (err) {
    showToast(`加载成果档案失败：${err.message}`, 'err');
    $('#worksGrid').innerHTML = `
      <div class="cyber-card works-empty-card">
        <h3>档案节点暂时不可达</h3>
        <p>${escapeHtml(err.message)}</p>
      </div>
    `;
  } finally {
    state.loading = false;
  }
}

/* ==================== 视频悬停 400ms 静音预览 & 音频黑胶直听 ==================== */
function stopHoverVideo() {
  clearTimeout(hoverVideoTimer);
  hoverVideoTimer = null;
  if (activeHoverVideo) {
    try {
      activeHoverVideo.pause();
      activeHoverVideo.removeAttribute('src');
      activeHoverVideo.load();
    } catch {
      // ignore
    }
    activeHoverVideo.classList.remove('is-playing');
    activeHoverVideo = null;
  }
}

function syncAudioButtonsUI() {
  $$('[data-works-audio-toggle]').forEach((btn) => {
    const id = Number(btn.dataset.worksAudioToggle);
    const active = previewAudioWorkId === id;
    btn.classList.toggle('playing', active);
    if (btn.classList.contains('works-vinyl-play-btn')) {
      btn.classList.toggle('btn-primary', active);
      btn.classList.toggle('btn-ghost-accent', !active);
      btn.textContent = active ? '⏸ 暂停' : '▶ 试听';
    } else {
      btn.classList.toggle('active', active);
      btn.textContent = active ? '⏸ 暂停试听' : '▶ 立即试听';
    }
  });
  $$('.works-card-audio').forEach((card) => {
    const active = Number(card.dataset.workId) === previewAudioWorkId;
    card.classList.toggle('is-playing', active);
    card.querySelector('.works-vinyl-disc')?.classList.toggle('spinning', active);
  });
  drawAllAudioWaveforms();
}

function stopCardAudioPreview() {
  if (previewAudioHandle) {
    const h = previewAudioHandle;
    previewAudioHandle = null;
    releaseActiveMedia(h);
  }
  if (previewAudioEl) {
    try {
      previewAudioEl.pause();
      previewAudioEl.removeAttribute('src');
      previewAudioEl.load();
    } catch {
      // ignore
    }
    previewAudioEl = null;
  }
  if (previewAudioWorkId !== null) {
    previewAudioWorkId = null;
    syncAudioButtonsUI();
  }
}

function handleCardAudioToggle(workId) {
  const work =
    state.items.find((w) => w.id === workId) ||
    state.spotlightItems.find((w) => w.id === workId);
  if (!work) return;

  if (typeof extHooks.onPlayCardAudio === 'function') {
    extHooks.onPlayCardAudio(work);
    return;
  }

  if (previewAudioWorkId === workId) {
    stopCardAudioPreview();
    return;
  }

  stopCardAudioPreview();
  const safeAudioUrl = sanitizeMediaUrl(work.main_media_url);
  if (!safeAudioUrl) {
    showToast('该音频作品暂未关联可试听的媒体文件', 'err');
    return;
  }

  const audio = new Audio(safeAudioUrl);
  const handle = {
    id: `card-audio-${workId}`,
    kind: 'audio',
    pause: () => stopCardAudioPreview(),
    stop: () => stopCardAudioPreview(),
  };

  previewAudioEl = audio;
  previewAudioWorkId = workId;
  previewAudioHandle = handle;
  syncAudioButtonsUI();

  audio.addEventListener('play', () => claimActiveMedia(handle));
  audio.addEventListener('ended', stopCardAudioPreview);
  audio.addEventListener('error', () => {
    stopCardAudioPreview();
    showToast('音频试听加载失败', 'err');
  });
  audio.play().catch(() => {
    stopCardAudioPreview();
  });
}

/* ==================== 作品详情「检视舱 INSPECTION BAY」深链入口 ==================== */
function restoreHashAfterDetailClose() {
  if (!state.activeDetailId) return;
  state.activeDetailId = null;
  if (/^#works\/\d+/.test(window.location.hash)) {
    const targetHash = buildWorksFilterHash();
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
  }
}

export async function openWorkDetailById(workId) {
  const id = Number(workId);
  if (!Number.isInteger(id) || id <= 0) return;

  stopHoverVideo();
  stopCardAudioPreview();
  state.activeDetailId = id;

  const targetHash = `#works/${id}`;
  if (window.location.hash !== targetHash) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
  }

  if (typeof extHooks.onOpenDetail === 'function') {
    await extHooks.onOpenDetail(id, { onClose: restoreHashAfterDetailClose });
    return;
  }

  if (inspectBay) {
    await inspectBay.open(id, { onClose: restoreHashAfterDetailClose });
  }
}

async function loadWorksArcadeBridge() {
  const wrap = $('#worksArcadeStrip');
  const grid = $('#worksArcadeGrid');
  if (!wrap || !grid) return;
  try {
    const data = await api('/api/arcade/games?sort=featured');
    const games = (data.games || []).filter((g) => !g.status || g.status === 'published').slice(0, 3);
    if (!games.length) {
      wrap.style.display = 'none';
      grid.innerHTML = '';
      return;
    }
    wrap.style.display = 'block';
    grid.innerHTML = games
      .map(
        (g) => `
        <button class="works-arcade-card" type="button" data-works-arcade-slug="${escapeHtml(g.slug)}">
          <div class="works-arcade-thumb">
            ${
              g.cover_url
                ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" loading="lazy" decoding="async" />`
                : '<span>🕹</span>'
            }
          </div>
          <div class="works-arcade-info">
            <div class="works-arcade-kicker">INTERACTIVE // 互动游戏</div>
            <strong>${escapeHtml(g.title)}</strong>
            <small>${escapeHtml(g.summary || '点击直达游戏舱开玩')}</small>
          </div>
          <span class="works-arcade-go">PLAY ↗</span>
        </button>
      `
      )
      .join('');
  } catch {
    wrap.style.display = 'none';
    grid.innerHTML = '';
  }
}

/* ==================== 初始化与对外生命周期导出 ==================== */
export async function loadWorks(user, options = {}) {
  const isAdmin = user?.role === 'admin';
  const pubBtn = $('#worksOpenPublishBtn');
  if (pubBtn) pubBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const hadQuery = readFiltersFromHash();
  syncControlsUI();
  if (!hadQuery && !options?.deepLinkId) {
    syncHashWithFilters();
  }

  await Promise.all([fetchWorksPage({ refreshSpotlight: true }), loadWorksArcadeBridge()]);

  if (options?.deepLinkId) {
    await openWorkDetailById(options.deepLinkId);
  }
}

async function handleLikeToggle(id) {
  try {
    const res = await api(`/api/works/${id}/like`, { method: 'POST' });
    $$(`[data-works-like="${id}"]`).forEach((b) => b.classList.add('liked'));
    $$(`[data-like-count="${id}"]`).forEach((c) => {
      c.textContent = String(res.likes);
    });
    for (const list of [state.items, state.spotlightItems]) {
      const item = list.find((w) => w.id === id);
      if (item) {
        item.likes = res.likes;
        item.liked_by_me = true;
      }
    }
  } catch (err) {
    showToast(err.message, 'err');
  }
}

export function initWorks(getUser, deps = {}) {
  getUserFn = getUser;
  moduleDeps = deps || {};
  if (initialized) return;
  initialized = true;

  publishDrawer = createWorksPublishDrawer({
    onSaved: () => {
      state.page = 1;
      fetchWorksPage({ refreshSpotlight: true });
    },
  });

  inspectBay = createWorksInspectBay({
    getUser: () => getUserFn(),
    getOrderedIds: () => state.items.map((w) => w.id),
    switchView: (v) => moduleDeps.switchView?.(v),
    openAuthLoginModal: () => moduleDeps.openAuthLoginModal?.(),
    jumpToTrpgRoom: (rid) => moduleDeps.jumpToTrpgRoom?.(rid),
    onFilterByTag: (tag) => {
      state.tag = String(tag || '').trim().slice(0, 16);
      state.q = '';
      state.page = 1;
      syncControlsUI();
      syncHashWithFilters();
      fetchWorksPage({ refreshSpotlight: true });
    },
    onLikeUpdated: (workId, likes) => {
      for (const list of [state.items, state.spotlightItems]) {
        const item = list.find((w) => w.id === workId);
        if (item) {
          item.likes = likes;
          item.liked_by_me = true;
        }
      }
      $$(`[data-works-like="${workId}"]`).forEach((b) => b.classList.add('liked'));
      $$(`[data-like-count="${workId}"]`).forEach((c) => {
        c.textContent = String(likes);
      });
    },
  });

  // 0. 顶部策展双屏焦点展台交互
  const spotSec = $('#worksSpotlightSection');
  if (spotSec) {
    spotSec.addEventListener('pointerenter', () => {
      spotlightPaused = true;
    });
    spotSec.addEventListener('pointerleave', () => {
      spotlightPaused = false;
    });
    spotSec.addEventListener('click', (e) => {
      const stepBtn = e.target.closest('[data-spot-step]');
      if (stepBtn) {
        e.stopPropagation();
        if (state.spotlightItems.length > 1) {
          const delta = Number(stepBtn.dataset.spotStep) || 1;
          state.spotlightIndex =
            (state.spotlightIndex + delta + state.spotlightItems.length) %
            state.spotlightItems.length;
          renderSpotlight(true);
        }
        return;
      }
      const pickBtn = e.target.closest('[data-spot-pick]');
      if (pickBtn) {
        const idx = Number(pickBtn.dataset.spotPick);
        if (idx >= 0 && idx < state.spotlightItems.length) {
          state.spotlightIndex = idx;
          renderSpotlight(true);
        }
        return;
      }
      const audioBtn = e.target.closest('[data-works-audio-toggle]');
      if (audioBtn) {
        e.stopPropagation();
        handleCardAudioToggle(Number(audioBtn.dataset.worksAudioToggle));
        return;
      }
      const likeBtn = e.target.closest('[data-works-like]');
      if (likeBtn) {
        e.stopPropagation();
        handleLikeToggle(Number(likeBtn.dataset.worksLike));
        return;
      }
      const openBtn = e.target.closest('[data-spot-open]');
      if (openBtn) {
        openWorkDetailById(Number(openBtn.dataset.spotOpen));
      }
    });
    spotSec.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const openEl = e.target.closest('[data-spot-open]');
      if (openEl && !e.target.closest('button')) {
        e.preventDefault();
        openWorkDetailById(Number(openEl.dataset.spotOpen));
      }
    });
  }

  // 1. 成果展示 → 游戏厅轻量互动游戏快捷跳转
  $('#worksArcadeStrip')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-works-arcade-all]')) {
      moduleDeps.switchView?.('arcade');
      return;
    }
    const card = e.target.closest('[data-works-arcade-slug]');
    if (card) {
      const slug = card.dataset.worksArcadeSlug;
      if (moduleDeps.onLaunchGame) moduleDeps.onLaunchGame(slug);
      else moduleDeps.switchView?.('arcade', { arcadeSlug: slug });
    }
  });

  // 2. 五大媒介陈列馆切换
  $('#worksChannelBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-works-kind]');
    if (!btn) return;
    const nextKind = btn.dataset.worksKind || '';
    if (state.kind === nextKind) return;
    state.kind = nextKind;
    state.page = 1;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage({ refreshSpotlight: true });
  });

  // 3. 搜索框（300ms 防抖，支持 #标签 快捷筛选）
  $('#worksSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchDebounceTimer);
    const raw = String(e.target.value || '').trim();
    searchDebounceTimer = setTimeout(() => {
      const hashTagOnly = /^#([\p{L}\p{N}_-]{1,16})$/u.exec(raw);
      if (hashTagOnly) {
        state.tag = hashTagOnly[1];
        state.q = '';
      } else {
        const inlineTag = /(?:^|\s)#([\p{L}\p{N}_-]{1,16})(?=\s|$)/u.exec(raw);
        if (inlineTag) {
          state.tag = inlineTag[1];
          state.q = raw.replace(inlineTag[0], ' ').trim();
        } else {
          if (!raw) state.tag = '';
          state.q = raw;
        }
      }
      state.page = 1;
      syncHashWithFilters();
      fetchWorksPage({ refreshSpotlight: true });
    }, 300);
  });

  // 4. 热门标签芯片点击切换
  $('#worksTagBar')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-works-tag]');
    if (!chip) return;
    const tag = chip.dataset.worksTag || '';
    state.tag = state.tag === tag ? '' : tag;
    state.page = 1;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage({ refreshSpotlight: true });
  });

  // 5. 排序切换
  $('#worksSortCtrl')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-works-sort]');
    if (!btn) return;
    const nextSort = btn.dataset.worksSort;
    if (!VALID_SORTS.has(nextSort) || state.sort === nextSort) return;
    state.sort = nextSort;
    state.page = 1;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage({ refreshSpotlight: false });
  });

  // 6. 每页显示条数切换
  $('#worksPageSizeSelect')?.addEventListener('change', (e) => {
    const nextSize = Number.parseInt(e.target.value, 10);
    if (!VALID_PAGE_SIZES.has(nextSize) || state.pageSize === nextSize) return;
    state.pageSize = nextSize;
    state.page = 1;
    syncHashWithFilters();
    fetchWorksPage({ refreshSpotlight: false });
  });

  // 7. 分页栏点击
  $('#worksPagination')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-works-page]');
    if (!btn || btn.disabled) return;
    const nextPage = Number.parseInt(btn.dataset.worksPage, 10);
    if (!Number.isInteger(nextPage) || nextPage < 1 || nextPage > state.totalPages || nextPage === state.page) {
      return;
    }
    state.page = nextPage;
    syncHashWithFilters();
    fetchWorksPage({ refreshSpotlight: false }).then(() => {
      $('#worksChannelBar')?.scrollIntoView({
        behavior: isLowFxOrReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
    });
  });

  // 8. 站长「+ 发布造物」入口
  const triggerPublish = (presetKind = '') => {
    if (typeof extHooks.onOpenPublish === 'function') {
      extHooks.onOpenPublish({ kind: presetKind });
    } else if (typeof moduleDeps.onOpenPublish === 'function') {
      moduleDeps.onOpenPublish({ kind: presetKind });
    } else if (publishDrawer) {
      publishDrawer.openForCreate({ kind: presetKind });
    }
  };
  $('#worksOpenPublishBtn')?.addEventListener('click', () => triggerPublish(state.kind));

  // 点击页面其他位置收起卡片管理菜单
  document.addEventListener('click', (e) => {
    if (openAdminMenuId !== null && !e.target.closest('.works-card-admin-wrap')) {
      openAdminMenuId = null;
      $$('.works-card-admin-wrap.is-open').forEach((w) => w.classList.remove('is-open'));
    }
  });

  // 9. 网格事件委托：点赞 / 音频试听 / 清空筛选 / 站长管理 / 打开详情
  const grid = $('#worksGrid');
  grid?.addEventListener('click', async (e) => {
    if (e.target.closest('#worksClearFiltersBtn')) {
      state.kind = '';
      state.tag = '';
      state.q = '';
      state.sort = 'latest';
      state.page = 1;
      syncControlsUI();
      syncHashWithFilters();
      fetchWorksPage({ refreshSpotlight: true });
      return;
    }

    const menuTrigger = e.target.closest('[data-works-admin-menu]');
    if (menuTrigger) {
      e.stopPropagation();
      const wid = Number(menuTrigger.dataset.worksAdminMenu);
      openAdminMenuId = openAdminMenuId === wid ? null : wid;
      $$('.works-card-admin-wrap').forEach((wrap) => {
        const btn = wrap.querySelector('[data-works-admin-menu]');
        const active = Number(btn?.dataset.worksAdminMenu) === openAdminMenuId;
        wrap.classList.toggle('is-open', active);
        btn?.setAttribute('aria-expanded', String(active));
      });
      return;
    }

    const adminAct = e.target.closest('[data-works-admin-act]');
    if (adminAct) {
      e.stopPropagation();
      const act = adminAct.dataset.worksAdminAct;
      const wid = Number(adminAct.dataset.workTarget);
      openAdminMenuId = null;
      $$('.works-card-admin-wrap.is-open').forEach((w) => w.classList.remove('is-open'));
      const targetWork = state.items.find((w) => w.id === wid);

      if (act === 'edit') {
        publishDrawer?.openForEdit(wid);
      } else if (act === 'feature' && targetWork) {
        try {
          const nextFeatured = !targetWork.featured;
          await api(`/api/works/${wid}`, {
            method: 'PUT',
            body: JSON.stringify({ featured: nextFeatured }),
          });
          showToast(nextFeatured ? '★ 已设为策展精选' : '已取消精选', 'ok');
          await fetchWorksPage({ refreshSpotlight: true });
        } catch (err) {
          showToast(err.message, 'err');
        }
      } else if (act === 'visibility') {
        try {
          const nextVis = adminAct.dataset.nextVis || 'public';
          await api(`/api/works/${wid}`, {
            method: 'PUT',
            body: JSON.stringify({ visibility: nextVis }),
          });
          showToast('👁 可见性已更新', 'ok');
          await fetchWorksPage({ refreshSpotlight: true });
        } catch (err) {
          showToast(err.message, 'err');
        }
      } else if (act === 'delete') {
        try {
          const res = await api(`/api/works/${wid}`, { method: 'DELETE' });
          await fetchWorksPage({ refreshSpotlight: true });
          showUndoToast('作品', res.undoKind || 'work', res.undoId || wid, () =>
            fetchWorksPage({ refreshSpotlight: true })
          );
        } catch (err) {
          showToast(err.message, 'err');
        }
      }
      return;
    }

    const quickPub = e.target.closest('[data-quick-publish-kind]');
    if (quickPub) {
      triggerPublish(quickPub.dataset.quickPublishKind);
      return;
    }

    const audioBtn = e.target.closest('[data-works-audio-toggle]');
    if (audioBtn) {
      e.stopPropagation();
      handleCardAudioToggle(Number(audioBtn.dataset.worksAudioToggle));
      return;
    }

    const likeBtn = e.target.closest('[data-works-like]');
    if (likeBtn) {
      e.stopPropagation();
      handleLikeToggle(Number(likeBtn.dataset.worksLike));
      return;
    }

    const card = e.target.closest('.works-card[data-work-id]');
    if (card) {
      openWorkDetailById(Number(card.dataset.workId));
    }
  });

  grid?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.works-card[data-work-id]');
    if (!card || e.target.closest('button')) return;
    e.preventDefault();
    openWorkDetailById(Number(card.dataset.workId));
  });

  // 视频卡片悬停 400ms 静音循环预览
  grid?.addEventListener('pointerover', (e) => {
    if (isTouchPrimary() || isLowFxOrReducedMotion()) return;
    const card = e.target.closest('.works-card[data-kind="video"]');
    if (!card || card.contains(e.relatedTarget)) return;
    const video = card.querySelector('video[data-video-src]');
    if (!video || !video.dataset.videoSrc) return;

    stopHoverVideo();
    hoverVideoTimer = setTimeout(() => {
      if (!video.isConnected) return;
      video.src = video.dataset.videoSrc;
      video.muted = true;
      video.loop = true;
      activeHoverVideo = video;
      video
        .play()
        .then(() => {
          video.classList.add('is-playing');
        })
        .catch(() => {
          stopHoverVideo();
        });
    }, 400);
  });

  grid?.addEventListener('pointerout', (e) => {
    const card = e.target.closest('.works-card[data-kind="video"]');
    if (!card || card.contains(e.relatedTarget)) return;
    stopHoverVideo();
  });

  // 主题切换同步重绘波形 Canvas
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if ($('#view-works')?.classList.contains('active')) {
        drawAllAudioWaveforms();
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }
}
