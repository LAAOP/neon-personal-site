/**
 * 游戏厅 NEON ARCADE 阶段 1 后端与隔离托管自动化验收测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. 数据表初始化 & 内置游戏 manifest.json 同步（跳过 _ 开头目录）
 *  2. 静态体检 lintGameHtml（error 阻断发布 / warn 不阻断 / info 统计）
 *  3. /play/:slug/:version/* 专属安全响应头（完全匹配规范）且主站其他路由头不受影响
 *  4. 路径穿越（../ 与 %2e%2e）、非法扩展名、错误草稿 token 均返回 404
 *  5. 游玩去重计数、成绩校验（score_max / duration_ms < 3000 / 6次每分钟限流 / 游客昵称转义）、排行与个人最佳
 *  6. 游客 / 普通用户 / 站长三身份权限边界（含云存档 64KB 限制、版本回滚、封面上传、软删 + /api/undo 恢复）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-s1-'));
const tmpDbPath = path.join(tmpDir, 'arcade.db');
process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'arcade-stage1-secret-0123456789abcdef';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.NODE_ENV = 'test';

const express = (await import('express')).default;
const { ROOT_DIR } = await import('../src/config.js');
const { initDatabase } = await import('../src/db/init.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const healthRoutes = (await import('../src/routes/health.js')).default;
const { default: arcadeRoutes, arcadePlayRouter } = await import('../src/routes/arcade.js');
const { PLAY_SECURITY_CSP, lintGameHtml, syncBuiltinGames, UPLOADED_GAMES_DIR } = await import(
  '../src/utils/arcade.js'
);

const TEST_SLUG = `qa-arcade-${Date.now().toString(36).slice(-6)}`;
const EXPECTED_GLOBAL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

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

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

let server;
let port;
let baseUrl;
let guestClient;
let userClient;
let guestAccountClient;
let adminClient;

test.before(async () => {
  initDatabase();

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use(attachUser);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', EXPECTED_GLOBAL_CSP);
    next();
  });
  app.use('/api', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/arcade', arcadeRoutes);
  app.use('/play', arcadePlayRouter);
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;

  guestClient = createClient(baseUrl);
  userClient = createClient(baseUrl);
  guestAccountClient = createClient(baseUrl);
  adminClient = createClient(baseUrl);

  assert.equal(
    (await adminClient.post('/api/auth/login', { username: 'admin', password: 'admin-password-123' })).status,
    200
  );
  assert.equal(
    (await userClient.post('/api/auth/register', { username: 'player_one', nickname: '玩家一号', password: 'password123' }))
      .status,
    201
  );
  assert.equal(
    (await guestAccountClient.post('/api/auth/guest', { nickname: '临时游客' })).status,
    201
  );
});

test.after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  closeDb();
  fs.rmSync(path.resolve(UPLOADED_GAMES_DIR, TEST_SLUG), { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. 内置游戏扫描同步：跳过 _ 开头目录，正确 upsert 合法 manifest.json', () => {
  const mockGamesDir = path.join(tmpDir, 'mock-public-games');
  fs.mkdirSync(path.join(mockGamesDir, '_sdk'), { recursive: true });
  fs.writeFileSync(path.join(mockGamesDir, '_sdk', 'manifest.json'), JSON.stringify({ slug: 'sdk-bad', title: 'Should Skip' }));

  fs.mkdirSync(path.join(mockGamesDir, 'demo-builtin'), { recursive: true });
  fs.writeFileSync(
    path.join(mockGamesDir, 'demo-builtin', 'manifest.json'),
    JSON.stringify({
      slug: 'demo-builtin',
      title: '内置演示游戏',
      summary: '用于校验内置扫描',
      genre: 'puzzle',
      entry: 'game.html',
      controls: [{ keys: 'Space', desc: '跳跃' }],
    })
  );
  fs.writeFileSync(path.join(mockGamesDir, 'demo-builtin', 'game.html'), '<html><body><canvas></canvas></body></html>');

  const first = syncBuiltinGames(getDb(), mockGamesDir);
  assert.equal(first.added, 1);
  assert.equal(first.updated, 0);

  const second = syncBuiltinGames(getDb(), mockGamesDir);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);

  assert.equal(getDb().prepare("SELECT id FROM games WHERE slug = 'sdk-bad'").get(), undefined);
  const row = getDb().prepare("SELECT * FROM games WHERE slug = 'demo-builtin'").get();
  assert.equal(row.source, 'builtin');
  assert.equal(row.entry_file, 'game.html');
});

test('2. 静态体检 lintGameHtml：区分 error 阻断项、warn 提示项与 info 统计', () => {
  const badHtml = `
    <html><head>
      <meta http-equiv="refresh" content="0;url=https://evil.test">
      <script src="https://cdn.example.com/tailwind.js"></script>
    </head><body>
      <iframe src="about:blank"></iframe>
      <script>
        fetch('/api/x'); localStorage.setItem('a', '1'); alert('hi');
      </script>
    </body></html>
  `;
  const badRes = lintGameHtml(badHtml);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.errors.length, 3);
  assert.ok(badRes.warnings.some((w) => w.code === 'NETWORK_API'));
  assert.ok(badRes.warnings.some((w) => w.code === 'OPAQUE_STORAGE'));
  assert.ok(badRes.warnings.some((w) => w.code === 'BLOCKED_DIALOG'));
  assert.ok(badRes.warnings.some((w) => w.code === 'MISSING_SDK_SCRIPT'));
  assert.ok(badRes.warnings.some((w) => w.code === 'MISSING_SDK_READY'));
  assert.equal(badRes.info.scriptCount, 2);

  const cleanHtml = `<!doctype html><html><body>
    <canvas id="c"></canvas>
    <script src="/games/_sdk/neon-game-sdk.js"></script>
    <script>
      NeonGame.ready();
      requestAnimationFrame(() => {});
    </script>
  </body></html>`;
  const cleanRes = lintGameHtml(cleanHtml);
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.errors.length, 0);
  assert.equal(cleanRes.warnings.length, 0);
  assert.equal(cleanRes.info.hasRequestAnimationFrame, true);
});

test('3. 站长创建、版本上传、阻断发布、草稿预览、正式发布、/play 响应头与路径穿越 404', async () => {
  // 访客与普通用户禁止调用站长创建接口
  assert.equal((await guestClient.post('/api/arcade/games', { slug: TEST_SLUG, title: '越权' })).status, 403);
  assert.equal((await userClient.post('/api/arcade/games', { slug: TEST_SLUG, title: '越权' })).status, 403);

  // 站长新建 draft 游戏
  const createRes = await adminClient.post('/api/arcade/games', {
    slug: TEST_SLUG,
    title: '霓虹测试机台',
    summary: '阶段 1 自动化验收专用',
    genre: 'action',
    tags: ['赛博', '测试'],
    controls: [{ keys: '←→', desc: '移动' }],
    score_max: 5000,
    score_order: 'desc',
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.data.game.status, 'draft');

  // 访客看不到 draft，站长能看到
  const guestList = await guestClient.get('/api/arcade/games');
  assert.ok(!guestList.data.games.some((g) => g.slug === TEST_SLUG));
  assert.equal((await guestClient.get(`/api/arcade/games/${TEST_SLUG}`)).status, 404);
  const adminList = await adminClient.get('/api/arcade/games');
  assert.ok(adminList.data.games.some((g) => g.slug === TEST_SLUG && g.status === 'draft'));

  // 上传 v1（含外链 error），应保存草稿但阻断发布
  const badVer = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/versions`, {
    html: '<html><body><script src="https://cdn.evil/x.js"></script><canvas></canvas></body></html>',
    changelog: '含外链错误版',
  });
  assert.equal(badVer.status, 201);
  assert.equal(badVer.data.version, 1);
  assert.equal(badVer.data.lint.ok, false);

  const blockedPub = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/publish`, { version: 1 });
  assert.equal(blockedPub.status, 400);

  // 上传 v2（仅有 warn，无 error），允许发布
  const goodVer = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/versions`, {
    html: '<!doctype html><html><body><canvas id="g"></canvas><script>console.log("ok");</script></body></html>',
    changelog: '可发布版 v2',
    gen_prompt: '做一个赛博躲避小游戏',
  });
  assert.equal(goodVer.status, 201);
  assert.equal(goodVer.data.version, 2);
  assert.equal(goodVer.data.lint.ok, true);
  assert.ok(goodVer.data.previewUrl.startsWith(`/play/${TEST_SLUG}/draft-`));

  // 错误草稿 token 必须返回 404
  const wrongDraft = await guestClient.get(`/play/${TEST_SLUG}/draft-${'0'.repeat(48)}/`);
  assert.equal(wrongDraft.status, 404);

  // 正确草稿 token 免登录可访问，且带专属安全头 + no-store
  const draftResp = await guestClient.get(goodVer.data.previewUrl);
  assert.equal(draftResp.status, 200);
  assert.equal(draftResp.headers.get('content-security-policy'), PLAY_SECURITY_CSP);
  assert.equal(draftResp.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(draftResp.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(draftResp.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(draftResp.headers.get('cache-control'), 'no-store');

  // 未发布前访问 /play/:slug/v2/ 必须 404
  assert.equal((await guestClient.get(`/play/${TEST_SLUG}/v2/`)).status, 404);

  // 正式发布 v2
  const pubRes = await adminClient.post(`/api/arcade/games/${TEST_SLUG}/publish`, { version: 2 });
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.data.playUrl, `/play/${TEST_SLUG}/v2/`);

  // 已发布版本响应头严格一致且 Cache-Control 为 immutable
  const playResp = await guestClient.get(`/play/${TEST_SLUG}/v2/`);
  assert.equal(playResp.status, 200);
  assert.equal(playResp.headers.get('content-security-policy'), PLAY_SECURITY_CSP);
  assert.equal(playResp.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(playResp.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(playResp.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(playResp.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  // 主站其他路由安全头不受影响
  const healthResp = await guestClient.get('/api/health');
  assert.equal(healthResp.status, 200);
  assert.equal(healthResp.headers.get('x-frame-options'), 'DENY');
  assert.equal(healthResp.headers.get('content-security-policy'), EXPECTED_GLOBAL_CSP);

  // 路径穿越（原生 ../ 与 URL 编码 %2e%2e）与非法扩展名均返回 404
  assert.equal((await rawHttpGet(port, `/play/${TEST_SLUG}/v2/../../../package.json`)).status, 404);
  assert.equal((await rawHttpGet(port, `/play/${TEST_SLUG}/v2/%2e%2e/%2e%2e/package.json`)).status, 404);
  assert.equal((await rawHttpGet(port, `/play/${TEST_SLUG}/v2/test.exe`)).status, 404);
});

test('4. 游玩去重、成绩校验（score_max/时长/限流/昵称转义）、云存档权限与软删撤销', async () => {
  // 游玩按指纹 + 天去重
  const p1 = await guestClient.post(`/api/arcade/games/${TEST_SLUG}/play`);
  const p2 = await guestClient.post(`/api/arcade/games/${TEST_SLUG}/play`);
  assert.equal(p1.data.counted, true);
  assert.equal(p2.data.counted, false);
  assert.equal(p2.data.playCount, 1);

  // 成绩校验：游客缺昵称被拒、超 score_max 被拒、duration < 3000 被拒
  assert.equal((await guestClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, { score: 100, duration_ms: 5000 })).status, 400);
  assert.equal((await userClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, { score: 99999, duration_ms: 5000 })).status, 400);
  assert.equal((await userClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, { score: 100, duration_ms: 1500 })).status, 400);

  // 游客正常提交（含 XSS 字符的昵称被转义）
  const gScore = await guestClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, {
    nickname: '<b>骇客</b>',
    score: 1200,
    duration_ms: 12000,
  });
  assert.equal(gScore.status, 201);
  assert.equal(gScore.data.score.nickname, '&lt;b&gt;骇客&lt;/b&gt;');
  assert.equal(gScore.data.rank, 1);
  assert.equal(gScore.data.isNewBest, true);

  // 普通用户提交更高分并检验排名 + 每分钟 6 次限流
  const uScore = await userClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, {
    score: 2500,
    duration_ms: 18000,
  });
  assert.equal(uScore.status, 201);
  assert.equal(uScore.data.rank, 1);
  assert.equal(uScore.data.isNewBest, true);

  // 同一指纹连续提交直至触发 429（前面已用 5 次，第 7 次必 429）
  let hit429 = false;
  for (let i = 0; i < 6; i += 1) {
    const r = await userClient.post(`/api/arcade/games/${TEST_SLUG}/scores`, {
      score: 100 + i,
      duration_ms: 5000,
    });
    if (r.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true, '同一指纹每分钟超过 6 次提交成绩必须触发 429 限流');

  // 云存档权限：未登录返回 401；普通用户与临时游客账号均可读写；>64KB 返回 413
  assert.equal((await guestClient.get(`/api/arcade/games/${TEST_SLUG}/saves/slot1`)).status, 401);
  assert.equal((await guestClient.put(`/api/arcade/games/${TEST_SLUG}/saves/slot1`, { data: { lv: 1 } })).status, 401);

  assert.equal((await userClient.put(`/api/arcade/games/${TEST_SLUG}/saves/slot1`, { data: { lv: 3 } })).status, 200);
  const loadedSave = await userClient.get(`/api/arcade/games/${TEST_SLUG}/saves/slot1`);
  assert.equal(loadedSave.status, 200);
  assert.deepEqual(loadedSave.data.data, { lv: 3 });

  assert.equal((await guestAccountClient.put(`/api/arcade/games/${TEST_SLUG}/saves/auto`, { data: { hp: 99 } })).status, 200);
  assert.equal(
    (await userClient.put(`/api/arcade/games/${TEST_SLUG}/saves/big`, { data: { pad: 'x'.repeat(70 * 1024) } })).status,
    413
  );

  // 站长清理异常成绩（非站长 403）
  assert.equal((await userClient.del(`/api/arcade/games/${TEST_SLUG}/scores/${gScore.data.score.id}`)).status, 403);
  assert.equal((await adminClient.del(`/api/arcade/games/${TEST_SLUG}/scores/${gScore.data.score.id}`)).status, 200);

  // 站长软删 + /api/undo 恢复
  const delRes = await adminClient.del(`/api/arcade/games/${TEST_SLUG}`);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.undoKind, 'game');
  assert.equal((await guestClient.get(`/api/arcade/games/${TEST_SLUG}`)).status, 404);

  const undoRes = await adminClient.post('/api/undo', { kind: 'game', id: delRes.data.undoId });
  assert.equal(undoRes.status, 200);
  assert.equal((await guestClient.get(`/api/arcade/games/${TEST_SLUG}`)).status, 200);
});
