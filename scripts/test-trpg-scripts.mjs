import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(__dirname, 'trpg-seed-data');
const IMG_DIR = path.join(ROOT_DIR, 'public', 'images', 'trpg');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-trpg-scripts-test-'));
const testDbPath = path.join(tmpDir, 'test-trpg-scripts.db');
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'trpg-scripts-test-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';

const { default: express } = await import('express');
const { initDatabase } = await import('../src/db/init.js');
const { closeDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const { default: authRoutes } = await import('../src/routes/auth.js');
const { default: worksRoutes } = await import('../src/routes/works.js');
const { default: trpgRoutes } = await import('../src/routes/trpg.js');

initDatabase();
const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(attachUser);
app.use('/api/auth', authRoutes);
app.use('/api/works', worksRoutes);
app.use('/api/trpg', trpgRoutes);
app.use(express.static(path.join(ROOT_DIR, 'public')));

let server;
let baseUrl = '';

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function registerAndGetCookie(username, nickname) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'Password123!', nickname }),
  });
  assert.equal(res.status, 201);
  const rawSetCookie = res.headers.get('set-cookie') || '';
  const cookie = rawSetCookie.split(';')[0];
  assert.ok(cookie.length > 0);
  return cookie;
}

test('11 套剧本杀/跑团 JSON 数据包与 11 张专属 SVG 封面严格合规', () => {
  const files = fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.json')).sort();
  assert.equal(files.length, 11, '应包含 11 套原创剧本数据包');

  const NEW_SLUGS = new Set([
    'snowbound-server',
    'chrono-loop-09',
    'crimson-opera',
    'abyss-rig-7',
    'paper-bride-2099',
    'titan-mutiny',
  ]);
  const VALID_MOODS = new Set(['rain', 'synth', 'lofi', 'orbit']);
  const VALID_CLUE_CATS = new Set(['物证', '口供', '监控', '密档']);

  let murderCount = 0;
  let trpgCount = 0;
  const npcNames = new Set();

  for (const f of files) {
    const pack = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
    if (pack.category === '剧本杀') murderCount += 1;
    if (pack.category === '跑团') trpgCount += 1;

    assert.ok(pack.title && pack.summary && pack.body_md);
    assert.ok(Array.isArray(pack.acts) && pack.acts.length >= 4);
    if (NEW_SLUGS.has(pack.slug)) {
      assert.equal(pack.acts.length, 5, `${f} 应配置 5 幕结构`);
      assert.match(pack.ai_kp_outline, /【分幕节奏指引/);
    }
    assert.match(pack.ai_kp_outline, /【核心真相/);
    assert.match(pack.ai_kp_outline, /【关键禁忌】/);
    assert.equal(pack.initial_npcs.length, 4, `${f} 应配置 4 名 AI NPC`);
    assert.ok(pack.scene && VALID_MOODS.has(pack.scene.mood), `${f} 场景 mood 必须合法`);

    // 校验 gen_meta 体积不超 16 KB 上限
    const genMeta = JSON.stringify({
      preset_slug: pack.slug,
      category: pack.category,
      trpg_pack: {
        slug: pack.slug,
        category: pack.category,
        room_type: pack.room_type,
        max_players: pack.max_players,
        acts: pack.acts,
        ai_kp_persona: pack.ai_kp_persona,
        ai_kp_outline: pack.ai_kp_outline,
        scene: pack.scene,
        initial_npcs: pack.initial_npcs,
        initial_clues: pack.initial_clues,
      },
    });
    assert.ok(
      Buffer.byteLength(genMeta, 'utf8') <= 16384,
      `${f} 的 gen_meta 超出 16384 字节上限（实际 ${Buffer.byteLength(genMeta, 'utf8')}）`
    );

    // 五层防共振推荐搭配：每套仅 1 名 auto，其余 3 名 mention
    const autoCount = pack.initial_npcs.filter((n) => n.trigger_mode === 'auto').length;
    assert.equal(autoCount, 1, `${f} 应仅配置 1 名 auto NPC`);

    for (const n of pack.initial_npcs) {
      assert.ok(!npcNames.has(n.name), `全站 11 套剧本间不应出现重名 NPC：${n.name}`);
      npcNames.add(n.name);
      assert.ok(n.secret_info && n.keywords);
    }

    assert.equal(pack.initial_clues.length, 8, `${f} 应包含 8 条分幕线索`);
    for (const c of pack.initial_clues) {
      assert.ok(VALID_CLUE_CATS.has(c.category), `${f} 线索分类非法：${c.category}`);
    }
    if (NEW_SLUGS.has(pack.slug)) {
      const unlockActs = new Set(pack.initial_clues.map((c) => Number(c.unlock_act)));
      for (const actNo of [1, 2, 3, 4]) {
        assert.ok(unlockActs.has(actNo), `${f} 线索应覆盖第 ${actNo} 幕`);
      }
    }
    assert.ok(pack.cover_url.startsWith('/images/trpg/'));

    const svgPath = path.join(IMG_DIR, `${pack.slug}.svg`);
    assert.ok(fs.existsSync(svgPath), `缺少专属场景 SVG：${svgPath}`);
    const svg = fs.readFileSync(svgPath, 'utf8');
    assert.match(svg, /^<svg\b/i);
    assert.match(svg, /viewBox\s*=\s*["']0\s+0\s+640\s+360["']/i);
    assert.doesNotMatch(svg, /<script\b|\bon[a-z]+\s*=|javascript:/i);
    assert.doesNotMatch(svg, /<image\b[^>]*href\s*=\s*["']https?:/i);
    assert.doesNotMatch(svg, /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i);
  }

  assert.equal(npcNames.size, 44, '全站 11 套剧本应恰好包含 44 名互不重名 NPC');
  assert.equal(murderCount, 5, '应恰好包含 5 套剧本杀');
  assert.equal(trpgCount, 6, '应恰好包含 6 套跑团');
});

test('seed-trpg-scripts.mjs 幂等双跑并可在成果展示与静态路由正常读取', async () => {
  const env = { ...process.env, DB_PATH: testDbPath };
  const out1 = execFileSync(process.execPath, [path.join(__dirname, 'seed-trpg-scripts.mjs')], {
    env,
    encoding: 'utf8',
  });
  assert.match(out1, /新增 11 \/ 更新 0 \/ 跳过 0/);

  const out2 = execFileSync(process.execPath, [path.join(__dirname, 'seed-trpg-scripts.mjs')], {
    env,
    encoding: 'utf8',
  });
  assert.match(out2, /新增 0 \/ 更新 0 \/ 跳过 11/);

  const listRes = await fetch(`${baseUrl}/api/works?kind=script&limit=20`);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  const list = listData.works || listData.items || [];
  assert.equal(list.length, 11);

  for (const slug of ['blackout-express', 'snowbound-server', 'titan-mutiny']) {
    const svgRes = await fetch(`${baseUrl}/images/trpg/${slug}.svg`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/i);
  }
});

test('以精选剧本一键开房全自动装配大纲/NPC/线索，且严格隔离非房主隐私', async () => {
  const hostCookie = await registerAndGetCookie('script_host_1', '剧本房主');
  const playerCookie = await registerAndGetCookie('script_player_2', '普通调查员');

  const listRes = await fetch(`${baseUrl}/api/works?kind=script&limit=20`);
  const listBody = await listRes.json();
  const items = listBody.works || listBody.items || [];
  const target = items.find((w) => w.title.includes('零点黑匣'));
  assert.ok(target);

  const detailRes = await fetch(`${baseUrl}/api/works/${target.id}`);
  assert.equal(detailRes.status, 200);
  const detailData = await detailRes.json();
  const work = detailData.work || detailData;
  const genMeta = typeof work.gen_meta === 'string' ? JSON.parse(work.gen_meta) : work.gen_meta;
  const pack = genMeta?.trpg_pack;
  assert.ok(pack && Array.isArray(pack.initial_npcs) && pack.initial_npcs.length === 4);

  const createRes = await fetch(`${baseUrl}/api/trpg/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
    body: JSON.stringify({
      title: work.title,
      room_type: pack.room_type,
      max_players: pack.max_players,
      synopsis: work.summary,
      acts: pack.acts,
      ai_kp_enabled: true,
      ai_kp_persona: pack.ai_kp_persona,
      ai_kp_outline: pack.ai_kp_outline,
      scene: pack.scene,
      initial_npcs: pack.initial_npcs,
      initial_clues: pack.initial_clues,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.seeded.npcs, 4);
  assert.equal(created.seeded.clues, 8);
  assert.equal(created.room.current_scene_image, '/images/trpg/blackout-express.svg');
  assert.ok(created.room.ai_kp_outline.includes('陆沉舟'));

  const roomId = created.room.id;

  // 房主可读隐藏大纲与 NPC 秘密
  const hostRoomRes = await fetch(`${baseUrl}/api/trpg/rooms/${roomId}`, {
    headers: { Cookie: hostCookie },
  });
  assert.equal(hostRoomRes.status, 200);
  const hostRoom = await hostRoomRes.json();
  assert.ok(hostRoom.room.ai_kp_outline.includes('【核心真相】'));
  assert.equal(hostRoom.npcs.length, 4);
  assert.ok(hostRoom.npcs.every((n) => typeof n.secret_info === 'string' && n.secret_info.length > 0));
  assert.equal(hostRoom.clues.length, 8);

  // 非房主玩家绝不可收到 ai_kp_outline 与他人创建的 NPC secret_info
  const playerRoomRes = await fetch(`${baseUrl}/api/trpg/rooms/${roomId}`, {
    headers: { Cookie: playerCookie },
  });
  assert.equal(playerRoomRes.status, 200);
  const playerRoom = await playerRoomRes.json();
  assert.equal(playerRoom.room.ai_kp_outline, undefined, '非房主绝不可收到隐藏真相大纲');
  assert.equal(playerRoom.npcs.length, 4);
  assert.ok(
    playerRoom.npcs.every((n) => n.secret_info === undefined),
    '非房主绝不可收到他人创建的 NPC secret_info'
  );
});

test('跑团大厅 GET /api/trpg/presets 零剧透展示 11 套精选剧本，且 POST /from-preset/:workId 一键开房开玩', async () => {
  const hostCookie = await registerAndGetCookie('preset_host_1', '大厅开房房主');
  const guestCookie = await registerAndGetCookie('preset_player_2', '大厅围观玩家');

  const presetsRes = await fetch(`${baseUrl}/api/trpg/presets`);
  assert.equal(presetsRes.status, 200);
  const { presets } = await presetsRes.json();
  assert.equal(presets.length, 11, '大厅精选剧本库应直接展示全部 11 套剧本');
  assert.equal(presets.filter((p) => p.category === '剧本杀').length, 5);
  assert.equal(presets.filter((p) => p.category === '跑团').length, 6);

  const rawText = JSON.stringify(presets);
  assert.ok(!rawText.includes('ai_kp_outline'), '公开精选列表绝不可泄露 ai_kp_outline');
  assert.ok(!rawText.includes('secret_info'), '公开精选列表绝不可泄露 NPC secret_info');
  assert.ok(!rawText.includes('真凶'), '公开精选列表绝不可泄露真凶剧透');

  const casesToLaunch = [
    {
      slug: 'submerged-line-4',
      room_type: 'TRPG跑团',
      acts_count: 4,
      outlineToken: '零号折返线',
    },
    {
      slug: 'snowbound-server',
      room_type: '剧本杀',
      acts_count: 5,
      outlineToken: '韩明远',
    },
    {
      slug: 'chrono-loop-09',
      room_type: '剧本杀',
      acts_count: 5,
      outlineToken: '谢临川',
    },
    {
      slug: 'titan-mutiny',
      room_type: 'TRPG跑团',
      acts_count: 5,
      outlineToken: 'Vulture-4',
    },
  ];

  for (const c of casesToLaunch) {
    const pick = presets.find((p) => p.slug === c.slug);
    assert.ok(pick && pick.work_id > 0, `大厅 presets 缺少剧本 ${c.slug}`);
    assert.equal(pick.npc_count, 4);
    assert.equal(pick.clue_count, 8);
    assert.equal(pick.acts_count, c.acts_count);

    const launchRes = await fetch(`${baseUrl}/api/trpg/rooms/from-preset/${pick.work_id}`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
    });
    assert.equal(launchRes.status, 201);
    const launched = await launchRes.json();
    assert.equal(launched.room.room_type, c.room_type);
    assert.equal(launched.room.acts.length, c.acts_count);
    assert.equal(launched.seeded.npcs, 4);
    assert.equal(launched.seeded.clues, 8);
    assert.equal(launched.room.current_scene_image, `/images/trpg/${c.slug}.svg`);
    assert.ok(launched.room.ai_kp_outline.includes(c.outlineToken));

    const guestViewRes = await fetch(`${baseUrl}/api/trpg/rooms/${launched.room.id}`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(guestViewRes.status, 200);
    const guestView = await guestViewRes.json();
    assert.equal(guestView.room.ai_kp_outline, undefined);
    assert.ok(guestView.npcs.every((n) => n.secret_info === undefined));
  }
});
