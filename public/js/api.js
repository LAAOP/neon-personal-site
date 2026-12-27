export const $ = (sel) => document.querySelector(sel);
export const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/**
 * 读取当前静态资源版本号（由服务端注入至 index.html 的 ?v= 或 <meta name="asset-version">）
 */
export function getAssetVersion() {
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="asset-version"]')?.getAttribute('content')?.trim();
    if (meta) return meta;
  }
  try {
    const v = new URL(import.meta.url).searchParams.get('v');
    if (v) return v;
  } catch {
    // ignore
  }
  return '';
}

/**
 * 为动态 import 或静态资源补齐 ?v=ASSET_VERSION，使其命中一年 immutable 缓存
 */
export function assetUrl(specifier, baseUrl = import.meta.url) {
  const url = new URL(specifier, baseUrl);
  const ver = getAssetVersion();
  if (ver && !url.searchParams.has('v')) {
    url.searchParams.set('v', ver);
  }
  return url.href;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderInlineMd(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

const rtf =
  typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
    ? new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })
    : null;

/**
 * 相对时间显示（评审 1.3 & 4.1 #12）：「刚刚」「5 分钟前」「2 天前」，悬停 title 展示精确时间
 */
export function formatRelativeTime(rawStr) {
  const s = String(rawStr || '').trim();
  if (!s) return '';
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}+08:00`;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return s;

  const diffSec = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 45) return '刚刚';
  if (!rtf) return s.slice(0, 16);
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diffSec / 86400), 'day');
  return s.slice(0, 10);
}

export function timeTagHtml(rawStr) {
  const full = escapeHtml(rawStr || '');
  const rel = escapeHtml(formatRelativeTime(rawStr));
  return `<time class="gb-time" datetime="${full}" title="${full}">${rel || full}</time>`;
}

let apiErrorHook = null;

export function registerApiErrorHook(fn) {
  apiErrorHook = typeof fn === 'function' ? fn : null;
}

export async function api(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 2 : 1;
  let lastErr = null;
  let lastStatus = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastStatus = res.status;
        const err = new Error(data.error || `请求失败 (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (err && typeof err.status === 'number') {
        lastStatus = err.status;
      } else {
        lastStatus = 0;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 260));
        continue;
      }
    }
  }
  const finalErr = lastErr || new Error('网络连接异常，请稍后重试');
  // 仅上报 5xx 与网络异常（忽略 4xx 业务/鉴权错误及 telemetry 自身）
  if (
    apiErrorHook &&
    !String(url || '').startsWith('/api/telemetry') &&
    (lastStatus === 0 || lastStatus >= 500)
  ) {
    try {
      apiErrorHook({
        url: String(url || ''),
        method,
        status: lastStatus,
        message: finalErr.message,
      });
    } catch {
      // ignore hook errors
    }
  }
  throw finalErr;
}

export function setNotice(sel, text, type = '') {
  const el = $(sel);
  if (!el) return;
  el.textContent = text;
  el.className = `notice ${type}`.trim();
}

export function showToast(message, type = 'ok', action = null) {
  const container = $('#cyberToastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `cyber-toast toast-${type}`;

  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);

  if (action?.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm btn-ghost-accent';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  container.appendChild(toast);
  const ttl = action ? 5200 : 2800;
  setTimeout(() => {
    toast.classList.add('toast-leave');
    setTimeout(() => toast.remove(), 260);
  }, ttl);
}

/**
 * 5 秒「已删除 · 撤销」软删恢复 Toast（评审 3.6）
 */
export function showUndoToast(label, undoKind, undoId, onUndone) {
  showToast(`🗑 ${label}已删除`, 'ok', {
    label: '↶ 撤销 (5s)',
    onClick: async () => {
      try {
        await api('/api/undo', {
          method: 'POST',
          body: JSON.stringify({ kind: undoKind, id: undoId }),
        });
        showToast('✅ 已恢复', 'ok');
        if (onUndone) await onUndone();
      } catch (err) {
        showToast(err.message, 'err');
      }
    },
  });
}

export function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('open');
}

export function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

/**
 * 读取并经 Canvas 重新编码图片（压缩尺寸至 ≤1920px，天然 100% 剥离手机照片 GPS/EXIF 隐私信息，评审 5.3 P1）
 */
export function readFileAsDataUrl(file, maxEdge = 1920) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (file.type === 'image/gif') {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        let { width, height } = img;
        if (width > maxEdge || height > maxEdge) {
          const ratio = Math.min(maxEdge / width, maxEdge / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const outType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(outType, 0.88));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 自然语言快速待办解析（评审 3.2 #06）：
 * 示例：「明天 上传精选照片 #建站 !高」 -> { title, category, priority, due_date }
 */
export function parseQuickTodoInput(rawInput) {
  let text = String(rawInput || '').trim();
  let category = '日常';
  let priority = 'medium';
  let due_date = '';

  const catMatch = /(?:^|\s)#([\p{L}\p{N}_-]{1,18})/u.exec(text);
  if (catMatch) {
    category = catMatch[1];
    text = text.replace(catMatch[0], ' ').trim();
  }

  const prioMatch = /(?:^|\s)[!！](紧急|高|中|低|critical|high|medium|low)/i.exec(text);
  if (prioMatch) {
    const p = prioMatch[1].toLowerCase();
    if (p === '紧急' || p === 'critical') priority = 'critical';
    else if (p === '高' || p === 'high') priority = 'high';
    else if (p === '低' || p === 'low') priority = 'low';
    else priority = 'medium';
    text = text.replace(prioMatch[0], ' ').trim();
  }

  const nowMs = Date.now() + 8 * 3600 * 1000;
  const fmt = (offsetDays) => new Date(nowMs + offsetDays * 86400 * 1000).toISOString().slice(0, 10);

  const isoMatch = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
  if (isoMatch) {
    due_date = isoMatch[1];
    text = text.replace(isoMatch[0], ' ').trim();
  } else if (/(?:^|\s)(今天|今日)(?=\s|$)/.test(text)) {
    due_date = fmt(0);
    text = text.replace(/(?:^|\s)(今天|今日)(?=\s|$)/, ' ').trim();
  } else if (/(?:^|\s)(明天|明日)(?=\s|$)/.test(text)) {
    due_date = fmt(1);
    text = text.replace(/(?:^|\s)(明天|明日)(?=\s|$)/, ' ').trim();
  } else if (/(?:^|\s)后天(?=\s|$)/.test(text)) {
    due_date = fmt(2);
    text = text.replace(/(?:^|\s)后天(?=\s|$)/, ' ').trim();
  }

  const title = text.replace(/\s{2,}/g, ' ').trim() || String(rawInput || '').trim();
  return { title, category, priority, due_date };
}
