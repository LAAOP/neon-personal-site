import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024; // 64 MB 内存 LRU 上限

// 只压缩文本型静态资源；.glb、图片、音视频、字体等已压缩或二进制格式不压缩
export const COMPRESSIBLE_MIME_MAP = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

/**
 * 计算静态资源版本号：
 * 优先读取 `git rev-parse --short HEAD`，失败时回退为 `public/` 下全部文件的最大 mtime（36 进制）
 */
export function computeAssetVersion(rootDir, publicDir) {
  try {
    const rev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
    if (/^[a-f0-9]{5,16}$/i.test(rev)) {
      return rev;
    }
  } catch {
    // 生产发布目录不含 .git 时降级为 public/ 最大 mtime
  }

  let maxMtime = 0;
  function scan(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(abs);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(abs);
          if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
        } catch {
          // ignore
        }
      }
    }
  }
  scan(publicDir);
  return maxMtime > 0 ? Math.floor(maxMtime).toString(36) : Date.now().toString(36);
}

/**
 * 解析 Accept-Encoding，优先 br，其次 gzip；遵循 q=0 禁用语义
 */
export function negotiateEncoding(acceptEncodingHeader) {
  const header = String(acceptEncodingHeader || '').toLowerCase();
  if (!header) return 'identity';

  let brAllowed = false;
  let gzipAllowed = false;

  for (const part of header.split(',')) {
    const tokens = part.trim().split(';');
    const enc = tokens[0]?.trim();
    if (!enc) continue;

    let q = 1;
    for (let i = 1; i < tokens.length; i += 1) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(tokens[i].trim());
      if (m) {
        const parsed = Number.parseFloat(m[1]);
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }
    if (q <= 0) continue;
    if (enc === 'br') brAllowed = true;
    else if (enc === 'gzip') gzipAllowed = true;
  }

  if (brAllowed) return 'br';
  if (gzipAllowed) return 'gzip';
  return 'identity';
}

function normalizeEtagToken(tag) {
  return String(tag || '').trim().replace(/^W\//i, '');
}

function isEtagFresh(ifNoneMatchHeader, currentEtag) {
  const raw = String(ifNoneMatchHeader || '').trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const target = normalizeEtagToken(currentEtag);
  for (const part of raw.split(',')) {
    if (normalizeEtagToken(part) === target) {
      return true;
    }
  }
  return false;
}

function buildEtag(rawSize, mtimeMs, encoding, extraTag = '') {
  const sizeHex = Number(rawSize || 0).toString(16);
  const mtimeHex = Math.floor(Number(mtimeMs || 0)).toString(16);
  const suffix = extraTag ? `-${extraTag}` : '';
  return `W/"${sizeHex}-${mtimeHex}-${encoding}${suffix}"`;
}

class CompressedLruCache {
  constructor(maxBytes = DEFAULT_MAX_CACHE_BYTES) {
    this.maxBytes = Math.max(1024 * 1024, Number(maxBytes) || DEFAULT_MAX_CACHE_BYTES);
    this.totalBytes = 0;
    this.map = new Map();
  }

  get(key) {
    const item = this.map.get(key);
    if (!item) return null;
    // 刷新 LRU 热度：移到队尾
    this.map.delete(key);
    this.map.set(key, item);
    return item;
  }

  set(key, item) {
    if (!item || item.size > this.maxBytes) return;
    if (this.map.has(key)) {
      this.totalBytes -= this.map.get(key).size;
      this.map.delete(key);
    }
    while (this.totalBytes + item.size > this.maxBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      const oldestVal = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      this.totalBytes -= oldestVal.size;
    }
    this.map.set(key, item);
    this.totalBytes += item.size;
  }

  clear() {
    this.map.clear();
    this.totalBytes = 0;
  }
}

const sharedLruCache = new CompressedLruCache(DEFAULT_MAX_CACHE_BYTES);

export function clearCompressCache() {
  sharedLruCache.clear();
}

export function getCompressCacheStats() {
  return {
    entries: sharedLruCache.map.size,
    totalBytes: sharedLruCache.totalBytes,
    maxBytes: sharedLruCache.maxBytes,
  };
}

function compressBufferSync(rawBuf, encoding) {
  if (encoding === 'br') {
    return zlib.brotliCompressSync(rawBuf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
      },
    });
  }
  if (encoding === 'gzip') {
    return zlib.gzipSync(rawBuf, { level: 6 });
  }
  return rawBuf;
}

/**
 * 公共静态资源缓存策略（用于 public/ 下静态文件与压缩中间件）
 * - index.html：no-cache（每次 ETag 协商 304）
 * - 带 ?v= 的 css/js/mjs，以及 /vendor/*、/images/*、/games/<slug>/cover.svg：一年 immutable
 * - 其余静态文本资源：public, max-age=0, must-revalidate（ETag 304）
 */
export function resolvePublicCacheControl(relPosixPath, req) {
  const norm = String(relPosixPath || '').replace(/^\/+/, '');
  const ext = path.posix.extname(norm).toLowerCase();

  if (norm === 'index.html' || norm === 'sw.js') {
    return 'no-cache';
  }

  const hasVersionQuery = Boolean(req?.query && typeof req.query.v === 'string' && req.query.v.trim() !== '');
  if (hasVersionQuery && (ext === '.css' || ext === '.js' || ext === '.mjs' || (ext === '.html' && norm.startsWith('views/')))) {
    return 'public, max-age=31536000, immutable';
  }

  if (
    norm.startsWith('vendor/') ||
    norm.startsWith('images/') ||
    norm.startsWith('icons/') ||
    /^games\/[^/]+\/cover\.svg$/i.test(norm)
  ) {
    return 'public, max-age=31536000, immutable';
  }

  return 'public, max-age=0, must-revalidate';
}

/**
 * 统一输出可压缩文件（含 LRU 内存缓存、Content-Encoding、Vary、ETag 与 304）
 * 遇到 Range 请求时直接返回 false，由调用方交给原文件发送逻辑处理
 */
export function sendCompressedFile(
  req,
  res,
  absPath,
  {
    contentType,
    cacheControl,
    preserveCacheControl = false,
    rawBuffer = null,
    mtimeMs = null,
    extraTag = '',
    lruCache = sharedLruCache,
  } = {}
) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers.range) return false;

  const ext = path.extname(absPath).toLowerCase();
  const resolvedMime = contentType || COMPRESSIBLE_MIME_MAP.get(ext);
  if (!resolvedMime) return false;

  let fileMtime = mtimeMs;
  let fileSize = rawBuffer ? rawBuffer.length : 0;
  if (fileMtime === null || (!rawBuffer && fileSize === 0)) {
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return false;
    }
    if (!stat.isFile()) return false;
    fileMtime = stat.mtimeMs;
    fileSize = stat.size;
  }

  const encoding = negotiateEncoding(req.headers['accept-encoding']);
  const cacheKey = `${absPath}|${Math.floor(fileMtime)}|${encoding}|${extraTag}`;
  const etag = buildEtag(fileSize, fileMtime, encoding, extraTag);

  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('ETag', etag);
  if (!preserveCacheControl && cacheControl) {
    res.setHeader('Cache-Control', cacheControl);
  }
  if (!res.getHeader('Content-Type')) {
    res.setHeader('Content-Type', resolvedMime);
  }

  if (isEtagFresh(req.headers['if-none-match'], etag)) {
    if (encoding !== 'identity') {
      res.setHeader('Content-Encoding', encoding);
    }
    res.status(304).end();
    return true;
  }

  let cached = lruCache.get(cacheKey);
  if (!cached) {
    const srcBuf = rawBuffer || fs.readFileSync(absPath);
    const outBuf = compressBufferSync(srcBuf, encoding);
    cached = {
      buf: outBuf,
      size: outBuf.length,
    };
    lruCache.set(cacheKey, cached);
  }

  if (encoding !== 'identity') {
    res.setHeader('Content-Encoding', encoding);
  }
  res.setHeader('Content-Length', String(cached.buf.length));

  if (req.method === 'HEAD') {
    res.status(200).end();
    return true;
  }
  res.status(200).end(cached.buf);
  return true;
}

/**
 * 针对 public/ 静态目录的零依赖压缩中间件
 * 只拦截白名单扩展名且非 Range 的 GET/HEAD 请求；其余全部放行给 express.static
 */
export function createStaticCompressMiddleware(
  publicDir,
  { maxCacheBytes = DEFAULT_MAX_CACHE_BYTES } = {}
) {
  const resolvedRoot = path.resolve(publicDir);
  const localCache =
    maxCacheBytes === DEFAULT_MAX_CACHE_BYTES
      ? sharedLruCache
      : new CompressedLruCache(maxCacheBytes);

  return function staticCompressMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.headers.range) return next();

    let urlPath = String(req.path || '');
    try {
      urlPath = decodeURIComponent(urlPath);
    } catch {
      return next();
    }
    if (!urlPath || urlPath === '/' || urlPath.includes('\0') || urlPath.includes('\\')) {
      return next();
    }

    const relPath = urlPath.replace(/^\/+/, '');
    if (!relPath || relPath.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
      return next();
    }

    const ext = path.extname(relPath).toLowerCase();
    const mime = COMPRESSIBLE_MIME_MAP.get(ext);
    if (!mime) return next();

    const absPath = path.resolve(resolvedRoot, relPath);
    const relCheck = path.relative(resolvedRoot, absPath);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return next();
    }

    const relPosix = relCheck.split(path.sep).join('/');
    // index.html 与 sw.js 由带版本号的专用入口负责返回，避免绕过版本号注入与 SW 专属响应头
    if (relPosix === 'index.html' || relPosix === 'sw.js') return next();

    const cacheControl = resolvePublicCacheControl(relPosix, req);
    const handled = sendCompressedFile(req, res, absPath, {
      contentType: mime,
      cacheControl,
      lruCache: localCache,
    });
    if (!handled) return next();
  };
}

/**
 * 带版本号替换与内存缓存的 index.html 响应工厂
 * 注入 ?v=ASSET_VERSION 到 /css/style.css、/js/app.js 与 <meta name="asset-version">
 */
export function createIndexHtmlSender(indexPath, assetVersion) {
  let cachedMtime = -1;
  let cachedBuf = null;

  function getTransformedIndex() {
    const stat = fs.statSync(indexPath);
    if (cachedBuf && stat.mtimeMs === cachedMtime) {
      return { buf: cachedBuf, mtimeMs: cachedMtime };
    }
    const rawHtml = fs.readFileSync(indexPath, 'utf8');
    const ver = encodeURIComponent(String(assetVersion || '1'));
    let html = rawHtml
      .replace('href="/css/base.css"', `href="/css/base.css?v=${ver}"`)
      .replace('href="/css/modules/home.css"', `href="/css/modules/home.css?v=${ver}"`)
      .replace('href="/css/modules/pet.css"', `href="/css/modules/pet.css?v=${ver}"`)
      .replace('src="/js/app.js"', `src="/js/app.js?v=${ver}"`);

    if (!html.includes('name="asset-version"')) {
      html = html.replace(
        '</head>',
        `  <meta name="asset-version" content="${ver}" />\n</head>`
      );
    }

    cachedBuf = Buffer.from(html, 'utf8');
    cachedMtime = stat.mtimeMs;
    return { buf: cachedBuf, mtimeMs: cachedMtime };
  }

  return function sendVersionedIndexHtml(req, res, next) {
    try {
      const { buf, mtimeMs } = getTransformedIndex();
      const handled = sendCompressedFile(req, res, indexPath, {
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-cache',
        rawBuffer: buf,
        mtimeMs,
        extraTag: `v${assetVersion}`,
      });
      if (!handled) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.status(200).end(buf);
      }
    } catch (err) {
      next?.(err);
    }
  };
}

/**
 * 带 ASSET_VERSION 注入与专属响应头的 /sw.js 响应工厂
 * 强制设置 Cache-Control: no-cache 与 Service-Worker-Allowed: /
 */
export function createSwSender(swPath, assetVersion) {
  let cachedMtime = -1;
  let cachedBuf = null;

  function getTransformedSw() {
    const stat = fs.statSync(swPath);
    if (cachedBuf && stat.mtimeMs === cachedMtime) {
      return { buf: cachedBuf, mtimeMs: cachedMtime };
    }
    const rawJs = fs.readFileSync(swPath, 'utf8');
    const ver = encodeURIComponent(String(assetVersion || '1'));
    const js = rawJs.replaceAll('__ASSET_VERSION__', ver);
    cachedBuf = Buffer.from(js, 'utf8');
    cachedMtime = stat.mtimeMs;
    return { buf: cachedBuf, mtimeMs: cachedMtime };
  }

  return function sendVersionedSw(req, res, next) {
    try {
      const { buf, mtimeMs } = getTransformedSw();
      res.setHeader('Service-Worker-Allowed', '/');
      const handled = sendCompressedFile(req, res, swPath, {
        contentType: 'application/javascript; charset=utf-8',
        cacheControl: 'no-cache',
        rawBuffer: buf,
        mtimeMs,
        extraTag: `sw-${assetVersion}`,
      });
      if (!handled) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.status(200).end(buf);
      }
    } catch (err) {
      next?.(err);
    }
  };
}
