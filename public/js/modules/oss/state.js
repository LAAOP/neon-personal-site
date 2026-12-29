import { $ } from '../../api.js';

export const OSS_CATEGORIES = [
  'AI 工具',
  '开发效率',
  '自托管',
  '影音创作',
  '系统工具',
  '网络安全',
  '游戏与引擎',
  '其他精选',
];

export const VALID_SORTS = new Set(['featured', 'stars', 'latest', 'popular', 'name']);
export const OSS_PAGE_SIZE_KEY = 'neon_oss_page_size';
export const VALID_OSS_PAGE_SIZES = [8, 12, 20];
export const MAX_VISIBLE_OSS_CATS = 7;
export const MAX_VISIBLE_OSS_TAGS = 10;

export const state = {
  category: '',
  lang: '',
  tag: '',
  q: '',
  statusFilter: '',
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

export const runtime = {
  initialized: false,
  getUserFn: () => null,
  searchDebounceTimer: null,
  detailModalParticlesPaused: false,
  openAdminMenuId: null,
  featuredTimer: null,
};

export function formatStars(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function getLangTone(lang) {
  const l = String(lang || '').toLowerCase();
  if (['typescript', 'go', 'c', 'c++', 'docker', 'shell'].includes(l)) return 'primary';
  if (['python', 'javascript', 'html', 'zig'].includes(l)) return 'highlight';
  if (['rust', 'ruby', 'swift', 'java'].includes(l)) return 'danger';
  if (['vue', 'svelte', 'shell', 'bash', 'nix'].includes(l)) return 'success';
  if (['c#', 'kotlin', 'elixir', 'css', 'php'].includes(l)) return 'private';
  return 'accent';
}

export function sanitizeSafeExternalUrl(raw) {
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

export function sanitizeLocalImg(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\/(?:uploads|images|media\/works)\/[A-Za-z0-9._/%-]+$/.test(s) && !s.includes('..')) {
    return s;
  }
  return '';
}

export function extractRepoShortPath(repoUrl, fallback = '') {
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

export function slugifyName(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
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

/* ==================== URL Hash 筛选状态同步 ==================== */
export function readFiltersFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#oss?')) return false;
  const params = new URLSearchParams(h.slice('#oss?'.length));
  const cat = params.get('category') || '';
  state.category = OSS_CATEGORIES.includes(cat) ? cat : '';
  state.lang = String(params.get('lang') || '').trim();
  state.tag = String(params.get('tag') || '').trim();
  state.q = String(params.get('q') || '').trim();
  state.statusFilter = params.get('status') === 'draft' ? 'draft' : '';
  const s = params.get('sort') || 'featured';
  state.sort = VALID_SORTS.has(s) ? s : 'featured';
  const p = Number.parseInt(params.get('page') || '1', 10);
  state.page = Number.isInteger(p) && p >= 1 ? p : 1;
  return true;
}

export function buildFilterHash() {
  const params = new URLSearchParams();
  if (state.category) params.set('category', state.category);
  if (state.lang) params.set('lang', state.lang);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  if (state.statusFilter === 'draft') params.set('status', 'draft');
  if (state.sort && state.sort !== 'featured') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  const qs = params.toString();
  return qs ? `#oss?${qs}` : '#oss';
}

export function syncFilterHashToUrl() {
  if (state.activeDetail) return;
  const target = buildFilterHash();
  if (window.location.hash !== target) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

