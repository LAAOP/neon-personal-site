import {
  $,
  $$,
  api,
  assetUrl,
  closeModal,
  escapeHtml,
  openModal,
  readFileAsDataUrl,
  registerApiErrorHook,
  setNotice,
  showToast,
  showUndoToast,
  timeTagHtml,
} from './api.js';
import {
  cycleAmbientScene,
  getCurrentAmbientScene,
  initAmbientSynth,
  initCyberParticles,
  isAmbientPlaying,
  notifyRouteForFx,
  sampleAmbientEnergy,
  toggleAmbientPlay,
} from './modules/fx.js';
import { initCyberPet, notifyRouteForPet } from './modules/pet/index.js';
import { initNeuralHomepage, refreshNeuralHomepage } from './modules/home/index.js';
import { initCommandPalette } from './modules/cmdk.js';
import { initErrorTelemetry, reportApiError, reportPageView } from './modules/telemetry.js';
import {
  captureShareTargetFromLocation,
  clearPendingShareDraft,
  initPwa,
  peekPendingShareDraft,
} from './modules/pwa.js';
import { submitSparkWithOfflineFallback, syncOfflineSparks } from './modules/spark-offline-queue.js';
import {
  closeNotificationPanel,
  connectNotifications,
  disconnectNotifications,
  initNotifications,
  refreshNotificationBadgesDom,
  toggleNotificationPanel,
} from './modules/notifications.js';

let currentUser = null;
let adminMustChangePassword = false;
let currentView = 'home';
let pendingWorkDeepLinkId = null;
let pendingArcadeDeepLinkSlug = null;
let pendingArcadeRoomCode = null;
let pendingRetroRoomCode = null;
let pendingRetroCartId = null;
let pendingOssDeepLinkSlug = null;
let pendingMegaSceneId = null;
let pendingPlayerUsername = '';
let currentProfile = null;
let selectedMood = '👋 路过';
let selectedAccColor = '#00f0ff';
let selectedStatusColor = '#00ff9d';
let selectedShareSparkColor = 'cyan';
let editingSlideId = null;

// 轮播状态
let slides = [];
let slideIndex = 0;
let autoPlay = true;
let progressVal = 0;
let carouselTick = null;
const SLIDE_DURATION_MS = 6000;

const getUser = () => currentUser;

/* ==================== 0. 路由级动态懒加载、预取与骨架屏 ==================== */
const LAZY_MODULE_SPECIFIERS = {
  today: './modules/today.js',
  todos: './modules/todos.js',
  sparks: './modules/sparks.js',
  chat: './modules/chat.js',
  trpg: './modules/trpg.js',
  works: './modules/works.js',
  arcade: './modules/arcade.js',
  'arcade-studio': './modules/arcade-studio.js',
  retro: './modules/retro/index.js',
  oss: './modules/oss.js',
  lounge: './modules/lounge.js',
  player: './modules/player.js',
  garden: './modules/garden.js',
  mega: './modules/mega/index.js',
};

const VIEW_MODULE_LABELS = {
  today: '今日驾驶舱',
  todos: '日常待办',
  sparks: '灵感一闪',
  chat: 'AI 助手',
  trpg: '剧本杀跑团',
  works: '成果展示',
  arcade: '霓虹游戏厅',
  retro: '复古卡带馆',
  oss: '开源推荐',
  lounge: '赛博聊天室',
  player: '玩家档案',
  garden: '数字花园',
  mega: '巨构实验室',
};

const VIEW_CSS_DEPS = {
  today: ['/css/modules/today.css'],
  todos: ['/css/modules/todos.css'],
  sparks: ['/css/modules/sparks.css'],
  chat: ['/css/modules/chat.css'],
  trpg: ['/css/modules/trpg.css'],
  works: ['/css/modules/works.css'],
  arcade: ['/css/modules/arcade.css'],
  'arcade-studio': ['/css/modules/arcade.css'],
  retro: ['/css/modules/arcade.css', '/css/modules/retro.css'],
  oss: ['/css/modules/arcade.css', '/css/modules/oss.css'],
  lounge: ['/css/modules/lounge.css'],
  player: ['/css/modules/player.css'],
  garden: ['/css/modules/garden.css'],
  mega: ['/css/modules/mega.css'],
};

const VIEW_TEMPLATE_DEPS = {
  today: { viewId: 'today', template: '/views/today.html' },
  works: { viewId: 'works', template: '/views/works.html', overlays: '/views/works-overlays.html' },
  todos: { viewId: 'todos', template: '/views/todos.html' },
  chat: { viewId: 'chat', template: '/views/chat.html' },
  sparks: { viewId: 'sparks', template: '/views/sparks.html' },
  trpg: { viewId: 'trpg', template: '/views/trpg.html', overlays: '/views/trpg-overlays.html' },
  arcade: { viewId: 'arcade', template: '/views/arcade.html', overlays: '/views/arcade-overlays.html' },
  'arcade-studio': { overlays: '/views/arcade-overlays.html' },
  retro: { viewId: 'retro', template: '/views/retro.html', overlays: '/views/retro-overlays.html' },
  oss: { viewId: 'oss', template: '/views/oss.html', overlays: '/views/oss-overlays.html' },
  lounge: { viewId: 'lounge', template: '/views/lounge.html' },
  garden: { viewId: 'garden', template: '/views/garden.html' },
  mega: { viewId: 'mega', template: '/views/mega.html', overlays: '/views/mega-overlays.html' },
  player: { viewId: 'player', template: '/views/player.html' },
};

const lazyModulePromises = new Map();
const loadedLazyModules = new Map();
const initializedLazyModules = new Set();
const loadedCssPromises = new Map();
const fetchedTemplatePromises = new Map();
const mountedViewIds = new Set();
const mountedOverlayPaths = new Set();

function fetchTemplateHtml(pathUrl) {
  if (fetchedTemplatePromises.has(pathUrl)) {
    return fetchedTemplatePromises.get(pathUrl);
  }
  const promise = fetch(assetUrl(pathUrl, window.location.origin), { credentials: 'same-origin' })
    .then((res) => {
      if (!res.ok) throw new Error(`视图模板加载失败 (${res.status}): ${pathUrl}`);
      return res.text();
    })
    .catch((err) => {
      fetchedTemplatePromises.delete(pathUrl);
      throw err;
    });
  fetchedTemplatePromises.set(pathUrl, promise);
  return promise;
}

async function ensureViewTemplateLoaded(name) {
  const spec = VIEW_TEMPLATE_DEPS[name];
  if (!spec) return;
  const tasks = [];
  if (spec.template && spec.viewId && !mountedViewIds.has(spec.viewId)) {
    tasks.push(
      fetchTemplateHtml(spec.template).then((html) => {
        if (mountedViewIds.has(spec.viewId)) return;
        const sec = $(`#view-${spec.viewId}`);
        if (sec) {
          sec.insertAdjacentHTML('beforeend', html);
          mountedViewIds.add(spec.viewId);
          if (spec.viewId === 'today' && currentProfile) {
            renderLiveStatus(currentProfile);
          }
        }
      })
    );
  }
  if (spec.overlays && !mountedOverlayPaths.has(spec.overlays)) {
    tasks.push(
      fetchTemplateHtml(spec.overlays).then((html) => {
        if (mountedOverlayPaths.has(spec.overlays)) return;
        const mount = $('#lazyOverlaysMount') || document.body;
        mount.insertAdjacentHTML('beforeend', html);
        mountedOverlayPaths.add(spec.overlays);
      })
    );
  }
  if (tasks.length) {
    await Promise.all(tasks);
  }
}

function loadStylesheetOnce(hrefPath) {
  if (loadedCssPromises.has(hrefPath)) {
    return loadedCssPromises.get(hrefPath);
  }
  const existing = document.head.querySelector(`link[data-module-css="${hrefPath}"]`);
  if (existing) {
    const p = Promise.resolve();
    loadedCssPromises.set(hrefPath, p);
    return p;
  }
  const promise = new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = assetUrl(hrefPath, window.location.origin);
    link.dataset.moduleCss = hrefPath;
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => {
      loadedCssPromises.delete(hrefPath);
      resolve();
    }, { once: true });
    document.head.appendChild(link);
  });
  loadedCssPromises.set(hrefPath, promise);
  return promise;
}

async function ensureModuleCssLoaded(name) {
  const deps = VIEW_CSS_DEPS[name];
  if (!deps || !deps.length) return;
  for (const href of deps) {
    await loadStylesheetOnce(href);
  }
}

function loadLazyModuleRaw(name) {
  const spec = LAZY_MODULE_SPECIFIERS[name];
  if (!spec) {
    return Promise.reject(new Error(`未知模块: ${name}`));
  }
  if (lazyModulePromises.has(name)) {
    return lazyModulePromises.get(name);
  }
  const promise = import(assetUrl(spec, import.meta.url))
    .then((mod) => {
      loadedLazyModules.set(name, mod);
      return mod;
    })
    .catch((err) => {
      lazyModulePromises.delete(name);
      throw err;
    });
  lazyModulePromises.set(name, promise);
  return promise;
}

function prefetchRouteModule(name) {
  ensureModuleCssLoaded(name).catch(() => {});
  const tplSpec = VIEW_TEMPLATE_DEPS[name];
  if (tplSpec?.template) fetchTemplateHtml(tplSpec.template).catch(() => {});
  if (tplSpec?.overlays) fetchTemplateHtml(tplSpec.overlays).catch(() => {});
  if (!LAZY_MODULE_SPECIFIERS[name] || lazyModulePromises.has(name)) return;
  loadLazyModuleRaw(name).catch(() => {});
}

function leaveLoungeIfLoaded() {
  const loungeMod = loadedLazyModules.get('lounge');
  if (loungeMod && initializedLazyModules.has('lounge')) {
    loungeMod.leaveLounge();
  }
}

function leaveMegaIfLoaded() {
  const megaMod = loadedLazyModules.get('mega');
  if (megaMod && initializedLazyModules.has('mega')) {
    megaMod.leaveMega?.();
  }
}

const openWorkById = (workId) => switchView('works', { workId });
const openOssBySlug = (slug) => (slug ? switchView('oss', { ossSlug: slug }) : switchView('oss'));
const openMegaScene = (sceneId) => (sceneId ? switchView('mega', { megaSceneId: sceneId }) : switchView('mega'));
const launchArcadeGame = (slug) =>
  slug ? switchView('arcade', { arcadeSlug: slug }) : switchView('arcade');
const openPlayerProfile = (username) => {
  const clean = String(username || '').trim().toLowerCase();
  if (!clean) return;
  const arcMod = loadedLazyModules.get('arcade');
  if (arcMod && initializedLazyModules.has('arcade')) {
    arcMod.closeArcadePlayer?.(true);
  }
  const retroMod = loadedLazyModules.get('retro');
  if (retroMod && initializedLazyModules.has('retro')) {
    retroMod.closeRetroPod?.(false);
  }
  leaveMegaIfLoaded();
  switchView('player', { playerUsername: clean });
};

async function openWorksPublishDrawerLazy(draftOptions) {
  const mod = await ensureModuleInitialized('works');
  mod.openWorksPublishDrawer(draftOptions);
}

function openPublishWithDraft(draftOptions) {
  switchView('works');
  openWorksPublishDrawerLazy(draftOptions).catch((err) => {
    showToast(err?.message || '成果发布模块加载失败', 'err');
  });
}

async function openArcadeStudioLazy(opts) {
  const mod = await ensureModuleInitialized('arcade-studio');
  mod.openArcadeStudio(opts);
}

async function openRetroPodLazy(opts) {
  const mod = await ensureModuleInitialized('retro');
  await mod.openRetroPod(opts);
}

async function openRetroRoomLazy(code) {
  const mod = await ensureModuleInitialized('retro');
  await mod.openRetroRoom(code);
}

async function loadLoungeModerationAdminLazy() {
  const mod = await ensureModuleInitialized('lounge');
  await mod.loadLoungeModerationAdmin();
}

async function loadAdminFoundryLazy() {
  const mod = await import(assetUrl('./modules/admin-foundry.js', import.meta.url));
  mod.initAdminFoundry?.();
  await mod.loadAdminFoundry?.();
}

async function queueChatSummonPromptLazy(promptText) {
  const mod = await ensureModuleInitialized('chat');
  mod.queueChatSummonPrompt(promptText);
}

async function ensureModuleInitialized(name) {
  const [mod] = await Promise.all([
    loadLazyModuleRaw(name),
    ensureModuleCssLoaded(name),
    ensureViewTemplateLoaded(name),
  ]);
  if (initializedLazyModules.has(name)) return mod;
  initializedLazyModules.add(name);

  if (name === 'today') {
    mod.initTodayCockpit(getUser, switchView, jumpToTrpgRoom);
  } else if (name === 'works') {
    mod.initWorks(getUser, {
      switchView,
      openAuthLoginModal,
      jumpToTrpgRoom,
      onLaunchGame: launchArcadeGame,
    });
  } else if (name === 'oss') {
    mod.initOss(getUser);
  } else if (name === 'lounge') {
    mod.initLounge(getUser, {
      openAuthLoginModal,
      openAuthRegisterModal,
      performLogout,
    });
  } else if (name === 'player') {
    mod.initPlayerProfile(getUser, {
      onLaunchGame: launchArcadeGame,
      onOpenAccount: openAccountCenter,
    });
  } else if (name === 'garden') {
    mod.initGarden();
  } else if (name === 'mega') {
    mod.initMega(getUser, {
      switchView,
    });
  } else if (name === 'arcade') {
    mod.initArcade(getUser, {
      switchView,
      openAuthLoginModal,
      onGuestAuth: (guestUser) => {
        currentUser = guestUser;
        syncAuthUI();
      },
      onOpenRetroPod: (opts) => {
        openRetroPodLazy(opts).catch((err) => {
          showToast(err?.message || '复古联机舱模块加载失败', 'err');
        });
      },
      onOpenRetroRoom: (code) => {
        openRetroRoomLazy(code).catch((err) => {
          showToast(err?.message || '进入复古联机房失败', 'err');
        });
      },
    });
    mod.registerArcadeAdminHandler((opts) => {
      openArcadeStudioLazy(opts).catch((err) => {
        showToast(err?.message || '游戏仓库模块加载失败', 'err');
      });
    });
  } else if (name === 'retro') {
    mod.initRetroPod(getUser, {
      switchView,
      openAuthLoginModal,
      onGuestAuth: (guestUser) => {
        currentUser = guestUser;
        syncAuthUI();
      },
      onRoomsChanged: () => {
        const arcMod = loadedLazyModules.get('arcade');
        if (arcMod && initializedLazyModules.has('arcade')) {
          arcMod.refreshLiveRooms?.();
        }
        mod.refreshRetroHallRooms?.();
      },
    });
  } else if (name === 'arcade-studio') {
    mod.initArcadeStudio(getUser, {
      onReloadArcade: () => {
        const arcMod = loadedLazyModules.get('arcade');
        if (arcMod && initializedLazyModules.has('arcade')) {
          arcMod.loadArcade(getUser());
        }
      },
      onOpenArcadeRoom: (code) => switchView('arcade', { arcadeRoomCode: code }),
    });
  } else if (name === 'todos') {
    mod.initTodos(getUser, () => switchView('sparks'), launchArcadeGame);
  } else if (name === 'sparks') {
    mod.initSparks(getUser, () => switchView('todos'), {
      onDevelopWork: openPublishWithDraft,
      onOpenWork: openWorkById,
    });
  } else if (name === 'chat') {
    mod.initChat(
      getUser,
      (roomId) => {
        if (roomId) jumpToTrpgRoom(roomId);
        else switchView('trpg');
      },
      openPublishWithDraft
    );
  } else if (name === 'trpg') {
    mod.initTrpg(
      getUser,
      openAuthLoginModal,
      (guestUser) => {
        currentUser = guestUser;
        syncAuthUI();
      },
      openPublishWithDraft
    );
  }
  return mod;
}

function getOrCreateViewOverlay(view) {
  const sec = $(`#view-${view}`);
  if (!sec) return null;
  let overlay = sec.querySelector(':scope > .route-lazy-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'route-lazy-overlay';
    sec.prepend(overlay);
  }
  return overlay;
}

function showViewSkeleton(view) {
  const sec = $(`#view-${view}`);
  const overlay = getOrCreateViewOverlay(view);
  if (!sec || !overlay) return;
  const label = VIEW_MODULE_LABELS[view] || view;
  sec.dataset.lazyState = 'loading';
  overlay.innerHTML = `
    <div class="container page-pad route-skeleton-wrap" role="status" aria-live="polite">
      <div class="route-skeleton-head">
        <span class="skeleton-bar sk-kicker"></span>
        <span class="skeleton-bar sk-title"></span>
        <span class="route-skeleton-hint">MODULE_SYNC // 正在载入「${escapeHtml(label)}」模块…</span>
      </div>
      <div class="route-skeleton-grid">
        <div class="cyber-card route-skeleton-card">
          <span class="skeleton-bar sk-line-lg"></span>
          <span class="skeleton-bar sk-line-md"></span>
          <span class="skeleton-bar sk-line-sm"></span>
        </div>
        <div class="cyber-card route-skeleton-card">
          <span class="skeleton-bar sk-line-lg"></span>
          <span class="skeleton-bar sk-line-md"></span>
          <span class="skeleton-bar sk-line-sm"></span>
        </div>
        <div class="cyber-card route-skeleton-card">
          <span class="skeleton-bar sk-line-lg"></span>
          <span class="skeleton-bar sk-line-md"></span>
          <span class="skeleton-bar sk-line-sm"></span>
        </div>
      </div>
    </div>
  `;
}

function hideViewOverlay(view) {
  const sec = $(`#view-${view}`);
  if (!sec) return;
  delete sec.dataset.lazyState;
  sec.querySelector(':scope > .route-lazy-overlay')?.remove();
}

function showViewLoadError(view, err, retryFn) {
  const sec = $(`#view-${view}`);
  const overlay = getOrCreateViewOverlay(view);
  if (!sec || !overlay) return;
  const label = VIEW_MODULE_LABELS[view] || view;
  const detail = escapeHtml(err?.message || '网络连接中断或模块响应超时');
  sec.dataset.lazyState = 'error';
  overlay.innerHTML = `
    <div class="container page-pad route-skeleton-wrap" role="alert">
      <div class="cyber-card route-lazy-error-card">
        <span class="section-kicker">MODULE_ERROR // 加载中断</span>
        <h3>「${escapeHtml(label)}」模块暂未就绪</h3>
        <p class="route-lazy-error-detail">${detail}</p>
        <button class="btn btn-ghost-accent route-lazy-retry-btn" type="button">↻ 模块加载失败 · 重试</button>
      </div>
    </div>
  `;
  overlay.querySelector('.route-lazy-retry-btn')?.addEventListener('click', () => {
    retryFn();
  });
}

// 可扩展分组导航注册表（新增模块只需在对应 group.items 追加条目，顶栏永不挤爆）
const NAV_GROUPS = {
  showcase: {
    id: 'showcase',
    label: '陈列',
    kicker: 'SHOWCASE // 作品与开源',
    items: [
      { view: 'works', icon: '🧬', label: '成果展示', shortLabel: '成果展示', desc: '图像、视频、3D、音频与剧本档案' },
      { view: 'oss', icon: '📦', label: '开源推荐', shortLabel: '开源推荐', desc: 'GitHub 精选开源项目与速览' },
      { view: 'garden', icon: '🌱', label: '数字花园', shortLabel: '数字花园', desc: '站长公开灵感、随想与常青笔记' },
      { view: 'mega', icon: '🏛', label: '巨构实验室', shortLabel: '巨构', desc: 'WebGL 大型视觉交互与空间实验舱' },
    ],
  },
  social: {
    id: 'social',
    label: '互动',
    kicker: 'INTERACTIVE // 娱乐与频道',
    items: [
      { view: 'arcade', icon: '🕹', label: '游戏厅', shortLabel: '游戏厅', desc: '霓虹街机单机与多人联机沙箱' },
      { view: 'retro', icon: '📼', label: '复古卡带馆', shortLabel: '复古卡带', desc: '10 款开源 FC 卡带库与异地双人联机' },
      { view: 'trpg', icon: '🎲', label: '剧本杀跑团', shortLabel: '跑团', desc: 'SSE 实时桌面与 AI KP 多 NPC' },
      { view: 'lounge', icon: '💬', label: '赛博聊天室', shortLabel: '聊天室', desc: '正式注册成员实时加密公共频道' },
    ],
  },
  workspace: {
    id: 'workspace',
    label: '工作台',
    kicker: 'WORKSPACE // 个人效率中枢',
    privateGroup: true,
    items: [
      { view: 'todos', icon: '📋', label: '日常待办', shortLabel: '待办', desc: '智能清单、拖拽看板与番茄钟' },
      { view: 'sparks', icon: '⚡', label: '灵感一闪', shortLabel: '灵感', desc: '12 周热力图、标签树与微笔记' },
      { view: 'chat', icon: '🤖', label: 'AI 助手', shortLabel: 'AI 助手', desc: '站内上下文感知与斜杠指令' },
      { view: 'today', icon: '🧭', label: '今日驾驶舱', shortLabel: '驾驶舱', desc: '一屏汇总今日焦点与活跃战局', authOnly: true },
    ],
  },
};

const navHoverTimers = new Map();
const navHoverOpenedAt = new Map();
let activeMobileSheetGroup = null;

function findNavGroupByView(view) {
  for (const group of Object.values(NAV_GROUPS)) {
    const item = group.items.find((it) => it.view === view);
    if (item) return { groupId: group.id, group, item };
  }
  return null;
}

function closeAllDropdowns(exceptMenu = null) {
  for (const timer of navHoverTimers.values()) clearTimeout(timer);
  navHoverTimers.clear();
  $$('.cyber-dropdown.open').forEach((menu) => {
    if (menu === exceptMenu) return;
    menu.classList.remove('open');
  });
  $$('[aria-controls]').forEach((trigger) => {
    const ctrlId = trigger.getAttribute('aria-controls');
    if (!ctrlId) return;
    const panel = document.getElementById(ctrlId);
    if (panel && panel.classList.contains('cyber-dropdown')) {
      trigger.setAttribute('aria-expanded', String(panel.classList.contains('open')));
    }
  });
}

function setNavGroupOpen(groupId, open) {
  const menu = $(`#navGroupMenu-${groupId}`);
  const trigger = $(`#navGroupBtn-${groupId}`);
  if (!menu || !trigger) return;
  const prevTimer = navHoverTimers.get(groupId);
  if (prevTimer) {
    clearTimeout(prevTimer);
    navHoverTimers.delete(groupId);
  }
  if (open) {
    closeAllDropdowns(menu);
    menu.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
  } else {
    menu.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function syncNavActiveState(view) {
  const matched = findNavGroupByView(view);
  const homeTab = $('.main-nav > [data-nav="home"]');
  if (homeTab) homeTab.classList.toggle('active', view === 'home');

  for (const group of Object.values(NAV_GROUPS)) {
    const isGroupActive = matched?.groupId === group.id;
    const trigger = $(`#navGroupBtn-${group.id}`);
    const subEl = $(`[data-nav-group-sub="${group.id}"]`);
    if (trigger) trigger.classList.toggle('active', isGroupActive);
    if (subEl) {
      subEl.textContent = isGroupActive ? `· ${matched.item.shortLabel}` : '';
      subEl.classList.toggle('has-sub', isGroupActive);
    }
    $$(`#navGroupMenu-${group.id} [data-nav]`).forEach((itemBtn) => {
      itemBtn.classList.toggle('active', itemBtn.dataset.nav === view);
    });
  }

  // 同步移动端 4 组底部导航高亮
  const mobHome = $('#mobTabHome');
  if (mobHome) mobHome.classList.toggle('active', view === 'home');
  $$('.mobile-tab-btn[data-mobile-group]').forEach((btn) => {
    btn.classList.toggle('active', matched?.groupId === btn.dataset.mobileGroup);
  });
}

function renderMobileNavSheet(groupId) {
  const group = NAV_GROUPS[groupId];
  const titleEl = $('#mobileNavSheetTitle');
  const kickerEl = $('#mobileNavSheetKicker');
  const listEl = $('#mobileNavSheetList');
  if (!group || !titleEl || !kickerEl || !listEl) return;

  kickerEl.textContent = group.kicker;
  titleEl.textContent = group.label;
  const visibleItems = group.items.filter((it) => !it.authOnly || Boolean(currentUser));
  listEl.innerHTML = visibleItems
    .map((it) => {
      const isActive = currentView === it.view;
      const showLock = Boolean(group.privateGroup && !currentUser);
      return `
        <button type="button" class="mobile-sheet-item ${isActive ? 'active' : ''}" data-nav="${escapeHtml(it.view)}">
          <span class="mobile-sheet-ico" aria-hidden="true">${escapeHtml(it.icon)}</span>
          <span class="mobile-sheet-copy">
            <strong class="mobile-sheet-title">${escapeHtml(it.label)}${showLock ? ' <i class="private-lock-icon" aria-hidden="true">🔒</i>' : ''}</strong>
            <small class="mobile-sheet-desc">${escapeHtml(it.desc)}</small>
          </span>
          <span class="mobile-sheet-arrow" aria-hidden="true">${isActive ? '●' : '→'}</span>
        </button>
      `;
    })
    .join('');
}

function openMobileNavSheet(groupId) {
  if (!NAV_GROUPS[groupId]) return;
  if (activeMobileSheetGroup === groupId && $('#mobileNavSheetBackdrop')?.classList.contains('open')) {
    closeMobileNavSheet();
    return;
  }
  activeMobileSheetGroup = groupId;
  renderMobileNavSheet(groupId);
  $('#mobileNavSheetBackdrop')?.classList.add('open');
  $$('.mobile-tab-btn[data-mobile-group]').forEach((btn) => {
    btn.setAttribute('aria-expanded', String(btn.dataset.mobileGroup === groupId));
  });
}

function closeMobileNavSheet() {
  activeMobileSheetGroup = null;
  $('#mobileNavSheetBackdrop')?.classList.remove('open');
  $$('.mobile-tab-btn[data-mobile-group]').forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
  });
}

/* ==================== 移动端底栏 VisualViewport 贴底守护（防止手机浏览器上滑时隐藏/错位） ==================== */
function initMobileTabBarPin() {
  const bar = $('#mobileTabBar') || $('.mobile-tab-bar');
  if (!bar) return;

  const syncBarPosition = () => {
    if (window.innerWidth > 768) {
      bar.style.transform = '';
      bar.style.visibility = '';
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    // 若系统软键盘明显弹起，允许底栏自然让位避免挡住输入框
    const keyboardOpen = vv.height < window.innerHeight * 0.72;
    if (keyboardOpen) {
      bar.style.transform = 'translate3d(0, 120%, 0)';
      return;
    }
    // 手机浏览器地址栏/底栏伸缩时，将底栏精确锁死在可视视口最底端（绝不上飘或消失）
    const bottomGap = Math.max(0, window.innerHeight - (vv.offsetTop + vv.height));
    bar.style.transform = bottomGap > 1 ? `translate3d(0, ${-Math.round(bottomGap)}px, 0)` : 'translate3d(0, 0, 0)';
  };

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncBarPosition, { passive: true });
    window.visualViewport.addEventListener('scroll', syncBarPosition, { passive: true });
  }
  window.addEventListener('resize', syncBarPosition, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncBarPosition, 120), { passive: true });
  syncBarPosition();
}

/* ==================== 1. 精选照片轮播 + 灯箱（含计数/元数据/触屏滑动） ==================== */
function syncLightbox() {
  const s = slides[slideIndex];
  if (!s) return;
  const pad = (n) => String(n).padStart(2, '0');
  $('#lbTitle').textContent = `${pad(slideIndex + 1)} / ${pad(slides.length)} · ${s.title}`;
  const metaParts = [s.tag, s.location ? `📍${s.location}` : '', s.shot_date ? `🗓${s.shot_date}` : ''].filter(Boolean);
  $('#lbMeta').textContent = metaParts.join(' · ');
  $('#lbImage').src = s.image_url;
  $('#lbSubtitle').textContent = s.subtitle || '';
}

function showSlide(idx) {
  if (!slides.length || !$('#heroSlidesTrack')) return;
  slideIndex = (idx + slides.length) % slides.length;
  progressVal = 0;

  $$('.hero-slide').forEach((el, i) => el.classList.toggle('active', i === slideIndex));
  $$('.hero-thumb').forEach((el, i) => el.classList.toggle('active', i === slideIndex));

  const s = slides[slideIndex];
  const pad = (n) => String(n).padStart(2, '0');
  if ($('#heroSlideCounter')) $('#heroSlideCounter').textContent = `${pad(slideIndex + 1)} / ${pad(slides.length)}`;
  if ($('#heroSlideTag')) $('#heroSlideTag').textContent = s.tag || 'FEATURED';
  if ($('#heroSlideTitle')) $('#heroSlideTitle').textContent = s.title;
  if ($('#heroSlideSubtitle')) $('#heroSlideSubtitle').textContent = s.subtitle || '';
  const metaText = [s.location ? `📍 ${s.location}` : '', s.shot_date ? `🗓 ${s.shot_date}` : '']
    .filter(Boolean)
    .join('   ');
  if ($('#heroSlideMeta')) $('#heroSlideMeta').textContent = metaText;
  if ($('#heroProgressFill')) $('#heroProgressFill').style.width = '0%';

  if ($('#lightboxModal')?.classList.contains('open')) {
    syncLightbox();
  }
}

function startCarouselLoop() {
  if (carouselTick) clearInterval(carouselTick);
  if (!$('#heroProgressFill')) return;
  carouselTick = setInterval(() => {
    if (!autoPlay || slides.length <= 1 || currentView !== 'home') return;
    if ($('#lightboxModal')?.classList.contains('open')) return;
    progressVal += 100;
    const pct = Math.min((progressVal / SLIDE_DURATION_MS) * 100, 100);
    if ($('#heroProgressFill')) $('#heroProgressFill').style.width = `${pct}%`;
    if (progressVal >= SLIDE_DURATION_MS) {
      showSlide(slideIndex + 1);
    }
  }, 100);
}

async function loadSlides() {
  const res = await api('/api/slides');
  slides = res.slides || [];
  const track = $('#heroSlidesTrack');
  const thumbs = $('#heroThumbs');
  if (!track || !thumbs) {
    renderAdminSlidesList();
    return;
  }

  if (!slides.length) {
    track.innerHTML = '';
    thumbs.innerHTML = '';
    if ($('#heroSlideTitle')) $('#heroSlideTitle').textContent = '暂未上传精选照片';
    renderAdminSlidesList();
    return;
  }

  track.innerHTML = slides
    .map(
      (s, i) => `
      <div class="hero-slide ${i === 0 ? 'active' : ''}">
        <img src="${escapeHtml(s.image_url)}" alt="${escapeHtml(s.title)}" width="1280" height="720" ${i === 0 ? '' : 'loading="lazy" '}decoding="async" />
      </div>
    `
    )
    .join('');

  thumbs.innerHTML = slides
    .map(
      (s, i) => `
      <button class="hero-thumb ${i === 0 ? 'active' : ''}" data-slide-idx="${i}" type="button" title="${escapeHtml(s.title)}">
        <img src="${escapeHtml(s.image_url)}" alt="${escapeHtml(s.title)}" width="120" height="68" loading="lazy" decoding="async" />
      </button>
    `
    )
    .join('');

  showSlide(Math.min(slideIndex, slides.length - 1));
  startCarouselLoop();
  renderAdminSlidesList();
}

function renderAdminSlidesList() {
  const el = $('#adminSlidesList');
  if (!el) return;
  el.innerHTML = slides
    .map(
      (s, i) => `
      <div class="todo-item" style="align-items:center;padding:10px 12px;">
        <div style="display:flex;gap:10px;align-items:center;min-width:0;flex:1;" data-edit-slide="${s.id}" title="点击回填编辑">
          <img src="${escapeHtml(s.image_url)}" alt="" width="64" height="40" loading="lazy" decoding="async" style="width:64px;height:40px;object-fit:cover;border:1px solid var(--border);flex-shrink:0;" />
          <div style="min-width:0;">
            <strong style="font-size:0.88rem;">${escapeHtml(s.title)}</strong>
            <div class="gb-time">${escapeHtml(s.tag)} ${s.location ? `· ${escapeHtml(s.location)}` : ''}</div>
          </div>
        </div>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          <button class="icon-act-btn" data-edit-slide="${s.id}" type="button" title="编辑信息">✎</button>
          ${i > 0 ? `<button class="icon-act-btn" data-move-slide="${i}" data-dir="-1" type="button" title="上移">↑</button>` : ''}
          ${i < slides.length - 1 ? `<button class="icon-act-btn" data-move-slide="${i}" data-dir="1" type="button" title="下移">↓</button>` : ''}
          <button class="icon-act-btn danger" data-del-slide="${s.id}" type="button" title="移除">🗑</button>
        </div>
      </div>
    `
    )
    .join('');
}

/* ==================== 3. 个人主页名片、生命力统计、传送门摘要、留言板 ==================== */
function renderLiveStatus(profile) {
  if (!profile) return;
  const color = profile.status_color || '#00ff9d';
  const emoji = profile.status_emoji || '⚡';
  const text = profile.status_text || '正在构建赛博空间';
  $$('.live-status-text-target').forEach((el) => {
    el.textContent = `${emoji} ${text}`;
  });
  $$('.live-status-dot-target').forEach((dot) => {
    dot.style.background = color;
    dot.style.boxShadow = `0 0 8px ${color}`;
  });
}

async function loadProfileAndStats(countVisit = false) {
  const [{ profile }, { stats }] = await Promise.all([
    api('/api/profile'),
    api(`/api/stats${countVisit ? '?visit=1' : ''}`),
  ]);

  if (profile) {
    currentProfile = profile;
    document.title = profile.site_title;
    if ($('#navSiteTitle')) $('#navSiteTitle').textContent = profile.site_title;
    // 仅在站长视图或未登录时同步站长资料，已登录成员的左侧人物面板由 CharacterHUD 动态驱动
    if (profile.display_name && profile.display_name !== 'CYBER_HOST' && (!currentUser || currentUser.role === 'admin')) {
      if ($('#profileName')) $('#profileName').textContent = profile.display_name;
      if ($('#profileTagline')) $('#profileTagline').textContent = profile.tagline;
      if ($('#profileBio')) $('#profileBio').textContent = profile.bio;
    }
    if ($('#heroMiniName')) $('#heroMiniName').textContent = profile.display_name;
    if ($('#heroMiniTagline')) $('#heroMiniTagline').textContent = profile.tagline;
    const initial = (profile.display_name || 'L').slice(0, 1).toUpperCase();
    if ($('#profileAvatar')) $('#profileAvatar').textContent = initial;
    if ($('#heroMiniAvatar')) $('#heroMiniAvatar').textContent = initial;
    $('#footerCopy').textContent = `© ${new Date().getFullYear()} ${profile.display_name} · ${profile.site_title}`;
    renderLiveStatus(profile);

    const isTemplate =
      profile.email === 'hello@example.com' ||
      profile.github_url === 'https://github.com' ||
      profile.display_name === 'CYBER_HOST';
    const tplWarn = $('#templateDefaultWarn');
    if (tplWarn) tplWarn.style.display = isTemplate ? 'inline-flex' : 'none';

    const pills = [];
    if (profile.location) pills.push(`<span class="badge">📍 ${escapeHtml(profile.location)}</span>`);
    if (profile.email && profile.email !== 'hello@example.com') {
      pills.push(`<a class="badge" href="mailto:${escapeHtml(profile.email)}">✉ ${escapeHtml(profile.email)}</a>`);
    }
    if (profile.github_url && profile.github_url !== 'https://github.com') {
      pills.push(`<a class="badge badge-primary" href="${escapeHtml(profile.github_url)}" target="_blank" rel="noopener">↗ GITHUB / 主页</a>`);
    }
    if ($('#profileMetaPills')) $('#profileMetaPills').innerHTML = pills.join('');

    $('#spTitle').value = profile.site_title || '';
    $('#spName').value = profile.display_name || '';
    $('#spTagline').value = profile.tagline || '';
    $('#spBio').value = profile.bio || '';
    $('#spLocation').value = profile.location || '';
    $('#spEmail').value = profile.email || '';
    $('#spGithub').value = profile.github_url || '';
  }

  if (stats) {
    const setStat = (sel, text) => {
      const el = $(sel);
      if (!el) return;
      el.classList.remove('is-skeleton');
      el.textContent = text;
    };
    setStat('#statFocus', `${stats.focusMinutes ?? 0}m`);
    setStat('#statSparks', String(stats.sparksCount ?? 0));
    setStat('#statRooms', String(stats.roomsCount ?? 0));
    setStat('#statVisits', String(stats.totalVisits ?? 0));
  }

  await refreshNeuralHomepage(stats);
}

async function loadGuestbook() {
  const { messages = [], pinnedNote = '' } = await api('/api/guestbook');
  const list = $('#guestbookList');
  if (!list) return;
  const isAdmin = currentUser?.role === 'admin';
  const pwdWarnBanner = $('#adminPwdWarnBanner');
  if (pwdWarnBanner) {
    pwdWarnBanner.style.display = isAdmin && adminMustChangePassword ? 'block' : 'none';
  }

  const pinnedCardHtml =
    pinnedNote || isAdmin
      ? `
      <div class="gb-pinned-card">
        <div class="gb-pinned-head">
          <span class="gb-pinned-tag">📌 站长置顶寄语</span>
          ${isAdmin ? '<button class="btn btn-sm btn-ghost" id="editGbPinnedNoteBtn" type="button">✎ 编辑寄语</button>' : ''}
        </div>
        <p class="gb-pinned-body">${
          pinnedNote ? escapeHtml(pinnedNote) : '暂无置顶寄语，点击右上角即可编辑展示给所有访客。'
        }</p>
        ${
          isAdmin
            ? `
            <form class="gb-pinned-editor" id="gbPinnedNoteForm" style="display:none;">
              <textarea id="gbPinnedNoteInput" rows="2" maxlength="300" placeholder="输入站长置顶寄语（留空保存可隐藏）…">${escapeHtml(pinnedNote)}</textarea>
              <div class="gb-pinned-editor-acts">
                <button class="btn btn-sm btn-ghost-accent" type="submit">保存寄语</button>
                <button class="btn btn-sm btn-ghost" id="cancelGbPinnedNoteBtn" type="button">取消</button>
              </div>
            </form>
          `
            : ''
        }
      </div>
    `
      : '';

  if (!messages.length) {
    list.innerHTML = `
      ${pinnedCardHtml}
      <div class="cyber-card gb-empty-card">
        <p style="margin:0 0 10px;color:var(--fg-2);">📡 信号板目前很安静 —— 留下第一条信号，打个招呼、聊聊技术或约一局跑团吧！</p>
        <button class="btn btn-sm btn-ghost-accent" id="gbFocusFirstMsgBtn" type="button">✍ 留下第一条信号</button>
      </div>
    `;
    bindGuestbookPinnedEvents(list);
    return;
  }

  list.innerHTML =
    pinnedCardHtml +
    messages
      .map(
        (m) => `
      <div class="gb-item">
        <div class="gb-item-head">
          <span class="gb-author">
            <span style="width:8px;height:8px;border-radius:50%;display:inline-block;background:${escapeHtml(m.avatar_color || '#00f0ff')};"></span>
            ${escapeHtml(m.nickname)}
            <span class="badge">${escapeHtml(m.mood || '👋 路过')}</span>
            ${m.user_role === 'admin' ? '<span class="role-pill">ADMIN</span>' : ''}
          </span>
          <div style="display:flex;align-items:center;gap:8px;">
            ${timeTagHtml(m.created_at)}
            <button class="like-btn ${m.liked_by_me ? 'liked' : ''}" data-like-gb="${m.id}" type="button" title="每条信号可点亮 1 次">⚡ ${m.likes || 0}</button>
            ${isAdmin ? `<button class="gb-hover-act icon-act-btn" data-reply-gb="${m.id}" data-prev-reply="${escapeHtml(m.reply_text || '')}" type="button" title="站长回复">↩</button>` : ''}
            ${isAdmin ? `<button class="gb-hover-act icon-act-btn danger" data-del-gb="${m.id}" type="button" title="删除">🗑</button>` : ''}
          </div>
        </div>
        <p class="gb-body">${escapeHtml(m.message)}</p>
        ${m.reply_text ? `<div class="gb-reply-box"><strong>站长回复：</strong>${escapeHtml(m.reply_text)}</div>` : ''}
      </div>
    `
      )
      .join('');
  bindGuestbookPinnedEvents(list);
}

function bindGuestbookPinnedEvents(list) {
  list.querySelector('#gbFocusFirstMsgBtn')?.addEventListener('click', () => {
    $('#gbMessage')?.focus?.();
  });
  const editBtn = list.querySelector('#editGbPinnedNoteBtn');
  const form = list.querySelector('#gbPinnedNoteForm');
  const cancelBtn = list.querySelector('#cancelGbPinnedNoteBtn');
  editBtn?.addEventListener('click', () => {
    if (!form) return;
    const opening = form.style.display === 'none';
    form.style.display = opening ? 'flex' : 'none';
    if (opening) form.querySelector('#gbPinnedNoteInput')?.focus?.();
  });
  cancelBtn?.addEventListener('click', () => {
    if (form) form.style.display = 'none';
  });
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = form.querySelector('#gbPinnedNoteInput')?.value || '';
    try {
      await api('/api/guestbook/pinned-note', {
        method: 'PUT',
        body: JSON.stringify({ pinnedNote: val }),
      });
      showToast('✅ 站长置顶寄语已更新', 'ok');
      await loadGuestbook();
    } catch (err) {
      showToast(err.message || '保存寄语失败', 'err');
    }
  });
}

/* ==================== 4. 两层空间导航与用户下拉菜单（评审 2.1 & 2.2） ==================== */
function openAuthLoginModal() {
  $('#loginForm').style.display = 'block';
  $('#registerForm').style.display = 'none';
  $('#switchLoginTab').classList.add('active');
  $('#switchRegisterTab').classList.remove('active');
  openModal('authModal');
}

function openAuthRegisterModal() {
  $('#loginForm').style.display = 'none';
  $('#registerForm').style.display = 'block';
  $('#switchRegisterTab').classList.add('active');
  $('#switchLoginTab').classList.remove('active');
  openModal('authModal');
}

function syncAuthUI() {
  const slot = $('#authHeaderSlot');
  const gbNickField = $('#gbNickField');
  const isAdmin = currentUser?.role === 'admin';
  const pwdWarnBanner = $('#adminPwdWarnBanner');
  if (pwdWarnBanner) {
    pwdWarnBanner.style.display = isAdmin && adminMustChangePassword ? 'block' : 'none';
  }

  // 按角色控制轮播管理控件显隐（评审 2.3 & 3.1 #01：访客看不到管理型下拉框）
  $$('.admin-only-ctrl').forEach((el) => {
    el.style.display = isAdmin ? 'inline-flex' : 'none';
  });

  // 顶栏导航与下拉：按登录态控制仅登录项（如今日驾驶舱）及工作台锁标显隐
  $$('[data-auth-only="1"]').forEach((el) => {
    el.style.display = currentUser ? 'flex' : 'none';
  });

  $$('.private-lock-icon').forEach((ic) => {
    ic.style.display = currentUser ? 'none' : 'inline';
  });

  if (activeMobileSheetGroup) {
    renderMobileNavSheet(activeMobileSheetGroup);
  }

  if (currentUser) {
    const initial = (currentUser.nickname || currentUser.username).slice(0, 1).toUpperCase();
    slot.innerHTML = `
      <div class="auth-notif-group">
        <button class="notif-bell-btn" id="notifTriggerBtn" type="button" aria-label="打开站内通知" aria-haspopup="dialog" aria-expanded="false" title="站内通知">
          <span aria-hidden="true">🔔</span>
          <span class="notif-unread-badge" data-notif-badge style="display:none;"></span>
        </button>
        <div class="dropdown-wrap">
          <button class="user-chip" id="userMenuTrigger" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="userDropdownMenu">
            <span class="user-avatar-wrap">
              <span class="user-avatar-dot" style="background:${escapeHtml(currentUser.avatar_color || '#00f0ff')};">${escapeHtml(initial)}</span>
              <span class="notif-avatar-dot" data-notif-badge style="display:none;"></span>
            </span>
            <span class="user-chip-name">${escapeHtml(currentUser.nickname)}</span>
            ${isAdmin ? '<span class="role-pill">ADMIN</span>' : ''}
            <span style="font-size:0.7rem;opacity:0.7;">▾</span>
          </button>
          <div class="cyber-dropdown" id="userDropdownMenu">
            <button type="button" class="dropdown-item" id="menuNotificationsBtn">🔔 站内通知</button>
            <button type="button" class="dropdown-item" data-nav="today">🧭 今日驾驶舱</button>
            <button type="button" class="dropdown-item" data-nav="home">🏠 公开个人主页</button>
            <button type="button" class="dropdown-item" data-player-profile="${escapeHtml(currentUser.username)}">🏅 我的玩家档案</button>
            <button type="button" class="dropdown-item" id="menuAccountBtn">👤 个人账号中心</button>
            ${isAdmin ? '<button type="button" class="dropdown-item" id="menuAdminConsoleBtn">⚙ 站长控制台 & 备份</button>' : ''}
            <hr class="dropdown-sep" />
            <button type="button" class="dropdown-item danger" id="menuLogoutBtn">⏻ 退出登录</button>
          </div>
        </div>
      </div>
    `;

    $('#notifTriggerBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllDropdowns();
      toggleNotificationPanel();
    });

    $('#menuNotificationsBtn')?.addEventListener('click', () => {
      closeAllDropdowns();
      toggleNotificationPanel();
    });

    $('#userMenuTrigger').addEventListener('click', (e) => {
      e.stopPropagation();
      closeNotificationPanel();
      const menu = $('#userDropdownMenu');
      const willOpen = !menu?.classList.contains('open');
      closeAllDropdowns();
      if (willOpen && menu) {
        menu.classList.add('open');
        $('#userMenuTrigger')?.setAttribute('aria-expanded', 'true');
      }
    });

    $('#menuAccountBtn').addEventListener('click', () => {
      closeAllDropdowns();
      openAccountCenter();
    });

    $('#menuAdminConsoleBtn')?.addEventListener('click', () => {
      closeAllDropdowns();
      openAdminWithTab('slides');
    });

    $('#menuLogoutBtn').addEventListener('click', async () => {
      closeAllDropdowns();
      await performLogout();
    });

    gbNickField.style.display = 'none';
    refreshNotificationBadgesDom();
    connectNotifications();

    // 登录后自动尝试同步当前用户的离线灵感队列
    if (navigator.onLine) {
      syncOfflineSparks(getUser)
        .then((res) => {
          if (res?.syncedCount > 0) {
            showToast(`⚡ 已自动同步 ${res.syncedCount} 条离线灵感`, 'ok');
            const sm = loadedLazyModules.get('sparks');
            if (sm && initializedLazyModules.has('sparks') && currentView === 'sparks') {
              sm.loadSparks?.(currentUser).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }

    // 若之前通过 /share 入口带入分享内容且在等待登录，登录后自动弹出快速记灵感弹窗
    const pendingShare = peekPendingShareDraft();
    if (pendingShare && !$('#shareSparkModal')?.classList.contains('open')) {
      setTimeout(() => openShareSparkModal(pendingShare), 80);
    }
  } else {
    slot.innerHTML = '<button class="btn btn-primary btn-sm" id="openAuthBtn" type="button">登录 / 注册</button>';
    $('#openAuthBtn').addEventListener('click', openAuthLoginModal);
    gbNickField.style.display = 'flex';
    disconnectNotifications();
  }
}

function openAccountCenter({ focusPassword = false } = {}) {
  if (!currentUser) return;
  $('#accNickname').value = currentUser.nickname;
  $('#accBio').value = currentUser.bio || '';
  selectedAccColor = currentUser.avatar_color || '#00f0ff';
  $$('#accColorSwatches .swatch-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.colorVal === selectedAccColor)
  );
  const pubCb = $('#accProfilePublic');
  const pubHint = $('#accProfilePrivacyHint');
  const isGuest = Number(currentUser.is_guest || 0) === 1;
  const isAdmin = currentUser.role === 'admin';
  if (pubCb) {
    pubCb.checked = !isGuest && Number(currentUser.profile_public ?? 1) !== 0;
    pubCb.disabled = isGuest;
  }
  if (pubHint) {
    pubHint.textContent = isGuest
      ? '当前为临时游客账号，玩家档案默认仅你自己可见。'
      : '关闭后他人访问你的档案将返回 404，仅你自己可见。';
  }
  const upgradeForm = $('#accountUpgradeForm');
  if (upgradeForm) {
    upgradeForm.style.display = isGuest ? 'block' : 'none';
    if (isGuest) {
      if ($('#accUpgradeNickname')) $('#accUpgradeNickname').value = currentUser.nickname || '';
      if ($('#accUpgradeUsername')) $('#accUpgradeUsername').value = '';
      if ($('#accUpgradePwd')) $('#accUpgradePwd').value = '';
      if ($('#accUpgradeConfirmPwd')) $('#accUpgradeConfirmPwd').value = '';
      setNotice('#accUpgradeNotice', '');
    }
  }
  const pwdForm = $('#accountPwdForm');
  if (pwdForm) {
    pwdForm.style.display = isGuest ? 'none' : 'block';
  }
  const delForm = $('#accountDeleteForm');
  if (delForm) {
    delForm.style.display = isAdmin ? 'none' : 'block';
    const delPwdField = $('#accDeletePwdField');
    if (delPwdField) delPwdField.style.display = isGuest ? 'none' : 'flex';
    if ($('#accDeletePwd')) $('#accDeletePwd').value = '';
    if ($('#accDeleteConfirmCb')) $('#accDeleteConfirmCb').checked = false;
    setNotice('#accDeleteNotice', '');
  }
  openModal('accountModal');
  if (focusPassword) {
    requestAnimationFrame(() => {
      $('#accountPwdForm')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      $('#accOldPwd')?.focus?.({ preventScroll: true });
    });
  }
}

async function performLogout() {
  leaveLoungeIfLoaded();
  leaveMegaIfLoaded();
  await api('/api/auth/logout', { method: 'POST' });
  currentUser = null;
  adminMustChangePassword = false;
  closeModal('accountModal');
  syncAuthUI();
  switchView('home');
  showToast('已安全退出登录', 'ok');
}

function parseHashRoute(rawHash) {
  const cleaned = String(rawHash || '').replace(/^#/, '');
  if (!cleaned) {
    return { view: '', workId: null, arcadeSlug: null, arcadeRoomCode: null, ossSlug: null, playerUsername: '', keepHash: false };
  }
  const playerMatch = /^u\/([a-z0-9_-]{2,32})(?:$|[/?])/i.exec(cleaned);
  if (playerMatch) {
    return {
      view: 'player',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      ossSlug: null,
      playerUsername: playerMatch[1].toLowerCase(),
      keepHash: true,
    };
  }
  const worksDetailMatch = /^works\/(\d+)(?:$|[/?])/.exec(cleaned);
  if (worksDetailMatch) {
    return { view: 'works', workId: Number(worksDetailMatch[1]), arcadeSlug: null, arcadeRoomCode: null, ossSlug: null, playerUsername: '', keepHash: true };
  }
  if (cleaned.startsWith('works?')) {
    return { view: 'works', workId: null, arcadeSlug: null, arcadeRoomCode: null, ossSlug: null, playerUsername: '', keepHash: true };
  }
  const ossDetailMatch = /^oss\/([a-z0-9-]{2,60})(?:$|[/?])/i.exec(cleaned);
  if (ossDetailMatch) {
    return { view: 'oss', workId: null, arcadeSlug: null, arcadeRoomCode: null, ossSlug: ossDetailMatch[1].toLowerCase(), playerUsername: '', keepHash: true };
  }
  if (cleaned.startsWith('oss?')) {
    return { view: 'oss', workId: null, arcadeSlug: null, arcadeRoomCode: null, ossSlug: null, megaSceneId: null, playerUsername: '', keepHash: true };
  }
  const megaAliasSceneMatch = /^megastructure\/([a-z0-9-]{2,40})(?:$|[/?])/i.exec(cleaned);
  if (megaAliasSceneMatch) {
    return {
      view: 'mega',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      ossSlug: null,
      megaSceneId: megaAliasSceneMatch[1].toLowerCase(),
      playerUsername: '',
      keepHash: false,
    };
  }
  if (/^megastructure(?:$|[/?])/i.test(cleaned)) {
    return {
      view: 'mega',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      ossSlug: null,
      megaSceneId: null,
      playerUsername: '',
      keepHash: false,
    };
  }
  const megaSceneMatch = /^mega\/([a-z0-9-]{2,40})(?:$|[/?])/i.exec(cleaned);
  if (megaSceneMatch) {
    return {
      view: 'mega',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      ossSlug: null,
      megaSceneId: megaSceneMatch[1].toLowerCase(),
      playerUsername: '',
      keepHash: true,
    };
  }
  if (/^mega(?:$|[/?])/i.test(cleaned)) {
    return {
      view: 'mega',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      ossSlug: null,
      megaSceneId: null,
      playerUsername: '',
      keepHash: false,
    };
  }
  // 独立复古卡带馆路由：#retro / #retro/room/<CODE> / #retro/<CODE> / #retro/<cartId>（并兼容旧 #arcade/retro* 重定向）
  const retroRoomMatch = /^(?:retro\/room|arcade\/retro)\/([a-z0-9]{6})(?:$|[/?])/i.exec(cleaned);
  if (retroRoomMatch) {
    return {
      view: 'retro',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      retroRoomCode: retroRoomMatch[1].toUpperCase(),
      retroCartId: null,
      ossSlug: null,
      playerUsername: '',
      keepHash: true,
    };
  }
  const retroDirectRoomMatch = /^retro\/([ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6})(?:$|[/?])/.exec(cleaned);
  if (retroDirectRoomMatch) {
    return {
      view: 'retro',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      retroRoomCode: retroDirectRoomMatch[1].toUpperCase(),
      retroCartId: null,
      ossSlug: null,
      playerUsername: '',
      keepHash: true,
    };
  }
  const retroCartMatch = /^retro\/([a-z0-9-]{2,40})(?:$|[/?])/i.exec(cleaned);
  if (retroCartMatch && retroCartMatch[1].toLowerCase() !== 'room') {
    return {
      view: 'retro',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      retroRoomCode: null,
      retroCartId: retroCartMatch[1].toLowerCase(),
      ossSlug: null,
      playerUsername: '',
      keepHash: true,
    };
  }
  if (/^(?:retro|arcade\/retro)(?:$|[/?])/i.test(cleaned)) {
    return {
      view: 'retro',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: null,
      retroRoomCode: null,
      retroCartId: null,
      ossSlug: null,
      playerUsername: '',
      keepHash: false,
    };
  }
  const arcadeRoomMatch = /^arcade\/room\/([a-z0-9]{6})(?:$|[/?])/i.exec(cleaned);
  if (arcadeRoomMatch) {
    return {
      view: 'arcade',
      workId: null,
      arcadeSlug: null,
      arcadeRoomCode: arcadeRoomMatch[1].toUpperCase(),
      ossSlug: null,
      playerUsername: '',
      keepHash: true,
    };
  }
  const arcadeMatch = /^arcade\/([a-z0-9-]{2,40})(?:$|[/?])/i.exec(cleaned);
  if (arcadeMatch) {
    return {
      view: 'arcade',
      workId: null,
      arcadeSlug: arcadeMatch[1].toLowerCase(),
      arcadeRoomCode: null,
      ossSlug: null,
      playerUsername: '',
      keepHash: true,
    };
  }
  return { view: cleaned.split(/[/?]/)[0], workId: null, arcadeSlug: null, arcadeRoomCode: null, ossSlug: null, playerUsername: '', keepHash: false };
}

async function runLazyView(view, loader) {
  const needsSkeleton = !initializedLazyModules.has(view);
  if (needsSkeleton) {
    showViewSkeleton(view);
  }
  try {
    const mod = await ensureModuleInitialized(view);
    if (currentView !== view) {
      hideViewOverlay(view);
      return;
    }
    await loader(mod);
    hideViewOverlay(view);
  } catch (err) {
    console.error(`[LazyRoute:${view}]`, err);
    if (currentView === view) {
      showViewLoadError(view, err, () => {
        refreshCurrentView().catch((e) => console.error(e));
      });
    }
  }
}

async function refreshCurrentView() {
  if (currentView === 'today') {
    if (!currentUser) return switchView('home');
    await runLazyView('today', (mod) => mod.loadTodayCockpit(currentUser));
  } else if (currentView === 'home') {
    await Promise.all([loadProfileAndStats(false), loadGuestbook()]);
  } else if (currentView === 'works') {
    const deepId = pendingWorkDeepLinkId;
    pendingWorkDeepLinkId = null;
    await runLazyView('works', (mod) => mod.loadWorks(currentUser, { deepLinkId: deepId }));
  } else if (currentView === 'arcade') {
    const deepSlug = pendingArcadeDeepLinkSlug;
    const deepRoom = pendingArcadeRoomCode;
    pendingArcadeDeepLinkSlug = null;
    pendingArcadeRoomCode = null;
    await runLazyView('arcade', (mod) =>
      mod.loadArcade(currentUser, {
        deepLinkSlug: deepSlug,
        deepLinkRoomCode: deepRoom,
      })
    );
  } else if (currentView === 'retro') {
    const deepRetroRoom = pendingRetroRoomCode;
    const deepRetroCart = pendingRetroCartId;
    pendingRetroRoomCode = null;
    pendingRetroCartId = null;
    await runLazyView('retro', (mod) =>
      mod.loadRetroHall(currentUser, {
        deepLinkRoomCode: deepRetroRoom,
        deepLinkCartId: deepRetroCart,
      })
    );
  } else if (currentView === 'todos') {
    await runLazyView('todos', (mod) => mod.loadTodos(currentUser));
  } else if (currentView === 'chat') {
    await runLazyView('chat', (mod) => mod.loadChat(currentUser));
  } else if (currentView === 'sparks') {
    await runLazyView('sparks', (mod) => mod.loadSparks(currentUser));
  } else if (currentView === 'trpg') {
    await runLazyView('trpg', (mod) => mod.loadTrpgLobby());
  } else if (currentView === 'oss') {
    const deepSlug = pendingOssDeepLinkSlug;
    pendingOssDeepLinkSlug = null;
    await runLazyView('oss', (mod) => mod.loadOss(currentUser, { deepLinkSlug: deepSlug }));
  } else if (currentView === 'lounge') {
    await runLazyView('lounge', (mod) => mod.loadLounge(currentUser));
  } else if (currentView === 'player') {
    const uname = pendingPlayerUsername || currentUser?.username || '';
    await runLazyView('player', (mod) => mod.loadPlayerProfile(uname));
  } else if (currentView === 'garden') {
    await runLazyView('garden', (mod) => mod.loadGarden());
  } else if (currentView === 'mega') {
    const deepScene = pendingMegaSceneId;
    pendingMegaSceneId = null;
    await runLazyView('mega', (mod) => mod.loadMega(currentUser, { deepLinkSceneId: deepScene }));
  }
}

export function switchView(view, options = {}) {
  const valid = ['today', 'home', 'works', 'oss', 'todos', 'chat', 'sparks', 'trpg', 'arcade', 'retro', 'lounge', 'player', 'garden', 'mega'];
  let target = valid.includes(view) ? view : 'home';
  if (target === 'today' && !currentUser) target = 'home';
  if (currentView === 'lounge' && target !== 'lounge') {
    leaveLoungeIfLoaded();
  }
  if (currentView === 'mega' && target !== 'mega') {
    leaveMegaIfLoaded();
  }
  currentView = target;

  if (options.workId) {
    pendingWorkDeepLinkId = Number(options.workId);
  }
  if (options.arcadeSlug) {
    pendingArcadeDeepLinkSlug = String(options.arcadeSlug).toLowerCase();
  }
  if (options.arcadeRoomCode) {
    pendingArcadeRoomCode = String(options.arcadeRoomCode).trim().toUpperCase();
  }
  if (options.retroRoomCode) {
    pendingRetroRoomCode = String(options.retroRoomCode).trim().toUpperCase();
  }
  if (options.retroCartId) {
    pendingRetroCartId = String(options.retroCartId).trim().toLowerCase();
  }
  if (options.ossSlug) {
    pendingOssDeepLinkSlug = String(options.ossSlug).toLowerCase();
  }
  if (options.megaSceneId !== undefined) {
    pendingMegaSceneId = options.megaSceneId ? String(options.megaSceneId).trim().toLowerCase() : null;
  } else if (target === 'mega') {
    pendingMegaSceneId = null;
  }
  if (options.playerUsername !== undefined) {
    pendingPlayerUsername = String(options.playerUsername || '').trim().toLowerCase();
  }

  closeAllDropdowns();
  closeMobileNavSheet();
  notifyRouteForFx(currentView);
  notifyRouteForPet(currentView);
  $$('.view-section').forEach((el) => el.classList.toggle('active', el.id === `view-${currentView}`));
  syncNavActiveState(currentView);

  if (!options.keepHash) {
    const targetHash =
      currentView === 'player' && pendingPlayerUsername
        ? `#u/${encodeURIComponent(pendingPlayerUsername)}`
        : currentView === 'works' && pendingWorkDeepLinkId
          ? `#works/${pendingWorkDeepLinkId}`
          : currentView === 'oss' && pendingOssDeepLinkSlug
            ? `#oss/${pendingOssDeepLinkSlug}`
            : currentView === 'mega' && pendingMegaSceneId
              ? `#mega/${pendingMegaSceneId}`
            : currentView === 'retro' && pendingRetroRoomCode
              ? `#retro/room/${pendingRetroRoomCode}`
              : currentView === 'retro' && pendingRetroCartId
                ? `#retro/${pendingRetroCartId}`
                : currentView === 'arcade' && pendingArcadeRoomCode
                  ? `#arcade/room/${pendingArcadeRoomCode}`
              : currentView === 'arcade' && pendingArcadeDeepLinkSlug
                ? `#arcade/${pendingArcadeDeepLinkSlug}`
                : `#${currentView}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
    }
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const pvRoute =
    currentView === 'works' && pendingWorkDeepLinkId
      ? `works/${pendingWorkDeepLinkId}`
      : currentView === 'oss' && pendingOssDeepLinkSlug
        ? `oss/${pendingOssDeepLinkSlug}`
        : currentView === 'mega' && pendingMegaSceneId
          ? `mega/${pendingMegaSceneId}`
        : currentView === 'arcade' && pendingArcadeDeepLinkSlug && !pendingArcadeRoomCode
          ? `arcade/${pendingArcadeDeepLinkSlug}`
          : currentView === 'player'
            ? 'u'
            : currentView;
  reportPageView(pvRoute);
  refreshCurrentView().catch((err) => console.error(err));
}

export function jumpToTrpgRoom(roomId) {
  if (currentView === 'lounge') leaveLoungeIfLoaded();
  if (currentView === 'mega') leaveMegaIfLoaded();
  currentView = 'trpg';
  closeAllDropdowns();
  closeMobileNavSheet();
  notifyRouteForFx('trpg');
  notifyRouteForPet('trpg');
  $$('.view-section').forEach((el) => el.classList.toggle('active', el.id === 'view-trpg'));
  syncNavActiveState('trpg');
  history.replaceState(null, '', '#trpg');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  runLazyView('trpg', async (mod) => {
    try {
      await mod.enterRoomById(roomId, getUser);
    } catch {
      await mod.loadTrpgLobby();
    }
  });
}

/* ==================== 5. 站长控制台 & 在线备份 & 测试连接 ==================== */
async function openAdminWithTab(tab) {
  if (tab === 'works') {
    closeModal('adminModal');
    switchView('works');
    await openWorksPublishDrawerLazy();
    return;
  }
  if (tab === 'arcade') {
    closeModal('adminModal');
    switchView('arcade');
    await openArcadeStudioLazy({ mode: 'create' });
    return;
  }
  openModal('adminModal');
  $$('[data-admin-tab]').forEach((b) => b.classList.toggle('active', b.dataset.adminTab === tab));
  ['slides', 'foundry', 'site', 'llm', 'lounge', 'analytics', 'backup'].forEach((t) => {
    const pane = $(`#adminTab-${t}`);
    if (pane) pane.style.display = t === tab ? 'block' : 'none';
  });

  if (tab === 'foundry') {
    await loadAdminFoundryLazy();
  } else if (tab === 'llm') {
    const { config } = await api('/api/chat/llm-config');
    $('#llmApiUrl').value = config.apiUrl || '';
    $('#llmModel').value = config.model || '';
    $('#llmKeyStatus').textContent = config.hasApiKey ? '● 密钥已加密存储' : '未配置密钥';
    if ($('#llmImgApiUrl')) $('#llmImgApiUrl').value = config.imgApiUrl || '';
    if ($('#llmImgModel')) $('#llmImgModel').value = config.imgModel || '';
    if ($('#llmImgKeyStatus')) {
      $('#llmImgKeyStatus').textContent = config.hasImgApiKey ? '● 已配置生图密钥' : '未配置（使用素材库）';
    }
  } else if (tab === 'lounge') {
    await loadLoungeModerationAdminLazy();
  } else if (tab === 'analytics') {
    await loadAdminAnalytics();
  } else if (tab === 'backup') {
    await loadAdminTelemetry();
  }
}

function buildPvUvSvgChart(series = []) {
  const width = 680;
  const height = 190;
  const padL = 38;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(1, ...series.map((d) => Math.max(Number(d.views || 0), Number(d.uniques || 0))));
  const count = Math.max(1, series.length);

  const xAt = (i) => (count === 1 ? padL + innerW / 2 : padL + (i / (count - 1)) * innerW);
  const yAt = (v) => padT + innerH - (Math.max(0, Number(v || 0)) / maxVal) * innerH;

  const pvPts = series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.views).toFixed(1)}`).join(' ');
  const uvPts = series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.uniques).toFixed(1)}`).join(' ');

  const gridVals = [0, Math.round(maxVal / 2), maxVal];
  const gridHtml = gridVals
    .map((gv) => {
      const y = yAt(gv).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" class="adm-svg-grid" />
        <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" class="adm-svg-axis">${gv}</text>
      `;
    })
    .join('');

  const labelIndices = Array.from(new Set([0, Math.floor((count - 1) / 2), count - 1]));
  const xLabelsHtml = labelIndices
    .filter((i) => series[i])
    .map((i) => {
      const x = xAt(i).toFixed(1);
      return `<text x="${x}" y="${height - 8}" text-anchor="middle" class="adm-svg-axis">${escapeHtml(series[i].day.slice(5))}</text>`;
    })
    .join('');

  const dotsHtml = series
    .map((d, i) => {
      const cx = xAt(i).toFixed(1);
      const pvY = yAt(d.views).toFixed(1);
      const uvY = yAt(d.uniques).toFixed(1);
      return `
        <circle cx="${cx}" cy="${pvY}" r="2.6" class="adm-svg-dot-pv"><title>${escapeHtml(d.day)} · PV: ${d.views} / UV: ${d.uniques}</title></circle>
        <circle cx="${cx}" cy="${uvY}" r="2.2" class="adm-svg-dot-uv"><title>${escapeHtml(d.day)} · UV: ${d.uniques} / PV: ${d.views}</title></circle>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="adm-svg-chart" role="img" aria-label="近30天PV与UV趋势折线图">
      ${gridHtml}
      ${xLabelsHtml}
      <polyline points="${pvPts}" fill="none" class="adm-svg-line-pv" />
      <polyline points="${uvPts}" fill="none" class="adm-svg-line-uv" />
      ${dotsHtml}
    </svg>
  `;
}

async function loadAdminAnalytics() {
  const kpiEl = $('#admAnalyticsKpis');
  const chartEl = $('#admAnalyticsChart');
  const routesEl = $('#admTopRoutesList');
  const gamesEl = $('#admTopGamesList');
  const worksEl = $('#admTopWorksList');
  const errorsEl = $('#admClientErrorsList');
  const errSumEl = $('#admErrorsSummary');
  if (!kpiEl || !chartEl) return;

  try {
    const data = await api('/api/telemetry/admin/analytics');
    const s = data.summary || {};
    kpiEl.innerHTML = [
      { label: '近 30 天 PV', val: Number(s.totalViews30d || 0).toLocaleString(), sub: `今日 ${Number(s.todayViews || 0)}` },
      { label: '近 30 天 UV', val: Number(s.totalUniques30d || 0).toLocaleString(), sub: `今日 ${Number(s.todayUniques || 0)}` },
      { label: '新注册用户', val: `${Number(s.newUsers30d || 0)}`, sub: `近 7 天 ${Number(s.newUsers7d || 0)} · 总计 ${Number(s.totalUsers || 0)}` },
      { label: '待处理前端错误', val: String(Number(s.unresolvedErrors || 0)), sub: '30 天未复发自动清理' },
    ]
      .map(
        (k) => `
        <div class="adm-kpi-tile">
          <span class="gb-time">${escapeHtml(k.label)}</span>
          <strong>${escapeHtml(k.val)}</strong>
          <small class="gb-time">${escapeHtml(k.sub)}</small>
        </div>
      `
      )
      .join('');

    chartEl.innerHTML = buildPvUvSvgChart(data.dailySeries || []);

    if (routesEl) {
      routesEl.innerHTML = (data.topRoutes || []).length
        ? data.topRoutes
            .map(
              (r, idx) => `
              <div class="adm-rank-row">
                <span class="adm-rank-idx">#${idx + 1}</span>
                <span class="adm-rank-name">${escapeHtml(r.route)}</span>
                <span class="adm-rank-metric">${Number(r.views)} PV · ${Number(r.uniques)} UV</span>
              </div>
            `
            )
            .join('')
        : '<div class="gb-time">暂无访问记录</div>';
    }

    if (gamesEl) {
      gamesEl.innerHTML = (data.topGames || []).length
        ? data.topGames
            .map(
              (g, idx) => `
              <div class="adm-rank-row">
                <span class="adm-rank-idx">#${idx + 1}</span>
                <span class="adm-rank-name">${escapeHtml(g.title)}</span>
                <span class="adm-rank-metric">30天 ${Number(g.plays30d)} · 总 ${Number(g.totalPlays)}</span>
              </div>
            `
            )
            .join('')
        : '<div class="gb-time">暂无游戏游玩数据</div>';
    }

    if (worksEl) {
      worksEl.innerHTML = (data.topWorks || []).length
        ? data.topWorks
            .map(
              (w, idx) => `
              <div class="adm-rank-row">
                <span class="adm-rank-idx">#${idx + 1}</span>
                <span class="adm-rank-name">${escapeHtml(w.title)}</span>
                <span class="adm-rank-metric">👁 ${Number(w.views)} · ♥ ${Number(w.likes)}</span>
              </div>
            `
            )
            .join('')
        : '<div class="gb-time">暂无作品浏览数据</div>';
    }

    const errs = data.errors || [];
    if (errSumEl) {
      errSumEl.textContent = `未处理 ${Number(s.unresolvedErrors || 0)} 条 · 显示 Top ${errs.length}`;
    }
    if (errorsEl) {
      errorsEl.innerHTML = errs.length
        ? errs
            .map((e) => {
              const resolved = Boolean(e.resolved_at);
              return `
                <div class="adm-err-card ${resolved ? 'is-resolved' : ''}">
                  <div class="adm-err-top">
                    <div class="adm-err-title-wrap">
                      <span class="badge ${resolved ? 'badge-success' : 'badge-danger'}">${resolved ? '已处理' : `×${Number(e.count || 1)}`}</span>
                      <span class="badge">${escapeHtml(e.source || 'window')}</span>
                      <strong class="adm-err-msg">${escapeHtml(e.message)}</strong>
                    </div>
                    <button class="btn btn-sm ${resolved ? 'btn-ghost' : 'btn-ghost-accent'}" type="button" data-resolve-err="${escapeHtml(e.fingerprint)}" data-next-resolved="${resolved ? '0' : '1'}">
                      ${resolved ? '↺ 重开' : '✓ 标为已处理'}
                    </button>
                  </div>
                  <div class="adm-err-meta">
                    <span>路由：${escapeHtml(e.route || 'home')}</span>
                    <span>浏览器：${escapeHtml(e.ua_family || 'Other')}</span>
                    <span>最近：${timeTagHtml(e.last_seen)}</span>
                  </div>
                  ${
                    e.stack
                      ? `<details class="adm-err-stack-box"><summary>查看堆栈（前 2 KB）</summary><pre>${escapeHtml(e.stack)}</pre></details>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')
        : '<div class="gb-time">🎉 近期无前端报错记录！</div>';
    }
  } catch (err) {
    showToast(err.message || '加载数据看板失败', 'err');
  }
}

async function loadAdminTelemetry() {
  const data = await api('/api/admin/telemetry');
  $('#admTelemetryInfo').textContent = `运行时间：${Math.floor(data.uptimeSec / 60)} 分钟 · 常驻内存：${data.memoryRssMB} MB · Node ${data.nodeVersion}`;
  const worksEl = $('#admWorksStorageInfo');
  if (worksEl) {
    const ws = data.worksStorage || {};
    const bytes = Number(ws.totalBytes || 0);
    const gb = (bytes / (1024 * 1024 * 1024)).toFixed(2);
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    const sizeLabel = bytes >= 1024 * 1024 * 1024 ? `${gb} GB` : `${mb} MB (${gb} GB)`;
    const manifestTime = ws.latestManifest?.createdAt || '尚未生成';
    worksEl.textContent = `作品文件总量 ${sizeLabel} / 文件数 ${ws.totalFiles || 0} · 最近清单 ${manifestTime}`;
  }
  const gamesEl = $('#admGamesStorageInfo');
  if (gamesEl) {
    const gs = data.gamesStorage || {};
    const gBytes = Number(gs.totalBytes || 0);
    const gLabel =
      gBytes >= 1024 * 1024
        ? `${(gBytes / (1024 * 1024)).toFixed(2)} MB`
        : `${(gBytes / 1024).toFixed(1)} KB`;
    gamesEl.textContent = `游戏文件总量 ${gLabel} / 文件数 ${gs.totalFiles || 0}（需单独同步）`;
  }
  const listEl = $('#admBackupsList');
  if (!data.backups?.length) {
    listEl.innerHTML = '<div class="empty-hint">暂无快照记录</div>';
  } else {
    listEl.innerHTML = data.backups
      .map(
        (b) => `
        <div class="cockpit-todo-row">
          <span style="font-family:var(--font-mono);font-size:0.82rem;">${escapeHtml(b.filename)}</span>
          <span class="gb-time">${Math.round(b.sizeBytes / 1024)} KB · ${escapeHtml(b.createdAt)}</span>
        </div>
      `
      )
      .join('');
  }
}

/* ==================== 6. 全局事件绑定 ==================== */
function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    // 点击空白处收起所有下拉浮层
    if (!e.target.closest('.dropdown-wrap')) {
      closeAllDropdowns();
    }

    const mobGroupBtn = e.target.closest('[data-mobile-group]');
    if (mobGroupBtn) {
      openMobileNavSheet(mobGroupBtn.dataset.mobileGroup);
      return;
    }

    const playerLink = e.target.closest('[data-player-profile]');
    if (playerLink) {
      e.preventDefault();
      e.stopPropagation();
      closeAllDropdowns();
      closeMobileNavSheet();
      openPlayerProfile(playerLink.dataset.playerProfile);
      return;
    }

    const navTarget = e.target.closest('[data-nav]');
    if (navTarget) {
      closeAllDropdowns();
      closeMobileNavSheet();
      switchView(navTarget.dataset.nav);
      return;
    }

    if (e.target.closest('#heroScrollGuestbookBtn')) {
      $('#guestbookSection')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }
    const openAuth = e.target.closest('[data-open-auth]');
    if (openAuth) {
      openAuthLoginModal();
      return;
    }
    if (e.target.classList.contains('modal-backdrop')) {
      e.target.classList.remove('open');
    }
  });

  // 横向滚动容器（模板栏、热门标签栏、剧目海报带）支持鼠标滚轮横向滚动
  document.addEventListener(
    'wheel',
    (e) => {
      const strip = e.target?.closest?.('.char-template-strip, .works-tags-strip, .trpg-poster-shelf');
      if (!strip || strip.scrollWidth <= strip.clientWidth + 2) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
        const atStart = strip.scrollLeft <= 0 && e.deltaY < 0;
        const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1 && e.deltaY > 0;
        if (!atStart && !atEnd) {
          e.preventDefault();
          strip.scrollLeft += e.deltaY;
        }
      }
    },
    { passive: false }
  );

  // 鼠标悬停或键盘聚焦导航项时预取对应路由模块（点击几乎零等待）
  document.addEventListener(
    'pointerenter',
    (e) => {
      const target = e.target?.closest?.('[data-nav]');
      if (target?.dataset?.nav) {
        prefetchRouteModule(target.dataset.nav);
      }
    },
    true
  );
  document.addEventListener('focusin', (e) => {
    const target = e.target?.closest?.('[data-nav]');
    if (target?.dataset?.nav) {
      prefetchRouteModule(target.dataset.nav);
    }
  });

  // 顶栏可扩展分组导航：支持桌面悬停（120ms 关闭延迟防滑出误关）+ 点击切换
  const canHoverFine = () =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;

  $$('.nav-group-wrap[data-nav-group]').forEach((wrap) => {
    const groupId = wrap.dataset.navGroup;
    const trigger = wrap.querySelector('[data-nav-group-trigger]');
    const menu = $(`#navGroupMenu-${groupId}`);
    if (!groupId || !trigger || !menu) return;

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = menu.classList.contains('open');
      // 防止鼠标刚悬停展开后立刻点击触发误关（350ms 防抖窗口）
      if (isOpen && Date.now() - (navHoverOpenedAt.get(groupId) || 0) < 350) {
        return;
      }
      setNavGroupOpen(groupId, !isOpen);
    });

    wrap.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || !canHoverFine()) return;
      const timer = navHoverTimers.get(groupId);
      if (timer) {
        clearTimeout(timer);
        navHoverTimers.delete(groupId);
      }
      if (!menu.classList.contains('open')) {
        navHoverOpenedAt.set(groupId, Date.now());
      }
      setNavGroupOpen(groupId, true);
    });

    wrap.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse' || !canHoverFine()) return;
      const timer = setTimeout(() => {
        setNavGroupOpen(groupId, false);
      }, 120);
      navHoverTimers.set(groupId, timer);
    });
  });

  // 移动端分组抽屉关闭绑定
  $('#mobileNavSheetCloseBtn')?.addEventListener('click', closeMobileNavSheet);
  $('#mobileNavSheetBackdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeMobileNavSheet();
  });

  // 环境 HUD 胶囊浮层开关
  $('#hudCapsuleBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const panel = $('#hudDropdownPanel');
    const willOpen = !panel?.classList.contains('open');
    closeAllDropdowns();
    if (willOpen && panel) {
      panel.classList.add('open');
      $('#hudCapsuleBtn')?.setAttribute('aria-expanded', 'true');
    }
  });
  $('#hudDropdownPanel')?.addEventListener('click', (e) => e.stopPropagation());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
      closeAllDropdowns();
      closeMobileNavSheet();
    }
    if ($('#lightboxModal')?.classList.contains('open')) {
      if (e.key === 'ArrowLeft') showSlide(slideIndex - 1);
      if (e.key === 'ArrowRight') showSlide(slideIndex + 1);
    }
  });

  // 轮播控制 + 灯箱 Pointer 滑动手势（若首页已精简移除轮播则静默跳过）
  const savedFx = localStorage.getItem('hero_fx') || 'fade';
  if ($('#heroTransitionSelect') && $('#heroShowcase')) {
    $('#heroTransitionSelect').value = savedFx;
    $('#heroShowcase').className = `hero-showcase fx-${savedFx}`;
    $('#heroTransitionSelect').addEventListener('change', (e) => {
      const mode = e.target.value;
      localStorage.setItem('hero_fx', mode);
      $('#heroShowcase').className = `hero-showcase fx-${mode}`;
    });
  }

  $('#heroLightboxBtn')?.addEventListener('click', () => {
    if (!slides.length) return;
    syncLightbox();
    openModal('lightboxModal');
  });

  let ptrStartX = null;
  const lbStage = $('#lbStage');
  lbStage?.addEventListener('pointerdown', (e) => { ptrStartX = e.clientX; });
  lbStage?.addEventListener('pointerup', (e) => {
    if (ptrStartX === null) return;
    const dx = e.clientX - ptrStartX;
    ptrStartX = null;
    if (Math.abs(dx) > 45) showSlide(dx < 0 ? slideIndex + 1 : slideIndex - 1);
  });

  $('#lbPrevBtn')?.addEventListener('click', () => showSlide(slideIndex - 1));
  $('#lbNextBtn')?.addEventListener('click', () => showSlide(slideIndex + 1));
  $('#heroPrevBtn')?.addEventListener('click', () => showSlide(slideIndex - 1));
  $('#heroNextBtn')?.addEventListener('click', () => showSlide(slideIndex + 1));
  $('#heroToggleAuto')?.addEventListener('click', () => {
    autoPlay = !autoPlay;
    const btn = $('#heroToggleAuto');
    btn.textContent = autoPlay ? '⏸' : '▶';
    btn.setAttribute('aria-label', autoPlay ? '轮播播放中，点击暂停' : '轮播已暂停，点击继续播放');
    btn.title = btn.getAttribute('aria-label');
  });
  $('#heroThumbs')?.addEventListener('click', (e) => {
    const thumb = e.target.closest('[data-slide-idx]');
    if (thumb) showSlide(Number(thumb.dataset.slideIdx));
  });

  // 站长实时状态（改为事件委托，确保 CharacterHUD 动态重绘后仍可点击）
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.open-live-status-trigger')) return;
    if (currentUser?.role !== 'admin') return;
    $('#stEmoji').value = currentProfile?.status_emoji || '⚡';
    $('#stText').value = currentProfile?.status_text || '';
    selectedStatusColor = currentProfile?.status_color || '#00ff9d';
    $$('#stColorSwatches .swatch-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.colorVal === selectedStatusColor)
    );
    openModal('statusModal');
  });

  $('#stEmojiGrid')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick-emoji]');
    if (b) $('#stEmoji').value = b.dataset.pickEmoji;
  });

  $('#stColorSwatches')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-color-val]');
    if (!b) return;
    selectedStatusColor = b.dataset.colorVal;
    $$('#stColorSwatches .swatch-btn').forEach((s) => s.classList.toggle('active', s === b));
  });

  $$('[data-preset-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [emoji, text, color] = btn.dataset.presetStatus.split('|');
      $('#stEmoji').value = emoji;
      $('#stText').value = text;
      selectedStatusColor = color;
      $$('#stColorSwatches .swatch-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.colorVal === selectedStatusColor)
      );
    });
  });

  $('#liveStatusForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { profile } = await api('/api/profile/status', {
        method: 'PUT',
        body: JSON.stringify({
          status_emoji: $('#stEmoji').value,
          status_text: $('#stText').value,
          status_color: selectedStatusColor,
        }),
      });
      currentProfile = profile;
      renderLiveStatus(profile);
      closeModal('statusModal');
      showToast('✅ 实时状态已广播', 'ok');
    } catch (err) {
      setNotice('#statusNotice', err.message, 'err');
    }
  });

  // 留言板：表情芯片选择 + 蜜罐 + 限赞 + 站长回复 + 5s撤销删除（评审 1.4 & 3.1 #04）
  $('#gbMoodChips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-mood]');
    if (!chip) return;
    selectedMood = chip.dataset.mood;
    $$('#gbMoodChips button').forEach((b) => b.classList.toggle('active', b === chip));
  });

  $('#guestbookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/guestbook', {
        method: 'POST',
        body: JSON.stringify({
          nickname: currentUser ? currentUser.nickname : $('#gbNickname').value,
          mood: selectedMood,
          email: $('#gbEmail').value,
          message: $('#gbMessage').value,
          website: $('#gbHoneypot')?.value || '',
        }),
      });
      $('#gbMessage').value = '';
      showToast('✅ 信号已写入留言板！', 'ok');
      await Promise.all([loadGuestbook(), loadProfileAndStats(false)]);
    } catch (err) {
      setNotice('#gbNotice', err.message, 'err');
    }
  });

  $('#guestbookList').addEventListener('click', async (e) => {
    const likeBtn = e.target.closest('[data-like-gb]');
    if (likeBtn) {
      const res = await api(`/api/guestbook/${likeBtn.dataset.likeGb}/like`, { method: 'POST' });
      likeBtn.textContent = `⚡ ${res.likes}`;
      likeBtn.classList.add('liked');
      if (res.alreadyLiked) showToast('你已经点亮过这条信号啦', 'ok');
      return;
    }

    const replyBtn = e.target.closest('[data-reply-gb]');
    if (replyBtn) {
      const text = prompt('站长回复（留空可清除回复）：', replyBtn.dataset.prevReply || '');
      if (text === null) return;
      await api(`/api/guestbook/${replyBtn.dataset.replyGb}/reply`, {
        method: 'PUT',
        body: JSON.stringify({ reply_text: text }),
      });
      showToast('✅ 回复已更新', 'ok');
      await loadGuestbook();
      return;
    }

    const delBtn = e.target.closest('[data-del-gb]');
    if (!delBtn) return;
    const gid = Number(delBtn.dataset.delGb);
    await api(`/api/guestbook/${gid}`, { method: 'DELETE' });
    await Promise.all([loadGuestbook(), loadProfileAndStats(false)]);
    showUndoToast('留言', 'guestbook', gid, () => loadGuestbook());
  });

  // 登录 / 注册 + 👁 密码显隐切换（评审 3.6 #18）
  $$('[data-toggle-pwd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById(btn.dataset.togglePwd);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? '🙈' : '👁';
    });
  });

  $('#switchLoginTab').addEventListener('click', () => {
    $('#loginForm').style.display = 'block';
    $('#registerForm').style.display = 'none';
    $('#switchLoginTab').classList.add('active');
    $('#switchRegisterTab').classList.remove('active');
  });

  $('#switchRegisterTab').addEventListener('click', () => {
    $('#loginForm').style.display = 'none';
    $('#registerForm').style.display = 'block';
    $('#switchRegisterTab').classList.add('active');
    $('#switchLoginTab').classList.remove('active');
  });

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#loginNotice', '验证神经凭证...');
    try {
      const loginRes = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#loginUsername').value,
          password: $('#loginPassword').value,
        }),
      });
      const { user } = loginRes;
      currentUser = user;
      adminMustChangePassword = Boolean(loginRes.mustChangePassword);
      $('#loginPassword').value = '';
      setNotice('#loginNotice', '');
      closeModal('authModal');
      syncAuthUI();
      showToast(`欢迎回来，${user.nickname}`, 'ok');
      switchView(currentView);
    } catch (err) {
      setNotice('#loginNotice', err.message, 'err');
    }
  });

  $('#registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#registerNotice', '正在写入新节点...');
    try {
      const { user } = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#regUsername').value,
          nickname: $('#regNickname').value,
          password: $('#regPassword').value,
        }),
      });
      currentUser = user;
      $('#regPassword').value = '';
      setNotice('#registerNotice', '');
      closeModal('authModal');
      syncAuthUI();
      showToast(`🎉 注册成功，神经节点已接入！`, 'ok');
      switchView(currentView);
    } catch (err) {
      setNotice('#registerNotice', err.message, 'err');
    }
  });

  // 账号中心（色块单选 + 确认新密码 + 导出我的数据 + 独立退出区，评审 3.6 #19）
  $('#accColorSwatches')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-color-val]');
    if (!b) return;
    selectedAccColor = b.dataset.colorVal;
    $$('#accColorSwatches .swatch-btn').forEach((s) => s.classList.toggle('active', s === b));
  });

  $('#accountProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { user } = await api('/api/auth/me', {
        method: 'PUT',
        body: JSON.stringify({
          nickname: $('#accNickname').value,
          bio: $('#accBio').value,
          avatar_color: selectedAccColor,
          profile_public: Boolean($('#accProfilePublic')?.checked),
        }),
      });
      currentUser = user;
      syncAuthUI();
      showToast('✅ 个人资料已更新', 'ok');
      refreshNeuralHomepage().catch(() => {});
      if (currentView === 'player' && pendingPlayerUsername === user.username) {
        refreshCurrentView().catch(() => {});
      }
    } catch (err) {
      setNotice('#accProfileNotice', err.message, 'err');
    }
  });

  $('#accOpenMyProfileBtn')?.addEventListener('click', () => {
    if (!currentUser?.username) return;
    closeModal('accountModal');
    openPlayerProfile(currentUser.username);
  });

  $('#accountPwdForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('#accNewPwd').value !== $('#accConfirmPwd').value) {
      setNotice('#accPwdNotice', '两次输入的新密码不一致', 'err');
      return;
    }
    try {
      const res = await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: $('#accOldPwd').value,
          newPassword: $('#accNewPwd').value,
          confirmPassword: $('#accConfirmPwd').value,
        }),
      });
      $('#accOldPwd').value = '';
      $('#accNewPwd').value = '';
      $('#accConfirmPwd').value = '';
      setNotice('#accPwdNotice', '');
      adminMustChangePassword = Boolean(res.mustChangePassword);
      syncAuthUI();
      showToast(`✅ ${res.message}`, 'ok');
    } catch (err) {
      setNotice('#accPwdNotice', err.message, 'err');
    }
  });

  $('#accountUpgradeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwd = $('#accUpgradePwd')?.value || '';
    const confirmPwd = $('#accUpgradeConfirmPwd')?.value || '';
    if (pwd !== confirmPwd) {
      setNotice('#accUpgradeNotice', '两次输入的密码不一致', 'err');
      return;
    }
    try {
      const res = await api('/api/account/upgrade', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#accUpgradeUsername')?.value || '',
          nickname: $('#accUpgradeNickname')?.value || '',
          password: pwd,
          confirmPassword: confirmPwd,
        }),
      });
      currentUser = res.user;
      setNotice('#accUpgradeNotice', '');
      syncAuthUI();
      openAccountCenter();
      showToast(`✨ ${res.message || '已升级为正式账号！'}`, 'ok');
    } catch (err) {
      setNotice('#accUpgradeNotice', err.message || '升级失败', 'err');
    }
  });

  $('#accountDeleteForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!$('#accDeleteConfirmCb')?.checked) {
      setNotice('#accDeleteNotice', '请先勾选确认框', 'err');
      return;
    }
    const isGuest = Number(currentUser?.is_guest || 0) === 1;
    const password = $('#accDeletePwd')?.value || '';
    if (!isGuest && !password) {
      setNotice('#accDeleteNotice', '请重新输入当前密码以确认身份', 'err');
      return;
    }
    if (!confirm('最终确认：确定永久注销当前账号吗？此操作无法撤销！')) {
      return;
    }
    try {
      const res = await api('/api/account/delete', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, password }),
      });
      leaveLoungeIfLoaded();
      currentUser = null;
      adminMustChangePassword = false;
      closeModal('accountModal');
      syncAuthUI();
      switchView('home');
      showToast(`✅ ${res.message || '账号已注销'}`, 'ok');
    } catch (err) {
      setNotice('#accDeleteNotice', err.message || '注销失败', 'err');
    }
  });

  $('#exportMyDataBtn')?.addEventListener('click', async () => {
    try {
      const data = await api('/api/account/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `neon-account-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('✅ 已导出你的完整个人数据备份 (.json)', 'ok');
    } catch (err) {
      showToast(err.message || '导出失败', 'err');
    }
  });

  $('#adminPwdWarnBtn')?.addEventListener('click', () => {
    openAccountCenter({ focusPassword: true });
  });

  $('#logoutBtn').addEventListener('click', performLogout);

  // 站长控制台：轮播图新增 & 回填编辑、测试 LLM 连接、手动在线备份
  $('#manageSlidesQuickBtn')?.addEventListener('click', () => openAdminWithTab('slides'));

  $$('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openAdminWithTab(btn.dataset.adminTab));
  });

  const resetSlideForm = () => {
    editingSlideId = null;
    $('#slideFormHeading').textContent = '新增精选轮播照片';
    $('#slideSubmitBtn').textContent = '添加到轮播';
    $('#slideCancelEditBtn').style.display = 'none';
    $('#slideTitle').value = '';
    $('#slideTag').value = 'FEATURED';
    $('#slideSubtitle').value = '';
    $('#slideLocation').value = '';
    $('#slideShotDate').value = '';
    $('#slideUrl').value = '';
    $('#slideFile').value = '';
  };

  $('#slideCancelEditBtn')?.addEventListener('click', resetSlideForm);

  $('#slideUploadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#slideNotice', '处理图片中（自动剥离 EXIF）...');
    try {
      const file = $('#slideFile').files?.[0];
      let imageData = '';
      if (file) imageData = await readFileAsDataUrl(file);
      const payload = {
        title: $('#slideTitle').value,
        tag: $('#slideTag').value,
        subtitle: $('#slideSubtitle').value,
        location: $('#slideLocation').value,
        shot_date: $('#slideShotDate').value,
        image_url: $('#slideUrl').value,
        imageData,
      };
      if (editingSlideId) {
        await api(`/api/slides/${editingSlideId}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('✅ 照片信息已更新', 'ok');
      } else {
        await api('/api/slides', { method: 'POST', body: JSON.stringify(payload) });
        showToast('✅ 已添加到精选轮播', 'ok');
      }
      resetSlideForm();
      setNotice('#slideNotice', '');
      await loadSlides();
    } catch (err) {
      setNotice('#slideNotice', err.message, 'err');
    }
  });

  $('#adminSlidesList').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-slide]');
    if (editBtn) {
      const s = slides.find((it) => it.id === Number(editBtn.dataset.editSlide));
      if (!s) return;
      editingSlideId = s.id;
      $('#slideFormHeading').textContent = `编辑照片 #${s.id}`;
      $('#slideSubmitBtn').textContent = '保存修改';
      $('#slideCancelEditBtn').style.display = 'inline-flex';
      $('#slideTitle').value = s.title || '';
      $('#slideTag').value = s.tag || '';
      $('#slideSubtitle').value = s.subtitle || '';
      $('#slideLocation').value = s.location || '';
      $('#slideShotDate').value = s.shot_date || '';
      $('#slideUrl').value = s.image_url || '';
      return;
    }

    const moveBtn = e.target.closest('[data-move-slide]');
    if (moveBtn) {
      const idx = Number(moveBtn.dataset.moveSlide);
      const target = idx + Number(moveBtn.dataset.dir);
      if (target < 0 || target >= slides.length) return;
      const reordered = slides.map((s) => s.id);
      [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
      await api('/api/slides/reorder', { method: 'PUT', body: JSON.stringify({ ids: reordered }) });
      await loadSlides();
      return;
    }

    const delBtn = e.target.closest('[data-del-slide]');
    if (!delBtn || !confirm('确定移除这张轮播照片吗？')) return;
    await api(`/api/slides/${delBtn.dataset.delSlide}`, { method: 'DELETE' });
    if (editingSlideId === Number(delBtn.dataset.delSlide)) resetSlideForm();
    await loadSlides();
  });

  $('#siteProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          site_title: $('#spTitle').value,
          display_name: $('#spName').value,
          tagline: $('#spTagline').value,
          bio: $('#spBio').value,
          location: $('#spLocation').value,
          email: $('#spEmail').value,
          github_url: $('#spGithub').value,
        }),
      });
      showToast('✅ 站点名片信息已保存', 'ok');
      await loadProfileAndStats(false);
    } catch (err) {
      setNotice('#siteProfileNotice', err.message, 'err');
    }
  });

  $('#llmConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/chat/llm-config', {
        method: 'PUT',
        body: JSON.stringify({
          apiUrl: $('#llmApiUrl').value,
          model: $('#llmModel').value,
          apiKey: $('#llmApiKey').value,
          imgApiUrl: $('#llmImgApiUrl')?.value || '',
          imgModel: $('#llmImgModel')?.value || '',
          imgApiKey: $('#llmImgApiKey')?.value || '',
        }),
      });
      $('#llmApiKey').value = '';
      if ($('#llmImgApiKey')) $('#llmImgApiKey').value = '';
      showToast('✅ 模型配置已加密保存', 'ok');
      await openAdminWithTab('llm');
      if (currentView === 'chat') {
        const chatMod = await ensureModuleInitialized('chat');
        await chatMod.loadChat(currentUser);
      }
    } catch (err) {
      setNotice('#llmNotice', err.message, 'err');
    }
  });

  // 一键测试大模型连接（评审 3.6 #22）
  $('#llmTestConnBtn')?.addEventListener('click', async () => {
    setNotice('#llmNotice', '⚡ 正在探测上游连接与延迟...');
    try {
      const res = await api('/api/chat/llm-test', {
        method: 'POST',
        body: JSON.stringify({
          apiUrl: $('#llmApiUrl').value,
          model: $('#llmModel').value,
          apiKey: $('#llmApiKey').value,
        }),
      });
      setNotice('#llmNotice', `✅ 连接成功！模型：${res.upstreamModel} · 响应延迟：${res.latencyMs} ms`, 'ok');
    } catch (err) {
      setNotice('#llmNotice', err.message, 'err');
    }
  });

  // 一键 SQLite VACUUM INTO 在线一致性备份（评审 5.3）
  $('#createBackupNowBtn')?.addEventListener('click', async () => {
    try {
      const { backup } = await api('/api/admin/backup', { method: 'POST' });
      showToast(`✅ 在线快照已生成：${backup.filename}`, 'ok');
      await loadAdminTelemetry();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 站长数据看板刷新 & 标记前端错误为已处理
  $('#admAnalyticsRefreshBtn')?.addEventListener('click', () => {
    loadAdminAnalytics().catch(() => {});
  });
  $('#admClientErrorsList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-resolve-err]');
    if (!btn) return;
    const fp = btn.dataset.resolveErr;
    const resolved = btn.dataset.nextResolved === '1';
    btn.disabled = true;
    try {
      await api(`/api/telemetry/admin/errors/${encodeURIComponent(fp)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ resolved }),
      });
      showToast(resolved ? '✅ 已标记该错误为已处理' : '↺ 已重新打开该错误', 'ok');
      await loadAdminAnalytics();
    } catch (err) {
      showToast(err.message || '更新状态失败', 'err');
      btn.disabled = false;
    }
  });

  // Web Share Target (/share) 快速记灵感弹窗交互
  $('#shareSparkColorPicker')?.addEventListener('click', (e) => {
    const dot = e.target.closest('[data-share-color]');
    if (!dot) return;
    selectedShareSparkColor = dot.dataset.shareColor || 'cyan';
    $$('#shareSparkColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
  });

  $('#shareSparkCancelBtn')?.addEventListener('click', () => {
    clearPendingShareDraft();
    closeModal('shareSparkModal');
  });

  $('#shareSparkModal')?.querySelector('[data-close-modal="shareSparkModal"]')?.addEventListener('click', () => {
    clearPendingShareDraft();
  });

  $('#shareSparkForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser) {
      openAuthLoginModal();
      return;
    }
    const content = ($('#shareSparkContent')?.value || '').trim();
    if (!content) {
      setNotice('#shareSparkNotice', '灵感内容不能为空', 'err');
      return;
    }
    const btn = $('#shareSparkSubmitBtn');
    if (btn) btn.disabled = true;
    setNotice('#shareSparkNotice', '');
    try {
      const res = await submitSparkWithOfflineFallback({
        user: currentUser,
        content,
        color: selectedShareSparkColor,
      });
      clearPendingShareDraft();
      closeModal('shareSparkModal');
      if (res.queued) {
        showToast('📴 离线模式：分享内容已存入本地待同步队列', 'ok');
      } else {
        showToast('⚡ 分享内容已保存至「灵感一闪」', 'ok');
      }
      const sm = loadedLazyModules.get('sparks');
      if (sm && initializedLazyModules.has('sparks')) {
        sm.loadSparks?.(currentUser).catch(() => {});
      }
      refreshNeuralHomepage?.();
    } catch (err) {
      setNotice('#shareSparkNotice', err?.message || '保存灵感失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

function openShareSparkModal(draft) {
  if (!draft?.content) return;
  if (!currentUser) {
    showToast('📩 已暂存系统分享内容，请先登录后保存为灵感', 'ok');
    openAuthLoginModal();
    return;
  }
  selectedShareSparkColor = 'cyan';
  $$('#shareSparkColorPicker .color-dot').forEach((d) =>
    d.classList.toggle('active', d.dataset.shareColor === 'cyan')
  );
  const ta = $('#shareSparkContent');
  if (ta) ta.value = draft.content;
  setNotice('#shareSparkNotice', '');
  openModal('shareSparkModal');
  setTimeout(() => ta?.focus?.(), 60);
}

/* ==================== 7. 启动入口 ==================== */
async function bootstrap() {
  const incomingShareDraft = captureShareTargetFromLocation();
  initErrorTelemetry();
  registerApiErrorHook(reportApiError);
  initPwa({
    getUser,
    onSparksSynced: () => {
      const sm = loadedLazyModules.get('sparks');
      if (sm && initializedLazyModules.has('sparks') && currentUser) {
        sm.loadSparks?.(currentUser).catch(() => {});
      }
      refreshNeuralHomepage?.();
    },
  });
  initCyberParticles();
  initNeuralHomepage({
    getUser,
    onNavigate: (view) => switchView(view),
    onOpenWork: openWorkById,
    onLaunchGame: launchArcadeGame,
    onOpenOss: openOssBySlug,
    onJumpTrpgRoom: jumpToTrpgRoom,
    onOpenAccount: openAccountCenter,
    onCycleAmbient: cycleAmbientScene,
    onSummonChat: (promptText) => {
      const url = new URL(window.location.href);
      url.searchParams.set('chatPrompt', promptText);
      url.hash = '#chat';
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      queueChatSummonPromptLazy(promptText)
        .then(() => switchView('chat'))
        .catch(() => switchView('chat'));
    },
  });
  initAmbientSynth();
  initCyberPet({
    getUser,
    api,
    showToast,
    showUndoToast,
    switchView,
    loadSparks: async (...args) => {
      const mod = await ensureModuleInitialized('sparks');
      return mod.loadSparks(...args);
    },
    isAmbientPlaying,
    getCurrentAmbientScene,
    sampleAmbientEnergy,
    toggleAmbientPlay,
    cycleAmbientScene,
    summonGuestbook: () => {
      const focusBoard = () => {
        const sec = $('#guestbookSection');
        if (sec) {
          sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
          sec.classList.remove('guestbook-summon-pulse');
          void sec.offsetWidth;
          sec.classList.add('guestbook-summon-pulse');
          setTimeout(() => sec.classList.remove('guestbook-summon-pulse'), 2400);
        }
        setTimeout(() => {
          $('#gbMessage')?.focus?.({ preventScroll: true });
        }, 420);
      };
      if (currentView !== 'home') {
        switchView('home');
        setTimeout(focusBoard, 260);
      } else {
        focusBoard();
      }
    },
  });
  bindGlobalEvents();
  initMobileTabBarPin();

  initCommandPalette(
    getUser,
    switchView,
    jumpToTrpgRoom,
    openAuthLoginModal,
    openWorkById,
    launchArcadeGame,
    openOssBySlug,
    openPlayerProfile,
    openMegaScene
  );
  initNotifications(getUser, {
    onNavigateLink: (item) => {
      if (item?.payload?.roomId && (item.link === '#trpg' || item.kind?.startsWith('trpg_'))) {
        jumpToTrpgRoom(Number(item.payload.roomId));
        return;
      }
      const link = String(item?.link || '').trim();
      if (!link) return;
      if (link.startsWith('#')) {
        const parsed = parseHashRoute(link);
        if (parsed.view === 'player' && parsed.playerUsername) {
          openPlayerProfile(parsed.playerUsername);
        } else if (parsed.view) {
          switchView(parsed.view, {
            workId: parsed.workId,
            ossSlug: parsed.ossSlug,
            megaSceneId: parsed.megaSceneId,
            arcadeSlug: parsed.arcadeSlug,
            arcadeRoomCode: parsed.arcadeRoomCode,
            retroRoomCode: parsed.retroRoomCode,
            retroCartId: parsed.retroCartId,
            playerUsername: parsed.playerUsername,
          });
        }
      }
    },
  });

  let me = { authenticated: false, user: null, mustChangePassword: false };
  try {
    me = await api('/api/auth/me');
  } catch {
    // 离线模式下无法校验会话，平滑降级为访客壳层渲染
  }
  currentUser = me.authenticated ? me.user : null;
  adminMustChangePassword = Boolean(me.authenticated && me.mustChangePassword);
  syncAuthUI();

  await Promise.allSettled([loadSlides(), loadProfileAndStats(true), loadGuestbook()]);

  // 若来自系统分享 (/share?title=&text=&url=)，引导登录或直接弹出快速记灵感弹窗
  const shareDraft = incomingShareDraft || peekPendingShareDraft();
  if (shareDraft) {
    switchView('sparks');
    if (currentUser) {
      openShareSparkModal(shareDraft);
    } else {
      showToast('📩 已暂存系统分享内容，请先登录后保存为灵感', 'ok');
      openAuthLoginModal();
    }
    return;
  }

  // 检查跑团邀请直达链接 ?inviteRoom=<id> 或游戏厅联机邀请 ?arcadeRoom=<CODE>
  const urlParams = new URLSearchParams(window.location.search);
  const inviteRoom = Number(urlParams.get('inviteRoom') || 0);
  if (inviteRoom > 0) {
    jumpToTrpgRoom(inviteRoom);
    return;
  }
  const arcadeRoomParam = String(urlParams.get('arcadeRoom') || '').trim().toUpperCase();
  if (/^[A-Z2-9]{6}$/.test(arcadeRoomParam)) {
    switchView('arcade', { arcadeRoomCode: arcadeRoomParam, keepHash: true });
    return;
  }
  const retroRoomParam = String(urlParams.get('retroRoom') || '').trim().toUpperCase();
  if (/^[A-Z2-9]{6}$/.test(retroRoomParam)) {
    switchView('retro', { retroRoomCode: retroRoomParam, keepHash: true });
    return;
  }

  window.addEventListener('hashchange', () => {
    const parsed = parseHashRoute(window.location.hash);
    if (!parsed.view) return;
    if (parsed.view === 'player' && parsed.playerUsername) {
      switchView('player', { playerUsername: parsed.playerUsername, keepHash: true });
    } else if (parsed.view === 'works' && parsed.workId) {
      switchView('works', { workId: parsed.workId, keepHash: true });
    } else if (parsed.view === 'oss' && parsed.ossSlug) {
      switchView('oss', { ossSlug: parsed.ossSlug, keepHash: true });
    } else if (parsed.view === 'mega' && parsed.megaSceneId) {
      switchView('mega', { megaSceneId: parsed.megaSceneId, keepHash: parsed.keepHash });
    } else if (parsed.view === 'retro' && parsed.retroRoomCode) {
      switchView('retro', { retroRoomCode: parsed.retroRoomCode, keepHash: true });
    } else if (parsed.view === 'retro' && parsed.retroCartId) {
      switchView('retro', { retroCartId: parsed.retroCartId, keepHash: true });
    } else if (parsed.view === 'arcade' && parsed.arcadeRoomCode) {
      switchView('arcade', { arcadeRoomCode: parsed.arcadeRoomCode, keepHash: true });
    } else if (parsed.view === 'arcade' && parsed.arcadeSlug) {
      switchView('arcade', { arcadeSlug: parsed.arcadeSlug, keepHash: true });
    } else if (parsed.view !== currentView || parsed.keepHash) {
      switchView(parsed.view, { keepHash: parsed.keepHash });
    }
  });

  const parsedInit = parseHashRoute(window.location.hash);
  if (parsedInit.view) {
    switchView(parsedInit.view, {
      workId: parsedInit.workId,
      ossSlug: parsedInit.ossSlug,
      megaSceneId: parsedInit.megaSceneId,
      arcadeSlug: parsedInit.arcadeSlug,
      arcadeRoomCode: parsedInit.arcadeRoomCode,
      retroRoomCode: parsedInit.retroRoomCode,
      retroCartId: parsedInit.retroCartId,
      playerUsername: parsedInit.playerUsername,
      keepHash: parsedInit.keepHash,
    });
  } else {
    // 默认落地展示重构升级后的【个人主页 · 赛博神经中控台】
    switchView('home');
  }
}

bootstrap().catch((err) => console.error(err));
