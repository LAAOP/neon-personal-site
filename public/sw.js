/* ==========================================================================
   NEON // 个人赛博空间 — 原生 Service Worker（零外部依赖 / 无 Workbox）
   - 应用外壳预缓存（带 ASSET_VERSION，激活时自动清理旧版外壳缓存）
   - /api/*、/media/*、SSE、/w/、/g/、/o/、Range、/play/<slug>/draft-* 一律直连网络，绝不缓存
   - 已发布单机游戏 /play/<slug>/v<num>/* 与 /games/_sdk/* 首次游玩后原样缓存（保留 CSP 响应头）
   - 导航请求优先网络，断网时回退到缓存的 index.html
   - 新版本由用户主动点击「刷新」触发 SKIP_WAITING
   ========================================================================== */

const ASSET_VERSION = '__ASSET_VERSION__';
const SHELL_CACHE_PREFIX = 'neon-shell-';
const SHELL_CACHE = `${SHELL_CACHE_PREFIX}${ASSET_VERSION}`;
const GAME_CACHE = 'neon-games-v1';

const PRECACHE_URLS = [
  '/',
  '/index.html',
  `/css/base.css?v=${ASSET_VERSION}`,
  `/css/modules/home.css?v=${ASSET_VERSION}`,
  `/css/modules/pet.css?v=${ASSET_VERSION}`,
  `/js/app.js?v=${ASSET_VERSION}`,
  '/js/api.js',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

// 绝不缓存的路径前缀：API（含 SSE）、受控媒体、OG 分享短链
const NEVER_CACHE_PREFIXES = ['/api/', '/media/', '/w/', '/g/', '/o/'];
const NEVER_CACHE_EXACT = new Set(['/api', '/media', '/w', '/g', '/o', '/sw.js']);

// 已发布游戏版本路径（仅匹配 /play/<slug>/v<数字>/...，严格排除 draft-*）
const PUBLISHED_PLAY_RE = /^\/play\/[^/]+\/v\d+(\/|$)/;
const DRAFT_PLAY_RE = /^\/play\/[^/]+\/draft-/i;

function shouldBypassCache(req, url) {
  if (req.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  if (req.headers.has('range')) return true;

  const accept = (req.headers.get('accept') || '').toLowerCase();
  if (accept.includes('text/event-stream')) return true;

  const p = url.pathname;
  if (NEVER_CACHE_EXACT.has(p)) return true;
  for (const prefix of NEVER_CACHE_PREFIXES) {
    if (p.startsWith(prefix)) return true;
  }
  if (DRAFT_PLAY_RE.test(p)) return true;
  return false;
}

function isOfflineGameAsset(pathname) {
  if (DRAFT_PLAY_RE.test(pathname)) return false;
  return PUBLISHED_PLAY_RE.test(pathname) || pathname.startsWith('/games/_sdk/');
}

function isAppShellStaticAsset(pathname) {
  return (
    pathname.startsWith('/css/') ||
    pathname.startsWith('/js/') ||
    pathname.startsWith('/views/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/images/') ||
    pathname.startsWith('/vendor/') ||
    pathname === '/favicon.svg' ||
    pathname === '/manifest.webmanifest'
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(SHELL_CACHE_PREFIX) && key !== SHELL_CACHE)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event?.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // 严禁缓存的路由与请求类型直接走浏览器原生网络
  if (shouldBypassCache(req, url)) {
    return;
  }

  // 1. 导航请求（含 / 与 /share?...）：优先网络，断网回退到缓存的 index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (
            res &&
            res.ok &&
            res.type === 'basic' &&
            (url.pathname === '/' || url.pathname === '/index.html')
          ) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => {
              cache.put('/index.html', copy).catch(() => {});
            });
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          const fallback =
            (await cache.match('/index.html')) ||
            (await cache.match('/')) ||
            (await caches.match('/index.html'));
          if (fallback) return fallback;
          return new Response('当前处于离线模式，且尚未缓存页面外壳，请联网后刷新。', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        })
    );
    return;
  }

  // 2. 已发布内置/单机游戏与 SDK：Cache-First，首次游玩后原样缓存（保留服务端 CSP 等全部响应头）
  if (isOfflineGameAsset(url.pathname)) {
    event.respondWith(
      caches.open(GAME_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const netRes = await fetch(req);
        // 严格只缓存 200 同源响应，原样 clone() 写入，绝不改写任何响应头
        if (netRes && netRes.status === 200 && netRes.type === 'basic') {
          cache.put(req, netRes.clone()).catch(() => {});
        }
        return netRes;
      })
    );
    return;
  }

  // 3. 应用外壳与前端静态资源（含带 ?v= 的懒加载模块、图标、字体、图片）
  if (isAppShellStaticAsset(url.pathname)) {
    const isImmutableLike =
      url.searchParams.has('v') ||
      url.pathname.startsWith('/icons/') ||
      url.pathname.startsWith('/vendor/') ||
      url.pathname.startsWith('/fonts/');

    if (isImmutableLike) {
      event.respondWith(
        caches.open(SHELL_CACHE).then(async (cache) => {
          const cached = await cache.match(req);
          if (cached) return cached;
          const netRes = await fetch(req);
          if (netRes && netRes.status === 200 && netRes.type === 'basic') {
            cache.put(req, netRes.clone()).catch(() => {});
          }
          return netRes;
        })
      );
      return;
    }

    // 非 immutable 资源（如 manifest.webmanifest 或无 ?v= 图片）：网络优先，离线回退缓存
    event.respondWith(
      fetch(req)
        .then((netRes) => {
          if (netRes && netRes.status === 200 && netRes.type === 'basic') {
            const copy = netRes.clone();
            caches.open(SHELL_CACHE).then((cache) => {
              cache.put(req, copy).catch(() => {});
            });
          }
          return netRes;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          throw new Error('offline');
        })
    );
  }
});
