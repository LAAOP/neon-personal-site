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
  image: { code: 'IMG', label: '图像', icon: '🖼' },
  video: { code: 'VID', label: '视频', icon: '🎬' },
  model: { code: '3D', label: '3D 模型', icon: '🧊' },
  audio: { code: 'AUD', label: '音频', icon: '🎵' },
  script: { code: 'DOC', label: '剧本', icon: '📜' },
};

const VALID_KINDS = new Set(['', 'image', 'video', 'model', 'audio', 'script']);
const VALID_SORTS = new Set(['latest', 'featured', 'popular']);

const state = {
  kind: '',
  tag: '',
  q: '',
  sort: 'latest',
  cursor: null,
  hasMore: false,
  loading: false,
  items: [],
  facets: null,
  activeDetailId: null,
};

let initialized = false;
let getUserFn = () => null;
let moduleDeps = {};
let sentinelObserver = null;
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
let draggingFeaturedId = null;

export function openWorksPublishDrawer(options = {}) {
  if (getUserFn()?.role !== 'admin') return;
  if (options?.editId) {
    publishDrawer?.openForEdit(options.editId);
  } else {
    publishDrawer?.openForCreate(options || {});
  }
}

// 供阶段 3（专属媒体详情与卡片音频播放器）与阶段 4（发布抽屉）注入的扩展钩子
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
  if (!Number.isFinite(n) || n <= 0) return '▲ 3D';
  if (n >= 1_000_000) return `▲ ${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `▲ ${Math.round(n / 1_000)}K`;
  return `▲ ${Math.round(n)}`;
}

// 伪随机确定性生成器（保证同一剧本每次渲染的涂黑位置完全一致）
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

/**
 * 机密档案涂黑排版：先严格转义再对确定性随机词段插入 █████ 涂黑条
 */
function buildRedactedExcerptHtml(rawText, workId) {
  const plain = String(rawText || '')
    .replace(/[#>*_`~[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const excerpt = Array.from(plain || '神经档案正文已加密存储，点击展开完整剧本阅读终端。')
    .slice(0, 120)
    .join('');

  // 将中英文按词/短段切片，确保安全转义后再替换涂黑块
  const tokens = excerpt.match(/[\u4e00-\u9fff]{2,4}|[A-Za-z0-9_-]{3,}|[^\u4e00-\u9fffA-Za-z0-9_-]+|./g) || [];
  const rand = mulberry32((Number(workId) || 1) * 2654435761);
  let redactedCount = 0;

  return tokens
    .map((tok, idx) => {
      const candidate = tok.trim().length >= 2 && idx > 1 && idx < tokens.length - 1;
      if (candidate && redactedCount < 4 && rand() < 0.16) {
        redactedCount += 1;
        return '<span class="works-redacted" aria-hidden="true">█████</span>';
      }
      return escapeHtml(tok);
    })
    .join('');
}

/* ==================== URL Hash 筛选状态读写 ==================== */
function readFiltersFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#works?')) return false;
  const qs = h.slice('#works?'.length);
  const params = new URLSearchParams(qs);

  const k = params.get('kind') || '';
  const t = params.get('tag') || '';
  const q = params.get('q') || '';
  const s = params.get('sort') || 'latest';

  state.kind = VALID_KINDS.has(k) ? k : '';
  state.tag = t.trim().slice(0, 16);
  state.q = q.trim().slice(0, 80);
  state.sort = VALID_SORTS.has(s) ? s : 'latest';
  return true;
}

function buildWorksFilterHash() {
  const params = new URLSearchParams();
  if (state.kind) params.set('kind', state.kind);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  if (state.sort && state.sort !== 'latest') params.set('sort', state.sort);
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
}

/* ==================== 顶部统计 & Facets 渲染 ==================== */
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
      statsEl.textContent = `${kinds.all} 件造物 · ${activeKindsCount} 类信号 · ${latestText}`;
    }
  }

  const tagBar = $('#worksTagBar');
  if (tagBar) {
    const tags = facets.tags || [];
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

/* ==================== 骨架屏与三态空状态 ==================== */
function renderSkeletons() {
  const grid = $('#worksGrid');
  if (!grid) return;
  const ratios = ['4/3', '16/9', '1/1', '16/7', '3/4', '4/3', '1/1', '16/9'];
  grid.innerHTML = ratios
    .map(
      (r) => `
      <div class="works-skeleton-card" aria-hidden="true">
        <div class="works-skel-cover" style="aspect-ratio:${r};"></div>
        <div class="works-skel-body">
          <div class="works-skel-line lg"></div>
          <div class="works-skel-line sm"></div>
        </div>
      </div>
    `
    )
    .join('');
  const endEl = $('#worksEndMarker');
  if (endEl) endEl.style.display = 'none';
}

function renderEmptyState() {
  const grid = $('#worksGrid');
  if (!grid) return;
  const hasFilters = Boolean(state.kind || state.tag || state.q);
  const isAdmin = getUserFn()?.role === 'admin';

  if (hasFilters) {
    grid.innerHTML = `
      <div class="cyber-card works-empty-card">
        <div class="works-empty-kicker">CHANNEL // NO_SIGNAL</div>
        <h3>该频道暂无信号</h3>
        <p>当前筛选条件下未检索到匹配的神经造物，可尝试切换分类或重置条件。</p>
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
        <p>选择任意创作媒介开启你的 AI 与原创作品档案库，支持图像、视频、3D 模型、音频与剧本。</p>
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
      <h3>档案库正在同步中…</h3>
      <p>站长的新造物即将上线，稍后回来看看最新生成的赛博影像、模型与剧本。</p>
    </div>
  `;
}

/* ==================== 5 类造物卡片模板渲染 ==================== */
function getCoverAspectRatio(work) {
  if (work.kind === 'video') return '16 / 9';
  if (work.kind === 'model') return '1 / 1';
  if (work.kind === 'audio') return '16 / 7';
  if (work.kind === 'script') return '3 / 4';
  if (work.width > 0 && work.height > 0) {
    const clamped = Math.min(16 / 9, Math.max(3 / 4, work.width / work.height));
    return clamped.toFixed(3);
  }
  return '4 / 3';
}

function buildTopRightMeta(work) {
  if (work.kind === 'video' || work.kind === 'audio') {
    const dur = formatDuration(work.duration_sec);
    return dur ? `<span class="works-corner-meta">${escapeHtml(dur)}</span>` : '';
  }
  if (work.kind === 'model') {
    const poly =
      work.stats?.triangles ?? work.stats?.polycount ?? work.gen_meta?.polycount ?? 0;
    return `<span class="works-corner-meta">${escapeHtml(formatPolycount(poly))}</span>`;
  }
  if (work.kind === 'script') {
    const mins = Number(work.stats?.readingMinutes) || 1;
    return `<span class="works-corner-meta">≈${mins} min</span>`;
  }
  return '';
}

function buildCoverInnerHtml(work) {
  const safeTitle = escapeHtml(work.title);
  const safeCover = escapeHtml(sanitizeMediaUrl(work.cover_url));
  const safeThumb = escapeHtml(sanitizeMediaUrl(work.thumb_url));
  const safeMain = escapeHtml(sanitizeMediaUrl(work.main_media_url));

  if (work.kind === 'audio') {
    const isPlayingThis = previewAudioWorkId === work.id;
    return `
      <div class="works-audio-stage">
        ${safeCover ? `<img class="works-audio-bg" src="${safeCover}" alt="" loading="lazy" decoding="async" />` : ''}
        <canvas
          class="works-audio-wave"
          data-wave-work-id="${work.id}"
          width="380"
          height="160"
          aria-hidden="true"
        ></canvas>
        <button
          class="works-audio-play-btn ${isPlayingThis ? 'playing' : ''}"
          data-works-audio-toggle="${work.id}"
          type="button"
          aria-label="${isPlayingThis ? '暂停试听' : '试听音频'}"
        >
          ${isPlayingThis ? '⏸ 暂停' : '▶ 试听'}
        </button>
      </div>
    `;
  }

  if (work.kind === 'script' && !safeCover) {
    const fileCode = `CLASSIFIED // FILE-${String(work.id).padStart(4, '0')}`;
    const excerptHtml = buildRedactedExcerptHtml(work.body_excerpt || work.summary, work.id);
    return `
      <div class="works-script-dossier">
        <div class="works-dossier-head">${fileCode}</div>
        <div class="works-dossier-title">${safeTitle}</div>
        <p class="works-dossier-excerpt">${excerptHtml}</p>
        <div class="works-dossier-foot">CLEARANCE: PUBLIC_ARCHIVE</div>
      </div>
    `;
  }

  if (work.kind === 'video') {
    return `
      ${
        safeCover
          ? `<img class="works-cover-img" src="${safeCover}" alt="${safeTitle}" loading="lazy" decoding="async" />`
          : `<div class="works-cover-placeholder"><span>🎬 VIDEO SIGNAL</span></div>`
      }
      ${
        safeMain
          ? `<video class="works-hover-video" muted loop playsinline preload="none" data-video-src="${safeMain}"></video>`
          : ''
      }
      <span class="works-video-play-ind" aria-hidden="true">▶</span>
    `;
  }

  if (work.kind === 'model') {
    return `
      ${
        safeCover
          ? `<img class="works-cover-img" src="${safeCover}" alt="${safeTitle}" loading="lazy" decoding="async" />`
          : `<div class="works-cover-placeholder"><span>🧊 3D MESH ARCHIVE</span></div>`
      }
      <div class="works-model-scan" aria-hidden="true"></div>
    `;
  }

  // 默认：图像（或带封面的剧本）——首屏网格强制优先加载 640px thumb 缩略图，原图仅在检视舱渐进加载
  const gridImgSrc = safeThumb || safeCover;
  if (gridImgSrc) {
    return `<img class="works-cover-img" src="${gridImgSrc}" alt="${safeTitle}" loading="lazy" decoding="async" />`;
  }
  return `<div class="works-cover-placeholder"><span>${KIND_META[work.kind]?.icon || '🧬'} ARCHIVE</span></div>`;
}

function renderWorkCardHtml(work, displayIdx, isFeaturedCard) {
  const isAdmin = getUserFn()?.role === 'admin';
  const meta = KIND_META[work.kind] || KIND_META.image;
  const seqStr = `${meta.code} // ${String(displayIdx).padStart(2, '0')}`;
  const ratio = getCoverAspectRatio(work);
  const topRight = buildTopRightMeta(work);

  const visBadge =
    isAdmin && work.visibility === 'private'
      ? '<span class="works-vis-badge is-private" title="仅站长可见">🔒 私密</span>'
      : isAdmin && work.visibility === 'unlisted'
        ? '<span class="works-vis-badge is-unlisted" title="凭链接可见">🔗 不公开</span>'
        : '';

  const adminMenuOpen = isAdmin && openAdminMenuId === work.id;
  const nextVisMap = { public: 'unlisted', unlisted: 'private', private: 'public' };
  const nextVisLabel = {
    public: '🔗 切换为仅链接可见',
    unlisted: '🔒 切换为私密',
    private: '🌐 切换为公开',
  };
  const curVis = work.visibility || 'public';

  const adminControlsHtml = isAdmin
    ? `
      <div class="works-card-admin-wrap ${adminMenuOpen ? 'is-open' : ''}">
        ${
          isFeaturedCard
            ? `<span class="works-featured-drag-pill" title="拖拽调整精选展示顺序">⋮⋮ 精选排序</span>`
            : ''
        }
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
    `
    : '';

  return `
    <article
      class="cyber-card works-card ${isFeaturedCard ? 'works-card-featured' : ''} ${isAdmin && isFeaturedCard ? 'works-card-draggable' : ''}"
      data-work-id="${work.id}"
      data-kind="${escapeHtml(work.kind)}"
      ${isAdmin && isFeaturedCard ? 'draggable="true"' : ''}
      tabindex="0"
      role="button"
      aria-label="查看造物：${escapeHtml(work.title)}"
    >
      ${adminControlsHtml}
      <div class="works-cover" style="aspect-ratio:${ratio};">
        ${buildCoverInnerHtml(work)}

        <div class="works-cover-top">
          <span class="works-corner-id">${seqStr}</span>
          ${topRight}
        </div>

        <div class="works-cover-br">
          ${work.kind === 'model' ? '<span class="works-model-hint">⟳ 3D</span>' : ''}
          ${
            work.is_ai_generated
              ? '<span class="works-ai-badge" title="依据《人工智能生成合成内容标识办法》显式标识">AI 生成</span>'
              : ''
          }
        </div>
      </div>

      <div class="works-card-foot">
        <div class="works-card-title-row">
          <h3 class="works-card-title" title="${escapeHtml(work.title)}">${escapeHtml(work.title)}</h3>
          ${visBadge}
        </div>

        <div class="works-card-meta-row">
          <div class="works-card-meta-left">
            ${work.ai_tool ? `<span class="works-tool-chip">${escapeHtml(work.ai_tool)}</span>` : ''}
            ${timeTagHtml(work.created_at)}
          </div>
          <button
            class="works-like-btn ${work.liked_by_me ? 'liked' : ''}"
            data-works-like="${work.id}"
            type="button"
            aria-label="点赞该作品"
          >
            ♥ <span data-like-count="${work.id}">${work.likes || 0}</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

/* ==================== 音频卡片 Canvas 波形绘制（无音频解码开销） ==================== */
function parseWaveformPeaks(rawJson, workId, bars = 44) {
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
    return Math.min(0.95, Math.max(0.14, 0.18 + env * 0.55 + rand() * 0.28));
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
    const waveColor = style.getPropertyValue('--kind-color').trim() || style.getPropertyValue('--c-highlight').trim();
    const accentColor = style.getPropertyValue('--c-primary').trim();
    const borderColor = style.getPropertyValue('--border-subtle').trim();

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // 基准中线
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(14, h / 2);
    ctx.lineTo(w - 14, h / 2);
    ctx.stroke();

    const peaks = parseWaveformPeaks(work.waveform_json, workId, 46);
    const padX = 16;
    const usableW = w - padX * 2;
    const step = usableW / peaks.length;
    const barW = Math.max(3, step * 0.58);
    const maxHalfH = h * 0.4;

    for (let i = 0; i < peaks.length; i++) {
      const amp = peaks[i] * maxHalfH;
      const x = padX + i * step;
      ctx.fillStyle = i % 7 === 0 ? accentColor : waveColor;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x, h / 2 - amp, barW, amp * 2);
    }
    ctx.globalAlpha = 1;
  }
}

function getOrderedWorks() {
  const featuredItems = state.items.filter((w) => w.featured).slice(0, 3);
  const featuredIdSet = new Set(featuredItems.map((w) => w.id));
  const normalItems = state.items.filter((w) => !featuredIdSet.has(w.id));
  return { ordered: [...featuredItems, ...normalItems], featuredIdSet };
}

/* ==================== 卡片渲染编排（含最多 3 张精选 2×2 大卡） ==================== */
function renderGrid(reset = true) {
  const grid = $('#worksGrid');
  if (!grid) return;

  if (!state.items.length) {
    renderEmptyState();
    const endEl = $('#worksEndMarker');
    if (endEl) endEl.style.display = 'none';
    return;
  }

  // 精选带：最多 3 张 featured=1 的作品在网格顶部以 2×2 大卡展示
  const { ordered, featuredIdSet } = getOrderedWorks();

  const html = ordered
    .map((w, idx) => renderWorkCardHtml(w, idx + 1, featuredIdSet.has(w.id)))
    .join('');

  if (reset || true) {
    // 保持精选带始终置顶且序号连贯，整批重绘安全清晰
    grid.innerHTML = html;
  }

  drawAllAudioWaveforms();

  const endEl = $('#worksEndMarker');
  if (endEl) {
    endEl.style.display = !state.hasMore && state.items.length > 0 ? 'inline-block' : 'none';
  }
}

/* ==================== 数据加载与游标分页 ==================== */
async function fetchWorksPage(reset = true) {
  if (state.loading) return;
  if (!reset && !state.hasMore) return;

  state.loading = true;
  if (reset) {
    state.cursor = null;
    state.hasMore = false;
    state.items = [];
    stopHoverVideo();
    renderSkeletons();
  }

  const params = new URLSearchParams();
  if (state.kind) params.set('kind', state.kind);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  params.set('sort', state.sort);
  params.set('limit', '24');
  if (!reset && state.cursor) {
    params.set('cursor', state.cursor);
  }

  try {
    const data = await api(`/api/works?${params.toString()}`);
    const incoming = data.works || [];
    state.items = reset ? incoming : [...state.items, ...incoming];
    state.cursor = data.nextCursor || null;
    state.hasMore = Boolean(data.hasMore);

    if (data.facets) {
      renderFacetsAndStats(data.facets);
    }
    renderGrid(reset);
  } catch (err) {
    showToast(`加载成果档案失败：${err.message}`, 'err');
    if (reset) {
      $('#worksGrid').innerHTML = `
        <div class="cyber-card works-empty-card">
          <h3>档案节点暂时不可达</h3>
          <p>${escapeHtml(err.message)}</p>
        </div>
      `;
    }
  } finally {
    state.loading = false;
  }
}

/* ==================== 视频悬停 400ms 静音预览 & 轻量音频试听 ==================== */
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
    const prevBtn = $(`[data-works-audio-toggle="${previewAudioWorkId}"]`);
    if (prevBtn) {
      prevBtn.classList.remove('playing');
      prevBtn.textContent = '▶ 试听';
    }
    previewAudioWorkId = null;
  }
}

function handleCardAudioToggle(workId) {
  const work = state.items.find((w) => w.id === workId);
  if (!work) return;

  // 优先委托给自定义钩子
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
  const btn = $(`[data-works-audio-toggle="${workId}"]`);
  if (btn) {
    btn.classList.add('playing');
    btn.textContent = '⏸ 暂停';
  }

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

  // 若携带查询参数（如刷新 #works?kind=model&tag=赛博），先恢复筛选状态；否则将当前筛选写回 URL
  const hadQuery = readFiltersFromHash();
  syncControlsUI();
  if (!hadQuery && !options?.deepLinkId) {
    syncHashWithFilters();
  }

  await Promise.all([fetchWorksPage(true), loadWorksArcadeBridge()]);

  if (options?.deepLinkId) {
    await openWorkDetailById(options.deepLinkId);
  }
}

export function initWorks(getUser, deps = {}) {
  getUserFn = getUser;
  moduleDeps = deps || {};
  if (initialized) return;
  initialized = true;

  publishDrawer = createWorksPublishDrawer({
    onSaved: () => {
      fetchWorksPage(true);
    },
  });

  inspectBay = createWorksInspectBay({
    getUser: () => getUserFn(),
    getOrderedIds: () => getOrderedWorks().ordered.map((w) => w.id),
    switchView: (v) => moduleDeps.switchView?.(v),
    openAuthLoginModal: () => moduleDeps.openAuthLoginModal?.(),
    jumpToTrpgRoom: (rid) => moduleDeps.jumpToTrpgRoom?.(rid),
    onFilterByTag: (tag) => {
      state.tag = String(tag || '').trim().slice(0, 16);
      state.q = '';
      syncControlsUI();
      syncHashWithFilters();
      fetchWorksPage(true);
    },
    onLikeUpdated: (workId, likes) => {
      const item = state.items.find((w) => w.id === workId);
      if (item) {
        item.likes = likes;
        item.liked_by_me = true;
      }
      const btn = $(`[data-works-like="${workId}"]`);
      if (btn) btn.classList.add('liked');
      const cnt = $(`[data-like-count="${workId}"]`);
      if (cnt) cnt.textContent = String(likes);
    },
  });

  // 0. 成果展示 → 游戏厅轻量互动游戏快捷跳转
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

  // 1. 分类频道切换
  $('#worksChannelBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-works-kind]');
    if (!btn) return;
    const nextKind = btn.dataset.worksKind || '';
    if (state.kind === nextKind) return;
    state.kind = nextKind;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage(true);
  });

  // 2. 搜索框（300ms 防抖，支持 #标签 快捷筛选）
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
      syncHashWithFilters();
      fetchWorksPage(true);
    }, 300);
  });

  // 3. 热门标签芯片点击切换
  $('#worksTagBar')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-works-tag]');
    if (!chip) return;
    const tag = chip.dataset.worksTag || '';
    state.tag = state.tag === tag ? '' : tag;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage(true);
  });

  // 4. 排序切换
  $('#worksSortCtrl')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-works-sort]');
    if (!btn) return;
    const nextSort = btn.dataset.worksSort;
    if (!VALID_SORTS.has(nextSort) || state.sort === nextSort) return;
    state.sort = nextSort;
    syncControlsUI();
    syncHashWithFilters();
    fetchWorksPage(true);
  });

  // 5. 站长「+ 发布造物」入口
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

  // 6. 网格事件委托：点赞 / 音频试听 / 清空筛选 / 快捷发布 / 打开详情
  const grid = $('#worksGrid');
  grid?.addEventListener('click', async (e) => {
    if (e.target.closest('#worksClearFiltersBtn')) {
      state.kind = '';
      state.tag = '';
      state.q = '';
      state.sort = 'latest';
      syncControlsUI();
      syncHashWithFilters();
      fetchWorksPage(true);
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
          showToast(nextFeatured ? '★ 已设为精选大卡' : '已取消精选', 'ok');
          await fetchWorksPage(true);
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
          await fetchWorksPage(true);
        } catch (err) {
          showToast(err.message, 'err');
        }
      } else if (act === 'delete') {
        try {
          const res = await api(`/api/works/${wid}`, { method: 'DELETE' });
          await fetchWorksPage(true);
          showUndoToast('作品', res.undoKind || 'work', res.undoId || wid, () => fetchWorksPage(true));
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
      const id = Number(likeBtn.dataset.worksLike);
      try {
        const res = await api(`/api/works/${id}/like`, { method: 'POST' });
        likeBtn.classList.add('liked');
        const cntEl = likeBtn.querySelector(`[data-like-count="${id}"]`);
        if (cntEl) cntEl.textContent = String(res.likes);
        const item = state.items.find((w) => w.id === id);
        if (item) {
          item.likes = res.likes;
          item.liked_by_me = true;
        }
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const card = e.target.closest('.works-card[data-work-id]');
    if (card) {
      openWorkDetailById(Number(card.dataset.workId));
    }
  });

  // 键盘 Enter / Space 打开卡片详情
  grid?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.works-card[data-work-id]');
    if (!card || e.target.closest('button')) return;
    e.preventDefault();
    openWorkDetailById(Number(card.dataset.workId));
  });

  // 视频卡片悬停 400ms 后懒加载并静音循环播放（触屏、低霓虹与减少动画模式下关闭）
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

  // 精选作品拖拽排序（仅站长，调用 PUT /api/works/reorder）
  grid?.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.works-card-featured.works-card-draggable');
    if (!card || getUserFn()?.role !== 'admin') return;
    draggingFeaturedId = Number(card.dataset.workId);
    card.classList.add('is-dragging-card');
    e.dataTransfer?.setData('text/plain', String(draggingFeaturedId));
  });

  grid?.addEventListener('dragover', (e) => {
    if (!draggingFeaturedId) return;
    const card = e.target.closest('.works-card-featured.works-card-draggable');
    if (!card || Number(card.dataset.workId) === draggingFeaturedId) return;
    e.preventDefault();
    card.classList.add('is-drop-card');
  });

  grid?.addEventListener('dragleave', (e) => {
    e.target.closest('.works-card-featured')?.classList.remove('is-drop-card');
  });

  grid?.addEventListener('drop', async (e) => {
    if (!draggingFeaturedId) return;
    const targetCard = e.target.closest('.works-card-featured.works-card-draggable');
    if (!targetCard) return;
    e.preventDefault();
    targetCard.classList.remove('is-drop-card');
    const targetId = Number(targetCard.dataset.workId);
    const sourceId = draggingFeaturedId;
    draggingFeaturedId = null;
    if (!targetId || targetId === sourceId) return;

    const featuredIds = state.items.filter((w) => w.featured).map((w) => w.id);
    const fromIdx = featuredIds.indexOf(sourceId);
    const toIdx = featuredIds.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;

    featuredIds.splice(fromIdx, 1);
    featuredIds.splice(toIdx, 0, sourceId);

    try {
      await api('/api/works/reorder', {
        method: 'PUT',
        body: JSON.stringify({ ids: featuredIds }),
      });
      showToast('✅ 精选作品排序已保存', 'ok');
      await fetchWorksPage(true);
    } catch (err) {
      showToast(`保存排序失败：${err.message}`, 'err');
    }
  });

  grid?.addEventListener('dragend', () => {
    draggingFeaturedId = null;
    $$('.works-card.is-dragging-card, .works-card.is-drop-card').forEach((el) => {
      el.classList.remove('is-dragging-card', 'is-drop-card');
    });
  });

  // 7. 底部 IntersectionObserver 自动加载下一页
  const sentinel = $('#worksScrollSentinel');
  if (sentinel && typeof IntersectionObserver !== 'undefined') {
    sentinelObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((en) => en.isIntersecting) && state.hasMore && !state.loading) {
          if ($('#view-works')?.classList.contains('active')) {
            fetchWorksPage(false);
          }
        }
      },
      { rootMargin: '220px 0px' }
    );
    sentinelObserver.observe(sentinel);
  }

  // 9. 监听 NETRUNNER / OVERDRIVE 主题切换，同步重绘音频波形 Canvas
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
