/**
 * 前端轻量化错误上报模块（无 Cookie 依赖、不附带任何用户信息）
 * - 监听 window.error / unhandledrejection / api() 5xx 与网络异常 / 游戏 iframe 异常
 * - 同指纹（「消息 + 首行堆栈」）60 秒内去重，单页生命周期最多上报 20 条
 * - 通过 navigator.sendBeacon 发送，失败静默忽略
 */

const DEDUP_WINDOW_MS = 60 * 1000;
const MAX_REPORTS_PER_PAGE = 20;
const MAX_MESSAGE_CHARS = 300;
const MAX_STACK_BYTES = 2048;

const EXTENSION_ERROR_RE =
  /chrome-extension:\/\/|moz-extension:\/\/|safari-(?:web-)?extension:\/\/|Failed to connect to MetaMask|MetaMask|inpage\.js|contentscript\.js|okxwallet|tronLink|phantom/i;

const recentFingerprints = new Map();
let pageReportCount = 0;
let initialized = false;
let lastPvRoute = '';
let lastPvTs = 0;

function sendJsonBeacon(endpoint, payload) {
  try {
    const body = JSON.stringify(payload);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon(endpoint, blob);
      return;
    }
    if (typeof fetch === 'function') {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // 静默忽略上报异常
  }
}

/**
 * 路由切换访问统计（无 Cookie、不存 IP，仅上报一级板块与作品/游戏/OSS 详情标识）
 */
export function reportPageView(route) {
  const clean = String(route || 'home')
    .trim()
    .replace(/^#+/, '')
    .split('?')[0]
    .slice(0, 80) || 'home';
  const now = Date.now();
  if (clean === lastPvRoute && now - lastPvTs < 1500) return false;
  lastPvRoute = clean;
  lastPvTs = now;
  sendJsonBeacon('/api/telemetry/pv', { route: clean });
  return true;
}

function truncateUtf8Bytes(str, maxBytes) {
  const s = String(str || '');
  try {
    const enc = new TextEncoder();
    if (enc.encode(s).length <= maxBytes) return s;
    let out = '';
    let bytes = 0;
    for (const ch of s) {
      const len = enc.encode(ch).length;
      if (bytes + len > maxBytes) break;
      out += ch;
      bytes += len;
    }
    return out;
  } catch {
    return s.slice(0, Math.floor(maxBytes / 2));
  }
}

function getFirstStackLine(stack) {
  const lines = String(stack || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[0] ? lines[0].slice(0, 200) : '';
}

function getCurrentRouteSafe() {
  try {
    const raw = String(window.location.hash || '').replace(/^#/, '').split('?')[0];
    const clean = raw.replace(/[^a-zA-Z0-9/_-]/g, '').slice(0, 80);
    return clean || 'home';
  } catch {
    return 'home';
  }
}

function isNoiseOrExtensionError(message, stack, filename = '') {
  const combined = `${message || ''} ${filename || ''} ${stack || ''}`;
  if (EXTENSION_ERROR_RE.test(combined)) return true;
  if (/ResizeObserver loop (limit exceeded|completed with undelivered)/i.test(message || '')) {
    return true;
  }
  return false;
}

function sendErrorBeacon(payload) {
  try {
    const body = JSON.stringify(payload);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon('/api/telemetry/error', blob);
      return;
    }
    if (typeof fetch === 'function') {
      fetch('/api/telemetry/error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // 上报失败静默忽略，绝不影响主流程
  }
}

export function reportClientError({ message, stack = '', source = 'window', route = '' } = {}) {
  if (pageReportCount >= MAX_REPORTS_PER_PAGE) return false;

  const cleanMsg = String(message || '').trim().slice(0, MAX_MESSAGE_CHARS);
  if (!cleanMsg) return false;
  const cleanStack = truncateUtf8Bytes(String(stack || '').trim(), MAX_STACK_BYTES);
  if (isNoiseOrExtensionError(cleanMsg, cleanStack)) return false;

  const cleanSource = String(source || 'window').trim().slice(0, 64) || 'window';
  const dedupKey = `${cleanMsg}\n${getFirstStackLine(cleanStack)}\n${cleanSource}`;
  const now = Date.now();
  const prevTs = recentFingerprints.get(dedupKey) || 0;
  if (now - prevTs < DEDUP_WINDOW_MS) {
    return false;
  }
  recentFingerprints.set(dedupKey, now);
  if (recentFingerprints.size > 100) {
    for (const [k, ts] of recentFingerprints.entries()) {
      if (now - ts >= DEDUP_WINDOW_MS) recentFingerprints.delete(k);
    }
  }

  pageReportCount += 1;
  sendErrorBeacon({
    message: cleanMsg,
    stack: cleanStack,
    source: cleanSource,
    route: String(route || getCurrentRouteSafe()).slice(0, 80),
  });
  return true;
}

export function reportApiError({ url = '', method = 'GET', status = 0, message = '' } = {}) {
  const cleanPath = String(url || '').split('?')[0].slice(0, 100);
  if (!cleanPath || cleanPath.startsWith('/api/telemetry')) return false;
  const label = status >= 500 ? `HTTP ${status}` : 'NETWORK_ERR';
  return reportClientError({
    message: `[API ${label}] ${String(method).toUpperCase()} ${cleanPath}: ${String(message || '请求失败').slice(0, 140)}`,
    stack: `${String(method).toUpperCase()} ${cleanPath} (${label})`,
    source: 'api',
  });
}

/**
 * 上报来自隔离游戏 iframe 的异常：仅携带 slug、version、错误信息与前 2KB 堆栈，绝不包含用户信息
 */
export function reportArcadeError({ slug = '', version = '', message = '', stack = '', filename = '', lineno = 0, colno = 0 } = {}) {
  const cleanSlug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  if (!cleanSlug) return false;
  if (isNoiseOrExtensionError(message, stack, filename)) return false;

  const verPart = version ? `@v${String(version).replace(/[^0-9a-zA-Z._-]/g, '').slice(0, 12)}` : '';
  const locLine = filename ? `at ${String(filename).slice(0, 120)}:${Number(lineno) || 0}:${Number(colno) || 0}` : '';
  const mergedStack = stack ? String(stack) : locLine;

  return reportClientError({
    message: String(message || '游戏运行异常').slice(0, MAX_MESSAGE_CHARS),
    stack: mergedStack,
    source: `arcade:${cleanSlug}${verPart}`,
    route: `arcade/${cleanSlug}`,
  });
}

export function initErrorTelemetry() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('error', (ev) => {
    const msg = ev?.error?.message || ev?.message || '';
    if (!msg) return;
    const filename = ev?.filename || '';
    const loc = filename ? `at ${filename}:${ev.lineno || 0}:${ev.colno || 0}` : '';
    const stack = ev?.error?.stack || loc;
    if (isNoiseOrExtensionError(msg, stack, filename)) return;
    reportClientError({
      message: msg,
      stack,
      source: 'window',
    });
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason;
    const msg =
      reason instanceof Error
        ? reason.message || reason.name
        : typeof reason === 'string'
          ? reason
          : reason && typeof reason === 'object' && reason.message
            ? String(reason.message)
            : 'Unhandled Promise Rejection';
    const stack = reason instanceof Error ? reason.stack || '' : '';
    if (isNoiseOrExtensionError(msg, stack)) return;
    reportClientError({
      message: msg,
      stack,
      source: 'unhandledrejection',
    });
  });
}
