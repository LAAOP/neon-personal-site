/**
 * 游戏厅 NEON ARCADE Sprint 13 联机开房系统端到端自动化回归测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. 人数约束与 Bot 补位：固定 2 人游戏无视篡改 maxPlayers=6；弹性 2–6 人超界钳位；未满 min_players 无法开局；Bot 补齐后可开局
 *  2. 隐私隔离（斗地主防偷看核心）：3 人房 SSE 实时定向单播隔离 + 分离快照按座位隔离 + 旁观者 privateState=null
 *  3. 重连与房主转移：?afterSeq= 断线补发按座位隐私过滤 + waiting 状态下房主离座自动顺延房主权
 *  4. 安全、限流与沙箱红线：非房主 403、事件 >32KB 返回 413、高频刷事件 429、/play/* CSP connect-src 'none' 零放宽、SDK≤11KB 与 Bridge 零敏感泄露
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-mp-e2e-'));
const tmpDbPath = path.join(tmpDir, 'arcade-mp.db');
process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'arcade-mp-ci-regression-secret-0123456789';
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
const { PLAY_SECURITY_CSP, UPLOADED_GAMES_DIR, syncBuiltinGames } = await import('../src/utils/arcade.js');

const SUFFIX = Date.now().toString(36).slice(-5);
const FIXED2_SLUG = `qa-fixed2-${SUFFIX}`;
const FIXED3_SLUG = `qa-fixed3-${SUFFIX}`;
const FLEX_SLUG = `qa-flex26-${SUFFIX}`;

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
    getCookie: () => cookie,
    get: (p) => req('GET', p),
    post: (p, b) => req('POST', p, b),
    put: (p, b) => req('PUT', p, b),
  };
}

function openSse(port, urlPath, cookie = '', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    let buffer = '';
    const headers = { Accept: 'text/event-stream', ...extraHeaders };
    if (cookie) headers.Cookie = cookie;

    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE 连接失败: HTTP ${res.statusCode}`));
        return;
      }
      res.setEncoding('utf8');
      let settled = false;
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!block || block.startsWith(':')) continue;
          let event = 'message';
          let id = null;
          let dataStr = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('id:')) id = line.slice(3).trim();
            else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          let data = dataStr;
          try {
            data = JSON.parse(dataStr);
          } catch {
            // keep raw
          }
          events.push({ event, id, data });
          if (!settled && event === 'room_state') {
            settled = true;
            resolve({
              events,
              close: () => {
                try {
                  req.destroy();
                } catch {
                  // ignore
                }
              },
            });
          }
        }
      });
    });
    req.on('error', (err) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end();
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let server;
let port;
let baseUrl;
let admin;
let playerA;
let playerB;
let playerC;
let spectator;

const cleanMpHtml = `<!DOCTYPE html>
<html>
<head><script src="/games/_sdk/neon-game-sdk.js"></script></head>
<body>
<script>
  requestAnimationFrame(function(){});
  if (window.NeonGame) {
    window.NeonGame.room.on('state', function(){});
    window.NeonGame.ready({ title: 'MP QA', version: '1.0' });
  }
</script>
</body>
</html>`;

async function createAndPublishGame(meta) {
  const c = await admin.post('/api/arcade/games', meta);
  assert.equal(c.status, 201, `创建游戏失败: ${JSON.stringify(c.data)}`);
  const v = await admin.post(`/api/arcade/games/${meta.slug}/versions`, {
    html: cleanMpHtml,
    changelog: 'CI 联机测试版本',
  });
  assert.equal(v.status, 201);
  assert.equal(v.data.lint.ok, true);
  const p = await admin.post(`/api/arcade/games/${meta.slug}/publish`, { version: 1 });
  assert.equal(p.status, 200);
  return p.data.game;
}

test.before(async () => {
  const db = initDatabase();
  syncBuiltinGames(db);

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
  port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;

  admin = createClient(baseUrl);
  playerA = createClient(baseUrl);
  playerB = createClient(baseUrl);
  playerC = createClient(baseUrl);
  spectator = createClient(baseUrl);

  assert.equal(
    (await admin.post('/api/auth/login', { username: 'admin', password: 'admin-password-123' })).status,
    200
  );
  assert.equal((await playerA.post('/api/auth/guest', { nickname: '房主A' })).status, 201);
  assert.equal((await playerB.post('/api/auth/guest', { nickname: '玩家B' })).status, 201);
  assert.equal((await playerC.post('/api/auth/guest', { nickname: '玩家C' })).status, 201);
  assert.equal((await spectator.post('/api/auth/guest', { nickname: '旁观者D' })).status, 201);

  await createAndPublishGame({
    slug: FIXED2_SLUG,
    title: '固定双人五子棋测试',
    genre: 'strategy',
    multiplayer_mode: 'both',
    min_players: 2,
    max_players: 2,
    recommended_players: 2,
    fixed_players: 1,
    allow_bot_fill: 1,
  });

  await createAndPublishGame({
    slug: FIXED3_SLUG,
    title: '三人隐藏手牌斗地主测试',
    genre: 'party',
    multiplayer_mode: 'online',
    min_players: 3,
    max_players: 3,
    recommended_players: 3,
    fixed_players: 1,
    allow_bot_fill: 0,
  });

  await createAndPublishGame({
    slug: FLEX_SLUG,
    title: '弹性多人派对测试',
    genre: 'party',
    multiplayer_mode: 'online',
    min_players: 3,
    max_players: 6,
    recommended_players: 4,
    fixed_players: 0,
    allow_bot_fill: 1,
  });
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  for (const slug of [FIXED2_SLUG, FIXED3_SLUG, FLEX_SLUG]) {
    fs.rmSync(path.join(UPLOADED_GAMES_DIR, slug), { recursive: true, force: true });
  }
});

test('1. 人数约束与 Bot 补位：固定2人无法篡改6人、弹性超界钳位、未满 min 不可开局、Bot 补位后可开局', async () => {
  // 1.1 固定 2 人游戏建房传 maxPlayers=6 被服务端无视并强制锁死为 2
  const fixedRes = await playerA.post('/api/arcade/rooms', {
    slug: FIXED2_SLUG,
    maxPlayers: 6,
    allowBotFill: true,
  });
  assert.equal(fixedRes.status, 201);
  assert.equal(fixedRes.data.room.minPlayers, 2);
  assert.equal(fixedRes.data.room.maxPlayers, 2);
  assert.equal(fixedRes.data.room.fixedPlayers, true);

  // 1.2 弹性 3–6 人游戏：超上限 99 钳位到 6，低于下限 1 钳位到 3，缺省用推荐人数 4
  const flexHigh = await playerA.post('/api/arcade/rooms', { slug: FLEX_SLUG, maxPlayers: 99 });
  assert.equal(flexHigh.status, 201);
  assert.equal(flexHigh.data.room.maxPlayers, 6);

  const flexLow = await playerA.post('/api/arcade/rooms', { slug: FLEX_SLUG, maxPlayers: 1 });
  assert.equal(flexLow.status, 201);
  assert.equal(flexLow.data.room.maxPlayers, 3);

  const flexDef = await playerA.post('/api/arcade/rooms', { slug: FLEX_SLUG, allowBotFill: true });
  assert.equal(flexDef.status, 201);
  assert.equal(flexDef.data.room.maxPlayers, 4);
  const flexCode = flexDef.data.room.code;

  // 1.3 未满 min_players (3) 无法开局（目前仅房主 1 人）
  const startTooFew = await playerA.post(`/api/arcade/rooms/${flexCode}/start`, {});
  assert.equal(startTooFew.status, 400);

  // 添加 1 个 Bot 仍仅 2 人，依然不能开局
  assert.equal((await playerA.post(`/api/arcade/rooms/${flexCode}/bots`, { action: 'add' })).status, 200);
  assert.equal((await playerA.post(`/api/arcade/rooms/${flexCode}/start`, {})).status, 400);

  // 再添加 1 个 Bot 凑足 min_players=3 后可以成功开局
  assert.equal((await playerA.post(`/api/arcade/rooms/${flexCode}/bots`, { action: 'add' })).status, 200);
  const startOk = await playerA.post(`/api/arcade/rooms/${flexCode}/start`, {});
  assert.equal(startOk.status, 200);
  assert.equal(startOk.data.room.status, 'playing');
  assert.equal(startOk.data.room.seats.filter((s) => s.isBot).length, 2);
});

test('2. 隐私隔离（斗地主防偷看）：SSE 定向私发手牌与分离快照按座位严格隔离', async () => {
  const createRes = await playerA.post('/api/arcade/rooms', { slug: FIXED3_SLUG });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;

  assert.equal((await playerB.post(`/api/arcade/rooms/${code}/join`, {})).data.room.mySeat, 1);
  assert.equal((await playerC.post(`/api/arcade/rooms/${code}/join`, {})).data.room.mySeat, 2);
  assert.equal((await playerB.post(`/api/arcade/rooms/${code}/ready`, { ready: true })).status, 200);
  assert.equal((await playerC.post(`/api/arcade/rooms/${code}/ready`, { ready: true })).status, 200);
  assert.equal((await playerA.post(`/api/arcade/rooms/${code}/start`, {})).status, 200);

  const sse0 = await openSse(port, `/api/arcade/rooms/${code}/stream`, playerA.getCookie());
  const sse1 = await openSse(port, `/api/arcade/rooms/${code}/stream`, playerB.getCookie());
  const sse2 = await openSse(port, `/api/arcade/rooms/${code}/stream`, playerC.getCookie());
  const sseSpec = await openSse(port, `/api/arcade/rooms/${code}/stream`, spectator.getCookie());

  try {
    // 房主发公开事件（seq=1）与仅发给 Seat 1 的私密手牌（seq=2）
    const pubEv = await playerA.post(`/api/arcade/rooms/${code}/event`, {
      type: 'round_notice',
      data: { phase: 'deal' },
      targetSeat: null,
    });
    assert.equal(pubEv.status, 201);

    const privEv = await playerA.post(`/api/arcade/rooms/${code}/event`, {
      type: 'deal_hand',
      data: { cards: ['K♠', 'JOKER-RED'] },
      targetSeat: 1,
    });
    assert.equal(privEv.status, 201);
    assert.equal(privEv.data.event.fromSeat, 0);

    await wait(120);

    const gameEventsOf = (s) => s.events.filter((e) => e.event === 'game_event');
    assert.equal(gameEventsOf(sse1).length, 2, 'Seat 1 应收到公开事件 + 自己的私密手牌');
    assert.deepEqual(gameEventsOf(sse1)[1].data.data.cards, ['K♠', 'JOKER-RED']);

    assert.equal(gameEventsOf(sse2).length, 1, 'Seat 2 绝不能收到 Seat 1 的私密手牌');
    assert.equal(gameEventsOf(sseSpec).length, 1, '旁观者绝不能收到任何私密手牌');
    assert.ok(!JSON.stringify(sse2.events).includes('JOKER-RED'));
    assert.ok(!JSON.stringify(sseSpec.events).includes('JOKER-RED'));

    // 房主写入分离快照
    const snapRes = await playerA.put(`/api/arcade/rooms/${code}/snapshot`, {
      publicState: { turn: 1 },
      privateStates: { '0': ['A'], '1': ['K'], '2': ['Q'] },
    });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.data.version, 1);

    // Seat 1 拉取房间详情只拿到 privateState: ["K"]，响应体绝不含 "A" 和 "Q"
    const detailB = await playerB.get(`/api/arcade/rooms/${code}`);
    assert.equal(detailB.status, 200);
    assert.deepEqual(detailB.data.snapshot.publicState, { turn: 1 });
    assert.deepEqual(detailB.data.snapshot.privateState, ['K']);
    const snapStrB = JSON.stringify(detailB.data.snapshot);
    assert.ok(!snapStrB.includes('"A"'), 'Seat 1 快照绝不能含 Seat 0 的手牌 A');
    assert.ok(!snapStrB.includes('"Q"'), 'Seat 1 快照绝不能含 Seat 2 的手牌 Q');

    // 未入座旁观者拿到 privateState: null
    const detailSpec = await spectator.get(`/api/arcade/rooms/${code}`);
    assert.equal(detailSpec.status, 200);
    assert.equal(detailSpec.data.room.mySeat, -1);
    assert.equal(detailSpec.data.snapshot.privateState, null);
    const snapStrSpec = JSON.stringify(detailSpec.data.snapshot);
    assert.ok(!snapStrSpec.includes('"A"') && !snapStrSpec.includes('"K"') && !snapStrSpec.includes('"Q"'));
  } finally {
    sse0.close();
    sse1.close();
    sse2.close();
    sseSpec.close();
  }
});

test('3. 断线重连 afterSeq 隐私补发与房主主动离座自动顺延', async () => {
  // 3.1 afterSeq 补发仅返回公开事件与属于自己的私密事件
  const r1 = await playerA.post('/api/arcade/rooms', { slug: FIXED3_SLUG });
  const code = r1.data.room.code;
  await playerB.post(`/api/arcade/rooms/${code}/join`, {});
  await playerC.post(`/api/arcade/rooms/${code}/join`, {});
  await playerB.post(`/api/arcade/rooms/${code}/ready`, { ready: true });
  await playerC.post(`/api/arcade/rooms/${code}/ready`, { ready: true });
  await playerA.post(`/api/arcade/rooms/${code}/start`, {});

  await playerA.post(`/api/arcade/rooms/${code}/event`, { type: 'e1_pub', data: { n: 1 }, targetSeat: null });
  await playerA.post(`/api/arcade/rooms/${code}/event`, { type: 'e2_priv1', data: { secret: 'FOR-SEAT-1' }, targetSeat: 1 });
  await playerA.post(`/api/arcade/rooms/${code}/event`, { type: 'e3_priv2', data: { secret: 'FOR-SEAT-2' }, targetSeat: 2 });
  await playerA.post(`/api/arcade/rooms/${code}/event`, { type: 'e4_pub', data: { n: 4 }, targetSeat: null });

  const replay1 = await openSse(port, `/api/arcade/rooms/${code}/stream?afterSeq=1`, playerB.getCookie());
  const replay2 = await openSse(port, `/api/arcade/rooms/${code}/stream?afterSeq=1`, playerC.getCookie());
  const replaySpec = await openSse(port, `/api/arcade/rooms/${code}/stream?afterSeq=1`, spectator.getCookie());
  await wait(120);

  try {
    const types1 = replay1.events.filter((e) => e.event === 'game_event').map((e) => e.data.type);
    const types2 = replay2.events.filter((e) => e.event === 'game_event').map((e) => e.data.type);
    const typesSpec = replaySpec.events.filter((e) => e.event === 'game_event').map((e) => e.data.type);

    assert.deepEqual(types1, ['e2_priv1', 'e4_pub']);
    assert.deepEqual(types2, ['e3_priv2', 'e4_pub']);
    assert.deepEqual(typesSpec, ['e4_pub']);
    assert.ok(!JSON.stringify(replay1.events).includes('FOR-SEAT-2'));
    assert.ok(!JSON.stringify(replay2.events).includes('FOR-SEAT-1'));
  } finally {
    replay1.close();
    replay2.close();
    replaySpec.close();
  }

  // 3.2 waiting 状态下房主主动离开，房主权自动移交给座位号最小的剩余真人玩家
  const r2 = await playerA.post('/api/arcade/rooms', { slug: FLEX_SLUG });
  const code2 = r2.data.room.code;
  await playerB.post(`/api/arcade/rooms/${code2}/join`, {}); // Seat 1
  await playerC.post(`/api/arcade/rooms/${code2}/join`, {}); // Seat 2

  const leaveA = await playerA.post(`/api/arcade/rooms/${code2}/leave`, {});
  assert.equal(leaveA.status, 200);
  assert.equal(leaveA.data.roomClosed, false);

  const afterB = await playerB.get(`/api/arcade/rooms/${code2}`);
  assert.equal(afterB.status, 200);
  assert.equal(afterB.data.room.isHost, true, 'Seat 1 应自动继承房主权');
  assert.equal(afterB.data.room.hostSeat, 1);

  // 其余真人全部离开后房间自动关闭
  await playerB.post(`/api/arcade/rooms/${code2}/leave`, {});
  const leaveLast = await playerC.post(`/api/arcade/rooms/${code2}/leave`, {});
  assert.equal(leaveLast.data.roomClosed, true);
  assert.equal((await playerA.get(`/api/arcade/rooms/${code2}`)).status, 404);
});

test('4. 权限、载荷大小与速率限流、/play CSP 红线及 SDK/Bridge 安全边界', async () => {
  const r = await playerA.post('/api/arcade/rooms', { slug: FIXED2_SLUG, allowBotFill: true });
  const code = r.data.room.code;
  await playerB.post(`/api/arcade/rooms/${code}/join`, {});

  // 4.1 非房主调用 /start、/bots、/snapshot 均返回 403
  assert.equal((await playerB.post(`/api/arcade/rooms/${code}/start`, {})).status, 403);
  assert.equal((await playerB.post(`/api/arcade/rooms/${code}/bots`, { action: 'add' })).status, 403);
  assert.equal((await playerB.put(`/api/arcade/rooms/${code}/snapshot`, { publicState: {} })).status, 403);

  // 4.2 单事件 > 32KB 被 413 拒收
  const oversize = await playerA.post(`/api/arcade/rooms/${code}/event`, {
    type: 'huge_evt',
    data: { pad: 'Z'.repeat(34 * 1024) },
  });
  assert.equal(oversize.status, 413);

  // 4.3 单座位高频刷事件触发 429 限流（上限 15 条/秒）
  let hit429 = false;
  for (let i = 0; i < 18; i += 1) {
    const res = await playerB.post(`/api/arcade/rooms/${code}/event`, { type: 'burst', data: { i } });
    if (res.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true, '单座位超过 15 条/秒应返回 429');

  // 4.4 /play/* 隔离路由 CSP 仍严格保持 connect-src 'none' 未放宽（包含新内置联机样板 neon-gomoku）
  for (const urlPath of [`/play/${FIXED2_SLUG}/v1/`, '/play/neon-gomoku/v1/']) {
    const resp = await spectator.get(urlPath);
    assert.equal(resp.status, 200, `${urlPath} 应可访问`);
    const csp = resp.headers.get('content-security-policy');
    assert.equal(csp, PLAY_SECURITY_CSP);
    assert.match(csp, /connect-src 'none'/);
  }

  // 4.5 SDK v2 体积 ≤ 11KB，且 arcade-bridge.js 下发房间状态绝不泄露 userId/token/email/privateStates
  const sdkPath = path.join(ROOT_DIR, 'public/games/_sdk/neon-game-sdk.js');
  const sdkCode = fs.readFileSync(sdkPath, 'utf8');
  assert.ok(Buffer.byteLength(sdkCode, 'utf8') <= 11 * 1024, 'neon-game-sdk.js 应控制在 11KB 以内');

  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    localStorage: globalThis.localStorage,
  };
  const hostListeners = new Map();
  globalThis.window = {
    addEventListener(t, fn) {
      if (!hostListeners.has(t)) hostListeners.set(t, new Set());
      hostListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      hostListeners.get(t)?.delete(fn);
    },
    matchMedia: () => ({ matches: false }),
    navigator: {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'netrunner', fx: 'normal' }, getAttribute: () => null },
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#00f0ff' });
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

  try {
    const { createGameBridge } = await import('../public/js/modules/arcade-bridge.js');
    const received = [];
    const iframeListeners = new Map();
    const parentProxy = {
      postMessage(data) {
        for (const fn of hostListeners.get('message') || []) fn({ source: iframeWin, data });
      },
    };
    const iframeWin = {
      parent: parentProxy,
      addEventListener(t, fn) {
        if (!iframeListeners.has(t)) iframeListeners.set(t, []);
        iframeListeners.get(t).push(fn);
      },
      postMessage(data) {
        received.push(data);
        for (const fn of iframeListeners.get('message') || []) fn({ source: parentProxy, data });
      },
      matchMedia: () => ({ matches: false }),
      navigator: { maxTouchPoints: 0 },
      console: { info() {}, log() {}, error() {} },
      setTimeout,
      clearTimeout,
      document: { documentElement: { style: { setProperty() {} } }, addEventListener() {}, querySelectorAll: () => [], hidden: false },
    };
    iframeWin.window = iframeWin;
    vm.runInNewContext(sdkCode, iframeWin);

    const bridge = createGameBridge({ contentWindow: iframeWin, src: '/play/neon-gomoku/v1/' }, {
      slug: 'neon-gomoku',
      loadTimeoutMs: 60_000,
      roomController: {
        getRoomInfo: () => ({
          room: {
            code: 'TEST23',
            gameSlug: 'neon-gomoku',
            status: 'playing',
            roundNo: 1,
            mySeat: 0,
            hostSeat: 0,
            isHost: true,
            hostUserId: 777,
            token: 'SECRET-TOK',
            email: 'leak@test.local',
            seats: [{ seatIndex: 0, userId: 777, nickname: '房主', avatarColor: '#00F3FF', ready: true, online: true, isBot: false }],
          },
          snapshot: { version: 1, publicState: { ok: 1 }, privateState: ['A'], privateStates: { '1': ['LEAK'] } },
        }),
      },
    });
    iframeWin.NeonGame.ready({ title: 'MP', version: '1.0' });
    const rawOut = JSON.stringify(received);
    for (const secret of ['userId', 'hostUserId', 'SECRET-TOK', 'leak@test.local', 'privateStates', 'LEAK']) {
      assert.ok(!rawOut.includes(secret), `Bridge 不得向 iframe 泄露敏感字段: ${secret}`);
    }
    bridge.destroy();
  } finally {
    globalThis.window = prevGlobals.window;
    globalThis.document = prevGlobals.document;
    globalThis.getComputedStyle = prevGlobals.getComputedStyle;
    globalThis.MutationObserver = prevGlobals.MutationObserver;
    globalThis.localStorage = prevGlobals.localStorage;
  }
});

test('5. 线上缺陷专项回归：MetaMask 扩展错误过滤、联机不锁死暂停、开局单帧无竞态、hostState 仅房主可见', async () => {
  // 5.1 开局单帧 game_start 携带完整 room/snapshot 且不发冗余 room_state；hostState 仅房主可见
  const createRes = await playerA.post('/api/arcade/rooms', { slug: FIXED2_SLUG });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;
  await playerB.post(`/api/arcade/rooms/${code}/join`, {});
  await playerB.post(`/api/arcade/rooms/${code}/ready`, { ready: true });

  const sseHost = await openSse(port, `/api/arcade/rooms/${code}/stream`, playerA.getCookie());
  const sseGuest = await openSse(port, `/api/arcade/rooms/${code}/stream`, playerB.getCookie());
  await wait(80);

  const beforeHostLen = sseHost.events.length;
  const beforeGuestLen = sseGuest.events.length;
  assert.equal((await playerA.post(`/api/arcade/rooms/${code}/start`, {})).status, 200);
  await wait(120);

  try {
    const newHostEvs = sseHost.events.slice(beforeHostLen);
    const newGuestEvs = sseGuest.events.slice(beforeGuestLen);
    assert.deepEqual(newHostEvs.map((e) => e.event), ['game_start'], '房主开局应只收到单帧 game_start，不产生 room_state 竞态');
    assert.deepEqual(newGuestEvs.map((e) => e.event), ['game_start'], '客机开局应只收到单帧 game_start，不产生 room_state 竞态');
    assert.equal(newHostEvs[0].data.room.status, 'playing');
    assert.equal(newHostEvs[0].data.room.isHost, true);
    assert.equal(newGuestEvs[0].data.room.status, 'playing');
    assert.equal(newGuestEvs[0].data.room.isHost, false);

    // 房主写入含 hostState（全体手牌+牌堆）的分离快照
    const snapRes = await playerA.put(`/api/arcade/rooms/${code}/snapshot`, {
      publicState: { turnSeat: 1, roundNo: 1 },
      privateStates: { '0': { hand: ['H0'] }, '1': { hand: ['H1'] } },
      hostState: { hands: { '0': ['H0'], '1': ['H1'] }, drawPile: ['DECK-SECRET-99'] },
    });
    assert.equal(snapRes.status, 200);

    // 房主刷新后可完整拿到 hostState；非房主与旁观者 hostState 必须为 null 且响应体绝不含 DECK-SECRET-99
    const hostGet = await playerA.get(`/api/arcade/rooms/${code}`);
    assert.deepEqual(hostGet.data.snapshot.hostState, {
      hands: { '0': ['H0'], '1': ['H1'] },
      drawPile: ['DECK-SECRET-99'],
    });

    const guestGet = await playerB.get(`/api/arcade/rooms/${code}`);
    assert.equal(guestGet.data.snapshot.hostState, null);
    assert.deepEqual(guestGet.data.snapshot.privateState, { hand: ['H1'] });
    assert.ok(!guestGet.text.includes('DECK-SECRET-99'), '非房主响应体绝不能泄露 hostState');
    assert.ok(!guestGet.text.includes('H0'), '非房主响应体绝不能泄露房主手牌');

    const specGet = await spectator.get(`/api/arcade/rooms/${code}`);
    assert.equal(specGet.data.snapshot.hostState, null);
    assert.equal(specGet.data.snapshot.privateState, null);
    assert.ok(!specGet.text.includes('DECK-SECRET-99'));
  } finally {
    sseHost.close();
    sseGuest.close();
  }

  // 5.2 MetaMask 扩展噪声错误过滤 & 联机模式切后台不触发 pause（且 pushRoomStart 自动补发 resume）
  const sdkCode = fs.readFileSync(path.join(ROOT_DIR, 'public/games/_sdk/neon-game-sdk.js'), 'utf8');
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    localStorage: globalThis.localStorage,
  };
  const hostListeners = new Map();
  const docListeners = new Map();
  globalThis.window = {
    addEventListener(t, fn) {
      if (!hostListeners.has(t)) hostListeners.set(t, new Set());
      hostListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      hostListeners.get(t)?.delete(fn);
    },
    matchMedia: () => ({ matches: false }),
    navigator: {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'netrunner', fx: 'normal' }, getAttribute: () => null },
    hidden: false,
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      docListeners.get(t)?.delete(fn);
    },
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#00f0ff' });
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

  try {
    const { createGameBridge } = await import('../public/js/modules/arcade-bridge.js');
    const iframeListeners = new Map();
    const iframeDocListeners = new Map();
    const hostErrors = [];
    const parentProxy = {
      postMessage(data) {
        for (const fn of hostListeners.get('message') || []) fn({ source: iframeWin, data });
      },
    };
    const iframeDoc = {
      documentElement: { style: { setProperty() {} } },
      hidden: false,
      addEventListener(t, fn) {
        if (!iframeDocListeners.has(t)) iframeDocListeners.set(t, new Set());
        iframeDocListeners.get(t).add(fn);
      },
      querySelectorAll: () => [],
    };
    const iframeWin = {
      parent: parentProxy,
      addEventListener(t, fn) {
        if (!iframeListeners.has(t)) iframeListeners.set(t, []);
        iframeListeners.get(t).push(fn);
      },
      postMessage(data) {
        for (const fn of iframeListeners.get('message') || []) fn({ source: parentProxy, data });
      },
      matchMedia: () => ({ matches: false }),
      navigator: { maxTouchPoints: 0 },
      console: { info() {}, log() {}, error() {} },
      setTimeout,
      clearTimeout,
      document: iframeDoc,
    };
    iframeWin.window = iframeWin;
    vm.runInNewContext(sdkCode, iframeWin);

    const bridge = createGameBridge({ contentWindow: iframeWin, src: '/play/neon-gomoku/v1/' }, {
      slug: 'neon-gomoku',
      loadTimeoutMs: 60_000,
      onError: (e) => hostErrors.push(e),
      roomController: {
        getRoomInfo: () => ({
          room: { code: 'FIX123', gameSlug: 'neon-gomoku', status: 'waiting', roundNo: 0, mySeat: 0, hostSeat: 0, isHost: true, seats: [] },
          snapshot: { version: 0, publicState: null, privateState: null, hostState: null },
        }),
      },
    });

    let pauseCount = 0;
    let resumeCount = 0;
    iframeWin.NeonGame.on('pause', () => { pauseCount += 1; });
    iframeWin.NeonGame.on('resume', () => { resumeCount += 1; });
    iframeWin.NeonGame.ready({ title: 'MP', version: '1.0' });

    // 联机模式下切后台不触发 pause
    globalThis.document.hidden = true;
    iframeDoc.hidden = true;
    for (const fn of docListeners.get('visibilitychange') || []) fn();
    for (const fn of iframeDocListeners.get('visibilitychange') || []) fn();
    assert.equal(pauseCount, 0, '联机模式下切后台绝不应触发 pause');

    // pushRoomStart 自动派发 resume 解除任何残留暂停
    const beforeResume = resumeCount;
    bridge.pushRoomStart({
      room: { code: 'FIX123', gameSlug: 'neon-gomoku', status: 'playing', roundNo: 1, mySeat: 0, hostSeat: 0, isHost: true, seats: [] },
      snapshot: { version: 0, publicState: null, privateState: null, hostState: null },
    });
    assert.ok(resumeCount > beforeResume, 'pushRoomStart 应自动派发 resume');

    // MetaMask 扩展 rejection 被过滤，正常脚本错误仍正常上报
    for (const fn of iframeListeners.get('unhandledrejection') || []) {
      fn({ reason: new Error('Failed to connect to MetaMask') });
      fn({ reason: new Error('Real game crash') });
    }
    assert.equal(hostErrors.length, 1);
    assert.equal(hostErrors[0].message, 'Real game crash');

    bridge.destroy();
  } finally {
    globalThis.window = prevGlobals.window;
    globalThis.document = prevGlobals.document;
    globalThis.getComputedStyle = prevGlobals.getComputedStyle;
    globalThis.MutationObserver = prevGlobals.MutationObserver;
    globalThis.localStorage = prevGlobals.localStorage;
  }
});

test('6. 空房自动清理、多局系列赛累计积分与每局随机座位洗牌', async () => {
  // 6.1 playing 状态下全员离开自动关闭房间，不在公开列表残留
  const rEmpty = await playerA.post('/api/arcade/rooms', { slug: FIXED2_SLUG });
  assert.equal(rEmpty.status, 201);
  const emptyCode = rEmpty.data.room.code;
  await playerB.post(`/api/arcade/rooms/${emptyCode}/join`, {});
  await playerB.post(`/api/arcade/rooms/${emptyCode}/ready`, { ready: true });
  await playerA.post(`/api/arcade/rooms/${emptyCode}/start`, {});

  const sA = await openSse(port, `/api/arcade/rooms/${emptyCode}/stream`, playerA.getCookie());
  const sB = await openSse(port, `/api/arcade/rooms/${emptyCode}/stream`, playerB.getCookie());
  await wait(80);

  // 房主先离房（玩家B仍在线 -> 保留房间）；随后玩家B也离房（已无在线真人 -> 立即关闭）
  const leave1 = await playerA.post(`/api/arcade/rooms/${emptyCode}/leave`, {});
  assert.equal(leave1.status, 200);
  assert.equal(leave1.data.roomClosed, false);
  sA.close();
  await wait(40);

  const leave2 = await playerB.post(`/api/arcade/rooms/${emptyCode}/leave`, {});
  assert.equal(leave2.status, 200);
  assert.equal(leave2.data.roomClosed, true);
  sB.close();

  assert.equal((await playerA.get(`/api/arcade/rooms/${emptyCode}`)).status, 404);
  const pubListAfterLeave = await spectator.get('/api/arcade/rooms');
  assert.ok(!pubListAfterLeave.data.rooms.some((r) => r.code === emptyCode), '已关闭空房绝不应出现在公开大厅');

  // 6.2 房主直接断开 SSE 后，公开列表立刻隐藏该无活人旧房，且再开新房时自动清理旧房
  const rGhost = await playerA.post('/api/arcade/rooms', { slug: FIXED2_SLUG });
  const ghostCode = rGhost.data.room.code;
  const sGhost = await openSse(port, `/api/arcade/rooms/${ghostCode}/stream`, playerA.getCookie());
  await wait(60);
  sGhost.close();
  await wait(60);

  // 6.3 多局系列赛（2局）+ 随机洗牌座位（shuffleSeats: true）+ 跨换座积分累计 + 新系列赛重置
  const rSeries = await playerA.post('/api/arcade/rooms', {
    slug: FIXED2_SLUG,
    targetRounds: 2,
    shuffleSeats: true,
  });
  assert.equal(rSeries.status, 201);
  assert.equal(rSeries.data.room.targetRounds, 2);
  assert.equal(rSeries.data.room.shuffleSeats, true);
  const seriesCode = rSeries.data.room.code;

  // 开新房时已自动清理房主名下无人在线的旧房 ghostCode
  assert.equal((await playerA.get(`/api/arcade/rooms/${ghostCode}`)).status, 404, '开新房应自动清理房主名下已断线的旧僵尸房');

  await playerB.post(`/api/arcade/rooms/${seriesCode}/join`, {});
  await playerB.post(`/api/arcade/rooms/${seriesCode}/ready`, { ready: true });

  const sseSA = await openSse(port, `/api/arcade/rooms/${seriesCode}/stream`, playerA.getCookie());
  const sseSB = await openSse(port, `/api/arcade/rooms/${seriesCode}/stream`, playerB.getCookie());
  await wait(60);

  try {
    // 第 1 局开局（开启随机洗牌，房主权限始终属于 playerA）
    const start1 = await playerA.post(`/api/arcade/rooms/${seriesCode}/start`, {});
    assert.equal(start1.status, 200);
    assert.equal(start1.data.room.isHost, true);
    const hostSeatR1 = start1.data.room.mySeat;
    const guestSeatR1 = hostSeatR1 === 0 ? 1 : 0;
    const firstUserR1 = start1.data.room.seats.find((s) => s.seatIndex === 0)?.userId;

    // 结算第 1 局：房主所在座位获胜
    const fin1 = await playerA.post(`/api/arcade/rooms/${seriesCode}/finish`, {
      winnerSeats: [hostSeatR1],
      scores: { [String(hostSeatR1)]: 300, [String(guestSeatR1)]: 100 },
      summary: '第1局结束',
    });
    assert.equal(fin1.status, 200);
    assert.equal(fin1.data.result.roundNo, 1);
    assert.equal(fin1.data.result.targetRounds, 2);
    assert.equal(fin1.data.result.seriesFinished, false);
    const hostSeries1 = fin1.data.result.seriesScores.find((p) => p.nickname === '房主A');
    assert.equal(hostSeries1?.wins, 1);
    assert.equal(hostSeries1?.score, 300);

    // 第 2 局 rematch：随机洗牌且避免连续两局同一人占 0 号位
    const rem2 = await playerA.post(`/api/arcade/rooms/${seriesCode}/rematch`, {});
    assert.equal(rem2.status, 200);
    assert.equal(rem2.data.seriesReset, false);
    assert.equal(rem2.data.room.roundNo, 2);
    assert.equal(rem2.data.room.isHost, true);
    const firstUserR2 = rem2.data.room.seats.find((s) => s.seatIndex === 0)?.userId;
    assert.notEqual(firstUserR2, firstUserR1, '开启随机座位时，第 2 局 0 号位应换人避免固定首位');

    // 验证换座后定向私密事件依然严格按新座位隔离
    const hostSeatR2 = rem2.data.room.mySeat;
    const guestSeatR2 = hostSeatR2 === 0 ? 1 : 0;
    const evPriv = await playerA.post(`/api/arcade/rooms/${seriesCode}/event`, {
      type: 'secret_after_shuffle',
      data: { card: 'ACE-SHUFFLED' },
      targetSeat: guestSeatR2,
    });
    assert.equal(evPriv.status, 201);
    assert.equal(evPriv.data.event.fromSeat, hostSeatR2);
    await wait(120);
    assert.ok(JSON.stringify(sseSB.events).includes('ACE-SHUFFLED'), '换座后玩家B应收到发给其新座位的私密事件');
    assert.ok(!JSON.stringify(sseSA.events).includes('ACE-SHUFFLED'), '换座后房主A不应收到发给玩家B新座位的私密事件');

    // 第 2 局结算：房主再胜 -> 触发系列赛收官并跨换座累计 2 胜 700 分
    const fin2 = await playerA.post(`/api/arcade/rooms/${seriesCode}/finish`, {
      winnerSeats: [hostSeatR2],
      scores: { [String(hostSeatR2)]: 400, [String(guestSeatR2)]: 150 },
      summary: '第2局收官',
    });
    assert.equal(fin2.status, 200);
    assert.equal(fin2.data.result.seriesFinished, true);
    assert.equal(fin2.data.result.seriesChampions.length, 1);
    assert.equal(fin2.data.result.seriesChampions[0].nickname, '房主A');
    const hostSeries2 = fin2.data.result.seriesScores.find((p) => p.nickname === '房主A');
    assert.equal(hostSeries2?.wins, 2, '跨换座后仍应按玩家身份准确累计 2 胜');
    assert.equal(hostSeries2?.score, 700, '跨换座后仍应按玩家身份准确累计 700 分');

    // 收官后再点 rematch 自动重置开启新一轮系列赛（第 1 局，积分清零）
    const remReset = await playerA.post(`/api/arcade/rooms/${seriesCode}/rematch`, {});
    assert.equal(remReset.status, 200);
    assert.equal(remReset.data.seriesReset, true);
    assert.equal(remReset.data.room.roundNo, 1);
    const resetHost = remReset.data.room.seriesScores.find((p) => p.nickname === '房主A');
    assert.equal(resetHost?.wins, 0);
    assert.equal(resetHost?.score, 0);
  } finally {
    sseSA.close();
    sseSB.close();
  }
});
