export const LOUNGE_CHANNELS = Object.freeze([
  { id: 'general', name: '综合广场', desc: '日常闲聊、站内动态与灵感交流' },
  { id: 'tech', name: '开源技术', desc: '代码架构、开源工具与自托管分享' },
  { id: 'party', name: '约局开黑', desc: '剧本杀跑团组队与街机联机开房' },
]);

export const LOUNGE_CHANNEL_SET = new Set(LOUNGE_CHANNELS.map((c) => c.id));

// 内置基础敏感/违禁/诈骗引流/严重辱骂词表（与 site_settings.lounge_blocked_words 合并生效）
export const DEFAULT_BLOCKED_WORDS = Object.freeze([
  '博彩',
  '网上赌场',
  '澳门赌场',
  '六合彩',
  '时时彩',
  '私彩',
  '刷单返利',
  '刷单兼职',
  '代开发票',
  '办假证',
  '枪支买卖',
  '冰毒',
  '海洛因',
  '迷药',
  '色情网站',
  '裸聊',
  '约炮',
  '招嫖',
  '洗钱跑分',
  '黑客代查',
  '社工库',
  '加vx看片',
  '加微看片',
  '操你妈',
  '草泥马',
  '傻逼',
  '去死吧',
  '法轮功',
]);

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const REPEAT_FLOOD_RE = /(.)\1{24,}/u;
const DANGEROUS_PROTO_RE = /(?:javascript|data|vbscript|file)\s*:/i;
const URL_EXTRACT_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)}\]>。，；：！？）】》'"、]+$/;
const FILTER_STRIP_RE = /[\s*_\-./\\|~·。，、,;:!?'"()[\]{}<>@#$%^&+=`—…￥]+/g;

let cachedCustomRaw = null;
let cachedCompiledWords = null;

/**
 * 敏感词防绕过规范化：NFKC 兼容折算 + 小写 + 去除零宽/空格/常见干扰分隔符
 */
export function normalizeTextForFilter(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .toLowerCase()
    .replace(FILTER_STRIP_RE, '');
}

export function parseCustomBlockedWords(rawText) {
  return String(rawText ?? '')
    .split(/[\r\n,，]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && w.length <= 40)
    .slice(0, 500);
}

export function invalidateBlockedWordsCache() {
  cachedCustomRaw = null;
  cachedCompiledWords = null;
}

export function getCompiledBlockedWords(customWordsRaw = '') {
  const raw = String(customWordsRaw ?? '');
  if (cachedCompiledWords && cachedCustomRaw === raw) {
    return cachedCompiledWords;
  }
  const merged = [...DEFAULT_BLOCKED_WORDS, ...parseCustomBlockedWords(raw)];
  const set = new Set();
  for (const w of merged) {
    const norm = normalizeTextForFilter(w);
    if (norm.length >= 2) set.add(norm);
  }
  cachedCustomRaw = raw;
  cachedCompiledWords = Array.from(set);
  return cachedCompiledWords;
}

export function checkSensitiveWords(text, customWordsRaw = '') {
  const normalized = normalizeTextForFilter(text);
  if (!normalized) return { blocked: false };
  const words = getCompiledBlockedWords(customWordsRaw);
  for (const w of words) {
    if (normalized.includes(w)) {
      return { blocked: true };
    }
  }
  return { blocked: false };
}

/**
 * 清洗并校验纯文本消息与安全链接
 * - 仅允许纯文本 + 最多 3 条合法 http(s):// 链接
 * - 严禁 javascript:/data:/vbscript:/file: 伪协议、超长刷屏、25+ 连续重复字符
 */
export function sanitizeAndValidateMessage(rawContent) {
  if (typeof rawContent !== 'string') {
    const err = new Error('聊天室仅支持纯文本与安全链接消息');
    err.code = 'INVALID_TYPE';
    throw err;
  }

  const cleaned = rawContent
    .replace(/\r\n?/g, '\n')
    .replace(ZERO_WIDTH_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const charCount = Array.from(cleaned).length;
  if (charCount < 1) {
    const err = new Error('消息内容不能为空');
    err.code = 'EMPTY_CONTENT';
    throw err;
  }
  if (charCount > 500) {
    const err = new Error('单条消息长度不能超过 500 字');
    err.code = 'TOO_LONG';
    throw err;
  }

  if (REPEAT_FLOOD_RE.test(cleaned)) {
    const err = new Error('请勿发送大量连续重复字符刷屏');
    err.code = 'CHAR_FLOOD';
    throw err;
  }

  // 检测原始文本与折叠空格后的危险伪协议（防止 j a v a s c r i p t : 绕过）
  const compactForProto = cleaned.normalize('NFKC').replace(/\s+/g, '');
  if (DANGEROUS_PROTO_RE.test(cleaned) || DANGEROUS_PROTO_RE.test(compactForProto)) {
    const err = new Error('消息包含不安全的协议链接，无法发送');
    err.code = 'UNSAFE_PROTOCOL';
    throw err;
  }

  const rawMatches = cleaned.match(URL_EXTRACT_RE) || [];
  if (rawMatches.length > 3) {
    const err = new Error('单条消息最多允许包含 3 个链接');
    err.code = 'TOO_MANY_LINKS';
    throw err;
  }

  const links = [];
  const seen = new Set();
  for (const m of rawMatches) {
    const candidate = m.replace(TRAILING_PUNCT_RE, '');
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      const err = new Error('消息包含格式无效的链接，请检查后重试');
      err.code = 'INVALID_LINK';
      throw err;
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      const err = new Error('仅允许发送标准 http:// 或 https:// 安全链接');
      err.code = 'UNSAFE_PROTOCOL';
      throw err;
    }
    const safeHref = parsed.toString();
    if (!seen.has(safeHref)) {
      seen.add(safeHref);
      links.push(safeHref);
    }
  }

  return { content: cleaned, links };
}

/**
 * 多层滑动窗口防刷屏与自动 60 秒冷却器
 * - 短窗：10 秒最多 3 条
 * - 长窗：60 秒最多 12 条
 * - 重复拦截：30 秒内与最近 3 条之一去空白小写完全一致
 * - 自动冷却：60 秒内累计触发拦截 3 次 -> 自动冷却 60 秒
 */
export function createLoungeRateGuard() {
  const userState = new Map();

  function getBucket(userId) {
    let rec = userState.get(userId);
    if (!rec) {
      rec = { sent: [], recent: [], violations: [], cooldownUntil: 0 };
      userState.set(userId, rec);
      if (userState.size > 4000) userState.clear();
    }
    return rec;
  }

  function recordViolation(rec, now) {
    rec.violations = rec.violations.filter((t) => now - t < 60_000);
    rec.violations.push(now);
    if (rec.violations.length >= 3) {
      rec.cooldownUntil = now + 60_000;
      rec.violations = [];
      return {
        allowed: false,
        code: 'AUTO_COOLDOWN',
        action: 'auto_mute',
        retryAfterSec: 60,
        cooldownUntil: rec.cooldownUntil,
        error: '发送过于频繁，已触发 60 秒防刷屏冷却',
      };
    }
    return null;
  }

  function checkAndRecord(userId, content, { isAdmin = false, now = Date.now() } = {}) {
    const rec = getBucket(userId);
    rec.sent = rec.sent.filter((t) => now - t < 60_000);
    rec.recent = rec.recent.filter((it) => now - it.ts < 30_000);
    rec.violations = rec.violations.filter((t) => now - t < 60_000);

    // 管理员给予宽松限流（避免日常管理误触），仍保留基础防异常洪泛
    if (isAdmin) {
      const shortAdmin = rec.sent.filter((t) => now - t < 10_000).length;
      if (shortAdmin >= 15 || rec.sent.length >= 60) {
        return {
          allowed: false,
          code: 'RATE_LIMIT',
          action: 'rate_limit',
          retryAfterSec: 5,
          error: '发送速度过快，请稍后再试',
        };
      }
      rec.sent.push(now);
      return { allowed: true };
    }

    // 1. 检查自动冷却期
    if (rec.cooldownUntil > now) {
      const retryAfterSec = Math.max(1, Math.ceil((rec.cooldownUntil - now) / 1000));
      return {
        allowed: false,
        code: 'AUTO_COOLDOWN',
        action: 'rate_limit',
        retryAfterSec,
        cooldownUntil: rec.cooldownUntil,
        error: `防刷屏冷却中，请 ${retryAfterSec} 秒后再发言`,
      };
    }

    // 2. 30 秒内重复内容拦截（对比最近 3 条去空白小写）
    const dedupHash = String(content || '').replace(/\s+/g, '').toLowerCase();
    if (dedupHash && rec.recent.some((it) => it.hash === dedupHash)) {
      const auto = recordViolation(rec, now);
      if (auto) return auto;
      return {
        allowed: false,
        code: 'DUPLICATE_MESSAGE',
        action: 'rate_limit',
        retryAfterSec: 10,
        error: '请勿重复刷屏发送相同内容',
      };
    }

    // 3. 短窗（10 秒 3 条）与长窗（60 秒 12 条）
    const recent10s = rec.sent.filter((t) => now - t < 10_000);
    if (recent10s.length >= 3) {
      const auto = recordViolation(rec, now);
      if (auto) return auto;
      const retryAfterSec = Math.max(1, Math.ceil((10_000 - (now - recent10s[0])) / 1000));
      return {
        allowed: false,
        code: 'RATE_LIMIT',
        action: 'rate_limit',
        retryAfterSec,
        error: `发言过快（10 秒最多 3 条），请 ${retryAfterSec} 秒后再试`,
      };
    }

    if (rec.sent.length >= 12) {
      const auto = recordViolation(rec, now);
      if (auto) return auto;
      const retryAfterSec = Math.max(1, Math.ceil((60_000 - (now - rec.sent[0])) / 1000));
      return {
        allowed: false,
        code: 'RATE_LIMIT',
        action: 'rate_limit',
        retryAfterSec,
        error: `发言过于频繁（1 分钟最多 12 条），请 ${retryAfterSec} 秒后再试`,
      };
    }

    rec.sent.push(now);
    rec.recent.push({ hash: dedupHash, ts: now });
    if (rec.recent.length > 3) rec.recent.shift();
    return { allowed: true };
  }

  function reset() {
    userState.clear();
  }

  return { checkAndRecord, reset };
}

export const loungeRateGuard = createLoungeRateGuard();
