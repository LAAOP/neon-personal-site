import { $, $$, showToast } from '../../api.js';

export const RECENT_STORAGE_KEY = 'neon_arcade_recent';
export const GUEST_NICK_KEY = 'neon_arcade_guest_nick';
export const PAGE_SIZE_STORAGE_KEY = 'neon_arcade_page_size';
export const VALID_PAGE_SIZES = [8, 12, 20];
export const MAX_VISIBLE_GENRES = 7;
export const MAX_VISIBLE_HOT_TAGS = 10;

export const GENRE_META = [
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

export const GENRE_LABELS = Object.fromEntries(GENRE_META.filter((g) => g.id).map((g) => [g.id, g.label]));
export const GENRE_ICONS = Object.fromEntries(GENRE_META.filter((g) => g.id).map((g) => [g.id, g.icon || '']));

export const ASPECT_CSS_MAP = {
  '16:9': '16 / 9',
  '4:3': '4 / 3',
  '1:1': '1 / 1',
  '9:16': '9 / 16',
};

export const st = {
  initialized: false,
  getUserFn: () => null,
  depsRef: {},
  adminDrawerHandler: null,

  allGamesCache: [],
  filteredGamesCache: [],
  featuredGamesCache: [],
  liveRoomsCache: [],
  retroRoomsCache: [],
  activeGenre: '',
  activePlayersMode: 'all',
  activeTag: '',
  activeCreator: '',
  searchQuery: '',
  activeSort: 'popular',
  searchTimer: null,
  createRoomSelectedPlayers: 2,
  createRoomTargetRounds: 0,
  featuredIndex: 0,
  featuredTimer: null,
  featuredPaused: false,
  previewSlug: '',
  expandedRowSlug: '',
  currentPage: 1,
  pageSize: (() => {
    try {
      const saved = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
      return VALID_PAGE_SIZES.includes(saved) ? saved : 8;
    } catch {
      return 8;
    }
  })(),
  showAllGenres: false,
  showAllHotTags: false,

  isRoomMode: false,
  activeRoomCode: '',
  activeRoomState: null,
  activeRoomSse: null,
  roomHadDisconnect: false,
  activeMpFinishResult: null,

  playerOpen: false,
  activeGame: null,
  activeDetail: null,
  activeBridge: null,
  activeIframe: null,
  isGamePaused: false,
  isGameMuted: false,
  isGameOver: false,
  isGameReady: false,
  infoCollapsed: false,
  gamepadHiddenByUser: false,
  rotateHintDismissed: false,
  activeLbRange: 'all',
  activeSideTab: 'info',
  activeAchievements: [],
  dailyChallengeCache: null,
  activeDailyContext: null,
  bootTimer: null,
  bootProgress: 0,
  scoreAnimRaf: null,
  lastGameOverInfo: null,
  lastSubmittedRank: null,
  activeVpadPointers: new Map(),

  boundPlayerKeydown: null,
  boundPlayerResize: null,
  focusWarnDismissed: false,
};

export function registerArcadeAdminHandler(handlerFn) {
  st.adminDrawerHandler = typeof handlerFn === 'function' ? handlerFn : null;
}

export function getRecentPlayed() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || '[]');
    return Array.isArray(arr) ? arr.slice(0, 4) : [];
  } catch {
    return [];
  }
}

export function recordRecentPlayed(slug) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return;
  const next = [{ slug: clean, playedAt: Date.now() }, ...getRecentPlayed().filter((r) => r.slug !== clean)].slice(0, 4);
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export function isCoarseTouchDevice() {
  return Boolean(
    window.matchMedia?.('(hover: none) and (pointer: coarse)').matches
  );
}

export function getGameCreator(g) {
  return String(g?.creator || g?.ai_credit || 'Gemini').trim() || 'Gemini';
}

export function getPlayersDisplayText(g) {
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

export function getMultiplayerBadgeText(g) {
  if (g.multiplayer_mode !== 'online' && g.multiplayer_mode !== 'both') return '';
  if (g.fixed_players) return `🌐 固定${Number(g.max_players || 2)}人`;
  return `🌐 ${Number(g.min_players || 2)}–${Number(g.max_players || 4)}人`;
}

export function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

export function stopFeaturedAutoplay() {
  if (st.featuredTimer) {
    clearInterval(st.featuredTimer);
    st.featuredTimer = null;
  }
}

export function computeFeaturedTop5(games) {
  const published = games.filter((g) => !g.status || g.status === 'published');
  const pool = published.length ? published : games;
  return [...pool]
    .sort((a, b) => {
      const featDiff = Number(Boolean(b.featured)) - Number(Boolean(a.featured));
      if (featDiff !== 0) return featDiff;
      const orderDiff = Number(a.sort_order ?? 100) - Number(b.sort_order ?? 100);
      if (orderDiff !== 0) return orderDiff;
      const playDiff = Number(b.play_count || 0) - Number(a.play_count || 0);
      if (playDiff !== 0) return playDiff;
      return Number(b.id || 0) - Number(a.id || 0);
    })
    .slice(0, 5);
}

export function buildPageNumbers(page, totalPages) {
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

export function stopBootTimer() {
  if (st.bootTimer) {
    clearInterval(st.bootTimer);
    st.bootTimer = null;
  }
}

export function stopScoreAnim() {
  if (st.scoreAnimRaf) {
    cancelAnimationFrame(st.scoreAnimRaf);
    st.scoreAnimRaf = null;
  }
}

export function focusGameIframe() {
  try {
    st.activeIframe?.focus();
    st.activeIframe?.contentWindow?.focus();
  } catch {
    // ignore
  }
}

export function releaseAllVpadKeys() {
  for (const [, keyName] of st.activeVpadPointers) {
    st.activeBridge?.pressVirtualKey(keyName, false);
  }
  st.activeVpadPointers.clear();
  $$('#arcadeVirtualGamepad [data-vkey].is-pressed').forEach((el) => el.classList.remove('is-pressed'));
}

export function copyTextWithFallback(text, okMsg) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(
      () => showToast(okMsg, 'ok'),
      () => prompt('复制以下内容：', text)
    );
  } else {
    prompt('复制以下内容：', text);
  }
}

export function getRoomInviteUrl(code) {
  return `${window.location.origin}/?arcadeRoom=${encodeURIComponent(code)}#arcade`;
}

export function getOnlineCapableGames() {
  const isAdmin = st.getUserFn()?.role === 'admin';
  return st.allGamesCache.filter(
    (g) => (g.multiplayer_mode === 'online' || g.multiplayer_mode === 'both') && (isAdmin || g.status === 'published')
  );
}
