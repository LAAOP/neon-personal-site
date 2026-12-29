/**
 * 霓虹游戏厅「复古联机舱 // NEON RETRO POD」后端房间、WebRTC 信令隔离与模拟核心端到端测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. ICE/STUN/TURN 配置鉴权与 Coturn HMAC-SHA1 动态短期凭证（绝不向匿名请求泄露密钥）
 *  2. 建房、公开大厅列表、免注册游客一键入座 2P、幂等重入、满员 409 与私密房隐藏
 *  3. 房主专属插卡元信息更新与清洗（非房主 403）、SSE 实时广播
 *  4. WebRTC 信令严格定向隔离（仅目标座位接收 offer/answer/ice，旁观/未入座者零接收）、非成员 403、超 16KB 413、频控 429
 *  5. 离房生命周期：P2 离开释放 2P 座位回到 waiting；房主离开立即关闭房间并向 P2 推送 room_closed
 *  6. 保留路由防冲突：禁止将游戏 slug 设为 retro / room
 *  7. 自托管 jsnes ESM 与内置 24KB 原创 2P 测试卡带真实 6502 模拟烟测 + 无 eval/new Function 安全校验
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-retro-e2e-'));
const tmpDbPath = path.join(tmpDir, 'arcade-retro.db');
process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'arcade-retro-ci-regression-secret-0123456789';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.RETRO_TURN_URL = 'turn:turn.example.test:3478?transport=udp';
process.env.RETRO_TURN_SECRET = 'super-secret-coturn-hmac-key-test';
process.env.NODE_ENV = 'test';

const express = (await import('express')).default;
const { ROOT_DIR } = await import('../src/config.js');
const { initDatabase } = await import('../src/db/init.js');
const { closeDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const { default: arcadeRoutes } = await import('../src/routes/arcade.js');
const { resetRetroRoomsForTest } = await import('../src/routes/arcade-retro.js');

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
    patch: (p, b) => req('PATCH', p, b),
  };
}

function openSse(port, urlPath, cookie = '') {
  return new Promise((resolve, reject) => {
    const events = [];
    let buffer = '';
    const headers = { Accept: 'text/event-stream' };
    if (cookie) headers.Cookie = cookie;

    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE 连接失败: HTTP ${res.statusCode}`));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let sep = buffer.indexOf('\n\n');
        while (sep !== -1) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          let evName = 'message';
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length) {
            let parsed = dataLines.join('\n');
            try {
              parsed = JSON.parse(parsed);
            } catch {
              // keep raw
            }
            events.push({ event: evName, data: parsed });
          }
          sep = buffer.indexOf('\n\n');
        }
      });
      resolve({
        events,
        close: () => {
          try {
            req.destroy();
            res.destroy();
          } catch {
            // ignore
          }
        },
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitForEvent(sse, predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = sse.events.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`等待 SSE 事件超时 (${timeoutMs}ms)，当前收到 ${sse.events.length} 条`);
}

let server;
let port;
let baseUrl;

test.before(async () => {
  initDatabase();
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', attachUser);
  app.use('/api/auth', authRoutes);
  app.use('/api/arcade', arcadeRoutes);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  resetRetroRoomsForTest();
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. ICE/STUN/TURN 配置接口鉴权与 Coturn 动态凭证生成', async () => {
  const anon = createClient(baseUrl);
  const unauth = await anon.get('/api/arcade/retro/ice-config');
  assert.equal(unauth.status, 401);

  const guest = createClient(baseUrl);
  const gRes = await guest.post('/api/auth/guest', { nickname: 'ICE测试员' });
  assert.equal(gRes.status, 201);

  const iceRes = await guest.get('/api/arcade/retro/ice-config');
  assert.equal(iceRes.status, 200);
  assert.equal(iceRes.data.hasTurn, true);
  assert.ok(Array.isArray(iceRes.data.iceServers));
  assert.ok(iceRes.data.iceServers.length >= 2);

  const turnEntry = iceRes.data.iceServers.find((s) =>
    Array.isArray(s.urls) && s.urls.some((u) => u.startsWith('turn:'))
  );
  assert.ok(turnEntry, '应包含 TURN 条目');
  assert.notEqual(turnEntry.credential, process.env.RETRO_TURN_SECRET, '绝不回传原始 TURN 密钥');

  const expectedCred = crypto
    .createHmac('sha1', process.env.RETRO_TURN_SECRET)
    .update(turnEntry.username)
    .digest('base64');
  assert.equal(turnEntry.credential, expectedCred, '动态 HMAC-SHA1 凭证应与 Coturn 规范一致');
});

test('2. 建房、公开/私密过滤、游客一键入座 2P、满员 409 与房主元信息权限', async () => {
  resetRetroRoomsForTest();
  const host = createClient(baseUrl);
  const guest2 = createClient(baseUrl);
  const guest3 = createClient(baseUrl);

  await host.post('/api/auth/guest', { nickname: '红白机房主' });
  await guest2.post('/api/auth/guest', { nickname: '魂斗罗2P' });
  await guest3.post('/api/auth/guest', { nickname: '围观路人' });

  // 非法平台被拦截
  const badPlat = await host.post('/api/arcade/retro/rooms', { platform: 'ps5' });
  assert.equal(badPlat.status, 400);

  // 创建公开房
  const createRes = await host.post('/api/arcade/retro/rooms', {
    platform: 'nes',
    isPrivate: false,
    romMeta: { name: '魂斗罗\n测试版', mapper: 'UxROM', hashShort: 'a1b2c3d4' },
  });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;
  assert.match(code, /^[A-Z2-9]{6}$/);
  assert.equal(createRes.data.inviteUrl, `/#retro/room/${code}`);
  assert.equal(createRes.data.room.mySeat, 0);
  assert.equal(createRes.data.room.isHost, true);
  assert.equal(createRes.data.room.romMeta.name, '魂斗罗 测试版');

  // 公开大厅可见
  const listRes = await guest2.get('/api/arcade/retro/rooms');
  assert.equal(listRes.status, 200);
  assert.ok(listRes.data.rooms.some((r) => r.code === code));

  // P2 加入（入座 Seat 1）
  const join2 = await guest2.post(`/api/arcade/retro/rooms/${code}/join`, {});
  assert.equal(join2.status, 200);
  assert.equal(join2.data.room.mySeat, 1);
  assert.equal(join2.data.room.isHost, false);
  assert.equal(join2.data.alreadySeated, false);

  // 幂等重入
  const rejoin2 = await guest2.post(`/api/arcade/retro/rooms/${code}/join`, {});
  assert.equal(rejoin2.status, 200);
  assert.equal(rejoin2.data.alreadySeated, true);

  // 第 3 人尝试入座返回 409
  const join3 = await guest3.post(`/api/arcade/retro/rooms/${code}/join`, {});
  assert.equal(join3.status, 409);

  // 非房主修改插卡元信息被 403 拒绝
  const patchP2 = await guest2.patch(`/api/arcade/retro/rooms/${code}/meta`, {
    romMeta: { name: '篡改卡带', mapper: 'NROM' },
  });
  assert.equal(patchP2.status, 403);

  // 房主正常更新插卡元信息
  const patchHost = await host.patch(`/api/arcade/retro/rooms/${code}/meta`, {
    romMeta: { name: '超级玛丽', mapper: 'NROM', hashShort: 'deadbeef' },
  });
  assert.equal(patchHost.status, 200);
  assert.equal(patchHost.data.room.romMeta.name, '超级玛丽');

  // 私密房不出现在公开列表
  const privHost = createClient(baseUrl);
  await privHost.post('/api/auth/guest', { nickname: '私密房主' });
  const privRes = await privHost.post('/api/arcade/retro/rooms', { isPrivate: true });
  assert.equal(privRes.status, 201);
  const listAfterPriv = await guest3.get('/api/arcade/retro/rooms');
  assert.equal(listAfterPriv.data.rooms.some((r) => r.code === privRes.data.room.code), false);
});

test('3. WebRTC 信令 SSE 严格定向隔离、权限/载荷/频控校验与离房生命周期', async () => {
  resetRetroRoomsForTest();
  const host = createClient(baseUrl);
  const guest2 = createClient(baseUrl);
  const outsider = createClient(baseUrl);

  await host.post('/api/auth/guest', { nickname: '主机P1' });
  await guest2.post('/api/auth/guest', { nickname: '客机P2' });
  await outsider.post('/api/auth/guest', { nickname: '未入座旁观' });

  const createRes = await host.post('/api/arcade/retro/rooms', { platform: 'nes' });
  const code = createRes.data.room.code;
  await guest2.post(`/api/arcade/retro/rooms/${code}/join`, {});

  const sseP1 = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, host.getCookie());
  const sseP2 = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, guest2.getCookie());
  const sseOut = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, outsider.getCookie());

  try {
    await waitForEvent(sseP1, (e) => e.event === 'room_state');
    await waitForEvent(sseP2, (e) => e.event === 'room_state');
    await waitForEvent(sseOut, (e) => e.event === 'room_state');

    // P1 -> P2 发送 offer
    const offerRes = await host.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 1,
      kind: 'offer',
      payload: { type: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n' },
    });
    assert.equal(offerRes.status, 200);
    assert.equal(offerRes.data.delivered, 1);

    const p2Offer = await waitForEvent(sseP2, (e) => e.event === 'rtc_signal' && e.data.kind === 'offer');
    assert.equal(p2Offer.data.fromSeat, 0);
    assert.equal(p2Offer.data.toSeat, 1);

    // P2 -> P1 发送 answer + 批量 ice
    const ansRes = await guest2.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 0,
      kind: 'answer',
      payload: { type: 'answer', sdp: 'v=0\r\ns=answer\r\n' },
    });
    assert.equal(ansRes.status, 200);
    await waitForEvent(sseP1, (e) => e.event === 'rtc_signal' && e.data.kind === 'answer');

    const iceRes = await guest2.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 0,
      kind: 'ice',
      payload: [{ candidate: 'candidate:1 1 UDP 2122252543 127.0.0.1 54321 typ host' }],
    });
    assert.equal(iceRes.status, 200);
    await waitForEvent(sseP1, (e) => e.event === 'rtc_signal' && e.data.kind === 'ice');

    // 严查隔离：未入座旁观者绝不能收到任何 rtc_signal（SDP/IP候选）
    const leakedSignals = sseOut.events.filter((e) => e.event === 'rtc_signal');
    assert.equal(leakedSignals.length, 0, '未入座旁观者不得收到任何 WebRTC 信令');

    // 未入座用户发信令 -> 403
    const outSig = await outsider.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 0,
      kind: 'ice',
      payload: { candidate: 'fake' },
    });
    assert.equal(outSig.status, 403);

    // 发给自己 -> 400；非法类型 -> 400
    const selfSig = await host.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 0,
      kind: 'ice',
      payload: {},
    });
    assert.equal(selfSig.status, 400);

    const badKind = await host.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 1,
      kind: 'malicious_cmd',
      payload: {},
    });
    assert.equal(badKind.status, 400);

    // 载荷超 16KB -> 413
    const hugeSig = await host.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 1,
      kind: 'offer',
      payload: { sdp: 'x'.repeat(17 * 1024) },
    });
    assert.equal(hugeSig.status, 413);

    // 高频刷信令触发 429 限流（40/sec）
    let hit429 = false;
    for (let i = 0; i < 45; i += 1) {
      const r = await host.post(`/api/arcade/retro/rooms/${code}/signal`, {
        toSeat: 1,
        kind: 'ice',
        payload: { i },
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, '超过 40 条/秒的信令发送必须触发 429 限流');

    // P2 离开 -> 释放 Seat 1，房间回到 waiting，新玩家可补位
    const leave2 = await guest2.post(`/api/arcade/retro/rooms/${code}/leave`, {});
    assert.equal(leave2.status, 200);
    assert.equal(leave2.data.closed, false);
    await waitForEvent(sseP1, (e) => e.event === 'room_state' && e.data.reason === 'peer_left');

    const joinNewP2 = await outsider.post(`/api/arcade/retro/rooms/${code}/join`, {});
    assert.equal(joinNewP2.status, 200);
    assert.equal(joinNewP2.data.room.mySeat, 1);

    // 房主离开 -> 立即关闭房间并向在座 SSE 推送 room_closed
    const leaveHost = await host.post(`/api/arcade/retro/rooms/${code}/leave`, {});
    assert.equal(leaveHost.status, 200);
    assert.equal(leaveHost.data.closed, true);

    const closedEvt = await waitForEvent(sseOut, (e) => e.event === 'room_closed');
    assert.equal(closedEvt.data.reason, 'host_left');

    const afterClose = await outsider.get(`/api/arcade/retro/rooms/${code}`);
    assert.equal(afterClose.status, 404);
  } finally {
    sseP1.close();
    sseP2.close();
    sseOut.close();
  }
});

test('4. 游戏厅保留 slug 保护（防止 retro / room 路由冲突）', async () => {
  const admin = createClient(baseUrl);
  const login = await admin.post('/api/auth/login', {
    username: 'admin',
    password: 'admin-password-123',
  });
  assert.equal(login.status, 200);

  const checkRetro = await admin.get('/api/arcade/check-slug?slug=retro');
  assert.equal(checkRetro.status, 200);
  assert.equal(checkRetro.data.valid, false);
  assert.equal(checkRetro.data.available, false);

  const createRetroSlug = await admin.post('/api/arcade/games', {
    slug: 'retro',
    title: '冲突测试',
  });
  assert.equal(createRetroSlug.status, 400);
});

test('5. 自托管 jsnes ESM 与内置 2P 测试卡带安全与真机模拟烟测', async () => {
  const jsnesPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'jsnes.esm.min.js');
  const romPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'neon-pong-2p.nes');
  assert.ok(fs.existsSync(jsnesPath), '缺少自托管 jsnes.esm.min.js');
  assert.ok(fs.existsSync(romPath), '缺少内置 2P 测试卡带 neon-pong-2p.nes');

  const vendorSrc = fs.readFileSync(jsnesPath, 'utf8');
  assert.equal(/\beval\s*\(/.test(vendorSrc), false, 'jsnes 捆绑包不得包含 eval()');
  assert.equal(/new\s+Function\s*\(/.test(vendorSrc), false, 'jsnes 捆绑包不得包含 new Function()');

  const romBytes = new Uint8Array(fs.readFileSync(romPath));
  assert.equal(romBytes.length, 24592);
  assert.equal(romBytes[0], 0x4e);
  assert.equal(romBytes[1], 0x45);
  assert.equal(romBytes[2], 0x53);
  assert.equal(romBytes[3], 0x1a);

  const { NES, Controller } = await import(`file:///${jsnesPath.replace(/\\/g, '/')}`);
  let frameCount = 0;
  let audioSamples = 0;
  let lastFb = null;
  const nes = new NES({
    sampleRate: 44100,
    onFrame: (fb) => {
      frameCount += 1;
      lastFb = fb;
    },
    onAudioSample: (l, r) => {
      if (Math.abs(l) > 0.0001 || Math.abs(r) > 0.0001) audioSamples += 1;
    },
  });
  nes.loadROM(romBytes);
  for (let i = 0; i < 30; i += 1) nes.frame();

  const p1Y0 = nes.cpu.mem[0x05];
  const p2Y0 = nes.cpu.mem[0x06];
  nes.buttonDown(1, Controller.BUTTON_UP);
  nes.buttonDown(2, Controller.BUTTON_DOWN);
  for (let i = 0; i < 12; i += 1) nes.frame();
  nes.buttonUp(1, Controller.BUTTON_UP);
  nes.buttonUp(2, Controller.BUTTON_DOWN);

  assert.ok(nes.cpu.mem[0x05] < p1Y0, '1P 向上按键应驱动左侧挡板移动');
  assert.ok(nes.cpu.mem[0x06] > p2Y0, '2P 向下按键应驱动右侧挡板移动');
  assert.ok(frameCount >= 42);
  assert.ok(lastFb && lastFb.some((px) => (px & 0xffffff) !== 0), 'PPU 应输出非黑像素画面');

  // 继续模拟触发球拍撞墙/得分音效
  for (let i = 0; i < 180; i += 1) nes.frame();
  assert.ok(audioSamples > 100, 'APU 应输出真实音频采样');
});

test('6. 独立模块「复古卡带馆」10 款开源卡带 + 原创卡完整溯源、封面魔数与全量 jsnes 真机兼容测试', async () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="view-retro"'), 'index.html 必须挂载 #view-retro 独立视图');
  assert.ok(indexHtml.includes('data-nav="retro"'), '导航菜单必须包含复古卡带馆入口');
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'public', 'views', 'retro.html')), '缺少 public/views/retro.html');

  const catalogPath = path.join(ROOT_DIR, 'public', 'vendor', 'retro-roms', 'catalog.json');
  const creditsPath = path.join(ROOT_DIR, 'public', 'vendor', 'retro-roms', 'CREDITS.md');
  assert.ok(fs.existsSync(catalogPath), '缺少 retro-roms/catalog.json');
  assert.ok(fs.existsSync(creditsPath), '缺少 retro-roms/CREDITS.md');

  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const creditsMd = fs.readFileSync(creditsPath, 'utf8');
  assert.ok(Array.isArray(catalog.items) && catalog.items.length >= 17, '应至少收录 15 款开源卡带 + 2 款原创测试卡');

  const openSourceItems = catalog.items.filter((x) => !x.builtinOriginal);
  assert.ok(openSourceItems.length >= 15, `开源卡带应至少 15 款，当前 ${openSourceItems.length}`);
  const fourPItems = catalog.items.filter((x) => x.fourScore || Number(x.maxPlayers || 2) >= 4);
  assert.ok(fourPItems.length >= 3, `支持 3–4P Four Score 的卡带应至少 3 款，当前 ${fourPItems.length}`);

  const jsnesPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'jsnes.esm.min.js');
  const { NES } = await import(`file:///${jsnesPath.replace(/\\/g, '/')}`);

  for (const item of catalog.items) {
    assert.ok(item.id && item.title && item.author && item.license && item.sourceName, `${item.id} 缺少溯源字段`);
    assert.match(String(item.repoUrl || ''), /^https:\/\//, `${item.id} repoUrl 必须为 https 链接`);
    assert.ok(creditsMd.includes(item.repoUrl), `CREDITS.md 必须记录 ${item.id} 的原项目仓库`);

    const romAbs = path.join(ROOT_DIR, 'public', item.romUrl.replace(/^\/+/, ''));
    const coverAbs = path.join(ROOT_DIR, 'public', item.coverUrl.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(romAbs), `缺少卡带文件: ${item.romUrl}`);
    assert.ok(fs.existsSync(coverAbs), `缺少封面文件: ${item.coverUrl}`);

    // PNG 魔数校验
    const covBytes = fs.readFileSync(coverAbs);
    assert.equal(covBytes[0], 0x89, `${item.id} 封面非 PNG`);
    assert.equal(covBytes[1], 0x50);
    assert.equal(covBytes[2], 0x4e);
    assert.equal(covBytes[3], 0x47);

    // 真实加载到 jsnes 跑 45 帧确保 Mapper 兼容不崩溃
    const romBytes = new Uint8Array(fs.readFileSync(romAbs));
    assert.equal(romBytes[0], 0x4e);
    assert.equal(romBytes[1], 0x45);
    assert.equal(romBytes[2], 0x53);
    assert.equal(romBytes[3], 0x1a);

    let frames = 0;
    const nes = new NES({
      sampleRate: 44100,
      emulateSound: false,
      onFrame: () => {
        frames += 1;
      },
    });
    nes.loadROM(romBytes);
    for (let i = 0; i < 45; i += 1) nes.frame();
    assert.equal(frames, 45, `${item.id} 未完整输出 45 帧`);
  }
});

test('7. Phase 2 后端多机种 (neogeo) 与双联机模式 (stream / lockstep) 房间及信令校验', async () => {
  resetRetroRoomsForTest();
  const host = createClient(baseUrl);
  const guest2 = createClient(baseUrl);
  await host.post('/api/auth/guest', { nickname: 'Phase2房主' });
  await guest2.post('/api/auth/guest', { nickname: 'Phase2客机' });

  // Neo Geo 房强制归并至 stream 推流模式，绝不进入 lockstep
  const ngRes = await host.post('/api/arcade/retro/rooms', {
    platform: 'neogeo',
    syncMode: 'lockstep',
    inputDelay: 4,
    romMeta: { name: 'Metal Slug', mapper: 'Neo Geo MVS', hashShort: 'cafebabe' },
  });
  assert.equal(ngRes.status, 201);
  assert.equal(ngRes.data.room.platform, 'neogeo');
  assert.equal(ngRes.data.room.syncMode, 'stream');

  // FC 帧同步房保存 syncMode / inputDelay / catalogId 并支持公开列表展示
  const lsRes = await host.post('/api/arcade/retro/rooms', {
    platform: 'nes',
    syncMode: 'lockstep',
    inputDelay: 4,
    catalogId: 'rhde',
    romMeta: { name: 'RHDE', mapper: 'NROM', hashShort: '11223344' },
  });
  assert.equal(lsRes.status, 201);
  const lsCode = lsRes.data.room.code;
  assert.equal(lsRes.data.room.syncMode, 'lockstep');
  assert.equal(lsRes.data.room.inputDelay, 4);
  assert.equal(lsRes.data.room.catalogId, 'rhde');

  const pubList = await guest2.get('/api/arcade/retro/rooms');
  const listed = pubList.data.rooms.find((r) => r.code === lsCode);
  assert.ok(listed, '帧同步公开房应出现在大厅列表');
  assert.equal(listed.syncMode, 'lockstep');
  assert.equal(listed.inputDelay, 4);
  assert.equal(listed.catalogId, 'rhde');

  // 房主 PATCH /meta 切换同步模式、越界 inputDelay 自动钳位至 [1, 8]
  const patchRes = await host.patch(`/api/arcade/retro/rooms/${lsCode}/meta`, {
    syncMode: 'stream',
    inputDelay: 99,
    catalogId: 'thwaite',
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.room.syncMode, 'stream');
  assert.equal(patchRes.data.room.inputDelay, 8);
  assert.equal(patchRes.data.room.catalogId, 'thwaite');

  // P2 加入后支持 renegotiate 信令类型
  await guest2.post(`/api/arcade/retro/rooms/${lsCode}/join`, {});
  const sseP2 = await openSse(port, `/api/arcade/retro/rooms/${lsCode}/stream`, guest2.getCookie());
  try {
    await waitForEvent(sseP2, (e) => e.event === 'room_state');
    const renegRes = await host.post(`/api/arcade/retro/rooms/${lsCode}/signal`, {
      toSeat: 1,
      kind: 'renegotiate',
      payload: { syncMode: 'lockstep' },
    });
    assert.equal(renegRes.status, 200);
    const ev = await waitForEvent(sseP2, (e) => e.event === 'rtc_signal' && e.data.kind === 'renegotiate');
    assert.equal(ev.data.payload.syncMode, 'lockstep');
  } finally {
    sseP2.close();
  }
});

test('8. Phase 2 FC 帧同步确定性双端一致性、人为漂移检出与 gzip 压缩快照自动拉齐 E2E', async () => {
  const jsnesPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'jsnes.esm.min.js');
  const lockstepPath = path.join(ROOT_DIR, 'public', 'js', 'modules', 'retro', 'lockstep.js');
  const romPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'neon-pong-2p.nes');

  const { NES, Controller } = await import(`file:///${jsnesPath.replace(/\\/g, '/')}`);
  const {
    RetroLockstepSession,
    encodeLockstepPacket,
    decodeLockstepPacket,
  } = await import(`file:///${lockstepPath.replace(/\\/g, '/')}`);

  // 编解码往返校验（含 4 帧冗余包上限）
  const sampleEntries = [
    { frame: 100, btn: 0x11, turbo: 0x01 },
    { frame: 101, btn: 0x22, turbo: 0x02 },
    { frame: 102, btn: 0x44, turbo: 0x00 },
    { frame: 103, btn: 0x88, turbo: 0x03 },
    { frame: 104, btn: 0xff, turbo: 0x01 },
  ];
  const decoded = decodeLockstepPacket(encodeLockstepPacket(sampleEntries));
  assert.equal(decoded.length, 4);
  assert.equal(decoded[0].frame, 101);
  assert.equal(decoded[3].frame, 104);
  assert.equal(decoded[3].btn, 0xff);
  assert.equal(decoded[3].turbo, 0x01);

  const romBytes = new Uint8Array(fs.readFileSync(romPath));
  const maskBits = [
    [1 << 0, Controller.BUTTON_A],
    [1 << 1, Controller.BUTTON_B],
    [1 << 2, Controller.BUTTON_SELECT],
    [1 << 3, Controller.BUTTON_START],
    [1 << 4, Controller.BUTTON_UP],
    [1 << 5, Controller.BUTTON_DOWN],
    [1 << 6, Controller.BUTTON_LEFT],
    [1 << 7, Controller.BUTTON_RIGHT],
  ];

  function createHeadlessNesEngine() {
    const nes = new NES({ sampleRate: 44100, emulateSound: false, onFrame: () => {} });
    nes.loadROM(romBytes);
    const prev = { 1: 0, 2: 0 };
    const apply = (portNum, mask) => {
      const diff = prev[portNum] ^ mask;
      if (!diff) return;
      for (const [bit, btn] of maskBits) {
        if (diff & bit) {
          if (mask & bit) nes.buttonDown(portNum, btn);
          else nes.buttonUp(portNum, btn);
        }
      }
      prev[portNum] = mask;
    };
    return {
      nes,
      romLoaded: true,
      setExternalClock() {},
      stepDeterministicFrame(hostBtn, _ht, guestBtn, _gt) {
        apply(1, hostBtn);
        apply(2, guestBtn);
        nes.frame();
        return true;
      },
      computeStateChecksum() {
        const mem = nes.cpu.mem;
        let h = 0x811c9dc5;
        for (let i = 0; i < 2048; i += 1) {
          h ^= mem[i] & 0xff;
          h = Math.imul(h, 0x01000193);
        }
        const regs = [
          nes.cpu.REG_PC & 0xffff,
          nes.cpu.REG_ACC & 0xff,
          nes.cpu.REG_X & 0xff,
          nes.cpu.REG_Y & 0xff,
          nes.cpu.REG_SP & 0xff,
        ];
        for (const r of regs) {
          h ^= r & 0xff;
          h = Math.imul(h, 0x01000193);
          h ^= (r >> 8) & 0xff;
          h = Math.imul(h, 0x01000193);
        }
        return h >>> 0;
      },
      saveState() {
        return { romHash: 'testpong', snapshot: nes.toJSON() };
      },
      loadState(obj) {
        nes.fromJSON(obj.snapshot);
        prev[1] = 0;
        prev[2] = 0;
        return true;
      },
    };
  }

  const hostEng = createHeadlessNesEngine();
  const guestEng = createHeadlessNesEngine();
  const ctrlQueue = [];
  const resyncNotices = [];

  let hostInput = { btn: 0, turbo: 0 };
  let guestInput = { btn: 0, turbo: 0 };

  let hostSession;
  let guestSession;
  hostSession = new RetroLockstepSession({
    role: 'host',
    engine: hostEng,
    inputDelay: 3,
    getLocalMask: () => hostInput,
    sendInputPacket: (pkt) => guestSession.handleRemoteInputPacket(pkt),
    sendCtrl: (msg) => {
      ctrlQueue.push({ to: 'guest', msg });
      return true;
    },
  });
  guestSession = new RetroLockstepSession({
    role: 'guest',
    engine: guestEng,
    inputDelay: 3,
    getLocalMask: () => guestInput,
    sendInputPacket: (pkt) => hostSession.handleRemoteInputPacket(pkt),
    sendCtrl: (msg) => {
      ctrlQueue.push({ to: 'host', msg });
      return true;
    },
    onResyncNotice: (text) => resyncNotices.push(text),
  });

  async function drainCtrl() {
    while (ctrlQueue.length) {
      const item = ctrlQueue.shift();
      if (item.to === 'guest') await guestSession.handleCtrlMessage(item.msg);
      else await hostSession.handleCtrlMessage(item.msg);
    }
  }

  // 双端各自输入不同方向按键连续推进 180 帧，应保持比特级完全一致
  for (let f = 0; f < 180; f += 1) {
    hostInput = { btn: f % 20 < 10 ? 1 << 4 : 1 << 5, turbo: 0 };
    guestInput = { btn: f % 24 < 12 ? 1 << 5 : 1 << 4, turbo: 0 };
    assert.equal(hostSession.stepOnce(), true);
    assert.equal(guestSession.stepOnce(), true);
    await drainCtrl();
  }

  assert.equal(hostSession.currentFrame, 180);
  assert.equal(guestSession.currentFrame, 180);
  assert.equal(
    hostEng.computeStateChecksum(),
    guestEng.computeStateChecksum(),
    '180 帧确定性帧同步后主客机 WRAM+CPU 校验和必须完全一致'
  );
  assert.equal(guestSession.resyncCount, 0, '无漂移时不应触发多余重同步');

  // 人为污染客机 WRAM 一字节模拟异常漂移，推进到第 360 帧应自动检出并通过 gzip 分片快照拉齐
  guestEng.nes.cpu.mem[0x05] ^= 0x3c;
  assert.notEqual(hostEng.computeStateChecksum(), guestEng.computeStateChecksum());

  for (let f = 0; f < 180; f += 1) {
    hostInput = { btn: 1 << 4, turbo: 0 };
    guestInput = { btn: 1 << 5, turbo: 0 };
    hostSession.stepOnce();
    guestSession.stepOnce();
    await drainCtrl();
  }

  assert.equal(guestSession.resyncCount, 1, '检出漂移后应完成 1 次 gzip 压缩快照纠偏');
  assert.equal(hostSession.resyncCount, 1);
  assert.equal(
    hostEng.computeStateChecksum(),
    guestEng.computeStateChecksum(),
    '自动纠偏完成后主客机状态哈希应恢复比特级一致'
  );
  assert.ok(resyncNotices.some((s) => s.includes('拉齐')));

  hostSession.destroy();
  guestSession.destroy();
});

test('9. Phase 2 自托管 FBNeo Neo Geo 单线程 WASM 核心安全审计、真机实例化与 CSP 校验', async () => {
  const fbneoJsPath = path.join(ROOT_DIR, 'public', 'vendor', 'fbneo', 'fbneo-neogeo.js');
  const fbneoWasmPath = path.join(ROOT_DIR, 'public', 'vendor', 'fbneo', 'fbneo-neogeo.wasm');
  assert.ok(fs.existsSync(fbneoJsPath), '缺少自托管 public/vendor/fbneo/fbneo-neogeo.js');
  assert.ok(fs.existsSync(fbneoWasmPath), '缺少自托管 public/vendor/fbneo/fbneo-neogeo.wasm');

  const jsSrc = fs.readFileSync(fbneoJsPath, 'utf8');
  assert.equal(/\bSharedArrayBuffer\b/.test(jsSrc), false, '单线程 FBNeo 不得依赖 SharedArrayBuffer（保证纯 HTTP 兼容）');
  assert.equal(/\bAtomics\b/.test(jsSrc), false, '单线程 FBNeo 不得依赖 Atomics');
  assert.equal(/\beval\s*\(/.test(jsSrc), false, 'fbneo-neogeo.js 不得包含 eval()');
  assert.equal(/new\s+Function\s*\(/.test(jsSrc), false, 'fbneo-neogeo.js 不得包含 new Function()');

  const wasmBytes = fs.readFileSync(fbneoWasmPath);
  assert.equal(wasmBytes[0], 0x00);
  assert.equal(wasmBytes[1], 0x61);
  assert.equal(wasmBytes[2], 0x73);
  assert.equal(wasmBytes[3], 0x6d);

  // 真实编译并实例化 WASM 核心，探针 mslug 驱动元信息
  const wasmModule = await WebAssembly.compile(wasmBytes);
  assert.ok(wasmModule instanceof WebAssembly.Module);

  const { default: fbneoFactory } = await import(`file:///${fbneoJsPath.replace(/\\/g, '/')}`);
  const props = [];
  const probedFiles = [];
  let mod = null;
  mod = await fbneoFactory({
    wasmBinary: wasmBytes,
    noInitialRun: true,
    print: () => {},
    printErr: () => {},
    setRomProps: (w, h, _rotate, _flipped, vidBits) => props.push({ w, h, vidBits }),
    setVisibleSize: () => {},
    setAspectRatio: () => {},
    addFile: (namePtr, _type, ret) => {
      if (mod?.UTF8ToString) {
        probedFiles.push({ name: mod.UTF8ToString(namePtr), ret });
      }
    },
    addInput: () => {},
    addArchive: () => {},
    audioCallback: () => {},
    drawScreen: () => {},
  });
  assert.equal(typeof mod.cwrap, 'function');
  assert.equal(typeof mod._collectGameInputs, 'function');
  assert.equal(typeof mod._doLoop, 'function');
  assert.equal(typeof mod._setEmInput, 'function');
  assert.equal(typeof mod._saveAllState, 'function');

  // 确认驱动列表内包含《合金弹头 mslug》并识别出 Neo Geo BIOS / mslug ROM 芯片表或 304×224 分辨率
  try {
    mod.FS.mkdir('roms');
  } catch {
    // exists
  }
  mod.FS.writeFile('roms/mslug.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
  const startMain = mod.cwrap('startMain', 'number', ['string']);
  startMain('mslug');

  const hasMslugOrBiosProbe =
    props.some((p) => p.w === 304 && p.h === 224) ||
    probedFiles.some((f) => /201-|sm1\.sm1|sfix\.sfix|000-lo\.lo/i.test(f.name));
  assert.equal(
    hasMslugOrBiosProbe,
    true,
    `FBNeo 应正确识别 mslug 驱动（props=${JSON.stringify(props)}, probed=${probedFiles.slice(0, 6).map((f) => f.name).join(',')})`
  );

  // 校验主站 CSP 仅开放 'wasm-unsafe-eval'，未放宽 'unsafe-eval'，且 /play/* 隔离沙箱零放宽
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("script-src 'self' 'wasm-unsafe-eval'"), '主站 CSP 应允许同源 WASM 编译');
  assert.equal(serverSrc.includes("'unsafe-eval'"), false, '严禁开启 unsafe-eval');

  const arcadeUtilSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'arcade.js'), 'utf8');
  assert.ok(arcadeUtilSrc.includes("connect-src 'none'"), '/play/* 游戏沙箱必须继续保持 connect-src none');
  assert.equal(arcadeUtilSrc.includes("'wasm-unsafe-eval'"), false, '/play/* 隔离沙箱不应放开 wasm-unsafe-eval');
});

test('10. Phase 2.5 FC 3–4 人 Four Score 弹性房间、4 座位定向信令隔离与真机四手柄驱动验收', async () => {
  resetRetroRoomsForTest();
  const p1 = createClient(baseUrl);
  const p2 = createClient(baseUrl);
  const p3 = createClient(baseUrl);
  const p4 = createClient(baseUrl);
  const p5 = createClient(baseUrl);

  await p1.post('/api/auth/guest', { nickname: '四方房主1P' });
  await p2.post('/api/auth/guest', { nickname: '四方玩家2P' });
  await p3.post('/api/auth/guest', { nickname: '四方玩家3P' });
  await p4.post('/api/auth/guest', { nickname: '四方玩家4P' });
  await p5.post('/api/auth/guest', { nickname: '迟到路人5P' });

  // 4P 房自动启用 fourScore 并强制使用星型推流 stream
  const createRes = await p1.post('/api/arcade/retro/rooms', {
    platform: 'nes',
    maxPlayers: 4,
    syncMode: 'lockstep',
    catalogId: 'dabg',
    romMeta: { name: '四重爆破小子 (4P)', mapper: 'NROM', hashShort: '4444aaaa' },
  });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;
  assert.equal(createRes.data.room.maxPlayers, 4);
  assert.equal(createRes.data.room.fourScore, true);
  assert.equal(createRes.data.room.syncMode, 'stream');

  // 2P / 3P / 4P 依次入座 1 / 2 / 3 号位，第 5 人返回 409
  const j2 = await p2.post(`/api/arcade/retro/rooms/${code}/join`, {});
  const j3 = await p3.post(`/api/arcade/retro/rooms/${code}/join`, {});
  const j4 = await p4.post(`/api/arcade/retro/rooms/${code}/join`, {});
  const j5 = await p5.post(`/api/arcade/retro/rooms/${code}/join`, {});
  assert.equal(j2.status, 200);
  assert.equal(j2.data.room.mySeat, 1);
  assert.equal(j3.status, 200);
  assert.equal(j3.data.room.mySeat, 2);
  assert.equal(j4.status, 200);
  assert.equal(j4.data.room.mySeat, 3);
  assert.equal(j4.data.room.occupied, 4);
  assert.equal(j5.status, 409);

  // 严查 4 座位 SSE 定向信令隔离：P1 -> P3 offer 仅 P3 收到，P2 与 P4 零泄露
  const sse2 = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, p2.getCookie());
  const sse3 = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, p3.getCookie());
  const sse4 = await openSse(port, `/api/arcade/retro/rooms/${code}/stream`, p4.getCookie());
  try {
    await waitForEvent(sse2, (e) => e.event === 'room_state');
    await waitForEvent(sse3, (e) => e.event === 'room_state');
    await waitForEvent(sse4, (e) => e.event === 'room_state');

    const sigRes = await p1.post(`/api/arcade/retro/rooms/${code}/signal`, {
      toSeat: 2,
      kind: 'offer',
      payload: { type: 'offer', sdp: 'v=0\r\ns=p3-only\r\n' },
    });
    assert.equal(sigRes.status, 200);
    assert.equal(sigRes.data.delivered, 1);

    const p3Offer = await waitForEvent(sse3, (e) => e.event === 'rtc_signal' && e.data.toSeat === 2);
    assert.equal(p3Offer.data.fromSeat, 0);
    assert.equal(sse2.events.filter((e) => e.event === 'rtc_signal').length, 0, 'P2 不得收到发给 P3 的信令');
    assert.equal(sse4.events.filter((e) => e.event === 'rtc_signal').length, 0, 'P4 不得收到发给 P3 的信令');

    // P3 离开后仅释放 2 号位，房间维持 playing，P5 可补位至 2 号位
    const leave3 = await p3.post(`/api/arcade/retro/rooms/${code}/leave`, {});
    assert.equal(leave3.status, 200);
    assert.equal(leave3.data.closed, false);
    assert.equal(leave3.data.room.occupied, 3);
    assert.equal(leave3.data.room.status, 'playing');

    const j5Again = await p5.post(`/api/arcade/retro/rooms/${code}/join`, {});
    assert.equal(j5Again.status, 200);
    assert.equal(j5Again.data.room.mySeat, 2);
  } finally {
    sse2.close();
    sse3.close();
    sse4.close();
  }

  // 真机校验 NES Four Score 24-bit 协议驱动 4 个独立手柄（霓虹四方乒乓 4P + DABG）
  const jsnesPath = path.join(ROOT_DIR, 'public', 'vendor', 'jsnes', 'jsnes.esm.min.js');
  const { NES, Controller } = await import(`file:///${jsnesPath.replace(/\\/g, '/')}`);
  const quadBytes = new Uint8Array(fs.readFileSync(path.join(ROOT_DIR, 'public', 'vendor', 'retro-roms', 'neon-quad-4p.nes')));
  const nes = new NES({ sampleRate: 44100, emulateSound: false, onFrame: () => {} });
  nes.loadROM(quadBytes);
  nes.controllers[3] = new Controller();
  nes.controllers[4] = new Controller();
  nes.mmap.joy1Read = function () {
    this._syncJoypadOutput();
    if (this.joypadOutputBit0) return this.nes.controllers[1].state[0];
    const idx = this.joy1StrobeState;
    let v = 1;
    if (idx < 8) v = this.nes.controllers[1].state[idx];
    else if (idx < 16) v = this.nes.controllers[3].state[idx - 8];
    else if (idx < 24) v = (0x10 >> (23 - idx)) & 1;
    if (this.joy1StrobeState < 24) this.joy1StrobeState += 1;
    return v;
  };
  nes.mmap.joy2Read = function () {
    this._syncJoypadOutput();
    if (this.joypadOutputBit0) return this.nes.controllers[2].state[0];
    const idx = this.joy2StrobeState;
    let v = 1;
    if (idx < 8) v = this.nes.controllers[2].state[idx];
    else if (idx < 16) v = this.nes.controllers[4].state[idx - 8];
    else if (idx < 24) v = (0x20 >> (23 - idx)) & 1;
    if (this.joy2StrobeState < 24) this.joy2StrobeState += 1;
    return v;
  };

  for (let i = 0; i < 8; i += 1) nes.frame();
  const posBefore = [nes.cpu.mem[0x05], nes.cpu.mem[0x06], nes.cpu.mem[0x07], nes.cpu.mem[0x08]];
  nes.controllers[1].buttonDown(Controller.BUTTON_UP);
  nes.controllers[2].buttonDown(Controller.BUTTON_DOWN);
  nes.controllers[3].buttonDown(Controller.BUTTON_LEFT);
  nes.controllers[4].buttonDown(Controller.BUTTON_RIGHT);
  for (let i = 0; i < 10; i += 1) nes.frame();
  const posAfter = [nes.cpu.mem[0x05], nes.cpu.mem[0x06], nes.cpu.mem[0x07], nes.cpu.mem[0x08]];
  assert.ok(posAfter[0] < posBefore[0], '1P 向上应移动左挡板');
  assert.ok(posAfter[1] > posBefore[1], '2P 向下应移动右挡板');
  assert.ok(posAfter[2] < posBefore[2], '3P 向左应移动上挡板（Four Score $4016 8..15）');
  assert.ok(posAfter[3] > posBefore[3], '4P 向右应移动下挡板（Four Score $4017 8..15）');
});
