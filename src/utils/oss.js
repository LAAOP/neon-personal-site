export const OSS_CATEGORIES = Object.freeze([
  'AI 工具',
  '开发效率',
  '自托管',
  '影音创作',
  '系统工具',
  '网络安全',
  '游戏与引擎',
  '其他精选',
]);

export const OSS_CATEGORY_SET = new Set(OSS_CATEGORIES);
export const OSS_SLUG_RE = /^[a-z0-9-]{2,60}$/;

const GITHUB_REPO_RE =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})(?:\/.*)?$/;
const LOCAL_IMAGE_PATH_RE = /^\/(?:uploads|images|media\/works)\/[A-Za-z0-9._/%-]+$/;

export function sliceChars(str, max) {
  return Array.from(String(str ?? '').trim()).slice(0, max).join('');
}

export function normalizeSlug(raw, fallbackName = '') {
  const base = String(raw || fallbackName || '')
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  if (OSS_SLUG_RE.test(base)) return base;
  if (base.length === 1) return `${base}-oss`;
  return '';
}

export function validateSafeHttpUrl(raw, { required = false, label = 'URL' } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) {
    if (required) throw new Error(`请填写${label}`);
    return '';
  }
  if (s.length > 500) {
    throw new Error(`${label}长度不能超过 500 字符`);
  }
  if (/[\x00-\x1f\s<>"]/.test(s)) {
    throw new Error(`${label}包含非法字符`);
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error(`${label}格式无效，仅允许 http:// 或 https:// 链接`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label}协议不受支持，仅允许 https:// 或 http://`);
  }
  if (!parsed.hostname) {
    throw new Error(`${label}缺少合法主机名`);
  }
  return parsed.toString();
}

export function validateLocalImageUrl(raw, label = '图片地址') {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 320 || s.includes('..') || s.includes('//') || !LOCAL_IMAGE_PATH_RE.test(s)) {
    throw new Error(`${label}仅允许站内 /uploads/、/images/ 或 /media/works/ 路径`);
  }
  return s;
}

export function parseGithubRepoUrl(rawUrl) {
  const s = String(rawUrl ?? '').trim();
  if (!s || s.length > 400 || /[\x00-\x1f\s\\]/.test(s)) return null;
  // 拦截原始字符串中的路径穿越片段（防止 new URL 自动归一化 /../etc/passwd）
  const rawWithoutQuery = s.split(/[?#]/)[0];
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(rawWithoutQuery.replace(/^https?:\/\/[^/]+/i, ''))) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (parsed.port) return null;

  const cleanOriginPath = `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`;
  const m = GITHUB_REPO_RE.exec(cleanOriginPath);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  if (!owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    return null;
  }
  return {
    owner,
    repo,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
    repoPath: `${owner}/${repo}`,
  };
}

export function parseOssTags(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) {
    list = rawTags;
  } else if (typeof rawTags === 'string') {
    const trimmed = rawTags.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    } else if (trimmed) {
      list = trimmed.split(/[,，\s]+/);
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const tag = sliceChars(String(item || '').replace(/^#+/, ''), 20);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 10) break;
  }
  return out;
}

export function parseOssGallery(rawGallery) {
  let list = [];
  if (Array.isArray(rawGallery)) {
    list = rawGallery;
  } else if (typeof rawGallery === 'string') {
    const trimmed = rawGallery.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const url = validateLocalImageUrl(item, '截图地址');
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * 抓取 GitHub 仓库元数据（严格锁定唯一上游主机 api.github.com，防 SSRF）
 * 返回 { ok, status, error?, meta? }
 */
export async function fetchGithubRepoMeta(repoUrl, { timeoutMs = 8000 } = {}) {
  const parsed = parseGithubRepoUrl(repoUrl);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      error: '仅支持标准 GitHub 仓库地址（如 https://github.com/owner/repo），已拒绝非 GitHub 或非法链接',
    };
  }

  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'personal-site-oss-radar/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${String(process.env.GITHUB_TOKEN).trim()}`;
  }

  let upstream;
  try {
    upstream = await fetch(apiUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `无法连接 GitHub API（${err?.name === 'TimeoutError' ? '请求超时' : '网络异常'}），请手动填写项目信息`,
    };
  }

  if (upstream.status === 404) {
    return {
      ok: false,
      status: 404,
      error: `GitHub 仓库 ${parsed.repoPath} 不存在或为私有仓库，请检查地址或手动填写`,
    };
  }
  if (upstream.status === 403 || upstream.status === 429) {
    return {
      ok: false,
      status: 429,
      error: 'GitHub API 当前触发匿名速率限制（可在服务端配置 GITHUB_TOKEN 提升额度），你可先手动填写项目信息',
    };
  }
  if (!upstream.ok) {
    return {
      ok: false,
      status: 502,
      error: `GitHub API 返回异常状态 (${upstream.status})，请稍后重试或手动填写`,
    };
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'GitHub API 响应解析失败，请手动填写',
    };
  }

  let safeHomepage = '';
  if (typeof data.homepage === 'string' && data.homepage.trim()) {
    try {
      safeHomepage = validateSafeHttpUrl(data.homepage.trim(), { required: false });
    } catch {
      safeHomepage = '';
    }
  }

  const spdx =
    data.license?.spdx_id && data.license.spdx_id !== 'NOASSERTION'
      ? String(data.license.spdx_id)
      : data.license?.name && data.license.name !== 'Other'
        ? String(data.license.name)
        : '';

  const tags = parseOssTags(Array.isArray(data.topics) ? data.topics : []);

  return {
    ok: true,
    status: 200,
    meta: {
      name: sliceChars(data.name || parsed.repo, 80),
      slug: normalizeSlug(data.name || parsed.repo, `${parsed.owner}-${parsed.repo}`),
      tagline: sliceChars(data.description || '', 160),
      repo_url: parsed.canonicalUrl,
      homepage_url: safeHomepage,
      language: sliceChars(data.language || '', 40),
      license: sliceChars(spdx, 40),
      stars_count: Math.max(0, Number(data.stargazers_count || 0)),
      tags,
    },
  };
}

