/**
 * TRPG AI KP & 多 AI NPC 端到端防共振、安全隐私与韧性回归测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. 防共振 5 场景（场景 A / B / C / D / E）
 *  2. 隐私隔离（ai_kp_outline / NPC secret_info / 私密召唤 SSE 与上下文隔离）
 *  3. 安全防御（XSS 载荷转义校验、非法 image_url / avatar_url 拦截）
 *  4. 韧性降级（非 JSON 乱码、上游 500/超时、无密钥本地推演 + finally 必然释放锁）
 *  5. 并发与真实取消（POST /ai/cancel 真正中断挂起中的上游 HTTP 请求并恢复 busy:false）
 *
 * 运行命令（Node.js 24）：
 *   node --test scripts/test-trpg-ai-regression.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-ai-reg-'));
const tmpDbPath = path.join(tmpDir, 'regression.db');
process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'trpg-regression-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';

const express = (await import('express')).default;
const { initDatabase } = await import('../src/db/init.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { attachUser } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const chatRoutes = (await import('../src/routes/chat.js')).default;
const trpgRoutes = (await import('../src/routes/trpg.js')).default;
const { encryptSecret } = await import('../src/utils/security.js');
const { setSiteSetting } = await import('../src/utils/llm.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OBSERVE_SILENCE_MS = Number(process.env.TRPG_OBSERVE_MS || 10_000);

// ==================== 可控 Mock OpenAI 上游服务器 ====================
let mockMode = 'normal';
let mockCueNpcId = null;
let mockRequests = [];
let mockAbortedCount = 0;

const mockLlmServer = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    res.writeHead(404);
    res.end('not found');
    return;
  }

  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body || '{}');
    } catch {
      // ignore
    }
    mockRequests.push(parsed);

    const sysMsg = String(parsed?.messages?.[0]?.content || '');
    const isNpcCall = sysMsg.includes('请以该 NPC 的第一人称视角回复');

    if (mockMode === 'hang_until_abort') {
      let finished = false;
      const timer = setTimeout(() => {
        if (!finished && !res.writableEnded) {
          finished = true;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'mock-gpt',
              choices: [{ message: { content: JSON.stringify({ narration: '延迟响应完成' }) } }],
            })
          );
        }
      }, 8000);
      req.on('close', () => {
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          mockAbortedCount += 1;
        }
      });
      return;
    }

    if (mockMode === 'upstream_500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated upstream 500' }));
      return;
    }

    if (mockMode === 'garbage_non_json' && !isNpcCall) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-gpt',
          choices: [{ message: { content: '这是一段完全没有 JSON 格式的自由旁白文本。' } }],
        })
      );
      return;
    }

    if (mockMode === 'xss_evil' && !isNpcCall) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-gpt',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narration: '发现可疑物证 <script>alert("xss")</script>',
                  scene_update: {
                    title: '<img src=x onerror=alert(1)>场景',
                    desc: '危险外链测试',
                    image: 'javascript:alert(9)',
                    mood: 'synth',
                  },
                  clues: [
                    {
                      title: '<img src=x onerror=alert(1)>',
                      detail: '<svg onload=alert(2)>恶意正文',
                      category: '密档',
                      target_char_name: 'all',
                      image_url: 'https://evil.example/bad.png',
                    },
                  ],
                }),
              },
            },
          ],
        })
      );
      return;
    }

    if (mockMode === 'private_alpha' && !isNpcCall) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-gpt',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narration: '【私密回执】KP_PRIVATE_REPLY_777：你在暗袋里摸到一张密令。',
                  clues: [
                    {
                      title: '私密纸条_777',
                      detail: '仅召唤者本人可见的秘密线索 KP_PRIVATE_CLUE_777',
                      category: '密档',
                      target_char_name: 'all',
                    },
                  ],
                }),
              },
            },
          ],
        })
      );
      return;
    }

    if (mockMode === 'cue_npc' && !isNpcCall) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'mock-gpt',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narration: '走廊尽头传来脚步声，KP 示意指定 NPC 开口接话。',
                  cue_npc_id: mockCueNpcId,
                }),
              },
            },
          ],
        })
      );
      return;
    }

    // 默认回复：如果是 NPC 调用，故意在台词里带 @NPC_A @KP 检验绝不会触发链式共振！
    const content = isNpcCall
      ? '（压低声音）@NPC_A @NPC_C @KP 你们听见了吗？门外似乎有人在偷听。'
      : JSON.stringify({
          narration: '雨滴敲打玻璃，终端屏幕上闪过一条新的异常日志，接下来你们打算怎么行动？',
        });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'mock-gpt',
        choices: [{ message: { content } }],
      })
    );
  });
});

// ==================== 简易带 Cookie 的 HTTP / SSE 客户端 ====================
function createClient(baseUrl) {
  let cookieHeader = '';

  async function req(method, urlPath, bodyObj) {
    const headers = {};
    if (cookieHeader) headers.Cookie = cookieHeader;
    if (bodyObj !== undefined) headers['Content-Type'] = 'application/json';

    const resp = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
    });
    const setCookie = resp.headers.get('set-cookie');
    if (setCookie) {
      cookieHeader = setCookie.split(';')[0];
    }
    const text = await resp.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { status: resp.status, data };
  }

  function openSse(urlPath) {
    const events = [];
    const rawChunks = [];
    let closed = false;
    let sseReq = null;

    const ready = new Promise((resolve, reject) => {
      const target = new URL(`${baseUrl}${urlPath}`);
      sseReq = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: 'GET',
          headers: cookieHeader ? { Cookie: cookieHeader } : {},
        },
        (res) => {
          let buf = '';
          resolve();
          res.on('data', (chunk) => {
            const str = chunk.toString('utf8');
            rawChunks.push(str);
            buf += str;
            let idx;
            while ((idx = buf.indexOf('\n\n')) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const evMatch = /^event:\s*(.+)$/m.exec(block);
              const dataMatch = /^data:\s*(.+)$/m.exec(block);
              if (evMatch && dataMatch) {
                try {
                  events.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
                } catch {
                  // ignore
                }
              }
            }
          });
        }
      );
      sseReq.on('error', (err) => {
        if (!closed) reject(err);
      });
      sseReq.end();
    });

    return {
      ready,
      events,
      getRawText: () => rawChunks.join(''),
      close: () => {
        closed = true;
        sseReq?.destroy();
      },
    };
  }

  return {
    get: (p) => req('GET', p),
    post: (p, b) => req('POST', p, b),
    put: (p, b) => req('PUT', p, b),
    del: (p) => req('DELETE', p),
    openSse,
  };
}

let appServer = null;
let baseUrl = '';
let mockBaseUrl = '';
let hostClient;
let playerAClient;
let playerBClient;

function configureMockLlm(enabled = true) {
  const db = getDb();
  if (enabled) {
    setSiteSetting(db, 'llm_api_url', mockBaseUrl);
    setSiteSetting(db, 'llm_model', 'mock-gpt');
    setSiteSetting(db, 'llm_api_key', encryptSecret('sk-mock-regression-key'));
  } else {
    setSiteSetting(db, 'llm_api_url', '');
    setSiteSetting(db, 'llm_api_key', '');
  }
}

test.before(async () => {
  initDatabase();

  await new Promise((resolve) => mockLlmServer.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${mockLlmServer.address().port}`;
  configureMockLlm(true);

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use(attachUser);
  app.use('/api/auth', authRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/trpg', trpgRoutes);

  appServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${appServer.address().port}`;

  hostClient = createClient(baseUrl);
  playerAClient = createClient(baseUrl);
  playerBClient = createClient(baseUrl);

  assert.equal(
    (await hostClient.post('/api/auth/register', { username: 'host_kp', nickname: '房主KP', password: 'password123' }))
      .status,
    201
  );
  assert.equal(
    (await playerAClient.post('/api/auth/register', { username: 'player_a', nickname: '玩家甲', password: 'password123' }))
      .status,
    201
  );
  assert.equal(
    (await playerBClient.post('/api/auth/register', { username: 'player_b', nickname: '玩家乙', password: 'password123' }))
      .status,
    201
  );
});

test.after(async () => {
  await new Promise((resolve) => appServer?.close(resolve));
  await new Promise((resolve) => mockLlmServer.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function createTestRoomWithThreeAutoNpcs(title) {
  const { status, data } = await hostClient.post('/api/trpg/rooms', {
    title,
    room_type: '赛博剧本杀',
    synopsis: '停电的深海潜艇里传出异常电波。',
    ai_kp_enabled: true,
    ai_kp_outline: 'TOP_SECRET_OUTLINE_DO_NOT_LEAK_42',
  });
  assert.equal(status, 201);
  const roomId = data.room.id;

  // 玩家甲、玩家乙分别入座角色卡
  assert.equal(
    (await playerAClient.post(`/api/trpg/rooms/${roomId}/character`, { char_name: '阿哲', char_role: '黑客' })).status,
    200
  );
  assert.equal(
    (await playerBClient.post(`/api/trpg/rooms/${roomId}/character`, { char_name: '苏晴', char_role: '记者' })).status,
    200
  );

  const npcs = [];
  for (const spec of [
    { name: 'NPC_A', role: '船医', keywords: '医药,手术', secret_info: 'SECRET_OF_NPC_A_888' },
    { name: 'NPC_B', role: '轮机长', keywords: '引擎,反应堆', secret_info: 'SECRET_OF_NPC_B_999' },
    { name: 'NPC_C', role: '声呐员', keywords: '声呐,潜望镜', secret_info: 'SECRET_OF_NPC_C_777' },
  ]) {
    const r = await hostClient.post(`/api/trpg/rooms/${roomId}/npcs`, {
      ...spec,
      trigger_mode: 'auto',
      cooldown_sec: 60,
      personality: '警惕且克制',
      public_bio: '神色凝重的船员',
    });
    assert.equal(r.status, 201);
    npcs.push(r.data.npc);
  }
  return { roomId, npcs };
}

test('防共振场景 A：3 个 auto NPC 同场，普通 IC 发言仅唤醒 1 名 NPC，且随后 10 秒内零二次跟风', async () => {
  mockMode = 'normal';
  const { roomId } = await createTestRoomWithThreeAutoNpcs('场景A-三Auto防共振');

  const sendRes = await playerAClient.post(`/api/trpg/rooms/${roomId}/logs`, {
    msg_type: 'ic',
    target: 'all',
    content: '舱室里的主电源怎么突然断了？刚才有人经过走廊吗？',
  });
  assert.equal(sendRes.status, 201);

  // 等待防抖(2000ms) + Mock LLM 响应落地
  let aiNpcLogs = [];
  for (let i = 0; i < 30; i += 1) {
    await sleep(150);
    const detail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
    aiNpcLogs = detail.data.logs.filter((l) => l.actor_kind === 'ai_npc');
    if (aiNpcLogs.length > 0) break;
  }
  assert.equal(aiNpcLogs.length, 1, '首个回合应当且只能唤醒 1 名 NPC');

  // NPC 台词中故意包含了 @NPC_A @NPC_C @KP —— 观察 10 秒，严禁任何其他 AI 跟风！
  await sleep(OBSERVE_SILENCE_MS);
  const afterDetail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  const allAiLogs = afterDetail.data.logs.filter((l) => l.actor_kind === 'ai_npc' || l.actor_kind === 'ai_kp');
  assert.equal(allAiLogs.length, 1, '10 秒静默观察期内绝不能出现任何二次 AI 跟风发言');
});

test('防共振场景 B：@NPC_B 点名跳过防抖与冷却期，立即仅唤醒 NPC_B，其余 NPC 沉默', async () => {
  mockMode = 'normal';
  const { roomId, npcs } = await createTestRoomWithThreeAutoNpcs('场景B-点名跳过冷却');
  const npcB = npcs[1];

  // 人为将 NPC_B 置入刚发完言的 60 秒冷却期内
  getDb().prepare('UPDATE trpg_npcs SET last_spoke_at = ? WHERE id = ?').run(Date.now(), npcB.id);

  const startedAt = Date.now();
  const sendRes = await playerAClient.post(`/api/trpg/rooms/${roomId}/logs`, {
    msg_type: 'ic',
    target: 'all',
    content: '@NPC_B 你怎么看？',
  });
  assert.equal(sendRes.status, 201);

  let aiLogs = [];
  for (let i = 0; i < 20; i += 1) {
    await sleep(80);
    const detail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
    aiLogs = detail.data.logs.filter((l) => l.actor_kind === 'ai_npc');
    if (aiLogs.length > 0) break;
  }
  const elapsed = Date.now() - startedAt;

  assert.equal(aiLogs.length, 1, '应仅唤醒 1 名 NPC');
  assert.equal(aiLogs[0].actor_npc_id, npcB.id, '应精准唤醒被 @ 的 NPC_B');
  assert.ok(elapsed < 1500, `显式 @ 点名应跳过 2000ms 防抖立即触发（实际 ${elapsed}ms）`);

  await sleep(2600);
  const finalDetail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  assert.equal(
    finalDetail.data.logs.filter((l) => l.actor_kind === 'ai_npc').length,
    1,
    'NPC_A 与 NPC_C 必须保持沉默'
  );
});

test('防共振场景 C：OOC 场外聊天与人类 A 对人类 B 说话时，所有 AI NPC 保持沉默', async () => {
  mockMode = 'normal';
  const { roomId } = await createTestRoomWithThreeAutoNpcs('场景C-OOC与人类互聊静默');

  assert.equal(
    (
      await playerAClient.post(`/api/trpg/rooms/${roomId}/logs`, {
        msg_type: 'ooc',
        target: 'all',
        content: '大家先歇两分钟，我去倒杯水 @NPC_A',
      })
    ).status,
    201
  );

  assert.equal(
    (
      await playerAClient.post(`/api/trpg/rooms/${roomId}/logs`, {
        msg_type: 'ic',
        target: 'all',
        content: '苏晴，你刚才看到桌上那块怀表了吗？',
      })
    ).status,
    201
  );

  await sleep(2800);
  const detail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  const aiLogs = detail.data.logs.filter((l) => l.actor_kind === 'ai_npc' || l.actor_kind === 'ai_kp');
  assert.equal(aiLogs.length, 0, 'OOC 与人类互聊期间所有 AI 必须完全沉默');
});

test('防共振场景 D：召唤 AI KP 抛球 cue_npc_id -> 严格执行 KP(1) -> 指定 NPC(2) 后硬终止', async () => {
  const { roomId, npcs } = await createTestRoomWithThreeAutoNpcs('场景D-受控抛球深度2');
  mockMode = 'cue_npc';
  mockCueNpcId = npcs[1].id;

  const summonRes = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '推进剧情并让轮机长出面回应',
    isPrivate: false,
  });
  assert.equal(summonRes.status, 201);
  assert.equal(summonRes.data.log.actor_kind, 'ai_kp');
  assert.equal(summonRes.data.actions.cueNpcId, npcs[1].id);

  // 等待 800ms 抛球延迟 + NPC 生成 + 额外观察窗口验证绝无第 3 跳
  await sleep(2500);
  const detail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  const aiChain = detail.data.logs.filter((l) => l.actor_kind === 'ai_kp' || l.actor_kind === 'ai_npc');
  assert.equal(aiChain.length, 2, '受控接力必须严格停在深度 2（1 条 KP + 1 条指定 NPC）');
  assert.equal(aiChain[0].actor_kind, 'ai_kp');
  assert.equal(aiChain[1].actor_kind, 'ai_npc');
  assert.equal(aiChain[1].actor_npc_id, npcs[1].id);
});

test('防共振场景 E：开启「⏸ 暂停 AI 接话」后自动 NPC 沉默，但手动召唤 KP 仍正常工作', async () => {
  mockMode = 'normal';
  const { roomId } = await createTestRoomWithThreeAutoNpcs('场景E-暂停总开关');

  const pauseRes = await hostClient.put(`/api/trpg/rooms/${roomId}/ai/pause`, { paused: true });
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.data.ai_auto_paused, 1);

  assert.equal(
    (
      await playerAClient.post(`/api/trpg/rooms/${roomId}/logs`, {
        msg_type: 'ic',
        target: 'all',
        content: '引擎室反应堆发出警报了，有人回答一下吗？',
      })
    ).status,
    201
  );

  await sleep(2600);
  const mid = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  assert.equal(mid.data.logs.filter((l) => l.actor_kind === 'ai_npc').length, 0, '暂停模式下自动 NPC 必须沉默');

  const kpRes = await playerAClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '手动召唤 KP 结算警报',
    isPrivate: false,
  });
  assert.equal(kpRes.status, 201);
  assert.equal(kpRes.data.log.actor_kind, 'ai_kp');
});

test('隐私回归 1 & 2：非房主拿不到大纲与他人 NPC 秘密；玩家 A 私密召唤 KP 绝不泄露给玩家 B 的 SSE/日志/后续 KP 上下文', async () => {
  const { roomId } = await createTestRoomWithThreeAutoNpcs('隐私隔离专项');

  // 1. 非房主检查 ai_kp_outline 与他人 NPC secret_info（响应 JSON 绝不能含这些字段或值）
  const playerRoom = await playerBClient.get(`/api/trpg/rooms/${roomId}`);
  assert.equal(playerRoom.status, 200);
  assert.equal('ai_kp_outline' in playerRoom.data.room, false, '非房主响应 JSON 绝不能含 ai_kp_outline 字段');
  assert.ok(!JSON.stringify(playerRoom.data).includes('TOP_SECRET_OUTLINE_DO_NOT_LEAK_42'));
  assert.ok(!JSON.stringify(playerRoom.data).includes('SECRET_OF_NPC_A_888'));

  const playerNpcs = await playerBClient.get(`/api/trpg/rooms/${roomId}/npcs`);
  assert.equal(playerNpcs.status, 200);
  for (const n of playerNpcs.data.npcs) {
    assert.equal('secret_info' in n, false, '非房主/非创建者响应 JSON 绝不能含他人 NPC 的 secret_info 字段');
  }

  // 房主自身可以看到大纲与秘密
  const hostRoom = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  assert.equal(hostRoom.data.room.ai_kp_outline, 'TOP_SECRET_OUTLINE_DO_NOT_LEAK_42');

  // 2. 玩家 B 实时订阅 SSE，玩家 A 私密召唤 KP
  const sseB = playerBClient.openSse(`/api/trpg/rooms/${roomId}/stream`);
  await sseB.ready;

  mockMode = 'private_alpha';
  const privRes = await playerAClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '偷偷检查暗袋 SECRET_ALPHA_XYZ_777',
    isPrivate: true,
  });
  assert.equal(privRes.status, 201);
  assert.equal(privRes.data.log.is_secret, 1);

  await sleep(300);
  sseB.close();

  const sseRaw = sseB.getRawText();
  assert.ok(!sseRaw.includes('KP_PRIVATE_REPLY_777'), '玩家 B 的 SSE 流绝不能收到玩家 A 的私密 KP 回复');
  assert.ok(!sseRaw.includes('SECRET_ALPHA_XYZ_777'), '玩家 B 的 SSE 流绝不能收到玩家 A 的密语');

  const bAfter = await playerBClient.get(`/api/trpg/rooms/${roomId}`);
  const bJson = JSON.stringify(bAfter.data);
  assert.ok(!bJson.includes('KP_PRIVATE_REPLY_777'), '玩家 B 的历史日志绝不能含玩家 A 的私密回复');
  assert.ok(!bJson.includes('KP_PRIVATE_CLUE_777'), '玩家 B 的线索板绝不能含玩家 A 的私密线索');

  // 3. 玩家 B 随后发起公开召唤 KP，检查喂给大模型的上下文绝不含玩家 A 的私密内容
  mockRequests = [];
  mockMode = 'normal';
  const pubRes = await playerBClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '环顾大厅情况',
    isPrivate: false,
  });
  assert.equal(pubRes.status, 201);
  assert.ok(mockRequests.length >= 1);
  const promptSentToLlm = JSON.stringify(mockRequests[mockRequests.length - 1]);
  assert.ok(!promptSentToLlm.includes('KP_PRIVATE_REPLY_777'), '公开召唤上下文绝不能混入他人私密日志');
  assert.ok(!promptSentToLlm.includes('SECRET_ALPHA_XYZ_777'), '公开召唤上下文绝不能混入他人密语');
});

test('安全回归：恶意 XSS 转义校验 & 非法 image_url / avatar_url 拦截', async () => {
  const { roomId } = await createTestRoomWithThreeAutoNpcs('安全XSS与URL拦截');

  // 1. 房间素材库与 NPC 头像拦截非法协议和外链
  const badAsset1 = await hostClient.post(`/api/trpg/rooms/${roomId}/assets`, {
    kind: 'scene',
    title: '恶意脚本图',
    image_url: 'javascript:alert(1)',
  });
  assert.equal(badAsset1.status, 400);

  const badAsset2 = await hostClient.post(`/api/trpg/rooms/${roomId}/assets`, {
    kind: 'scene',
    title: '非法外链图',
    image_url: 'https://evil.example/payload.png',
  });
  assert.equal(badAsset2.status, 400);

  const badNpc = await hostClient.post(`/api/trpg/rooms/${roomId}/npcs`, {
    name: '恶意头像NPC',
    avatar_url: 'javascript:alert(1)',
  });
  assert.equal(badNpc.status, 400);

  // 2. AI 返回恶意 XSS 与非法 image_url 时，服务端必须忽略非法图片路径
  mockMode = 'xss_evil';
  const res = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '检查终端',
    isPrivate: false,
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.actions.clues.length, 1);
  assert.equal(res.data.actions.clues[0].imageUrl, '', 'AI 伪造的外部线索图必须被忽略');

  const roomDetail = await hostClient.get(`/api/trpg/rooms/${roomId}`);
  assert.ok(
    !String(roomDetail.data.room.current_scene_image || '').startsWith('javascript:'),
    '场景图绝不允许写入 javascript: 协议'
  );

  // 3. 验证前端 escapeHtml 逻辑与 trpg 模块对线索/日志/场景全量转义
  const apiSource = fs.readFileSync(path.resolve('public/js/api.js'), 'utf8');
  const trpgDir = path.resolve('public/js/modules/trpg');
  const trpgSource = fs.existsSync(trpgDir)
    ? fs
        .readdirSync(trpgDir)
        .filter((f) => f.endsWith('.js'))
        .map((f) => fs.readFileSync(path.join(trpgDir, f), 'utf8'))
        .join('\n')
    : fs.readFileSync(path.resolve('public/js/modules/trpg.js'), 'utf8');
  assert.ok(apiSource.includes('export function escapeHtml'), 'api.js 必须导出 escapeHtml');
  assert.ok(trpgSource.includes('escapeHtml(cl.title)'), 'trpg 模块必须对线索标题做 escapeHtml');
  assert.ok(trpgSource.includes('escapeHtml(l.content)'), 'trpg 模块必须对日志内容做 escapeHtml');

  const escapeHtml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const escaped = escapeHtml(res.data.actions.clues[0].title);
  assert.equal(escaped, '&lt;img src=x onerror=alert(1)&gt;');
});

test('韧性回归：非 JSON 乱码 / 上游 500 / 无 API Key 优雅降级，且房间锁必然释放', async () => {
  const { roomId } = await createTestRoomWithThreeAutoNpcs('韧性降级测试');

  // 1. 非 JSON 乱码 -> 降级为纯文本旁白
  mockMode = 'garbage_non_json';
  const r1 = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '测试非JSON',
    isPrivate: false,
  });
  assert.equal(r1.status, 201);
  assert.ok(r1.data.log.content.includes('完全没有 JSON 格式'));
  assert.equal((await hostClient.get(`/api/trpg/rooms/${roomId}`)).data.aiState.busy, false);

  // 2. 上游 HTTP 500 -> 优雅降级到本地推演引擎
  mockMode = 'upstream_500';
  const r2 = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '搜查现场线索',
    intent: 'clue',
    isPrivate: false,
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.data.log.actor_kind, 'ai_kp');
  assert.equal((await hostClient.get(`/api/trpg/rooms/${roomId}`)).data.aiState.busy, false);

  // 3. 未配置 API Key -> 优雅降级到本地推演引擎
  configureMockLlm(false);
  const r3 = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '切换场景',
    intent: 'scene',
    isPrivate: false,
  });
  assert.equal(r3.status, 201);
  assert.equal(r3.data.log.actor_kind, 'ai_kp');
  assert.equal((await hostClient.get(`/api/trpg/rooms/${roomId}`)).data.aiState.busy, false);

  // 恢复 Mock 配置供后续测试使用
  configureMockLlm(true);
});

test('并发与真实取消：POST /ai/cancel 真正中断挂起中的上游请求并恢复 busy:false', async () => {
  const { roomId } = await createTestRoomWithThreeAutoNpcs('真实取消中断测试');
  mockMode = 'hang_until_abort';
  mockAbortedCount = 0;

  const sse = hostClient.openSse(`/api/trpg/rooms/${roomId}/stream`);
  await sse.ready;

  const startedAt = Date.now();
  const summonPromise = hostClient.post(`/api/trpg/rooms/${roomId}/ai/summon-kp`, {
    prompt: '长时间推演测试',
    isPrivate: false,
  });

  // 等待 SSE 广播 busy:true
  for (let i = 0; i < 30; i += 1) {
    if (sse.events.some((e) => e.event === 'ai_status' && e.data?.busy === true)) break;
    await sleep(50);
  }
  assert.ok(
    sse.events.some((e) => e.event === 'ai_status' && e.data?.busy === true),
    '开始推演时应通过 SSE 广播 busy:true'
  );

  // 立即发送取消请求
  const cancelRes = await hostClient.post(`/api/trpg/rooms/${roomId}/ai/cancel`);
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.ok, true);

  const summonRes = await summonPromise;
  const elapsed = Date.now() - startedAt;
  await sleep(150);
  sse.close();

  assert.ok(elapsed < 2500, `取消后应立即返回而非苦等 8s（实际 ${elapsed}ms）`);
  assert.equal(summonRes.status, 499, '被取消的召唤请求应返回 499');
  assert.ok(mockAbortedCount >= 1, 'Mock 上游应真实观测到请求被 AbortController 中断');

  const statusEvents = sse.events.filter((e) => e.event === 'ai_status');
  assert.equal(statusEvents[statusEvents.length - 1]?.data?.busy, false, '取消后 SSE 必须恢复 busy:false');
  assert.equal((await hostClient.get(`/api/trpg/rooms/${roomId}`)).data.aiState.busy, false);
});
