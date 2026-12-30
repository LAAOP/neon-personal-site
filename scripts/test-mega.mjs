import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const TMP_DB = path.join(PROJECT_ROOT, 'data', `test-mega-${process.pid}-${Date.now()}.db`);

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

function walkJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('Sprint 25A: 巨构模块文件存在性、语法检查与全站安全红线审计', () => {
  const requiredFiles = [
    'public/views/mega.html',
    'public/views/mega-overlays.html',
    'public/css/modules/mega.css',
    'public/js/modules/mega/registry.js',
    'public/js/modules/mega/engine.js',
    'public/js/modules/mega/hud.js',
    'public/js/modules/mega/ui.js',
    'public/js/modules/mega/index.js',
    'public/js/modules/mega/scenes/iso-console.js',
    'docs/MEGASTRUCTURE_GUIDE.md',
  ];

  for (const rel of requiredFiles) {
    const full = path.join(PROJECT_ROOT, rel);
    assert.ok(fs.existsSync(full), `缺少必需文件: ${rel}`);
  }

  // 1. 全目录 JS 语法检查与无外链/importmap 红线检查
  const megaJsFiles = walkJsFiles(path.join(PROJECT_ROOT, 'public/js/modules/mega'));
  assert.ok(megaJsFiles.length >= 6, 'mega 模块 JS 文件数应 >= 6');

  for (const file of megaJsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/https?:\/\/[^\s'"]+cdn/i.test(src), `${file} 不得包含外链 CDN`);
    assert.ok(!/from\s+['"]https?:\/\//i.test(src), `${file} 不得使用外链 ESM import`);
    assert.ok(!/<script\b/i.test(src), `${file} 不得包含内联 <script> 标签`);
    assert.ok(!/\bimportmap\b/i.test(src), `${file} 不得使用 importmap`);
    assert.ok(!/\bonclick\s*=/i.test(src), `${file} 不得拼接内联 onclick 事件`);
  }

  // 2. HTML 视图模板：无内联脚本、无 importmap、无外链 CDN、无内联事件、每屏 <= 1 个 .btn-primary
  const lobbyHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'public/views/mega.html'), 'utf8');
  const overlayHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'public/views/mega-overlays.html'), 'utf8');

  for (const [name, html] of [
    ['mega.html', lobbyHtml],
    ['mega-overlays.html', overlayHtml],
  ]) {
    assert.ok(!/<script\b/i.test(html), `${name} 严禁包含 <script>`);
    assert.ok(!/\bimportmap\b/i.test(html), `${name} 严禁包含 importmap`);
    assert.ok(!/https?:\/\//i.test(html), `${name} 严禁包含外链 URL`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${name} 严禁包含内联 on* 事件属性`);
  }

  const lobbyPrimaryBtns = lobbyHtml.match(/\bbtn-primary\b/g) || [];
  const overlayPrimaryBtns = overlayHtml.match(/\bbtn-primary\b/g) || [];
  assert.ok(lobbyPrimaryBtns.length <= 1, `mega.html 每屏最多 1 个实心 .btn-primary，实际 ${lobbyPrimaryBtns.length}`);
  assert.equal(overlayPrimaryBtns.length, 0, 'mega-overlays.html 不应堆叠实心 .btn-primary');

  // 3. CSS 红线：mega.css 必须完全使用语义 CSS 变量，零硬编码十六进制或 rgb/hsl 颜色值
  const megaCss = fs.readFileSync(path.join(PROJECT_ROOT, 'public/css/modules/mega.css'), 'utf8');
  const cssNoComments = megaCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssNoComments), 'mega.css 严禁硬编码十六进制颜色值');
  assert.ok(!/\brgba?\s*\(/i.test(cssNoComments), 'mega.css 严禁硬编码 rgb/rgba 颜色值');
  assert.ok(!/\bhsla?\s*\(/i.test(cssNoComments), 'mega.css 严禁硬编码 hsl/hsla 颜色值');
  assert.ok(megaCss.includes('var(--c-primary)'), 'mega.css 应使用语义变量 --c-primary');
  assert.ok(megaCss.includes("[data-fx='low']") || megaCss.includes('[data-fx="low"]'), 'mega.css 应适配 [data-fx="low"]');
  assert.ok(megaCss.includes('prefers-reduced-motion'), 'mega.css 应适配 prefers-reduced-motion');

  // 4. 全站路由、导航、命令面板与桌宠挂点校验
  const indexHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/app.js'), 'utf8');
  const cmdkJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/cmdk.js'), 'utf8');
  const petJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/pet/index.js'), 'utf8');

  assert.ok(indexHtml.includes('data-nav="mega"'), 'index.html 顶栏陈列菜单应包含 data-nav="mega"');
  assert.ok(indexHtml.includes('id="view-mega"'), 'index.html 应包含 #view-mega 视图挂载点');
  assert.ok(appJs.includes("mega: './modules/mega/index.js'"), 'app.js 应注册 mega 懒加载模块');
  assert.ok(appJs.includes('/css/modules/mega.css'), 'app.js 应注册 mega.css 依赖');
  assert.ok(appJs.includes('/views/mega-overlays.html'), 'app.js 应注册 mega-overlays.html 依赖');
  assert.ok(appJs.includes('leaveMegaIfLoaded'), 'app.js 应在离开 mega 时调用 leaveMegaIfLoaded');
  assert.ok(appJs.includes('megastructure'), 'app.js 应兼容 #megastructure 别名路由');
  assert.ok(cmdkJs.includes('/mega'), 'cmdk.js 应支持 /mega 检索命令');
  assert.ok(petJs.includes('megaStageOverlay') && petJs.includes('mega-stage-open'), 'pet/index.js 应在实验舱打开时缩边避让');
});

test('Sprint 25A: 巨构注册表协议完整性与场景条目校验', async () => {
  const {
    MEGA_SCENES,
    getFeaturedMegaScene,
    getMegaSceneById,
    getOnlineMegaScenes,
    validateMegaRegistry,
  } = await import('../public/js/modules/mega/registry.js');

  const check = validateMegaRegistry(MEGA_SCENES);
  assert.equal(check.ok, true, `注册表校验失败: ${check.errors.join('; ')}`);

  assert.equal(MEGA_SCENES.length, 5, '初始阶段应注册 5 座巨构（1 已上线 + 4 蓝图）');
  const ids = MEGA_SCENES.map((s) => s.id);
  assert.deepEqual(ids, ['iso-console', 'neon-city', 'audio-matrix', 'particle-galaxy', 'glitch-rift']);

  const online = getOnlineMegaScenes();
  assert.equal(online.length, 1, 'Sprint 25A 应落地 1 个已上线验证原型');
  assert.equal(online[0].id, 'iso-console');

  const featured = getFeaturedMegaScene();
  assert.equal(featured?.id, 'iso-console');

  const iso = getMegaSceneById('iso-console');
  assert.ok(iso && typeof iso.loader === 'function', 'iso-console 必须具备 loader 函数');
  const controlKeys = iso.controls.map((c) => c.key);
  assert.deepEqual(controlKeys, ['orbitSpeed', 'ringGlow', 'autoRotate', 'cameraPreset', 'pulseAction']);

  for (const bpId of ['neon-city', 'audio-matrix', 'particle-galaxy', 'glitch-rift']) {
    const bp = getMegaSceneById(bpId);
    assert.equal(bp?.status, 'blueprint', `${bpId} 应为 blueprint 蓝图槽位`);
    assert.equal(bp?.loader, null, `${bpId} 蓝图槽位 loader 应为 null`);
  }
});

test(
  'Sprint 25A: 后端 POST /api/telemetry/pv 放行 mega 与 mega/<sceneId> 路由',
  { skip: !hasNodeSqlite },
  async () => {
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-mega-secret-0123456789abcdef';

    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const {
      flushPendingPageViews,
      normalizePvRoute,
      resetInMemoryPvStateForTest,
    } = await import('../src/routes/telemetry.js');
    const { createApp } = await import('../src/server.js');

    initDatabase();
    resetInMemoryPvStateForTest();

    assert.equal(normalizePvRoute('mega'), 'mega');
    assert.equal(normalizePvRoute('#mega'), 'mega');
    assert.equal(normalizePvRoute('mega/iso-console'), 'mega/iso-console');
    assert.equal(normalizePvRoute('mega/INVALID!@#'), 'mega');

    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const r1 = await fetch(`${base}/api/telemetry/pv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'mega' }),
      });
      assert.equal(r1.status, 202);
      const d1 = await r1.json();
      assert.deepEqual(d1, { ok: true, route: 'mega' });

      const r2 = await fetch(`${base}/api/telemetry/pv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'mega/iso-console' }),
      });
      assert.equal(r2.status, 202);
      const d2 = await r2.json();
      assert.deepEqual(d2, { ok: true, route: 'mega/iso-console' });

      flushPendingPageViews(getDb());
      const rows = getDb()
        .prepare("SELECT route, views, uniques FROM page_views_daily WHERE route LIKE 'mega%' ORDER BY route ASC")
        .all();
      assert.deepEqual(
        rows.map((r) => ({ route: r.route, views: Number(r.views), uniques: Number(r.uniques) })),
        [
          { route: 'mega', views: 1, uniques: 1 },
          { route: 'mega/iso-console', views: 1, uniques: 1 },
        ]
      );
    } finally {
      await new Promise((r) => server.close(r));
      closeDb();
      cleanupDbFiles(TMP_DB);
    }
  }
);
