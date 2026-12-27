import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDbPath(tag) {
  return path.join(os.tmpdir(), `neon-pwa-${tag}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
}

function cleanupDb(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // ignore
    }
  }
}

async function startTestServer(dbPath, { assetVersion = 'pwa-test-v20' } = {}) {
  process.env.DB_PATH = dbPath;
  process.env.SESSION_SECRET = 'test-pwa-secret-0123456789abcdef';
  process.env.TRUST_PROXY = 'false';

  const { closeDb, getDb } = await import('../src/db/index.js');
  const { initDatabase } = await import('../src/db/init.js');
  const { attachUser } = await import('../src/middleware/auth.js');
  const { createApp } = await import('../src/server.js');

  closeDb();
  initDatabase();

  let attachUserCalls = 0;
  const countingAttachUser = (req, res, next) => {
    attachUserCalls += 1;
    return attachUser(req, res, next);
  };

  const app = createApp({ attachUserMiddleware: countingAttachUser, assetVersion });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    getDb,
    getAttachUserCalls: () => attachUserCalls,
    resetAttachUserCalls: () => {
      attachUserCalls = 0;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      closeDb();
    },
  };
}

function extractSessionCookie(res) {
  const setCookies = res.headers.getSetCookie?.() || [];
  const raw = setCookies.find((c) => c.startsWith('ps_session=')) || res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

test('Sprint 20: Web App Manifest、PNG 图标、/sw.js 响应头与静态安全规则、/share 落地及 sparks.client_id 幂等', async (t) => {
  const dbPath = makeTempDbPath('suite');
  const ctx = await startTestServer(dbPath, { assetVersion: 'pwa-v20-abc' });

  try {
    await t.test('1. manifest.webmanifest 字段完整，3 张自托管 PNG 图标有效，首页 HTML 正确引入', async () => {
      const manifestPath = path.join(ROOT_DIR, 'public', 'manifest.webmanifest');
      const raw = fs.readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(raw);

      assert.ok(manifest.name && manifest.name.includes('NEON'));
      assert.equal(manifest.short_name, 'NEON');
      assert.equal(manifest.start_url, '/');
      assert.equal(manifest.display, 'standalone');
      assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
      assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);

      // 校验 192 / 512 / maskable 图标声明及真实 PNG 文件头魔数
      assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);
      const has192 = manifest.icons.some((i) => i.sizes === '192x192' && i.type === 'image/png');
      const has512 = manifest.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png');
      const hasMaskable = manifest.icons.some(
        (i) => String(i.purpose || '').includes('maskable') && i.type === 'image/png'
      );
      assert.equal(has192, true);
      assert.equal(has512, true);
      assert.equal(hasMaskable, true);

      const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      for (const icon of manifest.icons) {
        assert.ok(icon.src.startsWith('/icons/'), `图标应为自托管路径: ${icon.src}`);
        const abs = path.join(ROOT_DIR, 'public', icon.src.replace(/^\/+/, ''));
        assert.equal(fs.existsSync(abs), true, `图标文件不存在: ${abs}`);
        const head = fs.readFileSync(abs).subarray(0, 8);
        assert.deepEqual(head, pngSig, `非合法 PNG 文件头: ${icon.src}`);
      }

      // 校验 shortcuts 与 share_target
      assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 3);
      const shortcutUrls = manifest.shortcuts.map((s) => s.url);
      assert.ok(shortcutUrls.includes('/#sparks'));
      assert.ok(shortcutUrls.includes('/#arcade'));
      assert.ok(shortcutUrls.includes('/#today'));

      assert.equal(manifest.share_target?.action, '/share');
      assert.equal(manifest.share_target?.method, 'GET');
      assert.equal(manifest.share_target?.params?.title, 'title');
      assert.equal(manifest.share_target?.params?.text, 'text');
      assert.equal(manifest.share_target?.params?.url, 'url');

      // HTTP 校验 manifest Content-Type 与首页引用标签
      const mRes = await fetch(`${ctx.baseUrl}/manifest.webmanifest`);
      assert.equal(mRes.status, 200);
      assert.match(mRes.headers.get('content-type') || '', /application\/manifest\+json/i);

      const hRes = await fetch(`${ctx.baseUrl}/`);
      assert.equal(hRes.status, 200);
      const html = await hRes.text();
      assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'));
      assert.ok(html.includes('rel="apple-touch-icon"'));
      assert.ok(html.includes('name="theme-color"'));
    });

    await t.test('2. /sw.js 响应头含 no-cache 与 Service-Worker-Allowed: /，注入版本号且不触发鉴权', async () => {
      ctx.resetAttachUserCalls();
      const swRes = await fetch(`${ctx.baseUrl}/sw.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get('cache-control'), 'no-cache');
      assert.equal(swRes.headers.get('service-worker-allowed'), '/');
      assert.match(swRes.headers.get('content-type') || '', /javascript/i);
      assert.equal(ctx.getAttachUserCalls(), 0, '/sw.js 不应经过 attachUser');

      const swText = await swRes.text();
      assert.equal(swText.includes('__ASSET_VERSION__'), false, '占位符 __ASSET_VERSION__ 必须已被替换为真实版本号');
      assert.ok(swText.includes('pwa-v20-abc'), 'SW 源码必须包含运行时 ASSET_VERSION');
    });

    await t.test('3. public/sw.js 源码静态安全校验（零 Workbox、不缓存 /api 与 draft-*、不改写 /play CSP）', async () => {
      const swSource = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');

      // 禁止引入 Workbox
      assert.equal(/workbox/i.test(swSource.replace(/\/\*[\s\S]*?\*\//g, '')), false, '不得引入 Workbox');

      // 必须声明绝不缓存的路径与守卫
      for (const guard of ["'/api/'", "'/media/'", "'/w/'", "'/g/'", "'/o/'", 'text/event-stream', 'draft-']) {
        assert.ok(swSource.includes(guard), `SW 源码缺少必选跳过缓存守卫: ${guard}`);
      }
      assert.ok(swSource.includes('shouldBypassCache'), 'SW 必须有统一跳过缓存守卫函数');
      assert.ok(swSource.includes('SKIP_WAITING'), 'SW 必须由用户消息触发 SKIP_WAITING');

      // 确认 install 监听里没有无条件 self.skipWaiting()
      const installBlockMatch = swSource.match(/addEventListener\('install'[\s\S]*?\}\);/);
      assert.ok(installBlockMatch, '应存在 install 监听器');
      assert.equal(installBlockMatch[0].includes('skipWaiting'), false, 'install 中不得自动调用 skipWaiting');

      // 确认缓存 /play 游戏时使用 res.clone() 原样存储，绝不重建 new Response 改写 CSP
      const gameCacheBlock = swSource.match(/isOfflineGameAsset\(url\.pathname\)[\s\S]*?return;\s*\}/);
      assert.ok(gameCacheBlock, '应存在已发布单机游戏缓存分支');
      assert.ok(gameCacheBlock[0].includes('netRes.clone()'), '游戏缓存必须原样 clone() 响应');
      assert.equal(gameCacheBlock[0].includes('new Response'), false, '严禁在游戏缓存分支重建 Response 改写安全头');
      assert.equal(/Content-Security-Policy/i.test(swSource), false, 'SW 不得触碰或改写 CSP 响应头');
    });

    await t.test('4. GET /share 返回 200 SPA HTML 且零内联脚本', async () => {
      const res = await fetch(
        `${ctx.baseUrl}/share?title=${encodeURIComponent('分享测试')}&text=${encodeURIComponent('离线灵感内容')}&url=${encodeURIComponent('https://example.com/a')}`
      );
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes('id="shareSparkModal"'));
      // 严禁内联脚本（只允许带 src= 的外链 script）
      const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || [];
      assert.equal(inlineScripts.length, 0, '页面不得出现内联 <script>');
    });

    await t.test('5. POST /api/sparks 支持 client_id 幂等（同用户去重、跨用户隔离、非法格式拒绝）', async () => {
      // 注册两个正式测试用户
      const regA = await fetch(`${ctx.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'pwa_user_a', nickname: '玩家A', password: 'Password123!' }),
      });
      assert.equal(regA.status, 201);
      const cookieA = extractSessionCookie(regA);

      const regB = await fetch(`${ctx.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'pwa_user_b', nickname: '玩家B', password: 'Password123!' }),
      });
      assert.equal(regB.status, 201);
      const cookieB = extractSessionCookie(regB);

      const cid = 'spk_offline_idempotent_001';

      // 首次提交 -> 201
      const r1 = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '断网时写下的第一条灵感 #PWA', color: 'cyan', client_id: cid }),
      });
      assert.equal(r1.status, 201);
      const j1 = await r1.json();
      assert.equal(j1.deduplicated, false);
      assert.equal(j1.spark.client_id, cid);

      // 重复补交相同 client_id -> 200 幂等返回同一条记录
      const r2 = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '断网时写下的第一条灵感 #PWA', color: 'cyan', client_id: cid }),
      });
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.deduplicated, true);
      assert.equal(j2.spark.id, j1.spark.id);

      // 确认数据库内玩家 A 确实只有 1 条记录
      const db = ctx.getDb();
      const cntA = db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ? AND client_id = ?').get(j1.spark.user_id, cid).c;
      assert.equal(cntA, 1);

      // 玩家 B 使用相同 client_id 不受玩家 A 影响 -> 201
      const rB = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieB },
        body: JSON.stringify({ content: '玩家 B 的离线灵感', color: 'green', client_id: cid }),
      });
      assert.equal(rB.status, 201);
      const jB = await rB.json();
      assert.notEqual(jB.spark.id, j1.spark.id);

      // 非法 client_id 返回 400
      const rBad = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '测试非法 ID', client_id: 'bad id with spaces / <script>' }),
      });
      assert.equal(rBad.status, 400);

      // 不带 client_id 可正常连续创建多条
      const rNoCid1 = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '普通在线灵感 1' }),
      });
      const rNoCid2 = await fetch(`${ctx.baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '普通在线灵感 2' }),
      });
      assert.equal(rNoCid1.status, 201);
      assert.equal(rNoCid2.status, 201);
    });
  } finally {
    await ctx.close();
    cleanupDb(dbPath);
  }
});
