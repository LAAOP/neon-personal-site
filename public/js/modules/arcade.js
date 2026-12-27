import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  setNotice,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import {
  duckAmbientForMedia,
  pauseParticlesForModal,
  restoreAmbientAfterMedia,
  resumeParticlesAfterModal,
} from './fx.js';
import { pauseHomeHudLoop, resumeHomeHudLoop } from './home/index.js';
import { getPomodoroStatus } from './todos.js';
import { createGameBridge } from './arcade-bridge.js';
import { reportArcadeError } from './telemetry.js';

const RECENT_STORAGE_KEY = 'neon_arcade_recent';
const GUEST_NICK_KEY = 'neon_arcade_guest_nick';
const PAGE_SIZE_STORAGE_KEY = 'neon_arcade_page_size';
const VALID_PAGE_SIZES = [8, 12, 20];
const MAX_VISIBLE_GENRES = 7;
const MAX_VISIBLE_HOT_TAGS = 10;

const GENRE_META = [
  { id: '', label: '全部' },
  { id: 'board', label: '棋类对战', icon: '♟' },
  { id: 'card', label: '牌类桌游', icon: '🃏' },
  { id: 'party', label: '派对聚会', icon: '🎉' },
  { id: 'puzzle', label: '益智解谜', icon: '🧩' },
  { id: 'arcade', label: '街机经典', icon: '🕹' },
  { id: 'action', label: '动作射击', icon: '⚔' },
  { id: 'strategy', label: '策略塔防', icon: '🏰' },
  { id: 'casual', label: '轻松休闲', icon: '☕' },
  { id: 'rpg', label: '角色冒险', icon: '🗡' },
  { id: 'text', label: '文字剧情', icon: '📜' },
  { id: 'racing', label: '竞速体育', icon: '🏎' },
  { id: 'music', label: '音乐节奏', icon: '🎵' },
  { id: 'sim', label: '模拟经营', icon: '🏗' },
  { id: 'coop', label: '合作闯关', icon: '🤝' },
  { id: 'experimental', label: '实验工具', icon: '🧪' },
];

const GENRE_LABELS = Object.fromEntries(GENRE_META.filter((g) => g.id).map((g) => [g.id, g.label]));
const GENRE_ICONS = Object.fromEntries(GENRE_META.filter((g) => g.id).map((g) => [g.id, g.icon || '']));

const ASPECT_CSS_MAP = {
  '16:9': '16 / 9',
  '4:3': '4 / 3',
  '1:1': '1 / 1',
  '9:16': '9 / 16',
};

let initialized = false;
let getUserFn = () => null;
let depsRef = {};
let adminDrawerHandler = null;

// 大厅状态（Steam 商店风）
let allGamesCache = [];
let filteredGamesCache = [];
let featuredGamesCache = [];
let liveRoomsCache = [];
let activeGenre = '';
let activePlayersMode = 'all';
let activeTag = '';
let activeCreator = '';
let searchQuery = '';
let activeSort = 'popular';
let searchTimer = null;
let createRoomSelectedPlayers = 2;
let featuredIndex = 0;
let featuredTimer = null;
let featuredPaused = false;
let previewSlug = '';
let expandedRowSlug = '';
let currentPage = 1;
let pageSize = (() => {
  try {
    const saved = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return VALID_PAGE_SIZES.includes(saved) ? saved : 8;
  } catch {
    return 8;
  }
})();
let showAllGenres = false;
let showAllHotTags = false;

// 联机房间运行态（关闭游戏舱时必定彻底释放）
let isRoomMode = false;
let activeRoomCode = '';
let activeRoomState = null; // { room, snapshot }
let activeRoomSse = null;
let roomHadDisconnect = false;
let activeMpFinishResult = null;

// 游戏舱运行态（严格保证进出 20 次零内存与监听泄漏）
let playerOpen = false;
let activeGame = null;
let activeDetail = null;
let activeBridge = null;
let activeIframe = null;
let isGamePaused = false;
let isGameMuted = false;
let isGameOver = false;
let isGameReady = false;
let infoCollapsed = false;
let gamepadHiddenByUser = false;
let rotateHintDismissed = false;
let activeLbRange = 'all';
let activeSideTab = 'info';
let activeAchievements = [];
let dailyChallengeCache = null;
let activeDailyContext = null; // { available: true, date, seed, week } | null
let bootTimer = null;
let bootProgress = 0;
let scoreAnimRaf = null;
let lastGameOverInfo = null;
let lastSubmittedRank = null;
let activeVpadPointers = new Map();

// 仅在游戏舱打开期间挂载的全局监听引用，关闭时必定解绑
let boundPlayerKeydown = null;
let boundPlayerResize = null;

export function registerArcadeAdminHandler(handlerFn) {
  adminDrawerHandler = typeof handlerFn === 'function' ? handlerFn : null;
}

function getRecentPlayed() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || '[]');
    return Array.isArray(arr) ? arr.slice(0, 4) : [];
  } catch {
    return [];
  }
}

function recordRecentPlayed(slug) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return;
  const next = [{ slug: clean, playedAt: Date.now() }, ...getRecentPlayed().filter((r) => r.slug !== clean)].slice(0, 4);
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

function isCoarseTouchDevice() {
  return Boolean(
    window.matchMedia?.('(hover: none) and (pointer: coarse)').matches
  );
}

/* ==================== 1. 大厅渲染与筛选（Steam 商店风格） ==================== */

function getGameCreator(g) {
  return String(g?.creator || g?.ai_credit || 'Gemini').trim() || 'Gemini';
}

function getPlayersDisplayText(g) {
  const mode = g?.multiplayer_mode || 'solo';
  const minP = Number(g?.min_players || 1);
  const maxP = Number(g?.max_players || 1);
  if (mode === 'online') {
    return g.fixed_players ? `固定 ${maxP} 人联机` : `${Math.max(2, minP)}–${Math.max(2, maxP)} 人联机`;
  }
  if (mode === 'both') {
    return g.fixed_players ? `单人 / ${maxP}人联机` : `单人 / ${Math.max(2, minP)}–${Math.max(2, maxP)}人联机`;
  }
  if (mode === 'local') {
    return maxP > 1 ? `本地 ${minP}–${maxP} 人` : '单人游玩';
  }
  return '单人游玩';
}

function getMultiplayerBadgeText(g) {
  if (g.multiplayer_mode !== 'online' && g.multiplayer_mode !== 'both') return '';
  if (g.fixed_players) return `🌐 固定${Number(g.max_players || 2)}人`;
  return `🌐 ${Number(g.min_players || 2)}–${Number(g.max_players || 4)}人`;
}

function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

function stopFeaturedAutoplay() {
  if (featuredTimer) {
    clearInterval(featuredTimer);
    featuredTimer = null;
  }
}

function startFeaturedAutoplay() {
  stopFeaturedAutoplay();
  if (featuredGamesCache.length <= 1 || featuredPaused || playerOpen || prefersReducedMotionOrLowFx()) {
    return;
  }
  featuredTimer = setInterval(() => {
    const viewEl = $('#view-arcade');
    if (featuredPaused || playerOpen || !viewEl?.classList.contains('active') || document.hidden) {
      return;
    }
    featuredIndex = (featuredIndex + 1) % featuredGamesCache.length;
    renderFeaturedStage(false);
  }, 6000);
}

function computeFeaturedTop5(games) {
  const published = games.filter((g) => !g.status || g.status === 'published');
  const pool = published.length ? published : games;
  return [...pool]
    .sort((a, b) => {
      const playDiff = Number(b.play_count || 0) - Number(a.play_count || 0);
      if (playDiff !== 0) return playDiff;
      const featDiff = Number(b.featured || 0) - Number(a.featured || 0);
      if (featDiff !== 0) return featDiff;
      const orderDiff = Number(a.sort_order ?? 100) - Number(b.sort_order ?? 100);
      if (orderDiff !== 0) return orderDiff;
      return Number(b.id || 0) - Number(a.id || 0);
    })
    .slice(0, 5);
}

function renderFeaturedStage(restartTimer = true) {
  const stage = $('#arcadeFeaturedStage');
  if (!stage) return;

  if (!featuredGamesCache.length) {
    stage.style.display = 'none';
    stage.innerHTML = '';
    stopFeaturedAutoplay();
    return;
  }

  if (featuredIndex < 0 || featuredIndex >= featuredGamesCache.length) {
    featuredIndex = 0;
  }

  const g = featuredGamesCache[featuredIndex];
  const rankNo = featuredIndex + 1;
  const creator = getGameCreator(g);
  const playersText = getPlayersDisplayText(g);
  const mpBadge = getMultiplayerBadgeText(g);
  const isOnlineOnly = g.multiplayer_mode === 'online';
  const canOnline = g.multiplayer_mode === 'online' || g.multiplayer_mode === 'both';
  const tags = Array.isArray(g.tags) ? g.tags : [];
  const topScoreText = g.topScore ? `🏆 榜首 ${g.topScore.score} ${g.score_label || '分'}` : '';

  const coverHtml = g.cover_url
    ? `<img class="arcade-hero-img" src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" decoding="async" />`
    : `
      <div class="arcade-cover-placeholder arcade-hero-placeholder">
        <span class="arcade-placeholder-code">MOST PLAYED // #0${rankNo}</span>
        <strong>${escapeHtml(g.title)}</strong>
      </div>
    `;

  const tagsHtml = tags
    .map(
      (t) =>
        `<button class="arcade-tag-chip" type="button" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    )
    .join('');

  const thumbsHtml = featuredGamesCache
    .map((item, idx) => {
      const activeCls = idx === featuredIndex ? 'active' : '';
      return `
        <button class="arcade-hero-thumb ${activeCls}" type="button" data-hero-thumb-idx="${idx}" aria-label="切换到第 ${idx + 1} 个精选：${escapeHtml(item.title)}" aria-pressed="${idx === featuredIndex}">
          <div class="arcade-hero-thumb-media">
            ${
              item.cover_url
                ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.title)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">🕹</span>`
            }
            <span class="arcade-hero-thumb-rank">#${idx + 1}</span>
          </div>
          <span class="arcade-hero-thumb-title">${escapeHtml(item.title)}</span>
        </button>
      `;
    })
    .join('');

  stage.style.display = 'block';
  stage.innerHTML = `
    <div class="arcade-featured-head">
      <div class="arcade-sub-kicker">MOST PLAYED // 最常玩精选</div>
      <div class="arcade-featured-meta-right">
        <span class="arcade-featured-hint">悬停大封面查看玩法详情</span>
        <span class="arcade-featured-counter">${String(rankNo).padStart(2, '0')} / ${String(featuredGamesCache.length).padStart(2, '0')}</span>
      </div>
    </div>

    <div class="arcade-hero-viewport" tabindex="0" data-hero-slug="${escapeHtml(g.slug)}" data-mp-mode="${escapeHtml(g.multiplayer_mode || 'solo')}">
      ${coverHtml}
      <div class="arcade-hero-vignette" aria-hidden="true"></div>
      <span class="arcade-hud-corner tl" aria-hidden="true"></span>
      <span class="arcade-hud-corner tr" aria-hidden="true"></span>
      <span class="arcade-hud-corner bl" aria-hidden="true"></span>
      <span class="arcade-hud-corner br" aria-hidden="true"></span>

      ${
        featuredGamesCache.length > 1
          ? `
            <button class="arcade-hero-nav prev" type="button" data-hero-step="-1" aria-label="上一款精选游戏">‹</button>
            <button class="arcade-hero-nav next" type="button" data-hero-step="1" aria-label="下一款精选游戏">›</button>
          `
          : ''
      }

      <!-- 默认极简角标：不遮挡大封面画面 -->
      <div class="arcade-hero-minimal">
        <div class="arcade-hero-minimal-badges">
          <span class="arcade-rank-pill">🔥 最常玩 #${rankNo}</span>
          ${mpBadge ? `<span class="arcade-hero-mp-pill">${escapeHtml(mpBadge)}</span>` : ''}
          <span class="arcade-hero-play-pill">▶ ${Number(g.play_count || 0)} 次游玩</span>
        </div>
        <h3 class="arcade-hero-minimal-title">${escapeHtml(g.title)}</h3>
      </div>

      <!-- 悬停 / 聚焦浮现的赛博毛玻璃详情层 -->
      <div class="arcade-hero-hover-card">
        <div class="arcade-hero-hover-top">
          <span class="arcade-rank-pill">🔥 最常玩 #${rankNo}</span>
          <span class="arcade-hero-genre-tag">${escapeHtml(GENRE_LABELS[g.genre] || g.genre)}</span>
          <button class="arcade-creator-chip" type="button" data-filter-creator="${escapeHtml(creator)}" title="按创建者筛选">✦ 创建者：${escapeHtml(creator)}</button>
        </div>
        <div class="arcade-hero-hover-title-block">
          <h3 class="arcade-hero-hover-title">${escapeHtml(g.title)}</h3>
          ${g.subtitle_en ? `<span class="arcade-hero-subtitle-en">${escapeHtml(g.subtitle_en)}</span>` : ''}
        </div>
        <p class="arcade-hero-hover-summary">${escapeHtml(g.summary || '点击立即进入赛博机台开玩！')}</p>
        ${tagsHtml ? `<div class="arcade-hero-hover-tags">${tagsHtml}</div>` : ''}
        <div class="arcade-hero-hover-stats">
          <span>👥 ${escapeHtml(playersText)}</span>
          <span>▶ ${Number(g.play_count || 0)} 次游玩</span>
          ${topScoreText ? `<span>${escapeHtml(topScoreText)}</span>` : ''}
        </div>
        <div class="arcade-hero-hover-actions">
          ${
            isOnlineOnly
              ? `<button class="btn btn-primary btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 开设联机房</button>`
              : `
                <button class="btn btn-primary btn-sm" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 立即开玩</button>
                ${canOnline ? `<button class="btn btn-ghost-accent btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 开设联机房</button>` : ''}
              `
          }
        </div>
      </div>
    </div>

    <!-- 触屏 / 手机端常驻简洁信息条 -->
    <div class="arcade-hero-touch-bar">
      <div class="arcade-hero-touch-info">
        <div class="arcade-hero-touch-head">
          <strong>${escapeHtml(g.title)}</strong>
          <button class="arcade-creator-chip" type="button" data-filter-creator="${escapeHtml(creator)}">✦ ${escapeHtml(creator)}</button>
        </div>
        <p>${escapeHtml(g.summary || '点击立即开玩')}</p>
      </div>
      <div class="arcade-hero-touch-actions">
        ${
          isOnlineOnly
            ? `<button class="btn btn-ghost-accent btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>`
            : `
              <button class="btn btn-ghost-accent btn-sm" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>
              ${canOnline ? `<button class="btn btn-ghost btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>` : ''}
            `
        }
      </div>
    </div>

    <!-- 底部 5 张迷你封面缩略图条 -->
    ${featuredGamesCache.length > 1 ? `<div class="arcade-hero-thumbs">${thumbsHtml}</div>` : ''}
  `;

  if (restartTimer) {
    startFeaturedAutoplay();
  }
}

function renderSortTabs() {
  $$('#arcadeSortTabs [data-arcade-sort]').forEach((btn) => {
    const isAct = btn.dataset.arcadeSort === activeSort;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

function renderPlayersModeBar() {
  $$('#arcadePlayersModeBar [data-arcade-players]').forEach((btn) => {
    const isAct = btn.dataset.arcadePlayers === activePlayersMode;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

function renderGenreBar() {
  const bar = $('#arcadeGenreBar');
  if (!bar) return;

  const countsByGenre = {};
  for (const g of allGamesCache) {
    const k = String(g.genre || 'arcade').trim().toLowerCase();
    countsByGenre[k] = (countsByGenre[k] || 0) + 1;
  }

  // 动态按“当前有游戏”的分类自动生长，按游戏数降序排列；确保已选分类始终可见
  const activeCatalog = GENRE_META.filter((m) => m.id).filter(
    (m) => (countsByGenre[m.id] || 0) > 0 || activeGenre === m.id
  );
  // 若有未来扩展出的自定义 genre 也自动纳入
  for (const k of Object.keys(countsByGenre)) {
    if (!activeCatalog.some((m) => m.id === k)) {
      activeCatalog.push({ id: k, label: GENRE_LABELS[k] || k, icon: '🎮' });
    }
  }
  activeCatalog.sort(
    (a, b) => (countsByGenre[b.id] || 0) - (countsByGenre[a.id] || 0)
  );

  const hasOverflow = activeCatalog.length > MAX_VISIBLE_GENRES;
  const visibleCatalog = showAllGenres ? activeCatalog : activeCatalog.slice(0, MAX_VISIBLE_GENRES);
  if (!showAllGenres && activeGenre && !visibleCatalog.some((m) => m.id === activeGenre)) {
    const chosen = activeCatalog.find((m) => m.id === activeGenre);
    if (chosen) visibleCatalog.push(chosen);
  }

  const parts = [
    `<button class="chip-btn ${activeGenre === '' ? 'active' : ''}" type="button" role="tab" aria-selected="${activeGenre === ''}" data-arcade-genre="">
      <span>全部</span>
      <span class="arcade-chip-cnt">${allGamesCache.length}</span>
    </button>`,
  ];

  for (const m of visibleCatalog) {
    const cnt = countsByGenre[m.id] || 0;
    const isAct = activeGenre === m.id;
    const ico = GENRE_ICONS[m.id] || m.icon || '';
    parts.push(`
      <button class="chip-btn ${isAct ? 'active' : ''}" type="button" role="tab" aria-selected="${isAct}" data-arcade-genre="${escapeHtml(m.id)}">
        <span>${ico ? `${ico} ` : ''}${escapeHtml(m.label)}</span>
        <span class="arcade-chip-cnt">${cnt}</span>
      </button>
    `);
  }

  if (hasOverflow) {
    const hiddenCount = activeCatalog.length - MAX_VISIBLE_GENRES;
    parts.push(`
      <button class="chip-btn arcade-more-toggle-chip" type="button" data-toggle-more-genres="1" data-pet-avoid="1" aria-expanded="${showAllGenres}">
        <span>${showAllGenres ? '收起分类 ▲' : `更多分类 +${hiddenCount} ▾`}</span>
      </button>
    `);
  }

  bar.innerHTML = parts.join('');
}

function renderHotTagsBar() {
  const row = $('#arcadeHotTagsRow');
  const bar = $('#arcadeHotTagsBar');
  if (!row || !bar) return;

  const tagCounts = new Map();
  for (const g of allGamesCache) {
    for (const raw of Array.isArray(g.tags) ? g.tags : []) {
      const t = String(raw || '').trim();
      if (!t) continue;
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }

  const sortedTags = Array.from(tagCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  if (!sortedTags.length) {
    row.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  row.style.display = 'flex';
  const hasOverflow = sortedTags.length > MAX_VISIBLE_HOT_TAGS;
  const visibleTags = showAllHotTags ? sortedTags : sortedTags.slice(0, MAX_VISIBLE_HOT_TAGS);

  const html = visibleTags.map((t) => {
    const isAct = activeTag && activeTag.toLowerCase() === t.name.toLowerCase();
    return `
      <button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-hot-tag="${escapeHtml(t.name)}">
        #${escapeHtml(t.name)} <span class="arcade-chip-cnt">${t.count}</span>
      </button>
    `;
  });

  if (hasOverflow) {
    const rest = sortedTags.length - MAX_VISIBLE_HOT_TAGS;
    html.push(`
      <button class="arcade-tag-chip arcade-more-toggle-chip" type="button" data-toggle-more-tags="1" aria-expanded="${showAllHotTags}">
        ${showAllHotTags ? '收起 ▲' : `更多标签 +${rest} ▾`}
      </button>
    `);
  }

  bar.innerHTML = html.join('');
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

function renderPaginationBar() {
  const bar = $('#arcadePaginationBar');
  if (!bar) return;

  const total = filteredGamesCache.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIdx = (currentPage - 1) * pageSize + 1;
  const endIdx = Math.min(total, currentPage * pageSize);
  const nums = buildPageNumbers(currentPage, totalPages);

  const pagesHtml =
    totalPages > 1
      ? `
        <div class="steam-page-btns" role="navigation" aria-label="游戏列表分页" data-pet-avoid="1">
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-arcade-page="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''} aria-label="上一页">‹ 上一页</button>
          ${nums
            .map((n) =>
              n === '…'
                ? '<span class="steam-page-ellipsis" aria-hidden="true">…</span>'
                : `<button class="btn btn-sm ${n === currentPage ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-arcade-page="${n}" ${n === currentPage ? 'aria-current="page"' : ''}>${n}</button>`
            )
            .join('')}
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-arcade-page="${currentPage + 1}" ${currentPage >= totalPages ? 'disabled' : ''} aria-label="下一页">下一页 ›</button>
        </div>
      `
      : '';

  const sizeOpts = VALID_PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${sz === pageSize ? ' selected' : ''}>每页 ${sz} 款</option>`
  ).join('');

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 款 · 共 <strong>${total}</strong> 款</span>
      <select class="steam-page-size-sel" id="arcadePageSizeSelect" aria-label="每页显示数量">${sizeOpts}</select>
    </div>
    ${pagesHtml}
  `;
}

function renderActiveFiltersBar() {
  const bar = $('#arcadeActiveFiltersBar');
  if (!bar) return;

  const pills = [];
  if (activeTag) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-clear-filter="tag" aria-label="移除标签筛选 ${escapeHtml(activeTag)}">
        <span>#${escapeHtml(activeTag)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (activeCreator) {
    pills.push(`
      <button class="arcade-active-pill is-creator" type="button" data-clear-filter="creator" aria-label="移除创建者筛选 ${escapeHtml(activeCreator)}">
        <span>创建者: ${escapeHtml(activeCreator)}</span>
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
    <button class="arcade-clear-all-link" type="button" data-clear-filter="all">清除全部筛选</button>
  `;
}

function renderContinueStrip() {
  const wrap = $('#arcadeContinueWrap');
  const strip = $('#arcadeContinueStrip');
  if (!wrap || !strip) return;

  const recent = getRecentPlayed();
  const bySlug = new Map(allGamesCache.map((g) => [g.slug, g]));
  const items = recent.map((r) => bySlug.get(r.slug)).filter(Boolean);

  if (!items.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = items
    .map((g) => {
      const bestText =
        g.myBest !== null && g.myBest !== undefined
          ? `⭐ 最佳 ${g.myBest} ${g.score_label}`
          : g.topScore
            ? `🏆 榜首 ${g.topScore.score}`
            : '继续挑战';
      return `
        <button class="arcade-continue-card" type="button" data-launch-game="${escapeHtml(g.slug)}">
          <div class="arcade-continue-thumb">
            ${
              g.cover_url
                ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">🕹</span>`
            }
          </div>
          <div class="arcade-continue-info">
            <strong>${escapeHtml(g.title)}</strong>
            <span class="gb-time">${escapeHtml(bestText)}</span>
          </div>
        </button>
      `;
    })
    .join('');
}

function renderLiveRoomsStrip() {
  const wrap = $('#arcadeLiveRoomsWrap');
  const strip = $('#arcadeLiveRoomsStrip');
  if (!wrap || !strip) return;

  if (!liveRoomsCache.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = liveRoomsCache
    .map((r) => {
      const statusText = r.status === 'waiting' ? '等待开局' : '对局中';
      const statusCls = r.status === 'waiting' ? 'badge-success' : 'badge-highlight';
      const btnText = r.isMember ? '回到房间' : r.canJoin ? '加入' : '观战';
      return `
        <div class="arcade-live-room-card">
          <div class="arcade-live-room-top">
            <strong class="arcade-live-room-title">${escapeHtml(r.gameTitle || r.gameSlug)}</strong>
            <span class="badge ${statusCls}">${statusText}</span>
          </div>
          <div class="arcade-live-room-meta">
            <span class="arcade-live-room-code">ROOM ${escapeHtml(r.code)}</span>
            <span>👥 ${Number(r.occupied || 0)}/${Number(r.maxPlayers || 2)}</span>
            <span>房主: ${escapeHtml(r.hostNickname || '房主')}</span>
          </div>
          <button class="btn btn-sm ${r.canJoin || r.isMember ? 'btn-ghost-accent' : 'btn-ghost'}" type="button" data-join-live-room="${escapeHtml(r.code)}">${btnText}</button>
        </div>
      `;
    })
    .join('');
}

function renderControlsMiniList(controls) {
  const arr = (Array.isArray(controls) ? controls : [])
    .map((c) => ({
      keys: String(c?.keys ?? c?.key ?? '').trim(),
      desc: String(c?.desc ?? c?.action ?? '').trim(),
    }))
    .filter((c) => c.keys || c.desc)
    .slice(0, 3);
  if (!arr.length) {
    return '<div class="arcade-preview-ctrl-empty">鼠标点击或触屏操作，进入机台查看完整说明</div>';
  }
  return arr
    .map(
      (c) => `
        <div class="arcade-preview-ctrl-row">
          <kbd>${escapeHtml(c.keys)}</kbd>
          <span>${escapeHtml(c.desc)}</span>
        </div>
      `
    )
    .join('');
}

function renderHoverPreview(slug) {
  const panel = $('#arcadeHoverPreview');
  if (!panel) return;

  const game =
    filteredGamesCache.find((g) => g.slug === slug) ||
    filteredGamesCache[0] ||
    null;

  if (!game) {
    panel.innerHTML = `
      <div class="arcade-preview-empty">
        <div class="arcade-preview-empty-ico">📡</div>
        <strong>暂无可预览机台</strong>
        <p class="gb-time">调整上方分类、人数或搜索词以浏览更多游戏。</p>
      </div>
    `;
    return;
  }

  previewSlug = game.slug;
  const creator = getGameCreator(game);
  const genreLabel = GENRE_LABELS[game.genre] || game.genre;
  const playersText = getPlayersDisplayText(game);
  const mpBadge = getMultiplayerBadgeText(game);
  const isOnlineOnly = game.multiplayer_mode === 'online';
  const canOnline = game.multiplayer_mode === 'online' || game.multiplayer_mode === 'both';
  const tags = Array.isArray(game.tags) ? game.tags : [];
  const topText = game.topScore ? `${game.topScore.score} ${game.score_label || '分'}` : '虚位以待';
  const myText =
    game.myBest !== null && game.myBest !== undefined
      ? `${game.myBest} ${game.score_label || '分'}`
      : '暂无记录';

  const coverHtml = game.cover_url
    ? `<img src="${escapeHtml(game.cover_url)}" alt="${escapeHtml(game.title)}" decoding="async" />`
    : `
      <div class="arcade-cover-placeholder">
        <span class="arcade-placeholder-code">PREVIEW</span>
        <strong>${escapeHtml(game.title)}</strong>
      </div>
    `;

  const tagsHtml = tags
    .map((t) => {
      const isAct = activeTag && activeTag.toLowerCase() === String(t).toLowerCase();
      return `<button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  panel.innerHTML = `
    <div class="arcade-preview-head">
      <div class="arcade-preview-title-wrap">
        <h3 class="arcade-preview-title">${escapeHtml(game.title)}</h3>
        ${game.subtitle_en ? `<div class="arcade-preview-subtitle">${escapeHtml(game.subtitle_en)}</div>` : ''}
      </div>
      <div class="arcade-preview-badges">
        <span class="arcade-preview-stat-pill">▶ ${Number(game.play_count || 0)} 次</span>
        ${mpBadge ? `<span class="arcade-preview-mp-pill">${escapeHtml(mpBadge)}</span>` : `<span class="arcade-preview-stat-pill">👤 单人</span>`}
      </div>
    </div>

    <div class="arcade-preview-cover">
      ${coverHtml}
    </div>

    <p class="arcade-preview-summary">${escapeHtml(game.summary || '点击下方按钮直接进入机台体验。')}</p>

    <div class="arcade-preview-taxo">
      <div class="arcade-preview-tags">${tagsHtml}</div>
      <div class="arcade-preview-creator-row">
        <button class="arcade-creator-chip ${activeCreator && activeCreator.toLowerCase() === creator.toLowerCase() ? 'active' : ''}" type="button" data-filter-creator="${escapeHtml(creator)}">✦ 创建者：${escapeHtml(creator)}</button>
        <span class="arcade-preview-genre-meta">${escapeHtml(genreLabel)} · ${escapeHtml(playersText)}</span>
      </div>
    </div>

    <div class="arcade-preview-section">
      <div class="arcade-preview-section-kicker">CONTROLS // 快捷操作</div>
      <div class="arcade-preview-controls">${renderControlsMiniList(game.controls)}</div>
    </div>

    <div class="arcade-preview-scores">
      <div class="arcade-preview-score-box">
        <span>🏆 全站最高</span>
        <strong>${escapeHtml(topText)}</strong>
      </div>
      <div class="arcade-preview-score-box">
        <span>⭐ 我的最佳</span>
        <strong>${escapeHtml(myText)}</strong>
      </div>
    </div>

    <div class="arcade-preview-actions">
      ${
        isOnlineOnly
          ? `<button class="btn btn-ghost-accent arcade-preview-cta" type="button" data-launch-online="${escapeHtml(game.slug)}">🌐 开设联机房</button>`
          : `
            <button class="btn btn-ghost-accent arcade-preview-cta" type="button" data-launch-solo="${escapeHtml(game.slug)}">▶ 单人开玩</button>
            ${canOnline ? `<button class="btn btn-ghost arcade-preview-cta" type="button" data-launch-online="${escapeHtml(game.slug)}">🌐 开设联机房</button>` : ''}
          `
      }
    </div>
  `;
}

function updatePreviewSelection(slug) {
  if (!slug || slug === previewSlug) return;
  previewSlug = slug;
  $$('#arcadeGamesGrid .arcade-row').forEach((row) => {
    row.classList.toggle('is-previewing', row.dataset.gameSlug === slug);
  });
  renderHoverPreview(slug);
}

function renderGamesGrid() {
  const grid = $('#arcadeGamesGrid');
  if (!grid) return;

  const user = getUserFn();
  const isAdmin = user?.role === 'admin';

  const totalPlays = allGamesCache.reduce((sum, g) => sum + Number(g.play_count || 0), 0);
  const statsEl = $('#arcadeStatsText');
  if (statsEl) {
    statsEl.textContent = `${allGamesCache.length} 款游戏 · 累计 ${totalPlays} 局`;
  }

  const addBtn = $('#arcadeAddGameBtn');
  if (addBtn) {
    addBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  if (!filteredGamesCache.length) {
    previewSlug = '';
    renderPaginationBar();
    if (!allGamesCache.length) {
      grid.innerHTML = isAdmin
        ? `
          <div class="cyber-card arcade-empty-card">
            <div class="arcade-empty-ico">🕹</div>
            <h3>接入第一台游戏机</h3>
            <p class="gb-time">粘贴任意单文件 HTML 小游戏代码，自动静态体检、隔离运行并接入排行榜与云存档。</p>
            <button class="btn btn-ghost-accent btn-sm" type="button" id="arcadeEmptyAddBtn">+ 接入新游戏</button>
          </div>
        `
        : `
          <div class="cyber-card arcade-empty-card">
            <div class="arcade-empty-ico">📡</div>
            <h3>机台正在调试中…</h3>
            <p class="gb-time">站长的第一批霓虹街机正在接入神经网格，敬请期待。</p>
          </div>
        `;
    } else {
      grid.innerHTML = `
        <div class="cyber-card arcade-empty-card">
          <h3>当前筛选下暂无匹配游戏</h3>
          <p class="gb-time">试试切换其他玩法分类、人数模式或清空标签筛选。</p>
          <button class="btn btn-ghost btn-sm" type="button" id="arcadeResetFilterBtn">清除全部筛选</button>
        </div>
      `;
    }
    renderHoverPreview('');
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filteredGamesCache.length / pageSize));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;
  const pageStart = (currentPage - 1) * pageSize;
  const pageItems = filteredGamesCache.slice(pageStart, pageStart + pageSize);

  if (!pageItems.some((g) => g.slug === previewSlug)) {
    previewSlug = pageItems[0].slug;
  }

  grid.innerHTML = pageItems
    .map((g, localIdx) => {
      const idx = pageStart + localIdx;
      const genreLabel = GENRE_LABELS[g.genre] || g.genre;
      const creator = getGameCreator(g);
      const playersText = getPlayersDisplayText(g);
      const mpBadgeText = getMultiplayerBadgeText(g);
      const isOnlineOnly = g.multiplayer_mode === 'online';
      const isBothMode = g.multiplayer_mode === 'both';
      const isPreviewing = g.slug === previewSlug;
      const isExpanded = g.slug === expandedRowSlug;

      const statusBadge =
        isAdmin && g.status === 'draft'
          ? '<span class="badge badge-highlight">草稿</span>'
          : isAdmin && g.status === 'hidden'
            ? '<span class="badge badge-private">隐藏</span>'
            : '';

      const adminMenu = isAdmin
        ? `
          <div class="dropdown-wrap arcade-card-admin-wrap" data-stop-launch="1">
            <button class="icon-act-btn arcade-card-more-btn" type="button" data-arcade-menu-btn="${escapeHtml(g.slug)}" aria-label="机台管理菜单">⋯</button>
            <div class="cyber-dropdown arcade-card-dropdown" id="arcadeMenu-${escapeHtml(g.slug)}">
              <button class="dropdown-item" type="button" data-arcade-edit="${escapeHtml(g.slug)}">✎ 编辑信息与创建者</button>
              <button class="dropdown-item" type="button" data-arcade-toggle-status="${escapeHtml(g.slug)}" data-next-status="${g.status === 'published' ? 'hidden' : 'published'}">
                ${g.status === 'published' ? '👁 设为隐藏下架' : '🚀 发布上线'}
              </button>
              <hr class="dropdown-sep" />
              <button class="dropdown-item danger" type="button" data-arcade-delete="${escapeHtml(g.slug)}">🗑 删除机台</button>
            </div>
          </div>
        `
        : '';

      const coverHtml = g.cover_url
        ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" loading="lazy" decoding="async" />`
        : `
          <div class="arcade-cover-placeholder arcade-row-placeholder">
            <span class="arcade-placeholder-code">#${String(idx + 1).padStart(2, '0')}</span>
            <strong>${escapeHtml(g.title)}</strong>
          </div>
        `;

      const tagsHtml = (Array.isArray(g.tags) ? g.tags : [])
        .map((t) => {
          const isAct = activeTag && activeTag.toLowerCase() === String(t).toLowerCase();
          return `<button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-stop-launch="1" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
        })
        .join('');

      const creatorAct = activeCreator && activeCreator.toLowerCase() === creator.toLowerCase();
      const scoreMeta =
        g.myBest !== null && g.myBest !== undefined
          ? `⭐ 最佳 ${g.myBest}`
          : g.topScore
            ? `🏆 榜首 ${g.topScore.score}`
            : '';

      const actionsHtml = isBothMode
        ? `
          <button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>
          <button class="btn btn-sm btn-ghost arcade-row-act-btn" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>
        `
        : isOnlineOnly
          ? `<button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>`
          : `<button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>`;

      return `
        <article class="arcade-row ${isPreviewing ? 'is-previewing' : ''} ${isExpanded ? 'is-expanded' : ''}" tabindex="0" data-game-slug="${escapeHtml(g.slug)}" data-launch-game="${escapeHtml(g.slug)}" data-mp-mode="${escapeHtml(g.multiplayer_mode || 'solo')}" aria-label="${escapeHtml(g.title)}">
          <div class="arcade-row-thumb">
            ${coverHtml}
            ${mpBadgeText ? `<span class="arcade-row-mp-badge">${escapeHtml(mpBadgeText)}</span>` : ''}
          </div>

          <div class="arcade-row-main">
            <div class="arcade-row-title-line">
              <h3 class="arcade-row-title">${escapeHtml(g.title)}</h3>
              ${g.featured ? '<span class="arcade-featured-star" title="站长推荐">⭐ 精选</span>' : ''}
              ${statusBadge}
            </div>

            <div class="arcade-row-tags-line" data-stop-launch="1">
              ${tagsHtml}
              <button class="arcade-creator-chip ${creatorAct ? 'active' : ''}" type="button" data-filter-creator="${escapeHtml(creator)}" title="点击按创建者筛选">✦ ${escapeHtml(creator)}</button>
            </div>

            <div class="arcade-row-meta-line">
              <span>${escapeHtml(genreLabel)}</span>
              <span class="arcade-meta-dot" aria-hidden="true">·</span>
              <span>${escapeHtml(playersText)}</span>
              <span class="arcade-meta-dot" aria-hidden="true">·</span>
              <span>▶ 游玩 ${Number(g.play_count || 0)} 次</span>
              ${scoreMeta ? `<span class="arcade-meta-dot" aria-hidden="true">·</span><span>${escapeHtml(scoreMeta)}</span>` : ''}
            </div>

            <!-- 中窄屏（≤1139px）行内简介与可展开操作提示 -->
            <p class="arcade-row-compact-summary">${escapeHtml(g.summary || '点击开玩体验')}</p>
            <div class="arcade-row-expand-body">
              <p class="arcade-row-expand-full">${escapeHtml(g.summary || '暂无补充说明')}</p>
              <div class="arcade-row-expand-controls">${renderControlsMiniList(g.controls)}</div>
            </div>
          </div>

          <div class="arcade-row-actions" data-stop-launch="1">
            <div class="arcade-row-btn-stack">
              ${actionsHtml}
            </div>
            ${adminMenu}
          </div>
        </article>
      `;
    })
    .join('');

  renderPaginationBar();
  renderHoverPreview(previewSlug);
}

let focusWarnDismissed = false;

function syncFocusWarnBanner() {
  const banner = $('#arcadeFocusWarnBanner');
  if (!banner) return;
  const st = getPomodoroStatus();
  if (st.running && !st.isBreak && !focusWarnDismissed) {
    banner.style.display = 'flex';
  } else {
    banner.style.display = 'none';
    if (!st.running || st.isBreak) focusWarnDismissed = false;
  }
}

export async function refreshLiveRooms() {
  try {
    const res = await api('/api/arcade/rooms');
    liveRoomsCache = res.rooms || [];
  } catch {
    liveRoomsCache = [];
  }
  renderLiveRoomsStrip();
}

function resetAllFilters() {
  activeGenre = '';
  activePlayersMode = 'all';
  activeTag = '';
  activeCreator = '';
  searchQuery = '';
  currentPage = 1;
  if ($('#arcadeSearchInput')) $('#arcadeSearchInput').value = '';
}

function renderDailyChallengeCard() {
  const card = $('#arcadeDailyCard');
  if (!card) return;
  const ch = dailyChallengeCache;
  if (!ch || !ch.game) {
    card.style.display = 'none';
    card.innerHTML = '';
    return;
  }

  const g = ch.game;
  const user = getUserFn();
  const top10 = Array.isArray(ch.top10) ? ch.top10 : [];
  const myBest = ch.myBest || null;
  const medals = ['🥇', '🥈', '🥉'];

  const myStatusHtml = myBest
    ? `<span class="arcade-daily-my-pill">⭐ 我的今日排名 <strong>#${Number(myBest.rank)}</strong> · ${Number(myBest.score).toLocaleString()} ${escapeHtml(g.score_label || '分')}</span>`
    : user
      ? '<span class="arcade-daily-my-pill is-empty">今日尚未上榜 · 每天仅计最佳一次</span>'
      : '<span class="arcade-daily-my-pill is-empty">今日同种子竞技 · 登录后记录个人周赛累计榜</span>';

  const topHtml = top10.length
    ? top10
        .map((s, idx) => {
          const isMine = user && Number(s.user_id) === Number(user.id);
          const nickHtml = s.username
            ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
            : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
          return `
            <div class="arcade-daily-lb-row ${isMine ? 'is-me' : ''}">
              <span class="arcade-lb-rank">${medals[idx] || `#${idx + 1}`}</span>
              ${nickHtml}
              <strong class="arcade-lb-score">${Number(s.score).toLocaleString()} <small>${escapeHtml(g.score_label || '分')}</small></strong>
            </div>
          `;
        })
        .join('')
    : '<div class="gb-time">今日种子榜虚位以待，快来拿下首杀！</div>';

  card.style.display = 'grid';
  card.innerHTML = `
    <div class="arcade-daily-left">
      <div class="arcade-daily-kicker-row">
        <span class="badge badge-highlight">⚡ 今日挑战 · ${escapeHtml(ch.date)}</span>
        <span class="badge">周赛 ${escapeHtml(ch.week || '')}</span>
        <span class="arcade-daily-seed-pill">SEED: ${escapeHtml(String(ch.seed || '').toUpperCase())}</span>
      </div>
      <div class="arcade-daily-game-row">
        <div class="arcade-daily-thumb">
          ${g.cover_url ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" width="160" height="90" decoding="async" />` : '<span>🕹</span>'}
        </div>
        <div class="arcade-daily-copy">
          <h3>${escapeHtml(g.title)}</h3>
          <p>${escapeHtml(g.summary || '全站玩家使用同一今日随机种子竞技，每人每天仅计最佳成绩并自动计入本周周赛榜！')}</p>
          <div class="arcade-daily-actions">
            <button class="btn btn-sm btn-ghost-accent" type="button" data-launch-daily="${escapeHtml(g.slug)}">⚡ 立即挑战今日种子</button>
            ${myStatusHtml}
          </div>
        </div>
      </div>
    </div>
    <div class="arcade-daily-right">
      <div class="arcade-daily-lb-head">
        <strong>🏆 今日挑战前 10</strong>
        <span class="gb-time">UTC+8 零点轮换</span>
      </div>
      <div class="arcade-daily-lb-list">${topHtml}</div>
    </div>
  `;
}

export async function loadArcade(_user, options = {}) {
  syncFocusWarnBanner();
  if (options.resetPage) currentPage = 1;
  const genreParam = activeGenre || '';

  const qs = new URLSearchParams();
  qs.set('sort', activeSort || 'popular');
  if (genreParam) qs.set('genre', genreParam);
  if (activePlayersMode && activePlayersMode !== 'all') qs.set('playersMode', activePlayersMode);
  if (activeTag) qs.set('tag', activeTag);
  if (activeCreator) qs.set('creator', activeCreator);
  if (searchQuery) qs.set('q', searchQuery);

  const needsSeparateFilterReq = Boolean(
    genreParam ||
      (activePlayersMode && activePlayersMode !== 'all') ||
      activeTag ||
      activeCreator ||
      searchQuery ||
      activeSort !== 'popular'
  );

  let loadingHintTimer = null;
  const statsEl = $('#arcadeStatsText');
  if (statsEl && !allGamesCache.length) {
    // 超过 300ms 未返回才展示加载文案，避免极速接口下文字闪现
    loadingHintTimer = setTimeout(() => {
      if (statsEl && !allGamesCache.length) {
        statsEl.textContent = '正在扫描机台信号…';
      }
    }, 300);
  }

  try {
    const reqs = [
      api('/api/arcade/games?sort=popular'),
      api('/api/arcade/rooms').catch(() => ({ rooms: [] })),
      api('/api/arcade/daily-challenge').catch(() => ({ challenge: null })),
    ];
    if (needsSeparateFilterReq) {
      reqs.push(api(`/api/arcade/games?${qs.toString()}`));
    }

    const [fullRes, roomsRes, dailyRes, filtRes] = await Promise.all(reqs);
    clearTimeout(loadingHintTimer);
    allGamesCache = fullRes.games || [];
    liveRoomsCache = roomsRes.rooms || [];
    dailyChallengeCache = dailyRes?.challenge || null;
    filteredGamesCache = needsSeparateFilterReq ? filtRes?.games || [] : allGamesCache;
    featuredGamesCache = computeFeaturedTop5(allGamesCache);

    renderDailyChallengeCard();
    renderFeaturedStage(true);
    renderContinueStrip();
    renderLiveRoomsStrip();
    renderSortTabs();
    renderGenreBar();
    renderHotTagsBar();
    renderPlayersModeBar();
    renderActiveFiltersBar();
    renderGamesGrid();

    if (options.deepLinkRoomCode) {
      await openArcadeRoom(options.deepLinkRoomCode);
    } else if (options.deepLinkSlug) {
      await openArcadeGame(options.deepLinkSlug);
    }
  } catch (err) {
    clearTimeout(loadingHintTimer);
    showToast(err.message || '加载游戏厅失败', 'err');
  }
}

/* ==================== 2. 游戏舱 Player 生命周期、结算与虚拟手柄 ==================== */

function stopBootTimer() {
  if (bootTimer) {
    clearInterval(bootTimer);
    bootTimer = null;
  }
}

function stopScoreAnim() {
  if (scoreAnimRaf) {
    cancelAnimationFrame(scoreAnimRaf);
    scoreAnimRaf = null;
  }
}

function startBootLoader() {
  stopBootTimer();
  bootProgress = 8;
  const overlay = $('#arcadeBootOverlay');
  const textEl = $('#arcadeBootText');
  const fillEl = $('#arcadeBootFill');
  const timeoutBox = $('#arcadeBootTimeoutActions');
  if (overlay) overlay.style.display = 'flex';
  if (timeoutBox) timeoutBox.style.display = 'none';
  if (textEl) textEl.textContent = `BOOTING CARTRIDGE… ${bootProgress}%`;
  if (fillEl) fillEl.style.width = `${bootProgress}%`;

  bootTimer = setInterval(() => {
    bootProgress = Math.min(94, bootProgress + Math.floor(Math.random() * 11 + 4));
    if (textEl) textEl.textContent = `BOOTING CARTRIDGE… ${bootProgress}%`;
    if (fillEl) fillEl.style.width = `${bootProgress}%`;
  }, 240);
}

function finishBootLoader() {
  stopBootTimer();
  const overlay = $('#arcadeBootOverlay');
  const textEl = $('#arcadeBootText');
  const fillEl = $('#arcadeBootFill');
  if (textEl) textEl.textContent = 'BOOTING CARTRIDGE… 100%';
  if (fillEl) fillEl.style.width = '100%';
  if (overlay) overlay.style.display = 'none';
}

function showBootTimeout() {
  stopBootTimer();
  const textEl = $('#arcadeBootText');
  const timeoutBox = $('#arcadeBootTimeoutActions');
  if (textEl) textEl.textContent = '⚠ 游戏未响应（10 秒内未收到启动信号）';
  if (timeoutBox) timeoutBox.style.display = 'flex';
}

function updateRotateHint() {
  const hint = $('#arcadeRotateHint');
  if (!hint || !activeGame) return;
  const shouldShow =
    !rotateHintDismissed &&
    activeGame.aspect === '16:9' &&
    window.innerWidth <= 768 &&
    window.innerHeight > window.innerWidth;
  hint.style.display = shouldShow ? 'flex' : 'none';
}

function syncVirtualGamepadVisibility() {
  const vpad = $('#arcadeVirtualGamepad');
  const toggleBtn = $('#arcadeGamepadToggleBtn');
  if (!vpad || !activeGame) return;

  const eligible = isCoarseTouchDevice() && Boolean(activeGame.supports_touch);
  if (toggleBtn) {
    toggleBtn.style.display = eligible ? 'inline-flex' : 'none';
    toggleBtn.classList.toggle('active', eligible && !gamepadHiddenByUser);
  }
  vpad.style.display = eligible && !gamepadHiddenByUser ? 'block' : 'none';
}

function focusGameIframe() {
  try {
    activeIframe?.focus();
    activeIframe?.contentWindow?.focus();
  } catch {
    // ignore
  }
}

function renderSidebarControls(controls = []) {
  const el = $('#arcadeControlsList');
  if (!el) return;
  if (!controls.length) {
    el.innerHTML = '<div class="gb-time">该机台使用鼠标 / 触屏或默认方向键操作。</div>';
    return;
  }
  el.innerHTML = controls
    .map(
      (c) => `
      <div class="arcade-ctrl-row">
        <kbd class="arcade-kbd">${escapeHtml(c.keys)}</kbd>
        <span>${escapeHtml(c.desc)}</span>
      </div>
    `
    )
    .join('');
}

function renderSidebarLeaderboard(scores = [], game) {
  const listEl = $('#arcadeLbList');
  if (!listEl) return;
  const user = getUserFn();
  if (!scores.length) {
    listEl.innerHTML = '<div class="gb-time">虚位以待，快来拿下首杀纪录！</div>';
    return;
  }

  listEl.innerHTML = scores
    .slice(0, 10)
    .map((s, idx) => {
      const isMine = user && Number(s.user_id) === Number(user.id);
      const nickHtml = s.username
        ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
        : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
      return `
        <div class="arcade-lb-row ${isMine ? 'is-me' : ''}">
          <span class="arcade-lb-rank">#${idx + 1}</span>
          ${nickHtml}
          <strong class="arcade-lb-score">${Number(s.score)} <small>${escapeHtml(game?.score_label || '')}</small></strong>
        </div>
      `;
    })
    .join('');
}

function renderMyBestBox(myBest, game) {
  const el = $('#arcadeMyBestBox');
  if (!el) return;
  const user = getUserFn();
  if (!user) {
    el.innerHTML = '<span class="gb-time">登录后自动同步云存档与个人排名</span>';
    return;
  }
  if (!myBest) {
    el.innerHTML = '<span class="gb-time">⭐ 我的最佳：暂无成绩</span>';
    return;
  }
  el.innerHTML = `<span>⭐ 我的最佳：<strong>${Number(myBest.score)}</strong> ${escapeHtml(game?.score_label || '')}</span><span class="badge badge-primary">#${myBest.rank}</span>`;
}

async function refreshPlayerLeaderboard(range = activeLbRange) {
  if (!activeGame) return;
  activeLbRange = range;
  $$('#arcadeLbRangeSeg [data-lb-range]').forEach((b) =>
    b.classList.toggle('active', b.dataset.lbRange === range)
  );
  try {
    const res = await api(
      `/api/arcade/games/${encodeURIComponent(activeGame.slug)}/scores?range=${encodeURIComponent(range)}`
    );
    renderSidebarLeaderboard(res.scores || [], activeGame);
    return res.scores || [];
  } catch {
    return [];
  }
}

function syncDailyModeUi() {
  const pill = $('#arcadeDailyModePill');
  const toggleBtn = $('#arcadeDailyToggleBtn');
  const isDaily = Boolean(activeDailyContext?.available);
  if (pill) {
    if (isDaily) {
      pill.textContent = `⚡ 今日挑战 · ${activeDailyContext.date} (${String(activeDailyContext.seed || '').toUpperCase()})`;
      pill.style.display = 'inline-flex';
    } else {
      pill.style.display = 'none';
    }
  }
  if (toggleBtn) {
    const canDaily = Boolean(!isRoomMode && activeGame?.supports_daily);
    toggleBtn.style.display = canDaily ? 'inline-flex' : 'none';
    toggleBtn.textContent = isDaily ? '🕹 切回常规模式' : '⚡ 今日挑战';
  }
}

function switchSidebarTab(tab = 'info') {
  activeSideTab = tab === 'achievements' ? 'achievements' : 'info';
  $$('#arcadeSideTabs [data-side-tab]').forEach((btn) => {
    const isAct = btn.dataset.sideTab === activeSideTab;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
  const infoPane = $('#arcadeSidePaneInfo');
  const achPane = $('#arcadeSidePaneAch');
  if (infoPane) infoPane.style.display = activeSideTab === 'info' ? '' : 'none';
  if (achPane) achPane.style.display = activeSideTab === 'achievements' ? '' : 'none';
}

function renderSidebarAchievements(list = []) {
  activeAchievements = Array.isArray(list) ? list : [];
  const listEl = $('#arcadeAchList');
  const progressText = $('#arcadeAchProgressText');
  const progressFill = $('#arcadeAchProgressFill');
  const tabCount = $('#arcadeAchTabCount');
  const guestHint = $('#arcadeAchGuestHint');
  const user = getUserFn();

  const total = activeAchievements.length;
  const unlockedCount = activeAchievements.filter((a) => a.unlocked).length;
  const pct = total > 0 ? Math.round((unlockedCount / total) * 100) : 0;

  if (progressText) progressText.textContent = `${unlockedCount} / ${total}`;
  if (progressFill) progressFill.style.width = `${pct}%`;
  if (tabCount) tabCount.textContent = `${unlockedCount}/${total}`;
  if (guestHint) guestHint.style.display = !user && total > 0 ? 'flex' : 'none';

  if (!listEl) return;
  if (!total) {
    listEl.innerHTML = '<div class="gb-time">本机台暂未配置成就清单。</div>';
    return;
  }

  listEl.innerHTML = activeAchievements
    .map((ach) => {
      const unlocked = Boolean(ach.unlocked);
      const isHiddenLocked = Boolean(ach.hidden) && !unlocked;
      const rateVal = Number(ach.unlockRate || 0);
      const rateText = rateVal > 0 ? `${rateVal.toFixed(rateVal < 10 ? 1 : 0)}%` : '0%';
      const timeHtml = unlocked && ach.unlocked_at ? timeTagHtml(ach.unlocked_at) : '';
      return `
        <div class="arcade-ach-item ${unlocked ? 'is-unlocked' : 'is-locked'} ${isHiddenLocked ? 'is-hidden' : ''}">
          <div class="arcade-ach-ico" aria-hidden="true">${escapeHtml(ach.icon || (isHiddenLocked ? '❓' : '🏆'))}</div>
          <div class="arcade-ach-body">
            <div class="arcade-ach-title-row">
              <strong class="arcade-ach-title">${escapeHtml(ach.title || '成就')}</strong>
              ${unlocked ? '<span class="badge badge-success">✓ 已解锁</span>' : isHiddenLocked ? '<span class="badge badge-private">隐藏</span>' : '<span class="badge">未解锁</span>'}
            </div>
            <div class="arcade-ach-desc">${escapeHtml(ach.desc || '')}</div>
            <div class="arcade-ach-meta">
              <span>全站解锁率 ${escapeHtml(rateText)}</span>
              ${timeHtml}
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadGameAchievements(slug) {
  const clean = String(slug || '').trim();
  if (!clean) {
    renderSidebarAchievements([]);
    return [];
  }
  try {
    const res = await api(`/api/arcade/games/${encodeURIComponent(clean)}/achievements`);
    if (activeGame && activeGame.slug === clean) {
      renderSidebarAchievements(res.achievements || []);
    }
    return res.achievements || [];
  } catch {
    if (activeGame && activeGame.slug === clean) {
      renderSidebarAchievements([]);
    }
    return [];
  }
}

function showAchievementUnlockBanner(ach) {
  const stack = $('#arcadeAchBannerStack');
  if (!stack || !ach) return;
  const el = document.createElement('div');
  el.className = 'arcade-ach-banner';
  el.innerHTML = `
    <div class="arcade-ach-banner-ico" aria-hidden="true">${escapeHtml(ach.icon || '🏆')}</div>
    <div class="arcade-ach-banner-copy">
      <div class="arcade-ach-banner-kicker">ACHIEVEMENT UNLOCKED // 成就解锁</div>
      <strong class="arcade-ach-banner-title">${escapeHtml(ach.title || '新成就')}</strong>
      ${ach.desc ? `<div class="arcade-ach-banner-desc">${escapeHtml(ach.desc)}</div>` : ''}
    </div>
  `;
  stack.appendChild(el);
  while (stack.children.length > 3) {
    stack.firstElementChild?.remove();
  }
  requestAnimationFrame(() => el.classList.add('is-visible'));
  setTimeout(() => {
    el.classList.remove('is-visible');
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 340);
  }, 4200);
}

function animateScoreValue(targetScore) {
  stopScoreAnim();
  const el = $('#arcadeGoScoreVal');
  if (!el) return;
  const finalVal = Math.max(0, Math.round(Number(targetScore) || 0));
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced || finalVal === 0) {
    el.textContent = String(finalVal);
    return;
  }

  const start = performance.now();
  const dur = 680;
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(finalVal * eased));
    if (p < 1) {
      scoreAnimRaf = requestAnimationFrame(tick);
    } else {
      scoreAnimRaf = null;
    }
  };
  scoreAnimRaf = requestAnimationFrame(tick);
}

function renderGameOverTop5(scores = [], game) {
  const box = $('#arcadeGoTop5');
  if (!box) return;
  if (!scores.length) {
    box.innerHTML = '<div class="gb-time" style="text-align:center;">暂无上榜成绩</div>';
    return;
  }
  const user = getUserFn();
  box.innerHTML = scores
    .slice(0, 5)
    .map((s, idx) => {
      const isMine = user && Number(s.user_id) === Number(user.id);
      const nickHtml = s.username
        ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
        : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
      return `
        <div class="arcade-lb-row ${isMine ? 'is-me' : ''}">
          <span class="arcade-lb-rank">#${idx + 1}</span>
          ${nickHtml}
          <strong class="arcade-lb-score">${Number(s.score)} <small>${escapeHtml(game?.score_label || '')}</small></strong>
        </div>
      `;
    })
    .join('');
}

async function handleGameOverOverlay(info) {
  if (!playerOpen || !activeGame) return;
  isGameOver = true;
  isGamePaused = false;
  const defaultMode = activeDailyContext?.available ? `daily:${activeDailyContext.date}` : 'default';
  lastGameOverInfo = {
    score: Math.max(0, Math.round(Number(info?.score) || 0)),
    mode: String(info?.mode || defaultMode).slice(0, 24),
    durationMs: Math.max(0, Math.round(Number(info?.durationMs ?? info?.duration_ms ?? 0))),
    summary: String(info?.summary || '').slice(0, 140),
  };
  lastSubmittedRank = null;

  const overlay = $('#arcadeGameOverOverlay');
  const newRecEl = $('#arcadeGoNewRecord');
  const labelEl = $('#arcadeGoScoreLabel');
  const sumEl = $('#arcadeGoSummary');
  const rankEl = $('#arcadeGoRankLine');
  const guestForm = $('#arcadeGoGuestForm');
  const guestNickInput = $('#arcadeGoGuestNick');

  if (labelEl) labelEl.textContent = activeGame.score_label || '分数';
  if (sumEl) sumEl.textContent = lastGameOverInfo.summary || '';
  if (newRecEl) newRecEl.style.display = 'none';
  if (rankEl) rankEl.textContent = '';
  if (overlay) overlay.style.display = 'flex';

  animateScoreValue(lastGameOverInfo.score);

  const user = getUserFn();
  const canAutoSubmit = Boolean(user && lastGameOverInfo.durationMs >= 3000);

  if (user) {
    if (guestForm) guestForm.style.display = 'none';
    if (canAutoSubmit) {
      try {
        const res = await api(`/api/arcade/games/${encodeURIComponent(activeGame.slug)}/scores`, {
          method: 'POST',
          body: JSON.stringify({
            score: lastGameOverInfo.score,
            mode: lastGameOverInfo.mode,
            duration_ms: lastGameOverInfo.durationMs,
          }),
        });
        lastSubmittedRank = res.rank;
        if (rankEl) rankEl.textContent = `🏆 当前排名 #${res.rank} · 个人最佳 ${res.personalBest}`;
        if (res.isNewBest && newRecEl) {
          newRecEl.style.display = 'block';
        }
        renderMyBestBox({ score: res.personalBest, rank: res.rank }, activeGame);
      } catch (err) {
        if (rankEl) rankEl.textContent = `成绩未入榜：${err.message}`;
      }
    } else if (rankEl) {
      rankEl.textContent = '对局时长不足 3 秒，本局未计入排行榜';
    }
  } else {
    if (guestForm && guestNickInput) {
      guestNickInput.value = localStorage.getItem(GUEST_NICK_KEY) || '';
      guestForm.style.display = lastGameOverInfo.durationMs >= 3000 ? 'flex' : 'none';
      const subBtn = $('#arcadeGoSubmitScoreBtn');
      if (subBtn) {
        subBtn.disabled = false;
        subBtn.textContent = '🏆 提交上榜';
      }
    }
    if (rankEl && lastGameOverInfo.durationMs < 3000) {
      rankEl.textContent = '对局时长不足 3 秒，本局未计入排行榜';
    }
  }

  const targetLb = activeDailyContext?.available ? 'daily' : 'all';
  const topScores = await refreshPlayerLeaderboard(targetLb);
  renderGameOverTop5(topScores, activeGame);
}

function releaseAllVpadKeys() {
  for (const [, keyName] of activeVpadPointers) {
    activeBridge?.pressVirtualKey(keyName, false);
  }
  activeVpadPointers.clear();
  $$('#arcadeVirtualGamepad [data-vkey].is-pressed').forEach((el) => el.classList.remove('is-pressed'));
}

function teardownRoomConnection() {
  if (activeRoomSse) {
    try {
      activeRoomSse.close();
    } catch {
      // ignore
    }
    activeRoomSse = null;
  }
  isRoomMode = false;
  activeRoomCode = '';
  activeRoomState = null;
  roomHadDisconnect = false;
  activeMpFinishResult = null;

  const hideIds = [
    '#arcadeMpCodePill',
    '#arcadeMpInviteBtn',
    '#arcadeMpLeaveBtn',
    '#arcadeMpGuestBar',
    '#arcadeMpReconnectBar',
    '#arcadeMpLobbyOverlay',
    '#arcadeMpFinishOverlay',
    '#arcadeMpSeatsSideCard',
  ];
  for (const sel of hideIds) {
    const el = $(sel);
    if (el) el.style.display = 'none';
  }
  if ($('#arcadePauseBtn')) $('#arcadePauseBtn').style.display = 'inline-flex';
  if ($('#arcadeRestartBtn')) $('#arcadeRestartBtn').style.display = 'inline-flex';
  if ($('#arcadeBackBtn')) $('#arcadeBackBtn').style.display = 'inline-flex';
}

function teardownPlayer() {
  teardownRoomConnection();
  stopBootTimer();
  stopScoreAnim();
  releaseAllVpadKeys();

  if (boundPlayerKeydown) {
    document.removeEventListener('keydown', boundPlayerKeydown);
    boundPlayerKeydown = null;
  }
  if (boundPlayerResize) {
    window.removeEventListener('resize', boundPlayerResize);
    boundPlayerResize = null;
  }

  if (activeBridge) {
    activeBridge.destroy();
    activeBridge = null;
  }
  if (activeIframe) {
    activeIframe.remove();
    activeIframe = null;
  }

  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }

  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'none';
  const goOverlay = $('#arcadeGameOverOverlay');
  if (goOverlay) goOverlay.style.display = 'none';
  const errBar = $('#arcadeErrorBar');
  if (errBar) errBar.style.display = 'none';
  const achStack = $('#arcadeAchBannerStack');
  if (achStack) achStack.innerHTML = '';

  document.body.classList.remove('arcade-player-open');

  if (playerOpen) {
    playerOpen = false;
    resumeParticlesAfterModal();
    resumeHomeHudLoop();
    restoreAmbientAfterMedia();
  }

  activeGame = null;
  activeDetail = null;
  activeDailyContext = null;
  syncDailyModeUi();
  isGamePaused = false;
  isGameOver = false;
  isGameReady = false;
  lastGameOverInfo = null;
  lastSubmittedRank = null;
}

export async function leaveArcadeRoom(notifyServer = true) {
  const code = activeRoomCode;
  if (notifyServer && code && getUserFn()) {
    try {
      await api(`/api/arcade/rooms/${encodeURIComponent(code)}/leave`, { method: 'POST', body: '{}' });
    } catch {
      // 忽略离房网络异常，仍继续本地清理
    }
  }
  teardownPlayer();
  if (window.location.hash.startsWith('#arcade/')) {
    history.replaceState(null, '', `${window.location.pathname}#arcade`);
  }
  loadArcade(getUserFn()).catch(() => {});
}

export function closeArcadePlayer(force = false) {
  if (!playerOpen) return;
  if (isRoomMode) {
    if (!force && activeRoomState?.room?.status === 'playing') {
      if (!confirm('对局正在进行中，确定离开联机房间？你可以凭房间码随时重连。')) {
        return;
      }
    }
    leaveArcadeRoom(true);
    return;
  }
  if (!force && isGameReady && !isGameOver) {
    if (!confirm('确定离开当前机台？未保存的对局进度可能丢失。')) {
      return;
    }
  }

  teardownPlayer();

  // 退出游戏舱恢复 hash 为 #arcade
  if (window.location.hash.startsWith('#arcade/')) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}#arcade`);
  }
  loadArcade(getUserFn()).catch(() => {});
}

function mountGameIframe(playUrl, game, roomController = null) {
  const mount = $('#arcadeIframeMount');
  if (!mount) return;

  if (activeBridge) {
    activeBridge.destroy();
    activeBridge = null;
  }
  if (activeIframe) {
    activeIframe.remove();
    activeIframe = null;
  }

  isGameReady = false;
  isGamePaused = false;
  isGameOver = false;
  const pauseBtn = $('#arcadePauseBtn');
  if (pauseBtn) pauseBtn.textContent = '⏸ 暂停';
  const goOverlay = $('#arcadeGameOverOverlay');
  if (goOverlay) goOverlay.style.display = 'none';
  const errBar = $('#arcadeErrorBar');
  if (errBar) errBar.style.display = 'none';
  const achStack = $('#arcadeAchBannerStack');
  if (achStack) achStack.innerHTML = '';

  startBootLoader();

  const iframe = document.createElement('iframe');
  iframe.className = 'arcade-game-iframe';
  iframe.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
  iframe.setAttribute('allow', 'gamepad; fullscreen');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', game.title || game.slug);
  iframe.setAttribute('tabindex', '0');
  mount.innerHTML = '';
  mount.appendChild(iframe);
  activeIframe = iframe;

  activeBridge = createGameBridge(iframe, {
    slug: game.slug,
    version: String(game.current_version || ''),
    getUser: getUserFn,
    getMuted: () => isGameMuted,
    getVolume: () => 0.75,
    getGuestNickname: () => localStorage.getItem(GUEST_NICK_KEY) || '赛博访客',
    getDaily: () => activeDailyContext,
    roomController,
    onReady: () => {
      isGameReady = true;
      finishBootLoader();
      if (!isRoomMode || activeRoomState?.room?.status === 'playing') {
        focusGameIframe();
      }
    },
    onGameOver: (info) => {
      handleGameOverOverlay(info);
    },
    onAchievement: (evt) => {
      if (!evt) return;
      if (evt.guestHint) {
        showToast('🏆 达成成就！登录后成就将被永久记录', 'ok');
        return;
      }
      if (evt.unlocked && !evt.already && evt.achievement) {
        showAchievementUnlockBanner(evt.achievement);
        if (activeGame?.slug) loadGameAchievements(activeGame.slug);
      }
    },
    onError: (err) => {
      reportArcadeError({
        slug: err?.slug || game.slug,
        version: err?.version || String(game.current_version || ''),
        message: err?.message || '未知脚本异常',
        stack: err?.stack || '',
        filename: err?.filename || '',
        lineno: err?.lineno || 0,
        colno: err?.colno || 0,
      });
      const bar = $('#arcadeErrorBar');
      const txt = $('#arcadeErrorText');
      if (bar && txt) {
        txt.textContent = `⚠ 运行错误：${err?.message || '未知脚本异常'}`;
        bar.style.display = 'flex';
      }
    },
    onTimeout: () => {
      showBootTimeout();
    },
    loadTimeoutMs: 10000,
  });

  iframe.src = playUrl;
}

export async function openArcadeGame(slug, options = {}) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug) return;

  let detail;
  try {
    detail = await api(`/api/arcade/games/${encodeURIComponent(cleanSlug)}`);
  } catch (err) {
    showToast(err.message || '无法启动该机台', 'err');
    return;
  }

  const game = detail.game;
  const playUrl =
    options.previewUrl ||
    detail.playUrl ||
    (detail.versions?.[0]?.previewUrl || '');
  if (!playUrl) {
    showToast('该机台尚未上传可运行的代码版本', 'err');
    return;
  }

  // 若已处于打开状态，先彻底清理旧桥接（不重复暂停粒子）
  if (playerOpen) {
    teardownRoomConnection();
    stopBootTimer();
    stopScoreAnim();
    releaseAllVpadKeys();
    activeBridge?.destroy();
    activeBridge = null;
    activeIframe?.remove();
    activeIframe = null;
  } else {
    playerOpen = true;
    stopFeaturedAutoplay();
    pauseParticlesForModal();
    pauseHomeHudLoop();
    duckAmbientForMedia();
    document.body.classList.add('arcade-player-open');
  }

  activeGame = game;
  activeDetail = detail;
  activeDailyContext = null;
  if (options.daily && game.supports_daily) {
    try {
      const dailyInfo = await api(`/api/arcade/games/${encodeURIComponent(game.slug)}/daily`);
      if (dailyInfo?.date && dailyInfo?.seed) {
        activeDailyContext = {
          available: true,
          date: dailyInfo.date,
          seed: dailyInfo.seed,
          week: dailyInfo.week || '',
        };
      }
    } catch {
      activeDailyContext = null;
    }
  }
  rotateHintDismissed = false;
  gamepadHiddenByUser = false;
  activeLbRange = activeDailyContext?.available ? 'daily' : 'all';
  syncDailyModeUi();

  // 更新深链 #arcade/<slug>
  const targetHash = `#arcade/${game.slug}`;
  if (window.location.hash !== targetHash) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
  }

  // 填充游戏舱顶栏与右侧信息栏
  $('#arcadePlayerTitle').textContent = game.title;
  $('#arcadePlayerBadge').textContent = (GENRE_LABELS[game.genre] || game.genre).toUpperCase();
  $('#arcadeSideVersion').textContent = `v${game.current_version || detail.versions?.[0]?.version || 1}`;
  $('#arcadeSideUpdated').innerHTML = timeTagHtml(game.updated_at || game.created_at);
  $('#arcadeSideDesc').textContent = game.summary || game.description_md || '暂无补充说明。';

  renderSidebarControls(detail.controls || game.controls || []);
  renderMyBestBox(detail.myBest, game);
  renderSidebarLeaderboard(detail.leaderboard || [], game);
  switchSidebarTab('info');
  renderSidebarAchievements([]);
  loadGameAchievements(game.slug);
  $$('#arcadeLbRangeSeg [data-lb-range]').forEach((b) =>
    b.classList.toggle('active', b.dataset.lbRange === activeLbRange)
  );
  if (activeLbRange === 'daily') {
    refreshPlayerLeaderboard('daily');
  }

  // 设置画布纵横比
  const frame = $('#arcadeCabinetFrame');
  if (frame) {
    frame.style.setProperty('--arcade-aspect', ASPECT_CSS_MAP[game.aspect] || '16 / 9');
    frame.dataset.aspect = game.aspect || '16:9';
  }

  // 显示游戏舱与同步触控/横屏提示
  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'flex';
  $('#arcadePlayerBody')?.classList.toggle('info-collapsed', infoCollapsed);
  $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!infoCollapsed));
  $('#arcadeMuteBtn').textContent = isGameMuted ? '🔇 已静音' : '🔊 声音';
  syncVirtualGamepadVisibility();
  updateRotateHint();

  // 绑定仅游戏舱打开期间存活的监听（退出时必定解绑）
  if (!boundPlayerKeydown) {
    boundPlayerKeydown = (e) => {
      if (!playerOpen) return;
      if (e.key === 'Escape') {
        // 如果结算面板打开，Esc 直接退出
        if (isGameOver) {
          e.preventDefault();
          closeArcadePlayer(true);
          return;
        }
        e.preventDefault();
        if (!isGamePaused) {
          isGamePaused = true;
          activeBridge?.pause();
          const btn = $('#arcadePauseBtn');
          if (btn) btn.textContent = '▶ 继续';
          showToast('⏸ 游戏已暂停 — 再按一次 Esc 返回大厅', 'ok');
        } else {
          closeArcadePlayer(false);
        }
      }
    };
    document.addEventListener('keydown', boundPlayerKeydown);
  }

  if (!boundPlayerResize) {
    boundPlayerResize = () => {
      if (!playerOpen) return;
      updateRotateHint();
      syncVirtualGamepadVisibility();
    };
    window.addEventListener('resize', boundPlayerResize);
  }

  // 挂载 iframe 并建立通信桥
  mountGameIframe(playUrl, game);

  // 记录本地「继续游玩」与服务端游玩计数
  recordRecentPlayed(game.slug);
  api(`/api/arcade/games/${encodeURIComponent(game.slug)}/play`, { method: 'POST' }).catch(() => {});
}

/* ==================== 2.5 联机开房弹窗、房间码加入与全屏联机游戏舱 ==================== */

function copyTextWithFallback(text, okMsg) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(
      () => showToast(okMsg, 'ok'),
      () => prompt('复制以下内容：', text)
    );
  } else {
    prompt('复制以下内容：', text);
  }
}

function getRoomInviteUrl(code) {
  return `${window.location.origin}/?arcadeRoom=${encodeURIComponent(code)}#arcade`;
}

function getOnlineCapableGames() {
  const isAdmin = getUserFn()?.role === 'admin';
  return allGamesCache.filter(
    (g) => (g.multiplayer_mode === 'online' || g.multiplayer_mode === 'both') && (isAdmin || g.status === 'published')
  );
}

function renderCreateRoomDynamicPlayers(game) {
  const sec = $('#crPlayersSection');
  const botWrap = $('#crBotWrap');
  const botCb = $('#crAllowBotFill');
  if (!sec) return;

  if (!game) {
    sec.innerHTML = '<div class="gb-time">暂无支持在线联机的游戏。</div>';
    if (botWrap) botWrap.style.display = 'none';
    return;
  }

  const minP = Math.max(2, Number(game.min_players || 2));
  const maxP = Math.min(6, Math.max(minP, Number(game.max_players || minP)));
  const recP = Math.min(maxP, Math.max(minP, Number(game.recommended_players || minP)));

  if (game.fixed_players) {
    createRoomSelectedPlayers = maxP;
    sec.innerHTML = `
      <label>对局人数</label>
      <div class="arcade-cr-fixed-note">
        🔒 本游戏为固定 <strong>${maxP}</strong> 人对局（不可增减人数）
      </div>
    `;
  } else {
    createRoomSelectedPlayers = recP;
    const chips = [];
    for (let n = minP; n <= maxP; n += 1) {
      const isRec = n === recP;
      chips.push(`
        <button class="arcade-player-chip ${n === createRoomSelectedPlayers ? 'active' : ''}" type="button" data-cr-players="${n}">
          <strong>${n} 人</strong>
          ${isRec ? '<span class="arcade-rec-tag">推荐</span>' : ''}
        </button>
      `);
    }
    sec.innerHTML = `
      <label>选择房间人数（${minP}–${maxP} 人）</label>
      <div class="arcade-player-chips" id="crPlayerChips">${chips.join('')}</div>
    `;
  }

  if (botWrap) {
    botWrap.style.display = game.allow_bot_fill ? 'flex' : 'none';
  }
  if (botCb) {
    botCb.checked = Boolean(game.allow_bot_fill);
  }
}

export async function openCreateRoomModal(preselectSlug = '') {
  if (!getUserFn()) {
    showToast('请先登录或注册后再开设联机房（受邀加入朋友房间可免注册）', 'err');
    depsRef.openAuthLoginModal?.();
    return;
  }
  if (!allGamesCache.length) {
    try {
      const res = await api('/api/arcade/games');
      allGamesCache = res.games || [];
    } catch {
      // ignore
    }
  }
  const games = getOnlineCapableGames();
  if (!games.length) {
    showToast('当前游戏厅暂无支持在线联机的游戏', 'err');
    return;
  }

  const sel = $('#crGameSelect');
  if (sel) {
    sel.innerHTML = games
      .map((g) => `<option value="${escapeHtml(g.slug)}">${escapeHtml(g.title)}（${escapeHtml(getMultiplayerBadgeText(g))}）</option>`)
      .join('');
    if (preselectSlug && games.some((g) => g.slug === preselectSlug)) {
      sel.value = preselectSlug;
    }
    const chosen = games.find((g) => g.slug === sel.value) || games[0];
    renderCreateRoomDynamicPlayers(chosen);
  }
  if ($('#crIsPrivate')) $('#crIsPrivate').checked = false;
  setNotice('#crNotice', '');
  openModal('arcadeCreateRoomModal');
}

function openJoinCodeModal() {
  if ($('#jcRoomCodeInput')) $('#jcRoomCodeInput').value = '';
  setNotice('#jcNotice', '');
  openModal('arcadeJoinCodeModal');
  setTimeout(() => $('#jcRoomCodeInput')?.focus(), 40);
}

function renderMpSidebarSeats(room) {
  const card = $('#arcadeMpSeatsSideCard');
  const list = $('#arcadeMpSideSeatsList');
  const roundBadge = $('#arcadeMpSideRound');
  if (!card || !list || !room) return;

  card.style.display = 'block';
  if (roundBadge) {
    roundBadge.textContent = room.roundNo > 0 ? `第 ${room.roundNo} 局` : '等待中';
  }

  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const rows = [];
  for (let i = 0; i < room.maxPlayers; i += 1) {
    const s = bySeat.get(i);
    if (!s) {
      rows.push(`
        <div class="arcade-mp-side-seat is-empty">
          <span class="arcade-seat-dot"></span>
          <span class="arcade-mp-side-name">空位 #${i + 1}</span>
        </div>
      `);
      continue;
    }
    const isMe = room.mySeat === i;
    const seatNameHtml = s.username
      ? `<button type="button" class="arcade-mp-side-name player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看玩家档案">${escapeHtml(s.nickname)}</button>`
      : `<span class="arcade-mp-side-name">${escapeHtml(s.nickname)}</span>`;
    rows.push(`
      <div class="arcade-mp-side-seat ${isMe ? 'is-me' : ''}">
        <span class="arcade-seat-dot ${s.online ? 'online' : ''}" style="--seat-color:${escapeHtml(s.avatarColor || '#00F3FF')};"></span>
        ${seatNameHtml}
        <span class="arcade-mp-side-tags">
          ${s.isHost ? '<span class="badge badge-primary">房主</span>' : ''}
          ${s.isBot ? '<span class="badge badge-private">BOT</span>' : ''}
          ${isMe ? '<span class="badge badge-success">我</span>' : ''}
        </span>
      </div>
    `);
  }
  list.innerHTML = rows.join('');
}

function renderMpLobbyOverlay() {
  const overlay = $('#arcadeMpLobbyOverlay');
  if (!overlay || !isRoomMode || !activeRoomState?.room) {
    if (overlay) overlay.style.display = 'none';
    return;
  }

  const room = activeRoomState.room;
  const user = getUserFn();

  // 未登录游客免注册一键入座条
  const guestBar = $('#arcadeMpGuestBar');
  if (guestBar) {
    const showGuest = !user && room.status === 'waiting';
    guestBar.style.display = showGuest ? 'flex' : 'none';
    if (showGuest && $('#arcadeMpGuestNick') && !$('#arcadeMpGuestNick').value) {
      $('#arcadeMpGuestNick').value = localStorage.getItem(GUEST_NICK_KEY) || '';
    }
  }

  renderMpSidebarSeats(room);

  if (room.status !== 'waiting') {
    overlay.style.display = 'none';
    return;
  }

  overlay.style.display = 'flex';
  const titleEl = $('#arcadeMpLobbyTitle');
  const countEl = $('#arcadeMpLobbyCount');
  const gridEl = $('#arcadeMpSeatsGrid');
  const hintEl = $('#arcadeMpStartHint');
  const readyBtn = $('#arcadeMpReadyBtn');
  const addBotBtn = $('#arcadeMpAddBotBtn');
  const remBotBtn = $('#arcadeMpRemoveBotBtn');
  const startBtn = $('#arcadeMpStartBtn');
  const inviteUserForm = $('#arcadeMpInviteUserForm');
  if (inviteUserForm) {
    inviteUserForm.style.display = room.isHost ? 'flex' : 'none';
  }

  if (titleEl) titleEl.textContent = `${room.game?.title || room.gameSlug} · 房间 ${room.code}`;
  if (countEl) countEl.textContent = `${room.occupied} / ${room.maxPlayers}`;

  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const cards = [];
  for (let i = 0; i < room.maxPlayers; i += 1) {
    const s = bySeat.get(i);
    if (!s) {
      cards.push(`
        <div class="arcade-mp-seat-card is-empty">
          <div class="arcade-seat-idx">SEAT ${i + 1}</div>
          <div class="arcade-seat-empty-txt">等待玩家入座…</div>
        </div>
      `);
      continue;
    }
    const isMe = room.mySeat === i;
    const initial = String(s.nickname || '?').slice(0, 1).toUpperCase();
    cards.push(`
      <div class="arcade-mp-seat-card ${isMe ? 'is-me' : ''} ${s.ready ? 'is-ready' : ''}">
        <div class="arcade-seat-top">
          <span class="arcade-seat-idx">SEAT ${i + 1}</span>
          <span class="arcade-seat-online ${s.online ? 'online' : ''}">${s.isBot ? 'AI' : s.online ? '● 在线' : '○ 离线'}</span>
        </div>
        <div class="arcade-seat-user">
          <span class="arcade-seat-avatar" style="background:${escapeHtml(s.avatarColor || '#00F3FF')};">${escapeHtml(initial)}</span>
          ${
            s.username
              ? `<button type="button" class="arcade-seat-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看玩家档案">${escapeHtml(s.nickname)}</button>`
              : `<strong class="arcade-seat-nick">${escapeHtml(s.nickname)}</strong>`
          }
        </div>
        <div class="arcade-seat-badges">
          ${s.isHost ? '<span class="badge badge-primary">房主</span>' : ''}
          ${s.isBot ? '<span class="badge badge-private">🤖 BOT</span>' : ''}
          ${isMe ? '<span class="badge">我</span>' : ''}
          <span class="badge ${s.ready ? 'badge-success' : 'badge-highlight'}">${s.ready ? '✓ 已准备' : '等待中'}</span>
        </div>
      </div>
    `);
  }
  if (gridEl) gridEl.innerHTML = cards.join('');

  const mySeatObj = room.mySeat >= 0 ? bySeat.get(room.mySeat) : null;
  const humans = (room.seats || []).filter((s) => !s.isBot);
  const bots = (room.seats || []).filter((s) => s.isBot);
  const unreadyHumans = humans.filter((s) => !s.isHost && !s.ready);

  if (readyBtn) {
    if (user && mySeatObj && !room.isHost) {
      readyBtn.style.display = 'inline-flex';
      readyBtn.textContent = mySeatObj.ready ? '✕ 取消准备' : '✓ 准备';
    } else {
      readyBtn.style.display = 'none';
    }
  }

  if (addBotBtn) {
    addBotBtn.style.display = room.isHost && room.allowBotFill && room.occupied < room.maxPlayers ? 'inline-flex' : 'none';
  }
  if (remBotBtn) {
    remBotBtn.style.display = room.isHost && room.allowBotFill && bots.length > 0 ? 'inline-flex' : 'none';
  }

  let blockReason = '';
  if (!user) {
    blockReason = '在上方输入昵称点击「一键入座」即可直接加入本局，无需注册密码。';
  } else if (room.mySeat < 0) {
    blockReason = '当前座位已满，你正以旁观者身份等待开局。';
  } else if (room.fixedPlayers && room.occupied !== room.maxPlayers) {
    blockReason = `本游戏为固定 ${room.maxPlayers} 人局，还差 ${room.maxPlayers - room.occupied} 人入座${room.allowBotFill ? '（或添加 Bot 补位）' : ''}。`;
  } else if (room.occupied < room.minPlayers) {
    blockReason = `人数不足，至少还差 ${room.minPlayers - room.occupied} 人才能开局。`;
  } else if (unreadyHumans.length > 0) {
    blockReason = `等待玩家准备：${unreadyHumans.map((u) => u.nickname).join('、')}`;
  } else if (!room.isHost) {
    blockReason = '全员已就绪，等待房主点击「开始对局」…';
  }

  if (hintEl) {
    hintEl.textContent = blockReason;
    hintEl.style.display = blockReason ? 'block' : 'none';
  }

  if (startBtn) {
    if (room.isHost) {
      startBtn.style.display = 'inline-flex';
      const canStart =
        humans.length >= 1 &&
        (room.fixedPlayers ? room.occupied === room.maxPlayers : room.occupied >= room.minPlayers) &&
        unreadyHumans.length === 0;
      startBtn.disabled = !canStart;
      startBtn.title = canStart ? '立即开始联机对局' : blockReason;
    } else {
      startBtn.style.display = 'none';
    }
  }
}

function renderMpFinishOverlay(result) {
  activeMpFinishResult = result;
  const overlay = $('#arcadeMpFinishOverlay');
  if (!overlay || !activeRoomState?.room) return;

  const room = activeRoomState.room;
  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const winners = Array.isArray(result?.winnerSeats) ? result.winnerSeats : [];

  const winEl = $('#arcadeMpFinishWinners');
  const sumEl = $('#arcadeMpFinishSummary');
  const scoresEl = $('#arcadeMpFinishScores');
  const waitEl = $('#arcadeMpFinishWaitText');
  const rematchBtn = $('#arcadeMpRematchBtn');
  const leaveBtn = $('#arcadeMpFinishLeaveBtn');

  if (winEl) {
    if (!winners.length) {
      winEl.textContent = '🤝 平局收官';
    } else {
      const names = winners.map((s) => bySeat.get(Number(s))?.nickname || `Seat ${Number(s) + 1}`);
      winEl.textContent = `🏆 胜者：${names.join(' / ')}`;
    }
  }
  if (sumEl) sumEl.textContent = result?.summary || '本局联机对战已结束';

  if (scoresEl) {
    const scoreMap = result?.scores && typeof result.scores === 'object' ? result.scores : null;
    if (scoreMap) {
      const rows = (room.seats || []).map((s) => {
        const val = scoreMap[String(s.seatIndex)];
        const isWin = winners.includes(s.seatIndex);
        return `
          <div class="arcade-lb-row ${isWin ? 'is-me' : ''}">
            <span class="arcade-lb-rank">S${s.seatIndex + 1}</span>
            <span class="arcade-lb-nick">${escapeHtml(s.nickname)}${isWin ? ' 🏆' : ''}</span>
            <strong class="arcade-lb-score">${escapeHtml(val !== undefined ? String(val) : '--')}</strong>
          </div>
        `;
      });
      scoresEl.innerHTML = rows.join('');
    } else {
      scoresEl.innerHTML = '';
    }
  }

  if (rematchBtn) rematchBtn.style.display = room.isHost ? 'inline-flex' : 'none';
  if (waitEl) waitEl.style.display = room.isHost ? 'none' : 'block';
  if (leaveBtn) leaveBtn.textContent = room.isHost ? '← 返回大厅' : '🚪 离开房间';
  overlay.style.display = 'flex';
}

function buildRoomController(code) {
  return {
    roomCode: code,
    getRoomInfo: () => activeRoomState,
    async broadcast(type, data) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/event`, {
        method: 'POST',
        body: JSON.stringify({ type, data, targetSeat: null }),
      });
    },
    async sendTo(targetSeat, type, data) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/event`, {
        method: 'POST',
        body: JSON.stringify({ type, data, targetSeat }),
      });
    },
    async saveSnapshot({ publicState, privateStates, hostState }) {
      const body = hostState !== undefined ? { publicState, privateStates, hostState } : { publicState, privateStates };
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/snapshot`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
    async finishMatch({ winnerSeats, scores, summary }) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/finish`, {
        method: 'POST',
        body: JSON.stringify({ winnerSeats, scores, summary }),
      });
    },
  };
}

function connectRoomStream(code) {
  if (activeRoomSse) {
    try {
      activeRoomSse.close();
    } catch {
      // ignore
    }
    activeRoomSse = null;
  }

  const sse = new EventSource(`/api/arcade/rooms/${encodeURIComponent(code)}/stream`);
  activeRoomSse = sse;

  sse.onopen = async () => {
    const bar = $('#arcadeMpReconnectBar');
    if (bar) bar.style.display = 'none';
    if (roomHadDisconnect && isRoomMode && activeRoomCode === code) {
      roomHadDisconnect = false;
      try {
        const fresh = await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
        activeRoomState = fresh;
        renderMpLobbyOverlay();
        activeBridge?.pushRoomState(fresh);
        showToast('✅ 联机通道已重连，已恢复最新对局状态', 'ok');
      } catch {
        // ignore
      }
    }
  };

  sse.onerror = () => {
    if (!isRoomMode || activeRoomCode !== code) return;
    roomHadDisconnect = true;
    const bar = $('#arcadeMpReconnectBar');
    if (bar) bar.style.display = 'flex';
  };

  sse.addEventListener('room_state', (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    try {
      const payload = JSON.parse(e.data);
      activeRoomState = { room: payload.room, snapshot: payload.snapshot };
      renderMpLobbyOverlay();
      if (payload.room?.status === 'playing') {
        const finOv = $('#arcadeMpFinishOverlay');
        if (finOv) finOv.style.display = 'none';
      }
      activeBridge?.pushRoomState(activeRoomState);
    } catch {
      // ignore malformed
    }
  });

  sse.addEventListener('game_start', async (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    try {
      const parsed = JSON.parse(e.data || '{}');
      const fresh = parsed?.room
        ? { room: parsed.room, snapshot: parsed.snapshot }
        : await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
      activeRoomState = fresh;
      renderMpLobbyOverlay();
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      activeBridge?.pushRoomStart(fresh);
      focusGameIframe();
    } catch {
      // ignore
    }
  });

  sse.addEventListener('game_event', (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    try {
      const ev = JSON.parse(e.data);
      activeBridge?.pushRoomEvent(ev);
    } catch {
      // ignore
    }
  });

  sse.addEventListener('game_rematch', async (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    try {
      const parsed = JSON.parse(e.data || '{}');
      const fresh = parsed?.room
        ? { room: parsed.room, snapshot: parsed.snapshot }
        : await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
      activeRoomState = fresh;
      renderMpLobbyOverlay();
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      activeBridge?.pushRoomRematch(fresh);
      focusGameIframe();
      showToast(`🔄 第 ${fresh.room?.roundNo || 1} 局已开启！`, 'ok');
    } catch {
      // ignore
    }
  });

  sse.addEventListener('match_finished', (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    try {
      const result = JSON.parse(e.data);
      if (activeRoomState?.room) activeRoomState.room.status = 'finished';
      renderMpFinishOverlay(result);
    } catch {
      // ignore
    }
  });

  sse.addEventListener('room_closed', (e) => {
    if (!isRoomMode || activeRoomCode !== code) return;
    let reason = 'closed';
    try {
      reason = JSON.parse(e.data)?.reason || 'closed';
    } catch {
      // ignore
    }
    activeBridge?.pushRoomClosed(reason);
    showToast('房间已关闭，即将返回游戏厅大厅', 'err');
    teardownPlayer();
    if (window.location.hash.startsWith('#arcade/')) {
      history.replaceState(null, '', `${window.location.pathname}#arcade`);
    }
    loadArcade(getUserFn()).catch(() => {});
  });
}

export async function openArcadeRoom(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(code)) {
    showToast('无效的 6 位房间码', 'err');
    return;
  }

  let payload;
  try {
    payload = await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
  } catch (err) {
    showToast(err.message || '房间不存在或已关闭', 'err');
    return;
  }

  // 已登录用户进入等待中的房间时自动幂等入座
  if (getUserFn() && payload.room?.mySeat < 0 && payload.room?.status === 'waiting') {
    try {
      payload = await api(`/api/arcade/rooms/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        body: '{}',
      });
    } catch (err) {
      showToast(err.message || '座位已满，将以旁观者身份进入', 'ok');
    }
  }

  const room = payload.room;
  const game = room?.game;
  if (!game || !game.playUrl) {
    showToast('该房间对应的游戏版本不可用', 'err');
    return;
  }

  let detail = null;
  try {
    detail = await api(`/api/arcade/games/${encodeURIComponent(game.slug)}`);
  } catch {
    detail = { game, controls: [], leaderboard: [], myBest: null, playUrl: game.playUrl };
  }

  if (playerOpen) {
    teardownRoomConnection();
    stopBootTimer();
    stopScoreAnim();
    releaseAllVpadKeys();
    activeBridge?.destroy();
    activeBridge = null;
    activeIframe?.remove();
    activeIframe = null;
  } else {
    playerOpen = true;
    stopFeaturedAutoplay();
    pauseParticlesForModal();
    pauseHomeHudLoop();
    duckAmbientForMedia();
    document.body.classList.add('arcade-player-open');
  }

  isRoomMode = true;
  activeRoomCode = code;
  activeRoomState = { room: payload.room, snapshot: payload.snapshot };
  activeGame = detail.game || game;
  activeDetail = detail;
  rotateHintDismissed = false;
  gamepadHiddenByUser = false;
  activeLbRange = 'all';

  // 更新地址为 #arcade/room/<CODE>（清除 ?arcadeRoom= 查询串防止刷新反复弹窗）
  const cleanSearch = new URLSearchParams(window.location.search);
  cleanSearch.delete('arcadeRoom');
  const qsStr = cleanSearch.toString();
  const nextUrl = `${window.location.pathname}${qsStr ? `?${qsStr}` : ''}#arcade/room/${code}`;
  history.replaceState(null, '', nextUrl);

  // 填充游戏舱顶栏与右侧栏
  $('#arcadePlayerTitle').textContent = activeGame.title;
  $('#arcadePlayerBadge').textContent = 'ONLINE';
  if ($('#arcadeMpCodePill')) {
    $('#arcadeMpCodePill').textContent = `ROOM: ${code}`;
    $('#arcadeMpCodePill').style.display = 'inline-flex';
  }
  if ($('#arcadeMpInviteBtn')) $('#arcadeMpInviteBtn').style.display = 'inline-flex';
  if ($('#arcadeMpLeaveBtn')) $('#arcadeMpLeaveBtn').style.display = 'inline-flex';
  if ($('#arcadePauseBtn')) $('#arcadePauseBtn').style.display = 'none';
  if ($('#arcadeRestartBtn')) $('#arcadeRestartBtn').style.display = 'none';
  if ($('#arcadeBackBtn')) $('#arcadeBackBtn').style.display = 'none';

  $('#arcadeSideVersion').textContent = `v${activeGame.current_version || 1}`;
  $('#arcadeSideUpdated').innerHTML = timeTagHtml(activeGame.updated_at || activeGame.created_at);
  $('#arcadeSideDesc').textContent = activeGame.summary || activeGame.description_md || '暂无补充说明。';

  renderSidebarControls(detail.controls || activeGame.controls || []);
  renderMyBestBox(detail.myBest, activeGame);
  renderSidebarLeaderboard(detail.leaderboard || [], activeGame);
  switchSidebarTab('info');
  renderSidebarAchievements([]);
  loadGameAchievements(activeGame.slug);

  const frame = $('#arcadeCabinetFrame');
  if (frame) {
    frame.style.setProperty('--arcade-aspect', ASPECT_CSS_MAP[activeGame.aspect] || '16 / 9');
    frame.dataset.aspect = activeGame.aspect || '16:9';
  }

  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'flex';
  $('#arcadePlayerBody')?.classList.toggle('info-collapsed', infoCollapsed);
  $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!infoCollapsed));
  $('#arcadeMuteBtn').textContent = isGameMuted ? '🔇 已静音' : '🔊 声音';
  syncVirtualGamepadVisibility();
  updateRotateHint();

  if (!boundPlayerKeydown) {
    boundPlayerKeydown = (e) => {
      if (!playerOpen) return;
      if (e.key === 'Escape' && !isRoomMode) {
        if (isGameOver) {
          e.preventDefault();
          closeArcadePlayer(true);
          return;
        }
        e.preventDefault();
        if (!isGamePaused) {
          isGamePaused = true;
          activeBridge?.pause();
          const btn = $('#arcadePauseBtn');
          if (btn) btn.textContent = '▶ 继续';
          showToast('⏸ 游戏已暂停 — 再按一次 Esc 返回大厅', 'ok');
        } else {
          closeArcadePlayer(false);
        }
      }
    };
    document.addEventListener('keydown', boundPlayerKeydown);
  }

  if (!boundPlayerResize) {
    boundPlayerResize = () => {
      if (!playerOpen) return;
      updateRotateHint();
      syncVirtualGamepadVisibility();
    };
    window.addEventListener('resize', boundPlayerResize);
  }

  const controller = buildRoomController(code);
  mountGameIframe(game.playUrl, activeGame, controller);
  renderMpLobbyOverlay();
  connectRoomStream(code);
}

/* ==================== 3. 模块初始化与事件委托 ==================== */

export function initArcade(getUser, deps = {}) {
  if (initialized) return;
  initialized = true;
  getUserFn = getUser;
  depsRef = deps;

  // 番茄钟专注期摸鱼提醒关闭按钮（仅提醒不阻止）
  $('#arcadeFocusWarnCloseBtn')?.addEventListener('click', () => {
    focusWarnDismissed = true;
    const banner = $('#arcadeFocusWarnBanner');
    if (banner) banner.style.display = 'none';
  });

  // 精选推荐大横幅交互（左右切换、缩略图点击/悬停、悬停暂停轮播、快捷开玩与筛选）
  const featuredStage = $('#arcadeFeaturedStage');
  featuredStage?.addEventListener('pointerenter', () => {
    featuredPaused = true;
    stopFeaturedAutoplay();
  });
  featuredStage?.addEventListener('pointerleave', () => {
    featuredPaused = false;
    startFeaturedAutoplay();
  });
  featuredStage?.addEventListener('focusin', () => {
    featuredPaused = true;
    stopFeaturedAutoplay();
  });
  featuredStage?.addEventListener('focusout', (e) => {
    if (!featuredStage.contains(e.relatedTarget)) {
      featuredPaused = false;
      startFeaturedAutoplay();
    }
  });
  featuredStage?.addEventListener('pointerover', (e) => {
    const thumb = e.target.closest('[data-hero-thumb-idx]');
    if (!thumb || isCoarseTouchDevice()) return;
    const nextIdx = Number.parseInt(thumb.dataset.heroThumbIdx, 10);
    if (Number.isInteger(nextIdx) && nextIdx !== featuredIndex && nextIdx >= 0 && nextIdx < featuredGamesCache.length) {
      featuredIndex = nextIdx;
      renderFeaturedStage(false);
    }
  });
  featuredStage?.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-hero-step]');
    if (stepBtn && featuredGamesCache.length > 1) {
      const delta = Number.parseInt(stepBtn.dataset.heroStep, 10) || 1;
      featuredIndex = (featuredIndex + delta + featuredGamesCache.length) % featuredGamesCache.length;
      renderFeaturedStage(false);
      return;
    }
    const thumb = e.target.closest('[data-hero-thumb-idx]');
    if (thumb) {
      const nextIdx = Number.parseInt(thumb.dataset.heroThumbIdx, 10);
      if (Number.isInteger(nextIdx) && nextIdx >= 0 && nextIdx < featuredGamesCache.length) {
        featuredIndex = nextIdx;
        renderFeaturedStage(false);
      }
      return;
    }
    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      activeTag = tagBtn.dataset.filterTag || '';
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }
    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      activeCreator = creatorBtn.dataset.filterCreator || '';
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }
    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }
    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
      return;
    }
  });

  // 排序分栏 Tab
  $('#arcadeSortTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-sort]');
    if (!btn) return;
    activeSort = btn.dataset.arcadeSort || 'popular';
    currentPage = 1;
    renderSortTabs();
    loadArcade(getUserFn()).catch(() => {});
  });

  // 分类筛选 & 更多分类展开
  $('#arcadeGenreBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-more-genres]')) {
      showAllGenres = !showAllGenres;
      renderGenreBar();
      return;
    }
    const btn = e.target.closest('[data-arcade-genre]');
    if (!btn) return;
    activeGenre = btn.dataset.arcadeGenre || '';
    currentPage = 1;
    loadArcade(getUserFn()).catch(() => {});
  });

  // 热门细分标签筛选 & 展开
  $('#arcadeHotTagsBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-more-tags]')) {
      showAllHotTags = !showAllHotTags;
      renderHotTagsBar();
      return;
    }
    const btn = e.target.closest('[data-hot-tag]');
    if (!btn) return;
    const nextTag = btn.dataset.hotTag || '';
    activeTag = activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
    currentPage = 1;
    loadArcade(getUserFn()).catch(() => {});
  });

  // 人数模式快捷芯片
  $('#arcadePlayersModeBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-players]');
    if (!btn) return;
    activePlayersMode = btn.dataset.arcadePlayers || 'all';
    currentPage = 1;
    renderPlayersModeBar();
    loadArcade(getUserFn()).catch(() => {});
  });

  // 激活筛选胶囊（一键清除 #tag / 创建者 / 全部）
  $('#arcadeActiveFiltersBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-filter]');
    if (!btn) return;
    const kind = btn.dataset.clearFilter;
    if (kind === 'tag') activeTag = '';
    else if (kind === 'creator') activeCreator = '';
    else resetAllFilters();
    currentPage = 1;
    loadArcade(getUserFn()).catch(() => {});
  });

  // 搜索（300ms 防抖）
  $('#arcadeSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = String(e.target.value || '').trim();
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
    }, 300);
  });

  // 分页条交互（页码切换 + 每页数量切换）
  $('#arcadePaginationBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.arcadePage);
    const totalPages = Math.max(1, Math.ceil(filteredGamesCache.length / pageSize));
    if (!Number.isInteger(next) || next < 1 || next > totalPages || next === currentPage) return;
    currentPage = next;
    expandedRowSlug = '';
    renderGamesGrid();
    $('#arcadeSortTabs')?.scrollIntoView({ behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth', block: 'start' });
  });

  $('#arcadePaginationBar')?.addEventListener('change', (e) => {
    if (e.target.id !== 'arcadePageSizeSelect') return;
    const nextSize = Number(e.target.value);
    if (!VALID_PAGE_SIZES.includes(nextSize)) return;
    pageSize = nextSize;
    currentPage = 1;
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(pageSize));
    } catch {
      // ignore
    }
    renderGamesGrid();
  });

  // 右侧实时悬停预览面板交互（标签/创建者筛选 + 开玩/联机）
  $('#arcadeHoverPreview')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      const nextTag = tagBtn.dataset.filterTag || '';
      activeTag = activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }
    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      const nextCreator = creatorBtn.dataset.filterCreator || '';
      activeCreator = activeCreator.toLowerCase() === nextCreator.toLowerCase() ? '' : nextCreator;
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }
    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }
    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
    }
  });

  // 站长接入新游戏入口（阶段 4 挂载具体抽屉）
  const triggerAdminCreate = () => {
    if (adminDrawerHandler) {
      adminDrawerHandler({ mode: 'create' });
    } else {
      showToast('站长发布台尚未初始化', 'ok');
    }
  };
  $('#arcadeAddGameBtn')?.addEventListener('click', triggerAdminCreate);

  // 大厅联机入口：房间码加入、开设联机房、刷新活跃房、点击加入活跃房
  $('#arcadeJoinCodeBtn')?.addEventListener('click', openJoinCodeModal);
  $('#arcadeCreateRoomBtn')?.addEventListener('click', () => openCreateRoomModal(''));
  $('#arcadeRefreshRoomsBtn')?.addEventListener('click', () => refreshLiveRooms());
  $('#arcadeLiveRoomsStrip')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-join-live-room]');
    if (btn) openArcadeRoom(btn.dataset.joinLiveRoom);
  });

  // 开设联机房弹窗交互
  $('#crGameSelect')?.addEventListener('change', (e) => {
    const chosen = getOnlineCapableGames().find((g) => g.slug === e.target.value);
    renderCreateRoomDynamicPlayers(chosen || null);
  });

  $('#crPlayersSection')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cr-players]');
    if (!chip) return;
    createRoomSelectedPlayers = Number.parseInt(chip.dataset.crPlayers, 10) || 2;
    $$('#crPlayerChips [data-cr-players]').forEach((b) => b.classList.toggle('active', b === chip));
  });

  $('#arcadeCreateRoomForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const slug = $('#crGameSelect')?.value || '';
    if (!slug) return;
    const btn = $('#crSubmitBtn');
    if (btn) btn.disabled = true;
    setNotice('#crNotice', '正在开设联机房间…');
    try {
      const res = await api('/api/arcade/rooms', {
        method: 'POST',
        body: JSON.stringify({
          slug,
          maxPlayers: createRoomSelectedPlayers,
          isPrivate: Boolean($('#crIsPrivate')?.checked),
          allowBotFill: Boolean($('#crAllowBotFill')?.checked),
        }),
      });
      closeModal('arcadeCreateRoomModal');
      setNotice('#crNotice', '');
      await openArcadeRoom(res.room.code);
      showToast(`🌐 房间 ${res.room.code} 已就绪，复制链接邀请好友吧！`, 'ok');
    } catch (err) {
      setNotice('#crNotice', err.message || '开房失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // 房间码加入弹窗提交
  $('#jcRoomCodeInput')?.addEventListener('input', (e) => {
    e.target.value = String(e.target.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('#arcadeJoinCodeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String($('#jcRoomCodeInput')?.value || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) {
      setNotice('#jcNotice', '请输入 6 位大写房间码（不含 0/O/1/I）', 'err');
      return;
    }
    setNotice('#jcNotice', '正在连接房间…');
    closeModal('arcadeJoinCodeModal');
    await openArcadeRoom(code);
  });

  // 联机游戏舱控制条、游客一键入座、等待大厅与结算面板事件
  $('#arcadeMpCodePill')?.addEventListener('click', () => {
    if (activeRoomCode) copyTextWithFallback(activeRoomCode, `📋 已复制房间码：${activeRoomCode}`);
  });
  $('#arcadeMpInviteBtn')?.addEventListener('click', () => {
    if (activeRoomCode) copyTextWithFallback(getRoomInviteUrl(activeRoomCode), '🔗 已复制邀请链接，发给朋友即可免注册入座！');
  });
  $('#arcadeMpLobbyInviteBtn')?.addEventListener('click', () => {
    if (activeRoomCode) copyTextWithFallback(getRoomInviteUrl(activeRoomCode), '🔗 已复制邀请链接，发给朋友即可免注册入座！');
  });
  $('#arcadeMpInviteUserForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeRoomCode) return;
    const inp = $('#arcadeMpInviteUsername');
    const btn = $('#arcadeMpInviteUserBtn');
    const username = String(inp?.value || '').trim().toLowerCase();
    if (!username) return;
    if (btn) btn.disabled = true;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/invite`, {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      if (inp) inp.value = '';
      showToast(`📩 已向 ${res.invited?.nickname || username} 发送联机房间邀请！`, 'ok');
    } catch (err) {
      showToast(err.message || '邀请失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('#arcadeMpLeaveBtn')?.addEventListener('click', () => closeArcadePlayer(false));
  $('#arcadeMpFinishLeaveBtn')?.addEventListener('click', () => leaveArcadeRoom(true));

  $('#arcadeMpGuestBar')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeRoomCode) return;
    const nick = String($('#arcadeMpGuestNick')?.value || '').trim().slice(0, 20);
    if (!nick) return;
    try {
      localStorage.setItem(GUEST_NICK_KEY, nick);
    } catch {
      // ignore
    }
    const btn = $('#arcadeMpGuestJoinBtn');
    if (btn) btn.disabled = true;
    try {
      const authRes = await api('/api/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ nickname: nick }),
      });
      if (authRes.user) {
        depsRef.onGuestAuth?.(authRes.user);
      }
      const joinRes = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/join`, {
        method: 'POST',
        body: '{}',
      });
      activeRoomState = { room: joinRes.room, snapshot: joinRes.snapshot };
      renderMpLobbyOverlay();
      activeBridge?.sendSettings();
      activeBridge?.pushRoomState(activeRoomState);
      connectRoomStream(activeRoomCode);
      showToast(`⚡ ${nick} 已入座 Seat ${(joinRes.room?.mySeat ?? 0) + 1}`, 'ok');
    } catch (err) {
      showToast(err.message || '游客入座失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('#arcadeMpReadyBtn')?.addEventListener('click', async () => {
    if (!activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/ready`, {
        method: 'POST',
        body: '{}',
      });
      activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '切换准备状态失败', 'err');
    }
  });

  $('#arcadeMpAddBotBtn')?.addEventListener('click', async () => {
    if (!activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/bots`, {
        method: 'POST',
        body: JSON.stringify({ action: 'add' }),
      });
      activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '添加 Bot 失败', 'err');
    }
  });

  $('#arcadeMpRemoveBotBtn')?.addEventListener('click', async () => {
    if (!activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/bots`, {
        method: 'POST',
        body: JSON.stringify({ action: 'remove' }),
      });
      activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '移除 Bot 失败', 'err');
    }
  });

  $('#arcadeMpStartBtn')?.addEventListener('click', async () => {
    if (!activeRoomCode) return;
    const btn = $('#arcadeMpStartBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/start`, {
        method: 'POST',
        body: '{}',
      });
      activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '开局失败', 'err');
      renderMpLobbyOverlay();
    }
  });

  $('#arcadeMpRematchBtn')?.addEventListener('click', async () => {
    if (!activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(activeRoomCode)}/rematch`, {
        method: 'POST',
        body: '{}',
      });
      activeRoomState = { room: res.room, snapshot: res.snapshot };
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '发起再来一局失败', 'err');
    }
  });

  // 继续游玩条点击启动
  $('#arcadeContinueStrip')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-launch-game]');
    if (card) openArcadeGame(card.dataset.launchGame);
  });

  // 左侧条目化列表：悬停 / 键盘聚焦实时联动右侧预览面板
  $('#arcadeGamesGrid')?.addEventListener('pointerover', (e) => {
    const row = e.target.closest('.arcade-row[data-game-slug]');
    if (row) updatePreviewSelection(row.dataset.gameSlug);
  });
  $('#arcadeGamesGrid')?.addEventListener('focusin', (e) => {
    const row = e.target.closest('.arcade-row[data-game-slug]');
    if (row) updatePreviewSelection(row.dataset.gameSlug);
  });

  // 机台列表事件委托（标签/创建者筛选、启动游戏、空态按钮、站长管理菜单、窄屏展开）
  $('#arcadeGamesGrid')?.addEventListener('click', async (e) => {
    if (e.target.closest('#arcadeEmptyAddBtn')) {
      triggerAdminCreate();
      return;
    }
    if (e.target.closest('#arcadeResetFilterBtn')) {
      resetAllFilters();
      loadArcade(getUserFn()).catch(() => {});
      return;
    }

    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      e.stopPropagation();
      const nextTag = tagBtn.dataset.filterTag || '';
      activeTag = activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }

    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      e.stopPropagation();
      const nextCreator = creatorBtn.dataset.filterCreator || '';
      activeCreator = activeCreator.toLowerCase() === nextCreator.toLowerCase() ? '' : nextCreator;
      currentPage = 1;
      loadArcade(getUserFn()).catch(() => {});
      return;
    }

    const menuBtn = e.target.closest('[data-arcade-menu-btn]');
    if (menuBtn) {
      e.stopPropagation();
      const targetId = `arcadeMenu-${menuBtn.dataset.arcadeMenuBtn}`;
      $$('.arcade-card-dropdown.open').forEach((d) => {
        if (d.id !== targetId) d.classList.remove('open');
      });
      document.getElementById(targetId)?.classList.toggle('open');
      return;
    }

    const editBtn = e.target.closest('[data-arcade-edit]');
    if (editBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      if (adminDrawerHandler) adminDrawerHandler({ mode: 'edit', slug: editBtn.dataset.arcadeEdit });
      else showToast('机台编辑抽屉尚未初始化', 'ok');
      return;
    }

    const toggleBtn = e.target.closest('[data-arcade-toggle-status]');
    if (toggleBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      const slug = toggleBtn.dataset.arcadeToggleStatus;
      const nextStatus = toggleBtn.dataset.nextStatus;
      try {
        await api(`/api/arcade/games/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          body: JSON.stringify({ status: nextStatus }),
        });
        showToast(nextStatus === 'published' ? '🚀 机台已发布上线' : '👁 机台已设为隐藏', 'ok');
        await loadArcade(getUserFn());
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const delBtn = e.target.closest('[data-arcade-delete]');
    if (delBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      const slug = delBtn.dataset.arcadeDelete;
      try {
        const res = await api(`/api/arcade/games/${encodeURIComponent(slug)}`, { method: 'DELETE' });
        await loadArcade(getUserFn());
        showUndoToast('游戏机台', res.undoKind || 'game', res.undoId, () => loadArcade(getUserFn()));
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      e.stopPropagation();
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }

    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      e.stopPropagation();
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
      return;
    }

    if (e.target.closest('[data-stop-launch]')) return;

    const card = e.target.closest('[data-launch-game]');
    if (card) {
      // 中窄屏（≤1139px）点击条目空白区切换展开简介与操作提示；点击封面图仍直接启动
      if (window.innerWidth <= 1139 && !e.target.closest('.arcade-row-thumb')) {
        const slug = card.dataset.gameSlug;
        expandedRowSlug = expandedRowSlug === slug ? '' : slug;
        $$('#arcadeGamesGrid .arcade-row').forEach((r) => {
          r.classList.toggle('is-expanded', r.dataset.gameSlug === expandedRowSlug);
        });
        return;
      }
      if (card.dataset.mpMode === 'online') {
        openCreateRoomModal(card.dataset.launchGame);
      } else {
        openArcadeGame(card.dataset.launchGame);
      }
    }
  });

  $('#arcadeGamesGrid')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('[data-launch-game]');
      if (card && !e.target.closest('button')) {
        e.preventDefault();
        if (card.dataset.mpMode === 'online') {
          openCreateRoomModal(card.dataset.launchGame);
        } else {
          openArcadeGame(card.dataset.launchGame);
        }
      }
    }
  });

  // 今日挑战卡片点击立即挑战
  $('#arcadeDailyCard')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-launch-daily]');
    if (btn) {
      openArcadeGame(btn.dataset.launchDaily, { daily: true });
    }
  });

  // 游戏舱顶部切换「今日挑战 / 常规模式」
  $('#arcadeDailyToggleBtn')?.addEventListener('click', async () => {
    if (!activeGame || isRoomMode) return;
    const nextDaily = !activeDailyContext?.available;
    await openArcadeGame(activeGame.slug, { daily: nextDaily });
    showToast(
      nextDaily ? '⚡ 已切换至今日挑战同种子模式，祝刷新周赛纪录！' : '🕹 已切回常规自由模式',
      'ok'
    );
  });

  // 游戏舱顶部工具条
  $('#arcadeBackBtn')?.addEventListener('click', () => closeArcadePlayer(false));
  $('#arcadeBootBackBtn')?.addEventListener('click', () => closeArcadePlayer(true));
  $('#arcadeBootReloadBtn')?.addEventListener('click', () => {
    if (!activeGame || !activeDetail) return;
    const url = activeDetail.playUrl || activeDetail.versions?.[0]?.previewUrl;
    if (url) mountGameIframe(url, activeGame);
  });

  $('#arcadePauseBtn')?.addEventListener('click', () => {
    if (!activeBridge || isGameOver) return;
    isGamePaused = !isGamePaused;
    if (isGamePaused) {
      activeBridge.pause();
      $('#arcadePauseBtn').textContent = '▶ 继续';
    } else {
      activeBridge.resume();
      $('#arcadePauseBtn').textContent = '⏸ 暂停';
      focusGameIframe();
    }
  });

  $('#arcadeRestartBtn')?.addEventListener('click', async () => {
    if (!activeBridge) return;
    isGamePaused = false;
    isGameOver = false;
    $('#arcadePauseBtn').textContent = '⏸ 暂停';
    $('#arcadeGameOverOverlay').style.display = 'none';
    await activeBridge.restart();
    focusGameIframe();
  });

  $('#arcadeMuteBtn')?.addEventListener('click', () => {
    isGameMuted = !isGameMuted;
    $('#arcadeMuteBtn').textContent = isGameMuted ? '🔇 已静音' : '🔊 声音';
    activeBridge?.sendSettings({ muted: isGameMuted });
    focusGameIframe();
  });

  $('#arcadeGamepadToggleBtn')?.addEventListener('click', () => {
    gamepadHiddenByUser = !gamepadHiddenByUser;
    syncVirtualGamepadVisibility();
  });

  $('#arcadeFsBtn')?.addEventListener('click', async () => {
    const shell = $('#arcadeStageShell');
    if (!shell) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await shell.requestFullscreen();
      }
    } catch {
      showToast('当前浏览器不支持全屏切换', 'err');
    }
    focusGameIframe();
  });

  $('#arcadeInfoToggleBtn')?.addEventListener('click', () => {
    infoCollapsed = !infoCollapsed;
    $('#arcadePlayerBody')?.classList.toggle('info-collapsed', infoCollapsed);
    $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!infoCollapsed));
  });

  $('#arcadeErrorCloseBtn')?.addEventListener('click', () => {
    $('#arcadeErrorBar').style.display = 'none';
  });

  $('#arcadeRotateDismissBtn')?.addEventListener('click', () => {
    rotateHintDismissed = true;
    $('#arcadeRotateHint').style.display = 'none';
  });

  // 点击舞台非按钮区域重新聚焦 iframe
  $('#arcadeStageShell')?.addEventListener('click', (e) => {
    if (!e.target.closest('button, input, form, .arcade-gameover-card')) {
      focusGameIframe();
    }
  });

  // 右侧排行榜 全部/本周 切换
  $('#arcadeLbRangeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lb-range]');
    if (btn) refreshPlayerLeaderboard(btn.dataset.lbRange);
  });

  // 右侧侧栏「信息排行 / 成就」标签切换与未登录跳转
  $('#arcadeSideTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side-tab]');
    if (btn) switchSidebarTab(btn.dataset.sideTab);
  });
  $('#arcadeAchLoginBtn')?.addEventListener('click', () => {
    depsRef.openAuthLoginModal?.();
  });

  // 结算面板交互（访客交分、再来一局、复制战绩、返回大厅）
  $('#arcadeGoGuestForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeGame || !lastGameOverInfo) return;
    const nick = String($('#arcadeGoGuestNick')?.value || '').trim().slice(0, 16);
    if (!nick) return;
    try {
      localStorage.setItem(GUEST_NICK_KEY, nick);
    } catch {
      // ignore
    }
    const btn = $('#arcadeGoSubmitScoreBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '提交中…';
    }
    try {
      const res = await api(`/api/arcade/games/${encodeURIComponent(activeGame.slug)}/scores`, {
        method: 'POST',
        body: JSON.stringify({
          nickname: nick,
          score: lastGameOverInfo.score,
          mode: lastGameOverInfo.mode,
          duration_ms: lastGameOverInfo.durationMs,
        }),
      });
      lastSubmittedRank = res.rank;
      $('#arcadeGoRankLine').textContent = `🏆 已上榜！当前排名 #${res.rank}`;
      if (res.isNewBest) $('#arcadeGoNewRecord').style.display = 'block';
      $('#arcadeGoGuestForm').style.display = 'none';
      const scores = await refreshPlayerLeaderboard('all');
      renderGameOverTop5(scores, activeGame);
      showToast(`🏆 成绩已提交，当前排名 #${res.rank}`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🏆 提交上榜';
      }
    }
  });

  $('#arcadeGoRetryBtn')?.addEventListener('click', async () => {
    if (!activeBridge) return;
    isGameOver = false;
    isGamePaused = false;
    $('#arcadePauseBtn').textContent = '⏸ 暂停';
    $('#arcadeGameOverOverlay').style.display = 'none';
    await activeBridge.restart();
    focusGameIframe();
  });

  $('#arcadeGoCopyBtn')?.addEventListener('click', () => {
    if (!activeGame || !lastGameOverInfo) return;
    const rankPart = lastSubmittedRank ? `，排名 #${lastSubmittedRank}` : '';
    const shortUrl = `${window.location.origin}/g/${encodeURIComponent(activeGame.slug)}`;
    const text = `我在 NEON ARCADE《${activeGame.title}》拿到 ${lastGameOverInfo.score} ${activeGame.score_label || '分'}${rankPart} — 来挑战：${shortUrl}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(
        () => showToast('📋 已复制战绩与分享短链到剪贴板', 'ok'),
        () => prompt('复制战绩：', text)
      );
    } else {
      prompt('复制战绩：', text);
    }
  });

  $('#arcadeGoBackBtn')?.addEventListener('click', () => closeArcadePlayer(true));

  // 虚拟手柄多点触控 Pointer Events（支持同时按方向键 + A/B 键）
  const vpad = $('#arcadeVirtualGamepad');
  if (vpad) {
    vpad.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('[data-vkey]');
      if (!btn || !activeBridge) return;
      e.preventDefault();
      const key = btn.dataset.vkey;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      activeVpadPointers.set(e.pointerId, key);
      btn.classList.add('is-pressed');
      activeBridge.pressVirtualKey(key, true);
    });

    const releasePointer = (e) => {
      const key = activeVpadPointers.get(e.pointerId);
      if (!key) return;
      activeVpadPointers.delete(e.pointerId);
      const btn = e.target.closest?.('[data-vkey]');
      if (btn) btn.classList.remove('is-pressed');
      // 仅当没有其他手指按住同一键时才发 keyup
      const stillHeld = Array.from(activeVpadPointers.values()).includes(key);
      if (!stillHeld) {
        activeBridge?.pressVirtualKey(key, false);
      }
    };
    vpad.addEventListener('pointerup', releasePointer);
    vpad.addEventListener('pointercancel', releasePointer);
    vpad.addEventListener('lostpointercapture', releasePointer);
  }
}
