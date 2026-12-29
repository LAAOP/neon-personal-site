/**
 * 方案 2 三款旗舰新游戏端到端回归测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. 上线注册与 #arcade 主打街机舞台排序（GET /api/arcade/games?sort=featured Top 3、computeFeaturedTop5、/play CSP、16:9 cover.svg）
 *  2. 《赛博血契扑克》（cyber-blood-poker）2–6 人联机手牌防偷看、免注册开局、Bot 补位、VM 核心逻辑/按键与每日种子确定性
 *  3. 《黑墙爬塔》（blackwall-spire）每日种子三层地图/构筑确定性、daily 成绩与 6 项成就入库及 #u/<username> 档案可见性、关键按键
 *  4. 《暗网卧底》（darknet-werewolf）4–6 人联机 + NEON-BOT 补位、按座位身份隔离（双狼密聊/审计员查验/旁观隔离）、放逐投票与 finish 结算
 *  5. 3 款旗舰游戏全量通过 scripts/verify-arcade-games.mjs --strict
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-flagship-'));
const tmpDbPath = path.join(tmpDir, 'arcade-flagship.db');

process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'arcade-flagship-ci-secret-0123456789abcdef';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'flagship-admin-password-123';
process.env.NODE_ENV = 'test';

const express = (await import('express')).default;
const { ROOT_DIR } = await import('../src/config.js');
const { initDatabase } = await import('../src/db/init.js');
const { closeDb, getDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const { default: arcadeRoutes, arcadePlayRouter } = await import('../src/routes/arcade.js');
const playersRoutes = (await import('../src/routes/players.js')).default;
const { PLAY_SECURITY_CSP, beijingDateString, syncBuiltinGames } = await import('../src/utils/arcade.js');
const { computeFeaturedTop5 } = await import('../public/js/modules/arcade/state.js');

const FLAGSHIP_SLUGS = ['cyber-blood-poker', 'blackwall-spire', 'darknet-werewolf'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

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
                  res.destroy();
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

/**
 * 构建轻量级 Node VM DOM + NeonGame 沙箱，用于真实执行旗舰游戏 HTML 内联逻辑
 */
function createGameVmHarness(slug, { daily = null, room = null, onSdkCall = null } = {}) {
  const htmlPath = path.join(ROOT_DIR, 'public', 'games', slug, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  const staticIds = [...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const inlineScripts = [];
  const scriptRegex = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  while ((sm = scriptRegex.exec(html)) !== null) {
    inlineScripts.push(sm[1]);
  }
  assert.ok(inlineScripts.length > 0, `${slug} 必须包含内联脚本`);

  let disposed = false;
  const timers = new Set();
  const intervals = new Set();
  const elMap = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const sdkEvents = { settings: [], pause: [], resume: [], restart: [] };
  const roomEvents = { state: [], start: [], event: [], rematch: [], closed: [] };
  const savedSlots = new Map();
  const unlockedAchievements = [];
  const submittedScores = [];
  const gameOvers = [];

  function makeClassList(initial = '') {
    const set = new Set(String(initial).split(/\s+/).filter(Boolean));
    return {
      add: (...cls) => cls.forEach((c) => c && set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) {
            set.delete(c);
            return false;
          }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return Boolean(force);
      },
      toString: () => [...set].join(' '),
    };
  }

  function makeMockCtx() {
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'globalAlpha') return 1;
          return () => {};
        },
      }
    );
  }

  function makeElement(tagName = 'div', id = '') {
    const listeners = new Map();
    const attrs = new Map();
    let innerHtmlVal = '';
    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      id,
      style: { setProperty() {} },
      classList: makeClassList(),
      children: [],
      attributes: attrs,
      disabled: false,
      value: '',
      min: '0',
      max: '1500',
      width: 640,
      height: 360,
      clientWidth: 1280,
      clientHeight: 720,
      offsetWidth: 100,
      scrollTop: 0,
      scrollHeight: 0,
      title: '',
      textContent: '',
      get className() {
        return el.classList.toString();
      },
      set className(v) {
        el.classList = makeClassList(v);
      },
      get innerHTML() {
        return innerHtmlVal;
      },
      set innerHTML(v) {
        innerHtmlVal = String(v ?? '');
        if (innerHtmlVal === '') el.children = [];
      },
      get childElementCount() {
        return el.children.length;
      },
      appendChild(child) {
        el.children.push(child);
        return child;
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const list = listeners.get(ev.type) || [];
        for (const fn of list) fn(ev);
      },
      click() {
        if (el.disabled) return;
        el.dispatchEvent({
          type: 'click',
          target: el,
          preventDefault() {},
          stopPropagation() {},
        });
      },
      closest(selector) {
        const s = String(selector || '');
        if (s.includes('button[data-tgt-mode]') && attrs.has('data-tgt-mode')) return el;
        if (s.includes('button[data-ov]') && attrs.has('data-ov')) return el;
        if (s.includes('.seat-card.selectable') && el.classList.contains('selectable')) return el;
        if (s.includes('[data-act]') && attrs.has('data-act')) return el;
        if (s.includes('[data-modal]') && attrs.has('data-modal')) return el;
        return null;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      getContext: () => makeMockCtx(),
    };
    return el;
  }

  for (const id of staticIds) {
    elMap.set(id, makeElement('div', id));
  }

  const dailyObj = {
    available: Boolean(daily && daily.available),
    date: (daily && daily.date) || '',
    seed: (daily && daily.seed) || '',
    submit(sc, o) {
      submittedScores.push({ score: sc, mode: `daily:${dailyObj.date}`, opts: o });
      onSdkCall?.('daily.submit', { score: sc, opts: o });
      return Promise.resolve({ rank: 1, best: sc, isNewBest: true });
    },
  };

  const roomObj = {
    info: room || null,
    isMultiplayer: Boolean(room && room.roomCode),
    on(evt, cb) {
      if (roomEvents[evt] && typeof cb === 'function') roomEvents[evt].push(cb);
      return () => {};
    },
    broadcast(type, data) {
      onSdkCall?.('room.broadcast', { type, data });
      return Promise.resolve({ seq: 1 });
    },
    sendTo(seat, type, data) {
      onSdkCall?.('room.sendTo', { targetSeat: Number(seat), type, data });
      return Promise.resolve({ seq: 1 });
    },
    sendToHost(type, data) {
      const hostSeat = roomObj.info?.hostSeat ?? 0;
      onSdkCall?.('room.sendToHost', { targetSeat: hostSeat, type, data });
      return Promise.resolve({ seq: 1 });
    },
    saveSnapshot(snap) {
      onSdkCall?.('room.saveSnapshot', snap);
      return Promise.resolve({ version: 1 });
    },
    finishMatch(res) {
      onSdkCall?.('room.finishMatch', res);
      return Promise.resolve();
    },
  };

  const neonGame = {
    version: 2,
    isStandalone: !roomObj.isMultiplayer,
    settings: {
      muted: true,
      volume: 0.7,
      reducedMotion: true,
      lowFx: true,
      touch: false,
      theme: {
        primary: '#00F3FF',
        accent: '#FF00FF',
        highlight: '#FCEE0A',
        danger: '#FF003C',
        success: '#00FF9D',
        private: '#B26BFF',
        bg0: '#05050A',
        bg1: '#0b101e',
        fg1: '#E2F1F8',
        fg2: '#9fb8cc',
      },
      player: { nickname: 'QA玩家', isGuest: true, loggedIn: false },
    },
    daily: dailyObj,
    room: roomObj,
    ready(meta) {
      onSdkCall?.('ready', meta);
    },
    on(evt, cb) {
      if (sdkEvents[evt] && typeof cb === 'function') sdkEvents[evt].push(cb);
      return () => {};
    },
    submitScore(score, opts) {
      submittedScores.push({ score, mode: opts?.mode || 'default', opts });
      onSdkCall?.('submitScore', { score, opts });
      return Promise.resolve({ rank: 1, best: score, isNewBest: true });
    },
    gameOver(info) {
      gameOvers.push(info);
      onSdkCall?.('gameOver', info);
    },
    save(slot, data) {
      savedSlots.set(String(slot), data === undefined ? null : JSON.parse(JSON.stringify(data)));
      onSdkCall?.('save', { slot, data });
      return Promise.resolve();
    },
    load(slot) {
      return Promise.resolve(savedSlots.has(String(slot)) ? savedSlots.get(String(slot)) : null);
    },
    achievement(id, meta) {
      unlockedAchievements.push({ id, ...meta });
      onSdkCall?.('achievement', { id, meta });
    },
    haptic() {},
    log() {},
    captureCover: () => null,
  };

  const sandbox = {
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    Error,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    performance: { now: () => Date.now() },
    console: { info() {}, log() {}, warn() {}, error() {} },
    navigator: { maxTouchPoints: 0 },
    matchMedia: () => ({ matches: false }),
    AudioContext: undefined,
    webkitAudioContext: undefined,
    NeonGame: neonGame,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout(fn, ms) {
      if (disposed) return 0;
      const t = globalThis.setTimeout(() => {
        timers.delete(t);
        if (!disposed) fn();
      }, ms);
      t.unref?.();
      timers.add(t);
      return t;
    },
    clearTimeout(t) {
      timers.delete(t);
      globalThis.clearTimeout(t);
    },
    setInterval(fn, ms) {
      if (disposed) return 0;
      const t = globalThis.setInterval(() => {
        if (!disposed) fn();
      }, ms);
      t.unref?.();
      intervals.add(t);
      return t;
    },
    clearInterval(t) {
      intervals.delete(t);
      globalThis.clearInterval(t);
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
    },
    document: {
      hidden: false,
      documentElement: { style: { setProperty() {} } },
      getElementById(id) {
        if (!elMap.has(id)) elMap.set(id, makeElement('div', id));
        return elMap.get(id);
      },
      createElement(tag) {
        return makeElement(tag);
      },
      createElementNS(_ns, tag) {
        return makeElement(tag);
      },
      querySelectorAll: () => [],
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  for (let i = 0; i < inlineScripts.length; i += 1) {
    vm.runInContext(inlineScripts[i], sandbox, { filename: `${slug}:script-${i + 1}.js` });
  }

  return {
    sandbox,
    elMap,
    neonGame,
    roomEvents,
    savedSlots,
    unlockedAchievements,
    submittedScores,
    gameOvers,
    pressKey(key) {
      const ev = {
        type: 'keydown',
        key,
        code: key === ' ' ? 'Space' : key,
        target: { tagName: 'BODY' },
        preventDefault() {},
        stopPropagation() {},
      };
      sandbox.dispatchEvent(ev);
    },
    clickDynamic(parentEl, attrs) {
      const btn = makeElement('button');
      for (const [k, v] of Object.entries(attrs || {})) btn.setAttribute(k, v);
      parentEl.dispatchEvent({
        type: 'click',
        target: btn,
        preventDefault() {},
        stopPropagation() {},
      });
    },
    emitRoom(evt, payload) {
      for (const fn of roomEvents[evt] || []) fn(payload);
    },
    dispose() {
      disposed = true;
      for (const t of timers) globalThis.clearTimeout(t);
      for (const i of intervals) globalThis.clearInterval(i);
      timers.clear();
      intervals.clear();
    },
  };
}

let server;
let port;
let baseUrl;
let hostUser;
let guest1;
let guest2;
let guest3;
let spectator;
let regPlayer;

test.before(async () => {
  const db = initDatabase();
  syncBuiltinGames(db);

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use(attachUser);
  app.use('/api/auth', authRoutes);
  app.use('/api/arcade', arcadeRoutes);
  app.use('/api/players', playersRoutes);
  app.use('/play', arcadePlayRouter);
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;

  hostUser = createClient(baseUrl);
  guest1 = createClient(baseUrl);
  guest2 = createClient(baseUrl);
  guest3 = createClient(baseUrl);
  spectator = createClient(baseUrl);
  regPlayer = createClient(baseUrl);

  assert.equal((await hostUser.post('/api/auth/guest', { nickname: '旗舰房主' })).status, 201);
  assert.equal((await guest1.post('/api/auth/guest', { nickname: '免注册客机1' })).status, 201);
  assert.equal((await guest2.post('/api/auth/guest', { nickname: '免注册客机2' })).status, 201);
  assert.equal((await guest3.post('/api/auth/guest', { nickname: '免注册客机3' })).status, 201);
  assert.equal((await spectator.post('/api/auth/guest', { nickname: '暗网旁观者' })).status, 201);
  assert.equal(
    (await regPlayer.post('/api/auth/register', {
      username: 'flagship_ace',
      password: 'Password123!',
      nickname: '黑墙测试先锋',
    })).status,
    201
  );
});

test.after(async () => {
  if (server) {
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  closeDb();
  cleanupDbFiles(tmpDbPath);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. 上线注册与 #arcade 主打街机舞台排序、严格 CSP 及 16:9 SVG 封面', async () => {
  // 故意给老游戏写入高 play_count，验证 3 款旗舰依然稳居 featured Top 3
  getDb().prepare("UPDATE games SET play_count = 9999 WHERE slug = 'neon-snake'").run();

  const featRes = await spectator.get('/api/arcade/games?sort=featured');
  assert.equal(featRes.status, 200);
  const games = featRes.data.games || [];
  assert.ok(games.length >= 44, `预期至少 44 款公开游戏，实际 ${games.length}`);
  assert.deepEqual(
    games.slice(0, 3).map((g) => g.slug),
    FLAGSHIP_SLUGS,
    'GET /api/arcade/games?sort=featured Top 3 必须为 3 款旗舰游戏'
  );

  // 直接导入 public/js/modules/arcade/state.js 的 computeFeaturedTop5 验证前端主打街机舞台排序
  const top5 = computeFeaturedTop5(games);
  assert.equal(top5.length, 5);
  assert.deepEqual(
    top5.slice(0, 3).map((g) => g.slug),
    FLAGSHIP_SLUGS,
    'computeFeaturedTop5 必须将 3 款旗舰排入主打街机舞台前 3（且前 5）'
  );

  const renderJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/modules/arcade/render.js'), 'utf8');
  assert.match(renderJs, /FEATURED \/\/ 主打街机舞台/);
  assert.match(renderJs, /主打精选 #/);

  // 验证 3 款旗舰 /play/:slug/v1/ 严格 CSP 与 16:9 cover.svg 200 OK 且无脚本/外链
  for (const slug of FLAGSHIP_SLUGS) {
    const playRes = await spectator.get(`/play/${slug}/v1/`);
    assert.equal(playRes.status, 200, `/play/${slug}/v1/ 应返回 200`);
    const csp = playRes.headers.get('content-security-policy') || '';
    assert.equal(csp, PLAY_SECURITY_CSP);
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);

    const coverRes = await spectator.get(`/games/${slug}/cover.svg`);
    assert.equal(coverRes.status, 200, `${slug} cover.svg 应返回 200`);
    assert.match(coverRes.headers.get('content-type') || '', /^image\/svg\+xml/i);
    assert.match(coverRes.text, /viewBox="0 0 640 360"/);
    assert.ok(!/<script\b/i.test(coverRes.text), `${slug} cover.svg 严禁包含 <script>`);
    assert.ok(!/\bon[a-z]+\s*=/i.test(coverRes.text), `${slug} cover.svg 严禁包含 on*= 事件`);
    const strippedXmlns = coverRes.text.replace(/http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)/gi, '');
    assert.ok(!/https?:\/\/|javascript:/i.test(strippedXmlns), `${slug} cover.svg 严禁包含外链或伪协议`);
  }
});

test('2. 《赛博血契扑克》2–6人联机手牌防偷看、免注册开局、Bot补位与 VM 按键/每日种子', async () => {
  // 2.1 HTTP + SSE 联机手牌防偷看与免注册开局 + Bot 补位
  const createRes = await hostUser.post('/api/arcade/rooms', {
    slug: 'cyber-blood-poker',
    maxPlayers: 4,
    allowBotFill: true,
  });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;
  assert.equal(createRes.data.room.maxPlayers, 4);

  assert.equal((await guest1.post(`/api/arcade/rooms/${code}/join`, {})).data.room.mySeat, 1);
  assert.equal((await guest2.post(`/api/arcade/rooms/${code}/join`, {})).data.room.mySeat, 2);
  // 第 4 个席位使用 Bot 补位并开局（同时验证第 3 个免注册访客仍可正常加入另一桌）
  const botRes = await hostUser.post(`/api/arcade/rooms/${code}/bots`, { action: 'add' });
  assert.equal(botRes.status, 200);
  assert.equal(botRes.data.room.seats.filter((s) => s.isBot).length, 1);

  assert.equal((await guest1.post(`/api/arcade/rooms/${code}/ready`, { ready: true })).status, 200);
  assert.equal((await guest2.post(`/api/arcade/rooms/${code}/ready`, { ready: true })).status, 200);
  const startRes = await hostUser.post(`/api/arcade/rooms/${code}/start`, {});
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.room.status, 'playing');

  const sse0 = await openSse(port, `/api/arcade/rooms/${code}/stream`, hostUser.getCookie());
  const sse1 = await openSse(port, `/api/arcade/rooms/${code}/stream`, guest1.getCookie());
  const sse2 = await openSse(port, `/api/arcade/rooms/${code}/stream`, guest2.getCookie());
  const sseSpec = await openSse(port, `/api/arcade/rooms/${code}/stream`, spectator.getCookie());

  try {
    const publicState = {
      roundNo: 1,
      stateSeq: 1,
      handNo: 1,
      phase: 'preflop',
      totalPot: 30,
      communityCards: [],
      seats: [
        { seat: 0, nickname: '旗舰房主', chips: 1490, cardCount: 2, skillCount: 2, folded: false },
        { seat: 1, nickname: '免注册客机1', chips: 1480, cardCount: 2, skillCount: 2, folded: false },
        { seat: 2, nickname: '免注册客机2', chips: 1500, cardCount: 2, skillCount: 2, folded: false },
        { seat: 3, nickname: 'NEON-BOT #1', chips: 1500, cardCount: 2, skillCount: 2, folded: false, isBot: true },
      ],
    };
    const privates = {
      '0': { handNo: 1, hand: [{ r: 14, s: 'S' }, { r: 14, s: 'H' }], skills: ['sniff', 'firewall'], sniffIntel: [] },
      '1': { handNo: 1, hand: [{ r: 13, s: 'D' }, { r: 12, s: 'C' }], skills: ['emp', 'blood'], sniffIntel: ['底牌情报-SEAT1'] },
      '2': { handNo: 1, hand: [{ r: 7, s: 'C' }, { r: 2, s: 'D' }], skills: ['firewall', 'sniff'], sniffIntel: [] },
      '3': { handNo: 1, hand: [{ r: 10, s: 'S' }, { r: 9, s: 'S' }], skills: ['emp', 'blood'], sniffIntel: [] },
    };
    const hostState = { deckSecretMarker: 'DECK_SECRET_MARKER_POKER', handsBySeat: privates };

    const snapRes = await hostUser.put(`/api/arcade/rooms/${code}/snapshot`, {
      publicState,
      privateStates: privates,
      hostState,
    });
    assert.equal(snapRes.status, 200);

    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'sync',
      data: { publicState },
      targetSeat: null,
    });
    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'private',
      data: privates['1'],
      targetSeat: 1,
    });
    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'private',
      data: privates['2'],
      targetSeat: 2,
    });
    await wait(120);

    // 验证 SSE 隔离
    const sse1Str = JSON.stringify(sse1.events);
    const sse2Str = JSON.stringify(sse2.events);
    const sseSpecStr = JSON.stringify(sseSpec.events);
    assert.ok(sse1Str.includes('底牌情报-SEAT1'), 'Seat 1 SSE 应收到自身定向私密发牌');
    assert.ok(!sse1Str.includes('"r":14'), 'Seat 1 SSE 绝不可泄露 Seat 0 的 A♠/A♥ 底牌');
    assert.ok(!sse2Str.includes('底牌情报-SEAT1'), 'Seat 2 SSE 绝不可泄露 Seat 1 的嗅探情报');
    assert.ok(!sseSpecStr.includes('底牌情报-SEAT1') && !sseSpecStr.includes('"emp"'), '旁观者 SSE 绝不可见任何私密底牌或技能');

    // 验证 GET /api/arcade/rooms/:code 隔离
    const roomHost = await hostUser.get(`/api/arcade/rooms/${code}`);
    assert.equal(roomHost.data.snapshot.hostState.deckSecretMarker, 'DECK_SECRET_MARKER_POKER');

    const roomSeat1 = await guest1.get(`/api/arcade/rooms/${code}`);
    assert.equal(roomSeat1.status, 200);
    assert.equal(roomSeat1.data.snapshot.hostState, null, '非房主 Seat 1 的 hostState 必须为 null');
    assert.deepEqual(roomSeat1.data.snapshot.privateState.skills, ['emp', 'blood']);
    assert.ok(!roomSeat1.text.includes('DECK_SECRET_MARKER_POKER'), 'Seat 1 响应体绝不可含 hostState');
    assert.ok(!roomSeat1.text.includes('"r":14'), 'Seat 1 响应体绝不可泄露 Seat 0 底牌');

    const roomSpec = await spectator.get(`/api/arcade/rooms/${code}`);
    assert.equal(roomSpec.data.room.mySeat, -1);
    assert.equal(roomSpec.data.snapshot.privateState, null, '旁观者 privateState 必须为 null');
    assert.equal(roomSpec.data.snapshot.hostState, null, '旁观者 hostState 必须为 null');
    assert.ok(!roomSpec.text.includes('DECK_SECRET_MARKER_POKER'));
  } finally {
    sse0.close();
    sse1.close();
    sse2.close();
    sseSpec.close();
  }

  // 验证房主 + 3 名免注册访客通过同一房间码加入 4 人局并直接开局
  const create2 = await hostUser.post('/api/arcade/rooms', { slug: 'cyber-blood-poker', maxPlayers: 4 });
  assert.equal(create2.status, 201);
  const code4h = create2.data.room.code;
  assert.equal((await guest1.post(`/api/arcade/rooms/${code4h}/join`, {})).data.room.mySeat, 1);
  assert.equal((await guest2.post(`/api/arcade/rooms/${code4h}/join`, {})).data.room.mySeat, 2);
  assert.equal((await guest3.post(`/api/arcade/rooms/${code4h}/join`, {})).data.room.mySeat, 3);
  for (const g of [guest1, guest2, guest3]) {
    assert.equal((await g.post(`/api/arcade/rooms/${code4h}/ready`, { ready: true })).status, 200);
  }
  const start4h = await hostUser.post(`/api/arcade/rooms/${code4h}/start`, {});
  assert.equal(start4h.status, 200);
  assert.equal(start4h.data.room.status, 'playing');

  // 2.2 Node VM 沙箱：验证每日种子确定性、义体干扰/协议嗅探隔离、按键事件（C/R/F/1/2）与联机广播隔离
  const dailyInfo = await spectator.get('/api/arcade/games/cyber-blood-poker/daily');
  assert.equal(dailyInfo.status, 200);
  assert.match(dailyInfo.data.seed, /^[0-9a-f]{8}$/);

  const vmRunA = createGameVmHarness('cyber-blood-poker', { daily: { available: true, ...dailyInfo.data } });
  const vmRunB = createGameVmHarness('cyber-blood-poker', { daily: { available: true, ...dailyInfo.data } });
  try {
    const holeA = vmRunA.elMap.get('myHoleCards').innerHTML;
    const holeB = vmRunB.elMap.get('myHoleCards').innerHTML;
    assert.ok(holeA.length > 20, '开局应渲染本人底牌');
    assert.equal(holeA, holeB, '同一每日种子下两次独立运行生成的底牌必须完全一致');
    assert.equal(
      vmRunA.elMap.get('skillSlot0').innerHTML,
      vmRunB.elMap.get('skillSlot0').innerHTML,
      '同一每日种子下技能配发必须确定性一致'
    );
  } finally {
    vmRunA.dispose();
    vmRunB.dispose();
  }

  // 在联机房主 VM 中验证发牌时 saveSnapshot / sendTo / broadcast 的隔离与按键（1/2/C/R/F）
  const capturedCalls = [];
  const mpVm = createGameVmHarness('cyber-blood-poker', {
    room: {
      roomCode: 'PKR888',
      status: 'playing',
      roundNo: 1,
      mySeat: 0,
      hostSeat: 0,
      isHost: true,
      seats: [
        { seat: 0, nickname: '房主', isBot: false, online: true, ready: true },
        { seat: 1, nickname: '客机', isBot: false, online: true, ready: true },
      ],
    },
    onSdkCall: (name, payload) => capturedCalls.push({ name, payload }),
  });
  try {
    const snapCall = capturedCalls.find((c) => c.name === 'room.saveSnapshot');
    assert.ok(snapCall, '联机开局必须调用 saveSnapshot');
    assert.ok(snapCall.payload.privateStates['0'].hand.length === 2);
    assert.ok(snapCall.payload.privateStates['1'].hand.length === 2);
    assert.ok(snapCall.payload.hostState?.handsBySeat, 'hostState 应保存全员底牌供房主重连恢复');

    const bcCall = capturedCalls.find((c) => c.name === 'room.broadcast' && c.payload.type === 'sync');
    assert.ok(bcCall, '联机开局应广播公开状态');
    const bcJson = JSON.stringify(bcCall.payload);
    assert.ok(!bcJson.includes('"handsBySeat"') && !bcJson.includes('"skills"'), 'broadcast 不得泄露手牌与技能');

    const sendSeat1 = capturedCalls.find((c) => c.name === 'room.sendTo' && c.payload.targetSeat === 1);
    assert.ok(sendSeat1 && Array.isArray(sendSeat1.payload.data.hand), '应通过 sendTo(1) 定向发放 Seat 1 手牌');

    // 验证协议嗅探（sniff）与电磁干扰（emp）逻辑（每街每人限 1 次技能，先测先手座，再跟注切换回合测另一座）
    const initSync = capturedCalls.find((c) => c.name === 'room.broadcast' && c.payload.type === 'sync');
    const firstTurnSeat = initSync.payload.data.publicState.turnSeat;
    const otherSeat = firstTurnSeat === 0 ? 1 : 0;
    const skillsMap = snapCall.payload.hostState.skillsBySeat;
    let firstUsedSkill = false;
    let otherEmpJammed = false;

    if (skillsMap[firstTurnSeat]?.includes('sniff')) {
      const slotIdx = skillsMap[firstTurnSeat].indexOf('sniff');
      const beforeLen = capturedCalls.length;
      mpVm.emitRoom('event', { fromSeat: firstTurnSeat, type: 'action', data: { action: 'skill', slotIdx, targetMode: 'board' } });
      const postCalls = capturedCalls.slice(beforeLen);
      const sniffPriv = postCalls.find(
        (c) => c.name === 'room.sendTo' && c.payload.targetSeat === firstTurnSeat && c.payload.data?.sniffIntel?.length > 0
      );
      assert.ok(sniffPriv, '协议嗅探结果应通过 sendTo 仅回传给发起嗅探的座位');
      const sniffBc = postCalls.filter((c) => c.name === 'room.broadcast');
      assert.ok(!JSON.stringify(sniffBc).includes('下张公牌'), '协议嗅探情报绝不可泄露到 broadcast');
      firstUsedSkill = true;
    } else if (skillsMap[firstTurnSeat]?.includes('emp')) {
      const slotIdx = skillsMap[firstTurnSeat].indexOf('emp');
      const beforeEmp = capturedCalls.length;
      mpVm.emitRoom('event', {
        fromSeat: firstTurnSeat,
        type: 'action',
        data: { action: 'skill', slotIdx, targetMode: 'seat', targetSeat: otherSeat },
      });
      const empSync = capturedCalls.slice(beforeEmp).find((c) => c.name === 'room.broadcast' && c.payload.type === 'sync');
      const targetPub = empSync?.payload?.data?.publicState?.seats?.find((x) => x.seat === otherSeat);
      assert.equal(targetPub?.empJammed, true, '电磁干扰应置目标座位 empJammed=true');
      firstUsedSkill = true;
      otherEmpJammed = true;
    }

    // 先手跟注切换回合至 otherSeat，再测试 otherSeat 的技能（若已被 emp 干扰则验证技能被禁用）
    mpVm.emitRoom('event', { fromSeat: firstTurnSeat, type: 'action', data: { kind: 'call' } });
    if (skillsMap[otherSeat]?.includes('emp')) {
      const slotIdx = skillsMap[otherSeat].indexOf('emp');
      const beforeEmp = capturedCalls.length;
      mpVm.emitRoom('event', {
        fromSeat: otherSeat,
        type: 'action',
        data: { action: 'skill', slotIdx, targetMode: 'seat', targetSeat: firstTurnSeat },
      });
      const empSync = capturedCalls.slice(beforeEmp).find((c) => c.name === 'room.broadcast' && c.payload.type === 'sync');
      const targetPub = empSync?.payload?.data?.publicState?.seats?.find((x) => x.seat === firstTurnSeat);
      if (otherEmpJammed) {
        assert.equal(empSync, undefined, '被电磁干扰的目标本街应无法释放技能');
      } else {
        assert.equal(targetPub?.empJammed, true, '电磁干扰应置目标座位 empJammed=true');
      }
    } else if (skillsMap[otherSeat]?.includes('sniff') && !otherEmpJammed) {
      const slotIdx = skillsMap[otherSeat].indexOf('sniff');
      const beforeLen = capturedCalls.length;
      mpVm.emitRoom('event', { fromSeat: otherSeat, type: 'action', data: { action: 'skill', slotIdx, targetMode: 'board' } });
      const postCalls = capturedCalls.slice(beforeLen);
      const sniffPriv = postCalls.find(
        (c) => c.name === 'room.sendTo' && c.payload.targetSeat === otherSeat && c.payload.data?.sniffIntel?.length > 0
      );
      assert.ok(sniffPriv, '协议嗅探结果应通过 sendTo 仅回传给发起嗅探的座位');
    }
    void firstUsedSkill;

    assert.doesNotThrow(() => {
      for (const k of ['1', '2', 'ArrowUp', 'ArrowDown', 'c', 'r', 'f']) {
        mpVm.pressKey(k);
      }
    });
  } finally {
    mpVm.dispose();
  }
});

test('3. 《黑墙爬塔》深度肉鸽每日种子一致性、成就白名单持久化、#u 档案可见性与按键事件', async () => {
  const dailyRes = await spectator.get('/api/arcade/games/blackwall-spire/daily');
  assert.equal(dailyRes.status, 200);
  assert.equal(dailyRes.data.supportsDaily, true);
  assert.equal(dailyRes.data.date, beijingDateString());
  assert.match(dailyRes.data.seed, /^[0-9a-f]{8}$/);

  // 3.1 同种子在两个独立 VM 中生成完全一致的 3 层地图与起始构筑
  const vm1 = createGameVmHarness('blackwall-spire', { daily: { available: true, ...dailyRes.data } });
  const vm2 = createGameVmHarness('blackwall-spire', { daily: { available: true, ...dailyRes.data } });
  const vmOther = createGameVmHarness('blackwall-spire', {
    daily: { available: true, date: dailyRes.data.date, seed: 'deadbeef' },
  });

  try {
    vm1.elMap.get('btnNewRun').click();
    vm2.elMap.get('btnNewRun').click();
    vmOther.elMap.get('btnNewRun').click();

    const extractMapSig = (vmInst) =>
      vmInst.elMap.get('mapNodes').children.map((btn) => ({
        cls: btn.className,
        left: btn.style.left,
        top: btn.style.top,
        text: btn.children.map((c) => c.textContent).join(':'),
      }));

    const sig1 = extractMapSig(vm1);
    const sig2 = extractMapSig(vm2);
    const sigOther = extractMapSig(vmOther);

    assert.equal(sig1.length, 15, '每层分支地图应包含 3+3+3+3+2+1 = 15 个节点');
    assert.deepEqual(sig1, sig2, '同一每日种子在独立运行下必须生成完全一致的分支地图');
    assert.notDeepEqual(sig1, sigOther, '不同种子应生成不同的地图节点分布');
    assert.equal(
      vm1.elMap.get('relicBar').children[0]?.textContent,
      vm2.elMap.get('relicBar').children[0]?.textContent,
      '同一每日种子下初始遗物必须一致'
    );
    assert.ok(vm1.savedSlots.has(`daily_${dailyRes.data.date}`), '每日挑战应使用独立 daily_YYYY-MM-DD 存档槽');
    assert.equal(vm1.savedSlots.has('run'), false, '每日挑战严禁覆盖常规 run 存档槽');

    // 进入第 1 个可达战斗节点，验证关键按键（1~9, E, Space, M, Esc）不抛异常
    const reachableBtn = vm1.elMap.get('mapNodes').children.find((b) => b.classList.contains('reachable'));
    assert.ok(reachableBtn, '开局第 0 行应存在可达节点');
    reachableBtn.click();
    assert.equal(vm1.elMap.get('screenCombat').classList.contains('hidden'), false, '点击节点应进入战斗界面');
    assert.ok(vm1.elMap.get('handArea').children.length >= 5, '战斗开局至少抽 5 张手牌');

    // 验证按键状态流转：M 打开路线预览弹窗、Esc 关闭弹窗、1 打出卡牌、E/Space 结束回合不抛异常
    const handBefore = vm1.elMap.get('handArea').children.length;
    vm1.pressKey('m');
    assert.equal(vm1.elMap.get('modalOverlay').classList.contains('hidden'), false, '按 M 应打开三层分支路线预览弹窗');
    vm1.pressKey('Escape');
    assert.equal(vm1.elMap.get('modalOverlay').classList.contains('hidden'), true, '按 Esc 应关闭弹窗');

    assert.doesNotThrow(() => {
      vm1.pressKey('1');
      for (const k of ['2', '3', '4', '5', '6', '7', '8', '9', 'e', ' ']) {
        vm1.pressKey(k);
      }
    });
    const handAfter = vm1.elMap.get('handArea').children.length;
    assert.ok(handAfter !== handBefore || vm1.elMap.get('combatLog').textContent.length > 0, '按键交互应真实推进出牌或回合日志');
  } finally {
    vm1.dispose();
    vm2.dispose();
    vmOther.dispose();
  }

  // 3.2 验证每日成绩提交 + 6 项成就白名单解锁持久化及 #u/<username> 档案可见性
  const scoreRes = await regPlayer.post('/api/arcade/games/blackwall-spire/scores', {
    score: 2880,
    mode: `daily:${dailyRes.data.date}`,
    duration_ms: 45000,
  });
  assert.equal(scoreRes.status, 201);
  assert.equal(scoreRes.data.personalBest, 2880);

  const spireAchIds = [
    'spire-act1-clear',
    'spire-elite-hunter',
    'spire-relic-4',
    'spire-combo-6',
    'spire-victory',
    'spire-clutch-kill',
  ];
  for (const achId of spireAchIds) {
    const r = await regPlayer.post('/api/arcade/games/blackwall-spire/achievements', { ach_id: achId });
    assert.equal(r.status, 201, `成就 ${achId} 应成功解锁`);
    assert.equal(r.data.achievement.id, achId);
  }

  const profileRes = await spectator.get('/api/players/flagship_ace');
  assert.equal(profileRes.status, 200);
  assert.equal(profileRes.data.stats.achievementsUnlocked, 6);
  const spireWall = profileRes.data.achievementWall.find((g) => g.slug === 'blackwall-spire');
  assert.ok(spireWall, '玩家档案奖杯墙应展示《黑墙爬塔》成就');
  assert.equal(spireWall.items.length, 6);
});

test('4. 《暗网卧底》4–6人联机 + NEON-BOT 补位 + 身份隐私隔离 + 投票放逐与终局结算', async () => {
  // 4.1 6 人房仅 2 名真人时不允许直接开局，添加 NEON-BOT 补位至 >=4 人后成功开局
  const createRes = await hostUser.post('/api/arcade/rooms', {
    slug: 'darknet-werewolf',
    maxPlayers: 6,
    allowBotFill: true,
  });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;
  assert.equal(createRes.data.room.minPlayers, 4);
  assert.equal(createRes.data.room.maxPlayers, 6);

  assert.equal((await guest1.post(`/api/arcade/rooms/${code}/join`, {})).data.room.mySeat, 1);
  assert.equal((await guest1.post(`/api/arcade/rooms/${code}/ready`, { ready: true })).status, 200);

  // 仅 2 人（< minPlayers=4）不可开局
  assert.equal((await hostUser.post(`/api/arcade/rooms/${code}/start`, {})).status, 400);

  // 添加 4 名 NEON-BOT 补满 6 人桌
  for (let i = 0; i < 4; i += 1) {
    const addBot = await hostUser.post(`/api/arcade/rooms/${code}/bots`, { action: 'add' });
    assert.equal(addBot.status, 200);
  }
  const roomBeforeStart = await hostUser.get(`/api/arcade/rooms/${code}`);
  const botSeats = roomBeforeStart.data.room.seats.filter((s) => s.isBot);
  assert.equal(botSeats.length, 4);
  assert.ok(botSeats.every((s) => String(s.nickname).startsWith('NEON-BOT')));

  const startRes = await hostUser.post(`/api/arcade/rooms/${code}/start`, {});
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.room.status, 'playing');

  // 4.2 验证 SSE 与快照按座位严格隔离身份（双狼协商走 sendTo、审计员查验走 sendTo、publicState 零身份泄露、旁观者隔离）
  const sseHost = await openSse(port, `/api/arcade/rooms/${code}/stream`, hostUser.getCookie());
  const sseSeat1 = await openSse(port, `/api/arcade/rooms/${code}/stream`, guest1.getCookie());
  const sseSpec = await openSse(port, `/api/arcade/rooms/${code}/stream`, spectator.getCookie());

  try {
    // 设 Seat 0=wolf, Seat 1=seer, Seat 2=wolf, Seat 3=guard, Seat 4/5=villager
    const pubState = {
      roundNo: 1,
      stateSeq: 1,
      phase: 'NIGHT',
      day: 1,
      playerCount: 6,
      wolfTotal: 2,
      players: roomBeforeStart.data.room.seats.map((s) => ({
        seat: s.seatIndex,
        name: s.nickname,
        alive: true,
        isBot: s.isBot,
        online: true,
        revealedRole: null,
      })),
      chatLog: [],
    };
    const privates = {
      '0': { seat: 0, role: 'wolf', wolfMates: [0, 2], wolfChat: [{ seat: 0, text: 'WOLF_SECRET_KILL_3' }] },
      '1': { seat: 1, role: 'seer', wolfMates: [], inspectLog: [{ night: 1, targetSeat: 2, isWolf: true }] },
      '2': { seat: 2, role: 'wolf', wolfMates: [0, 2], wolfChat: [{ seat: 0, text: 'WOLF_SECRET_KILL_3' }] },
      '3': { seat: 3, role: 'guard', wolfMates: [], lastGuardedSeat: 1 },
      '4': { seat: 4, role: 'villager', wolfMates: [] },
      '5': { seat: 5, role: 'villager', wolfMates: [] },
    };
    const hostState = { roles: { 0: 'wolf', 1: 'seer', 2: 'wolf', 3: 'guard', 4: 'villager', 5: 'villager' } };

    assert.equal(
      (await hostUser.put(`/api/arcade/rooms/${code}/snapshot`, { publicState: pubState, privateStates: privates, hostState })).status,
      200
    );

    // 狼人协商走 sendTo(2)，审计查验走 sendTo(1)，公共态走 broadcast
    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'wolf_chat',
      data: { entry: { seat: 0, text: 'WOLF_SECRET_KILL_3' } },
      targetSeat: 2,
    });
    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'inspect_result',
      data: { night: 1, targetSeat: 2, targetName: 'NEON-BOT #1', isWolf: true },
      targetSeat: 1,
    });
    await hostUser.post(`/api/arcade/rooms/${code}/event`, {
      type: 'sync',
      data: { publicState: pubState },
      targetSeat: null,
    });
    await wait(120);

    const seat1Events = JSON.stringify(sseSeat1.events);
    const specEvents = JSON.stringify(sseSpec.events);
    assert.ok(seat1Events.includes('inspect_result'), '审计员 Seat 1 应收到定向查验结果');
    assert.ok(!seat1Events.includes('WOLF_SECRET_KILL_3'), '好人 Seat 1 绝不可收到双狼夜间协商');
    assert.ok(!specEvents.includes('WOLF_SECRET_KILL_3') && !specEvents.includes('inspect_result'), '旁观者 SSE 零身份泄露');

    const seat1Detail = await guest1.get(`/api/arcade/rooms/${code}`);
    assert.equal(seat1Detail.data.snapshot.hostState, null, '非房主 hostState 必须为 null');
    assert.equal(seat1Detail.data.snapshot.privateState.role, 'seer');
    assert.ok(seat1Detail.data.snapshot.publicState.players.every((p) => p.revealedRole === null), 'publicState 不得暴露存活玩家角色');
    assert.ok(!seat1Detail.text.includes('WOLF_SECRET_KILL_3'));

    const specDetail = await spectator.get(`/api/arcade/rooms/${code}`);
    assert.equal(specDetail.data.snapshot.privateState, null, '旁观者 privateState 必须为 null');
    assert.equal(specDetail.data.snapshot.hostState, null, '旁观者 hostState 必须为 null');
    assert.ok(!specDetail.text.includes('"seer"') && !specDetail.text.includes('"guard"'), '旁观者响应体不可见存活角色');

    // 4.3 终局 finish 结算持久化
    const finRes = await hostUser.post(`/api/arcade/rooms/${code}/finish`, {
      winnerSeats: [1, 3, 4, 5],
      scores: { '0': 200, '1': 1900, '2': 200, '3': 1900, '4': 1400, '5': 1400 },
      summary: '好人阵营投票放逐全部暗网卧底获胜',
    });
    assert.equal(finRes.status, 200);
    assert.equal(finRes.data.room.status, 'finished');
    assert.deepEqual(finRes.data.result.winnerSeats, [1, 3, 4, 5]);
  } finally {
    sseHost.close();
    sseSeat1.close();
    sseSpec.close();
  }

  // 4.4 Node VM 驱动《暗网卧底》完整对局流转（夜间查验/守卫/狼刀 -> 天亮 -> 白天投票放逐 -> 终局 finishMatch）及按键校验
  const vmCalls = [];
  const wwVm = createGameVmHarness('darknet-werewolf', {
    room: {
      roomCode: 'WRW666',
      status: 'playing',
      roundNo: 1,
      mySeat: 0,
      hostSeat: 0,
      isHost: true,
      seats: [
        { seat: 0, nickname: '房主', isBot: false, online: true },
        { seat: 1, nickname: '玩家1', isBot: false, online: true },
        { seat: 2, nickname: 'Bot2', isBot: true, online: true },
        { seat: 3, nickname: 'Bot3', isBot: true, online: true },
      ],
    },
    onSdkCall: (name, payload) => vmCalls.push({ name, payload }),
  });

  try {
    const snap0 = vmCalls.find((c) => c.name === 'room.saveSnapshot');
    assert.ok(snap0, '暗网卧底开局必须保存分离快照');
    const rolesMap = snap0.payload.hostState.roles;
    assert.equal(Object.keys(rolesMap).length, 4);
    assert.ok(snap0.payload.publicState.players.every((p) => p.revealedRole === null), '开局 publicState 绝不可泄露身份');

    // 验证按键（1..6, Space, m, Escape）不抛异常
    assert.doesNotThrow(() => {
      for (const k of ['1', '2', '3', '4', ' ', 'm', 'Escape', 'Escape']) {
        wwVm.pressKey(k);
      }
    });

    // 若非房主，确保白天投票事件能走 sendToHost
    const wolfSeat = Number(Object.keys(rolesMap).find((s) => rolesMap[s] === 'wolf'));
    const seerSeat = Number(Object.keys(rolesMap).find((s) => rolesMap[s] === 'seer'));
    const guardSeat = Number(Object.keys(rolesMap).find((s) => rolesMap[s] === 'guard'));
    const villagerSeat = Number(Object.keys(rolesMap).find((s) => rolesMap[s] === 'villager'));

    // 模拟夜间各角色通过 room:event 上报房主，推进至 DAWN -> DAY_DISCUSS -> DAY_VOTE 并放逐狼人终局
    if (wolfSeat !== 0) {
      wwVm.emitRoom('event', { fromSeat: wolfSeat, type: 'wolf_intent', data: { targetSeat: villagerSeat, text: '暗杀测试' } });
    }
    if (seerSeat !== 0) {
      wwVm.emitRoom('event', { fromSeat: seerSeat, type: 'seer_inspect', data: { targetSeat: wolfSeat } });
    }
    if (guardSeat !== 0) {
      wwVm.emitRoom('event', { fromSeat: guardSeat, type: 'guard_protect', data: { targetSeat: villagerSeat } });
    }
    // 驱动房主自身夜间行动（若房主是狼/审计/守卫）
    const myRole = rolesMap[0];
    if (myRole === 'wolf') {
      wwVm.clickDynamic(wwVm.elMap.get('actionBody'), { 'data-act': 'wolf-kill', 'data-seat': String(villagerSeat) });
    } else if (myRole === 'seer') {
      wwVm.clickDynamic(wwVm.elMap.get('actionBody'), { 'data-act': 'seer-inspect', 'data-seat': String(wolfSeat) });
    } else if (myRole === 'guard') {
      wwVm.clickDynamic(wwVm.elMap.get('actionBody'), { 'data-act': 'guard-protect', 'data-seat': String(villagerSeat) });
    }

    // 确认查验结果定向 sendTo 给了审计员
    if (seerSeat !== 0) {
      const seerMsg = vmCalls.find((c) => c.name === 'room.sendTo' && c.payload.targetSeat === seerSeat && c.payload.type === 'inspect_result');
      assert.ok(seerMsg && seerMsg.payload.data.isWolf === true, '审计员查验卧底应通过 sendTo 定向回传 isWolf=true');
    }
    // 确认全员 broadcast 从未泄露 roles 对象
    const allBroadcasts = vmCalls.filter((c) => c.name === 'room.broadcast');
    for (const bc of allBroadcasts) {
      const ps = bc.payload?.data?.publicState;
      if (ps && ps.phase !== 'FINISHED') {
        assert.ok(ps.players.every((p) => p.revealedRole === null), '非终局广播绝不可暴露任何角色');
      }
    }

    // 等待 DAWN (2.6s) 自然进入 DAY_DISCUSS，或直接点击准备投票/全员投票放逐狼人完成闭环
    await wait(2900);
    for (const s of [0, 1, 2, 3]) {
      if (s === 0) wwVm.clickDynamic(wwVm.elMap.get('actionBody'), { 'data-act': 'ready-vote' });
      else wwVm.emitRoom('event', { fromSeat: s, type: 'ready_vote', data: {} });
    }
    for (const s of [0, 1, 2, 3]) {
      if (s === 0) wwVm.clickDynamic(wwVm.elMap.get('actionBody'), { 'data-act': 'day-vote', 'data-seat': String(wolfSeat) });
      else wwVm.emitRoom('event', { fromSeat: s, type: 'day_vote', data: { targetSeat: wolfSeat } });
    }

    const finCall = vmCalls.find((c) => c.name === 'room.finishMatch');
    assert.ok(finCall, '放逐唯一暗网卧底后应自动触发 finishMatch 结算');
    assert.ok(finCall.payload.winnerSeats.includes(seerSeat), '好人阵营应获胜');
  } finally {
    wwVm.dispose();
  }

  // 4.5 6 人 VM 额外验证双狼夜间协商仅走 sendTo 给狼队友，绝不泄露给好人或 broadcast
  const vm6Calls = [];
  const ww6Vm = createGameVmHarness('darknet-werewolf', {
    room: {
      roomCode: 'WRW667',
      status: 'playing',
      roundNo: 1,
      mySeat: 0,
      hostSeat: 0,
      isHost: true,
      seats: [0, 1, 2, 3, 4, 5].map((s) => ({ seat: s, nickname: `节点${s}`, isBot: false, online: true })),
    },
    onSdkCall: (name, payload) => vm6Calls.push({ name, payload }),
  });
  try {
    const snap6 = vm6Calls.find((c) => c.name === 'room.saveSnapshot');
    assert.ok(snap6, '6 人局开局必须保存分离快照');
    const roles6 = snap6.payload.hostState.roles;
    const wolves6 = Object.keys(roles6).filter((s) => roles6[s] === 'wolf').map(Number);
    const nonWolves6 = Object.keys(roles6).filter((s) => roles6[s] !== 'wolf').map(Number);
    assert.equal(wolves6.length, 2, '6 人局必须分配 2 名暗网卧底');

    const senderWolf = wolves6.find((s) => s !== 0) ?? wolves6[0];
    const mateWolf = wolves6.find((s) => s !== senderWolf);
    const beforeLen = vm6Calls.length;
    if (senderWolf === 0) {
      ww6Vm.clickDynamic(ww6Vm.elMap.get('actionBody'), { 'data-act': 'wolf-kill', 'data-seat': String(nonWolves6[0]) });
    } else {
      ww6Vm.emitRoom('event', { fromSeat: senderWolf, type: 'wolf_intent', data: { targetSeat: nonWolves6[0], text: 'SECRET_DOUBLE_WOLF_CODE' } });
    }
    const relayCalls = vm6Calls.slice(beforeLen);
    if (mateWolf !== 0) {
      const toMate = relayCalls.find((c) => c.name === 'room.sendTo' && c.payload.targetSeat === mateWolf && c.payload.type === 'wolf_chat');
      assert.ok(toMate, '双狼夜间协商必须通过 sendTo(wolf_chat) 定向发送给狼队友');
    }
    for (const nw of nonWolves6) {
      const leakedToGood = relayCalls.find((c) => c.name === 'room.sendTo' && c.payload.targetSeat === nw && c.payload.type === 'wolf_chat');
      assert.equal(leakedToGood, undefined, `绝不可向好人座位 ${nw} 发送 wolf_chat`);
    }
    assert.ok(!JSON.stringify(relayCalls.filter((c) => c.name === 'room.broadcast')).includes('SECRET_DOUBLE_WOLF_CODE'));
  } finally {
    ww6Vm.dispose();
  }
});

test('5. 全量 --strict 校验一致性：3 款旗舰游戏全部通过 verify-arcade-games.mjs --strict', async () => {
  for (const slug of FLAGSHIP_SLUGS) {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['scripts/verify-arcade-games.mjs', '--strict', slug],
      { cwd: PROJECT_ROOT }
    );
    assert.match(stdout, new RegExp(`\\[PASS\\]\\s+${slug}`), `${slug} --strict 校验失败: ${stdout}\n${stderr}`);
  }
});
