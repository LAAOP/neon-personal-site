import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const TMP_DB = path.join(PROJECT_ROOT, 'data', `test-perf-${process.pid}-${Date.now()}.db`);

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

/**
 * 使用原生 node:http 发起请求，读取未自动解压的真实线上传输字节数与原始响应头
 */
function rawHttpRequest(port, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            rawBuf,
            wireBytes: rawBuf.length,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function collectStaticImportGraph(entryRelPosix) {
  const visited = new Set();
  function walk(rel) {
    const norm = rel.replace(/\\/g, '/');
    if (visited.has(norm)) return;
    const abs = path.join(PUBLIC_DIR, norm);
    if (!fs.existsSync(abs)) return;
    visited.add(norm);
    const src = fs.readFileSync(abs, 'utf8');
    const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"`\n]+?\s+from\s+)?['"](\.[^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(norm), m[1]));
      walk(resolved);
    }
  }
  walk(entryRelPosix);
  return [...visited].sort();
}

test(
  'Perf Sprint 16B: br/gzip compression, 304 ETag, Range bypass, SSE intact, immutable cache & zero-auth static',
  { skip: !hasNodeSqlite },
  async (t) => {
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-perf-sprint16b-secret-0123456789';
    process.env.ADMIN_USER = 'perf_admin';
    process.env.ADMIN_PASSWORD = 'perf-admin-password-123';

    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { clearCompressCache } = await import('../src/middleware/compress.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);
    clearCompressCache();

    let attachUserCalls = 0;
    const countedAttachUser = (req, res, next) => {
      attachUserCalls += 1;
      return attachUser(req, res, next);
    };

    const app = createApp({ attachUserMiddleware: countedAttachUser });
    const assetVersion = app.locals.assetVersion;
    assert.ok(assetVersion && typeof assetVersion === 'string', '启动时应计算出有效 ASSET_VERSION');

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();

    try {
      await t.test('1. CSS / JS 支持 br 优先与 gzip 降级压缩且解压内容完全一致', async () => {
        const rawCss = fs.readFileSync(path.join(PUBLIC_DIR, 'css', 'base.css'));
        const rawJs = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'app.js'));

        // br 优先
        const cssBr = await rawHttpRequest(port, `/css/base.css?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'gzip, deflate, br' },
        });
        assert.equal(cssBr.status, 200);
        assert.equal(cssBr.headers['content-encoding'], 'br');
        assert.match(String(cssBr.headers.vary || ''), /Accept-Encoding/i);
        assert.equal(Number(cssBr.headers['content-length']), cssBr.wireBytes);
        assert.ok(cssBr.wireBytes < rawCss.length * 0.35, 'CSS br 压缩率应显著优于 65%');
        assert.equal(zlib.brotliDecompressSync(cssBr.rawBuf).equals(rawCss), true);

        // gzip 降级
        const cssGzip = await rawHttpRequest(port, `/css/base.css?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'gzip' },
        });
        assert.equal(cssGzip.status, 200);
        assert.equal(cssGzip.headers['content-encoding'], 'gzip');
        assert.equal(zlib.gunzipSync(cssGzip.rawBuf).equals(rawCss), true);

        // JS br 与 gzip
        const jsBr = await rawHttpRequest(port, `/js/app.js?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'br' },
        });
        assert.equal(jsBr.status, 200);
        assert.equal(jsBr.headers['content-encoding'], 'br');
        assert.equal(zlib.brotliDecompressSync(jsBr.rawBuf).equals(rawJs), true);

        const jsGzip = await rawHttpRequest(port, `/js/app.js?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'gzip' },
        });
        assert.equal(jsGzip.status, 200);
        assert.equal(jsGzip.headers['content-encoding'], 'gzip');
        assert.equal(zlib.gunzipSync(jsGzip.rawBuf).equals(rawJs), true);
      });

      await t.test('2. 携带 If-None-Match 命中 ETag 返回 304 Not Modified', async () => {
        const first = await rawHttpRequest(port, `/css/base.css?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'br' },
        });
        assert.equal(first.status, 200);
        const etag = first.headers.etag;
        assert.ok(etag, '响应必须包含 ETag');

        const second = await rawHttpRequest(port, `/css/base.css?v=${assetVersion}`, {
          headers: { 'Accept-Encoding': 'br', 'If-None-Match': etag },
        });
        assert.equal(second.status, 304);
        assert.equal(second.wireBytes, 0);

        // index.html 同样支持 ETag 304 与 no-cache
        const idx1 = await rawHttpRequest(port, '/', {
          headers: { 'Accept-Encoding': 'br' },
        });
        assert.equal(idx1.status, 200);
        assert.equal(idx1.headers['cache-control'], 'no-cache');
        assert.equal(idx1.headers['content-encoding'], 'br');
        const idxHtml = zlib.brotliDecompressSync(idx1.rawBuf).toString('utf8');
        assert.ok(idxHtml.includes(`/css/base.css?v=${assetVersion}`), 'index.html 应注入 base CSS 版本号');
        assert.ok(idxHtml.includes(`/css/modules/home.css?v=${assetVersion}`), 'index.html 应注入 home CSS 版本号');
        assert.ok(idxHtml.includes(`/js/app.js?v=${assetVersion}`), 'index.html 应注入 JS 版本号');
        assert.ok(idxHtml.includes(`name="asset-version"`), 'index.html 应注入 asset-version meta');

        const idx2 = await rawHttpRequest(port, '/', {
          headers: { 'Accept-Encoding': 'br', 'If-None-Match': idx1.headers.etag },
        });
        assert.equal(idx2.status, 304);
        assert.equal(idx2.wireBytes, 0);
      });

      await t.test('3. Range 请求不被压缩，且图片等二进制格式不被压缩', async () => {
        const rawCss = fs.readFileSync(path.join(PUBLIC_DIR, 'css', 'base.css'));
        const rangeRes = await rawHttpRequest(port, '/css/base.css', {
          headers: { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-63' },
        });
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers['content-encoding'], undefined, 'Range 请求不得被压缩');
        assert.equal(rangeRes.wireBytes, 64);
        assert.equal(rangeRes.rawBuf.equals(rawCss.subarray(0, 64)), true);

        // JPEG 图片不压缩，且命中 immutable 缓存
        const jpgRes = await rawHttpRequest(port, '/images/hero-1.jpg', {
          headers: { 'Accept-Encoding': 'br, gzip' },
        });
        assert.equal(jpgRes.status, 200);
        assert.equal(jpgRes.headers['content-encoding'], undefined, '图片格式不应被压缩');
        assert.equal(jpgRes.headers['cache-control'], 'public, max-age=31536000, immutable');
      });

      await t.test('4. 带版本号的资源及 /vendor/* /images/* /games/*/cover.svg 返回 immutable', async () => {
        const immutablePaths = [
          `/css/base.css?v=${assetVersion}`,
          `/css/modules/home.css?v=${assetVersion}`,
          `/js/app.js?v=${assetVersion}`,
          '/images/hero-1.jpg',
          '/games/neon-snake/cover.svg',
          '/vendor/three/three.module.min.js',
        ];
        for (const p of immutablePaths) {
          const r = await rawHttpRequest(port, p, {
            method: 'HEAD',
            headers: { 'Accept-Encoding': 'br' },
          });
          assert.equal(r.status, 200, `${p} 应返回 200`);
          assert.equal(
            r.headers['cache-control'],
            'public, max-age=31536000, immutable',
            `${p} 必须返回 1 年 immutable 缓存`
          );
        }

        // /play/* 保留严格 CSP 与隔离响应头且可享受 br 压缩
        const playRes = await rawHttpRequest(port, '/play/neon-snake/v1/', {
          headers: { 'Accept-Encoding': 'br' },
        });
        assert.equal(playRes.status, 200);
        assert.equal(playRes.headers['content-encoding'], 'br');
        assert.match(String(playRes.headers['content-security-policy'] || ''), /connect-src 'none'/);
        assert.equal(playRes.headers['x-frame-options'], 'SAMEORIGIN');
        assert.equal(playRes.headers['cache-control'], 'public, max-age=31536000, immutable');
      });

      await t.test('5. 静态资源与 SPA 兜底请求零触发 attachUser（不查 SQLite）', async () => {
        attachUserCalls = 0;
        const staticUrls = [
          '/',
          '/index.html',
          `/css/base.css?v=${assetVersion}`,
          `/css/modules/home.css?v=${assetVersion}`,
          `/js/app.js?v=${assetVersion}`,
          '/images/hero-1.jpg',
          '/games/neon-snake/cover.svg',
          '/play/neon-snake/v1/',
          '/some-spa-fallback-path',
        ];
        for (const u of staticUrls) {
          const r = await rawHttpRequest(port, u, {
            headers: { 'Accept-Encoding': 'br', Cookie: 'ps_session=fake.token' },
          });
          assert.equal(r.status, 200, `${u} 应返回 200`);
        }
        assert.equal(attachUserCalls, 0, '任何静态资源与 SPA 兜底请求都不得经过 attachUser');

        // API 请求应正常经过 attachUser
        const apiRes = await rawHttpRequest(port, '/api/auth/me');
        assert.equal(apiRes.status, 200);
        assert.equal(attachUserCalls, 1, '/api 路由应正常执行 attachUser');
      });

      await t.test('6. SSE 长连接正常以 text/event-stream 推送且不被压缩', async () => {
        // 注册正式用户获取 Cookie 用于连接 /api/lounge/stream
        const regRes = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'sse_perf_user', nickname: 'SSE验证', password: 'password123' }),
        });
        assert.equal(regRes.status, 201);
        const cookie = (regRes.headers.get('set-cookie') || '').split(';')[0];

        const sseChunk = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port,
              path: '/api/lounge/stream?channel=general',
              method: 'GET',
              headers: {
                Accept: 'text/event-stream',
                'Accept-Encoding': 'br, gzip',
                Cookie: cookie,
              },
            },
            (res) => {
              let received = '';
              res.on('data', (chunk) => {
                received += chunk.toString('utf8');
                if (received.includes('event: connected') || received.includes('data:')) {
                  req.destroy();
                  resolve({ status: res.statusCode, headers: res.headers, body: received });
                }
              });
            }
          );
          req.on('error', (err) => {
            if (err.code !== 'ECONNRESET') reject(err);
          });
          req.setTimeout(5000, () => {
            req.destroy();
            reject(new Error('SSE 等待超时'));
          });
          req.end();
        });

        assert.equal(sseChunk.status, 200);
        assert.match(String(sseChunk.headers['content-type'] || ''), /text\/event-stream/i);
        assert.equal(sseChunk.headers['content-encoding'], undefined, 'SSE 响应流不得被压缩');
        assert.match(sseChunk.body, /event:\s*(presence|connected)/);
      });

      await t.test('7. 路由懒加载与首屏首次传输体积验证（较改造前 1574.5 KB 下降 > 70%）', async () => {
        const jsGraph = collectStaticImportGraph('js/app.js');
        const lazyShouldNotBeInEager = [
          'js/modules/todos.js',
          'js/modules/sparks.js',
          'js/modules/chat.js',
          'js/modules/trpg.js',
          'js/modules/works.js',
          'js/modules/arcade.js',
          'js/modules/arcade-studio.js',
          'js/modules/oss.js',
          'js/modules/lounge.js',
          'js/modules/today.js',
        ];
        for (const forbidden of lazyShouldNotBeInEager) {
          assert.ok(!jsGraph.includes(forbidden), `首屏同步依赖图不应再包含 ${forbidden}`);
        }

        const firstLoadUrls = [
          '/',
          `/css/base.css?v=${assetVersion}`,
          `/css/modules/home.css?v=${assetVersion}`,
          `/css/modules/pet.css?v=${assetVersion}`,
          ...jsGraph.map((f) => (f === 'js/app.js' ? `/${f}?v=${assetVersion}` : `/${f}`)),
        ];

        let wireTotalBr = 0;
        let wireTotalGzip = 0;
        let rawTotal = 0;
        for (const u of firstLoadUrls) {
          const [rBr, rGz] = await Promise.all([
            rawHttpRequest(port, u, { headers: { 'Accept-Encoding': 'br' } }),
            rawHttpRequest(port, u, { headers: { 'Accept-Encoding': 'gzip' } }),
          ]);
          assert.equal(rBr.status, 200, `首屏资源 ${u} 应返回 200`);
          wireTotalBr += rBr.wireBytes;
          wireTotalGzip += rGz.wireBytes;
          rawTotal += zlib.brotliDecompressSync(rBr.rawBuf).length;
        }

        const BEFORE_BYTES = 1612331; // 改造前：35 个请求（1 HTML + 1 CSS + 33 JS），未压缩 1,574.5 KB
        const reductionBrPct = Number((((BEFORE_BYTES - wireTotalBr) / BEFORE_BYTES) * 100).toFixed(1));
        const reductionGzipPct = Number((((BEFORE_BYTES - wireTotalGzip) / BEFORE_BYTES) * 100).toFixed(1));

        console.log(
          `[Perf Metrics] 首屏静态资源：请求数 35 -> ${firstLoadUrls.length} | 未压缩 1574.5 KB -> ${(rawTotal / 1024).toFixed(1)} KB | br 传输 ${(wireTotalBr / 1024).toFixed(1)} KB (-${reductionBrPct}%) | gzip 传输 ${(wireTotalGzip / 1024).toFixed(1)} KB (-${reductionGzipPct}%)`
        );

        assert.ok(reductionBrPct >= 70, `首屏 br 传输体积降幅应 >= 70%，实际 ${reductionBrPct}%`);
        assert.ok(reductionGzipPct >= 70, `首屏 gzip 传输体积降幅应 >= 70%，实际 ${reductionGzipPct}%`);
      });
    } finally {
      await new Promise((r) => server.close(r));
      closeDb();
      cleanupDbFiles(TMP_DB);
    }
  }
);
