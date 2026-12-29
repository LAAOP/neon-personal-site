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
  assert.ok(Array.isArray(catalog.items) && catalog.items.length >= 11, '应至少收录 10 款开源卡带 + 1 款原创测试卡');

  const openSourceItems = catalog.items.filter((x) => !x.builtinOriginal);
  assert.ok(openSourceItems.length >= 10, `开源卡带应至少 10 款，当前 ${openSourceItems.length}`);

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
