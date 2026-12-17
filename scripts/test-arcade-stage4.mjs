/**
 * 游戏厅 NEON ARCADE 阶段 4 站长游戏仓库全链路自动化验收测试（Node 24 node:test）
 *
 * 完整覆盖阶段 4 验收流程：
 *  1. 生成新游戏提示词（buildNewGamePrompt）与迭代修改提示词（buildIterationPrompt）契约验证
 *  2. 站长实时 Slug 查重（/api/arcade/check-slug）与权限拦截
 *  3. 粘贴含 2 条 warn 的 Gemini 游戏代码 → 体检报告返回 2 条 warn 且允许发布 → draft-<token> 沙箱试玩
 *  4. 截取/上传封面（POST /cover）→ 发布 v1 → 上传 v2 → 读取源码对比（GET /versions/:v/source）→ 切换 v2 → 回滚到 v1
 *  5. 严格验证访客在草稿期、v2 未上线期、回滚后始终只能看到当前已发布版本，且无法访问站长源码接口
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-s4-'));
const tmpDbPath = path.join(tmpDir, 'arcade-s4.db');
process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'arcade-stage4-secret-0123456789abcdef';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.NODE_ENV = 'test';

const express = (await import('express')).default;
const { ROOT_DIR } = await import('../src/config.js');
const { initDatabase } = await import('../src/db/init.js');
const { closeDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const { default: arcadeRoutes, arcadePlayRouter } = await import('../src/routes/arcade.js');
const { UPLOADED_GAMES_DIR } = await import('../src/utils/arcade.js');
const { buildNewGamePrompt, buildIterationPrompt, LINT_FIX_SUGGESTIONS } = await import(
  '../public/js/modules/arcade-prompts.js'
);

const TEST_SLUG = `qa-studio-${Date.now().toString(36).slice(-6)}`;
// 最小合法 1x1 透明 PNG
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function createClient(baseUrl) {
  let cookie = '';
  async function req(method, urlPath, bodyObj) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (bodyObj !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      redirect: 'manual',
    });
    const sc = resp.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await resp.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { status: resp.status, headers: resp.headers, data, text };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, b) => req('POST', p, b),
    put: (p, b) => req('PUT', p, b),
    del: (p) => req('DELETE', p),
  };
}

let server;
let baseUrl;
let guestClient;
let adminClient;
let uploadedCoverRel = '';

test.before(async () => {
  initDatabase();
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use(attachUser);
  app.use('/api/auth', authRoutes);
  app.use('/api/arcade', arcadeRoutes);
  app.use('/play', arcadePlayRouter);
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  guestClient = createClient(baseUrl);
  adminClient = createClient(baseUrl);

  const loginRes = await adminClient.post('/api/auth/login', {
    username: 'admin',
    password: 'admin-password-123',
  });
  assert.equal(loginRes.status, 200);
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(path.join(UPLOADED_GAMES_DIR, TEST_SLUG), { recursive: true, force: true });
  if (uploadedCoverRel && uploadedCoverRel.startsWith('/uploads/')) {
    const coverDisk = path.join(ROOT_DIR, 'data', uploadedCoverRel.replace(/^\/+/, ''));
    fs.rmSync(coverDisk, { force: true });
  }
});

test('1. 提示词生成器：新游戏提示词与迭代修改提示词包含完整规范与源码上下文', () => {
  const newPrompt = buildNewGamePrompt({
    title: '霓虹打砖块',
    slug: TEST_SLUG,
    summary: '接住赛博能量球击碎全部霓虹砖块',
    genre: 'arcade',
    aspect: '16:9',
    players: '1',
    supports_touch: true,
    score_label: '分数',
    score_order: 'desc',
    score_max: 99999,
    controls: [{ keys: '←→', desc: '移动挡板' }],
  });

  assert.match(newPrompt, /霓虹打砖块/);
  assert.match(newPrompt, /\/games\/_sdk\/neon-game-sdk\.js/);
  assert.match(newPrompt, /NeonGame\.ready/);
  assert.match(newPrompt, /--ng-primary/);
  assert.match(newPrompt, /←→（移动挡板）/);
  assert.ok(LINT_FIX_SUGGESTIONS.OPAQUE_STORAGE);
  assert.ok(LINT_FIX_SUGGESTIONS.BLOCKED_DIALOG);

  const iterPrompt = buildIterationPrompt({
    game: {
      slug: TEST_SLUG,
      title: '霓虹打砖块',
      genre: 'arcade',
      aspect: '16:9',
      supports_touch: 1,
      players: '1',
      score_label: '分数',
      score_order: 'desc',
      score_max: 99999,
      controls: [{ keys: '←→', desc: '移动挡板' }],
    },
    versionRecord: {
      version: 1,
      lint: {
        errors: [],
        warnings: [
          { code: 'OPAQUE_STORAGE', message: '检测到 localStorage' },
          { code: 'BLOCKED_DIALOG', message: '检测到 alert' },
        ],
      },
    },
    htmlSource: '<!DOCTYPE html><html><body>v1</body></html>',
  });

  assert.match(iterPrompt, /我希望修改的内容/);
  assert.match(iterPrompt, /OPAQUE_STORAGE/);
  assert.match(iterPrompt, /BLOCKED_DIALOG/);
  assert.match(iterPrompt, /```html[\s\S]*<!DOCTYPE html><html><body>v1<\/body><\/html>[\s\S]*```/);
  assert.match(iterPrompt, /changelog/);
});

test('2. 站长游戏仓库全生命周期：查重 → 粘贴含2条warn代码 → 沙箱试玩 → 封面 → 发布v1 → 上传v2 → 源码对比 → 回滚v1（访客隔离）', async () => {
  // 2.1 访客无法调用查重接口
  const guestCheck = await guestClient.get(`/api/arcade/check-slug?slug=${TEST_SLUG}`);
  assert.ok(guestCheck.status === 401 || guestCheck.status === 403);

  // 2.2 站长实时查重
  const badSlug = await adminClient.get('/api/arcade/check-slug?slug=A_BAD');
  assert.equal(badSlug.status, 200);
  assert.equal(badSlug.data.available, false);

  const okSlug = await adminClient.get(`/api/arcade/check-slug?slug=${TEST_SLUG}`);
  assert.equal(okSlug.status, 200);
  assert.equal(okSlug.data.available, true);

  // 2.3 新建草稿机台
  const createRes = await adminClient.post('/api/arcade/games', {
    slug: TEST_SLUG,
    title: '霓虹打砖块 QA',
    summary: '阶段 4 自动化验收样机',
    genre: 'arcade',
    aspect: '16:9',
    supports_touch: true,
    players: '1',
    score_label: '分数',
    score_order: 'desc',
    score_max: 50000,
    controls: [
      { keys: '←→', desc: '移动挡板' },
      { keys: 'Space', desc: '发射能量球' },
    ],
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.data.game.status, 'draft');

  // 重复 slug 查重应返回不可用
  const dupSlug = await adminClient.get(`/api/arcade/check-slug?slug=${TEST_SLUG}`);
  assert.equal(dupSlug.data.available, false);

  // 访客不可见草稿机台
  const guestDraftDetail = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestDraftDetail.status, 404);

  // 2.4 粘贴含 2 条 warn 的 v1 代码（localStorage + alert）
  const v1Html = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>Breaker v1</title></head>
<body>
  <canvas id="c" width="640" height="360"></canvas>
  <script src="/games/_sdk/neon-game-sdk.js"></script>
  <script>
    // V1_MARKER_STUDIO_TEST
    const oldBest = localStorage.getItem('best');
    function debugTip() { alert('warn test'); }
    requestAnimationFrame(() => {});
    window.NeonGame && window.NeonGame.ready({ title: 'Breaker v1', version: '1.0.0' });
  </script>
</body>
</html>`;

  const v1Res = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/versions`, {
    html: v1Html,
    changelog: '初始版本 v1（含 2 条 warn 待后续优化）',
    gen_prompt: '测试生成提示词 v1',
  });
  assert.equal(v1Res.status, 201);
  assert.equal(v1Res.data.version, 1);
  assert.equal(v1Res.data.lint.ok, true);
  assert.equal(v1Res.data.lint.errors.length, 0);
  assert.equal(v1Res.data.lint.warnings.length, 2);
  const warnCodes = v1Res.data.lint.warnings.map((w) => w.code).sort();
  assert.deepEqual(warnCodes, ['BLOCKED_DIALOG', 'OPAQUE_STORAGE']);

  // 2.5 通过 draft-<token> 沙箱试玩
  const previewRes = await guestClient.get(v1Res.data.previewUrl);
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get('cache-control'), 'no-store');
  assert.match(previewRes.text, /V1_MARKER_STUDIO_TEST/);

  // 访客在大厅列表和详情中仍然看不到未发布游戏
  const guestStillHidden = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestStillHidden.status, 404);

  // 2.6 截取/上传封面
  const coverRes = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/cover`, {
    imageData: TINY_PNG_DATA_URL,
  });
  assert.equal(coverRes.status, 200);
  assert.match(coverRes.data.cover_url, /^\/uploads\//);
  uploadedCoverRel = coverRes.data.cover_url;

  // 2.7 发布 v1 上线
  const pubV1 = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/publish`, { version: 1 });
  assert.equal(pubV1.status, 200);
  assert.equal(pubV1.data.game.status, 'published');
  assert.equal(pubV1.data.game.current_version, 1);

  // 访客可见 v1 且可游玩
  const guestV1 = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestV1.status, 200);
  assert.equal(guestV1.data.game.current_version, 1);
  assert.equal(guestV1.data.playUrl, `/play/${TEST_SLUG}/v1/`);

  const playV1 = await guestClient.get(`/play/${TEST_SLUG}/v1/`);
  assert.equal(playV1.status, 200);
  assert.match(playV1.text, /V1_MARKER_STUDIO_TEST/);

  // 2.8 上传 v2（已修复 2 条 warn，变为 0 warn），但尚未切换线上版本
  const v2Html = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>Breaker v2</title></head>
<body>
  <canvas id="c" width="640" height="360"></canvas>
  <script src="/games/_sdk/neon-game-sdk.js"></script>
  <script>
    // V2_MARKER_STUDIO_CLEAN
    requestAnimationFrame(() => {});
    window.NeonGame && window.NeonGame.ready({ title: 'Breaker v2', version: '2.0.0' });
  </script>
</body>
</html>`;

  const v2Res = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/versions`, {
    html: v2Html,
    changelog: 'v2：移除 localStorage 与 alert，体检全绿',
  });
  assert.equal(v2Res.status, 201);
  assert.equal(v2Res.data.version, 2);
  assert.equal(v2Res.data.lint.warnings.length, 0);

  // 关键隔离：v2 上传后未发布前，访客看到的依然是 v1！
  const guestBeforeV2Pub = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestBeforeV2Pub.status, 200);
  assert.equal(guestBeforeV2Pub.data.game.current_version, 1);
  assert.equal(guestBeforeV2Pub.data.playUrl, `/play/${TEST_SLUG}/v1/`);

  // 2.9 源码读取接口（供逐行 Diff 和生成迭代提示词使用）
  const guestSrc = await guestClient.get(`/api/arcade/games/${TEST_SLUG}/versions/1/source`);
  assert.ok(guestSrc.status === 401 || guestSrc.status === 403);

  const adminSrc1 = await adminClient.get(`/api/arcade/games/${TEST_SLUG}/versions/1/source`);
  const adminSrc2 = await adminClient.get(`/api/arcade/games/${TEST_SLUG}/versions/2/source`);
  assert.equal(adminSrc1.status, 200);
  assert.equal(adminSrc2.status, 200);
  assert.equal(adminSrc1.data.html, v1Html);
  assert.equal(adminSrc2.data.html, v2Html);

  // 2.10 将 v2 设为线上版本 → 再回滚到 v1
  const pubV2 = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/publish`, { version: 2 });
  assert.equal(pubV2.status, 200);
  assert.equal(pubV2.data.game.current_version, 2);

  const guestOnV2 = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestOnV2.data.game.current_version, 2);
  const playV2 = await guestClient.get(`/play/${TEST_SLUG}/v2/`);
  assert.equal(playV2.status, 200);
  assert.match(playV2.text, /V2_MARKER_STUDIO_CLEAN/);

  const rbV1 = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/rollback`, { version: 1 });
  assert.equal(rbV1.status, 200);
  assert.equal(rbV1.data.game.current_version, 1);

  // 访客立即回到 v1
  const guestBackV1 = await guestClient.get(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(guestBackV1.status, 200);
  assert.equal(guestBackV1.data.game.current_version, 1);
  assert.equal(guestBackV1.data.playUrl, `/play/${TEST_SLUG}/v1/`);
});
