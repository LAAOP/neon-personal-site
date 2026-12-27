import { $, showToast } from '../api.js';
import { listQueuedSparks, syncOfflineSparks } from './spark-offline-queue.js';

const PENDING_SHARE_KEY = 'neon_pending_share_spark_v1';

let waitingWorker = null;
let reloadingForSw = false;
let pwaInitialized = false;

/**
 * 捕获 Web Share Target (/share?title=&text=&url=) 传入的分享数据
 * 清理地址栏并存入 sessionStorage，避免刷新重复触发或登录跳转丢失
 */
export function captureShareTargetFromLocation() {
  if (typeof window === 'undefined') return null;
  if (window.location.pathname !== '/share') return null;

  const params = new URLSearchParams(window.location.search);
  const title = String(params.get('title') || '').trim();
  const text = String(params.get('text') || '').trim();
  const url = String(params.get('url') || '').trim();

  const parts = [];
  if (title) parts.push(`**${title}**`);
  if (text) parts.push(text);
  if (url && !text.includes(url)) parts.push(url);
  const content = parts.join('\n\n').trim();

  // 立即清理路径，防止刷新重复进入 /share
  try {
    history.replaceState(null, '', '/#sparks');
  } catch {
    // ignore
  }

  if (!content) return null;

  const draft = {
    title,
    text,
    url,
    content,
    capturedAt: Date.now(),
  };
  try {
    sessionStorage.setItem(PENDING_SHARE_KEY, JSON.stringify(draft));
  } catch {
    // ignore
  }
  return draft;
}

export function peekPendingShareDraft() {
  try {
    const raw = sessionStorage.getItem(PENDING_SHARE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.content === 'string' && parsed.content.trim()) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearPendingShareDraft() {
  try {
    sessionStorage.removeItem(PENDING_SHARE_KEY);
  } catch {
    // ignore
  }
}

function showSwUpdateBanner(worker) {
  waitingWorker = worker;
  const bar = $('#pwaUpdateToast');
  if (bar) {
    bar.style.display = 'flex';
  }
}

function hideSwUpdateBanner() {
  const bar = $('#pwaUpdateToast');
  if (bar) {
    bar.style.display = 'none';
  }
}

async function updateOfflineBanner(getUser) {
  const bar = $('#pwaOfflineBanner');
  const txt = $('#pwaOfflineText');
  if (!bar) return;

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!isOffline) {
    bar.style.display = 'none';
    return;
  }

  let pendingCount = 0;
  try {
    const u = getUser?.();
    if (u?.id) {
      pendingCount = (await listQueuedSparks(u.id)).length;
    }
  } catch {
    // ignore
  }
  if (txt) {
    txt.textContent =
      pendingCount > 0
        ? `离线模式 · 已暂存 ${pendingCount} 条待同步灵感，联网后自动补交`
        : '离线模式 · 可继续浏览已缓存页面与已玩单机游戏，新灵感将暂存本地队列';
  }
  bar.style.display = 'block';
}

function registerServiceWorker() {
  if (typeof window === 'undefined' || !window.isSecureContext || !('serviceWorker' in navigator)) {
    return;
  }

  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        showSwUpdateBanner(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const nextWorker = reg.installing;
        if (!nextWorker) return;
        nextWorker.addEventListener('statechange', () => {
          if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showSwUpdateBanner(nextWorker);
          }
        });
      });
    })
    .catch(() => {
      // 安全上下文外或浏览器禁用 SW 时静默忽略
    });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadingForSw) return;
    reloadingForSw = true;
    window.location.reload();
  });
}

export function initPwa({ getUser, onSparksSynced } = {}) {
  if (pwaInitialized) return;
  pwaInitialized = true;

  // 新版本刷新按钮：由用户主动触发 skipWaiting
  $('#pwaUpdateRefreshBtn')?.addEventListener('click', () => {
    if (waitingWorker) {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });

  $('#pwaUpdateDismissBtn')?.addEventListener('click', () => {
    hideSwUpdateBanner();
  });

  const triggerSync = async ({ announce = false } = {}) => {
    await updateOfflineBanner(getUser);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const res = await syncOfflineSparks(getUser);
    if (res.syncedCount > 0) {
      showToast(`⚡ 已自动同步 ${res.syncedCount} 条离线灵感`, 'ok');
      onSparksSynced?.(res);
    } else if (announce && res.failedCount > 0) {
      showToast(`⚠ 有 ${res.failedCount} 条灵感同步失败，可在灵感页手动重试`, 'err');
    }
  };

  window.addEventListener('offline', () => {
    updateOfflineBanner(getUser);
    showToast('📡 网络已断开，已切换至离线模式', 'err');
  });

  window.addEventListener('online', () => {
    updateOfflineBanner(getUser);
    showToast('🌐 网络已恢复，正在检查待同步队列…', 'ok');
    triggerSync({ announce: true }).catch(() => {});
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      triggerSync({ announce: false }).catch(() => {});
    }
  });

  window.addEventListener('neon:spark-queue-changed', () => {
    updateOfflineBanner(getUser);
  });

  updateOfflineBanner(getUser);
  registerServiceWorker();
}
