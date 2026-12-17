/**
 * TRPG 多 AI 防共振与调度引擎单元测试（使用 Node 24 内置 node:test）
 *
 * 运行命令（Node.js 20+ / 24）：
 *   node --test scripts/test-trpg-ai-anti-resonance.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTrpgAiScheduler,
  MAX_CHAIN_DEPTH,
  parseExplicitMention,
  pickNpcForHumanMessage,
} from '../src/utils/trpgAi.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE_ROOM = {
  id: 101,
  title: '雨夜零号列车',
  ai_kp_enabled: 1,
  ai_kp_mode: 'manual',
  ai_auto_paused: 0,
};

const SAMPLE_NPCS = [
  {
    id: 1,
    room_id: 101,
    name: '林雾',
    role: '义体医生',
    trigger_mode: 'auto',
    keywords: '医生,诊所,手术',
    cooldown_sec: 15,
    last_spoke_at: 0,
    enabled: 1,
  },
  {
    id: 2,
    room_id: 101,
    name: '陈默',
    role: '安保主管',
    trigger_mode: 'auto',
    keywords: '安保,门禁,监控',
    cooldown_sec: 15,
    last_spoke_at: 0,
    enabled: 1,
  },
  {
    id: 3,
    room_id: 101,
    name: '白鸦',
    role: '情报贩子',
    trigger_mode: 'mention',
    keywords: '黑市,情报',
    cooldown_sec: 15,
    last_spoke_at: 0,
    enabled: 1,
  },
  {
    id: 4,
    room_id: 101,
    name: '休眠者',
    role: '暂离角色',
    trigger_mode: 'off',
    keywords: '休眠',
    cooldown_sec: 15,
    last_spoke_at: 0,
    enabled: 1,
  },
];

const SAMPLE_CHARS = [
  { user_id: 10, char_name: '阿哲' },
  { user_id: 11, char_name: '苏晴' },
];

test('防线 1：硬隔离铁律 — ai_kp / ai_npc / system / ooc / 密语日志绝不二次触发调度', async () => {
  let triggeredCount = 0;
  const scheduler = createTrpgAiScheduler({ debounceMs: 25 });
  const handlers = {
    runKp: async () => {
      triggeredCount += 1;
      return {};
    },
    runNpc: async () => {
      triggeredCount += 1;
      return {};
    },
  };

  const blockedLogs = [
    { id: 1, actor_kind: 'ai_kp', msg_type: 'kp', is_secret: 0, content: '@林雾 你怎么看？' },
    { id: 2, actor_kind: 'ai_npc', msg_type: 'ic', is_secret: 0, content: '@陈默 @KP 快来帮我！' },
    { id: 3, actor_kind: 'system', msg_type: 'kp', is_secret: 0, content: '@KP 系统提示' },
    { id: 4, actor_kind: 'human', msg_type: 'ooc', is_secret: 0, content: '@林雾 场外问一下规则' },
    { id: 5, actor_kind: 'human', msg_type: 'ic', is_secret: 1, content: '@KP 密语偷看线索' },
  ];

  for (const log of blockedLogs) {
    const res = scheduler.onHumanLogCreated({
      roomId: 101,
      room: BASE_ROOM,
      npcs: SAMPLE_NPCS,
      characters: SAMPLE_CHARS,
      log,
      user: { id: 10, role: 'user' },
      handlers,
    });
    assert.equal(res.accepted, false);
    assert.equal(res.reason, 'hard_isolation_blocked');
  }

  await sleep(60);
  assert.equal(triggeredCount, 0, '任何非人类/OOC/密语日志都不得触发 AI 执行');
});

test('防线 2 & 3：连续人类短句防抖合并，且同一回合(turn)最多仅产生 1 条自动 NPC 回复', async () => {
  const npcCalls = [];
  const statusEvents = [];
  const scheduler = createTrpgAiScheduler({ debounceMs: 40 });

  const handlers = {
    onStatus: (ev) => statusEvents.push(ev),
    runNpc: async (ctx) => {
      npcCalls.push(ctx);
      // 模拟 AI NPC 产出后若误调回流入口也必须被硬隔离拦截
      const echo = scheduler.onHumanLogCreated({
        roomId: 101,
        room: BASE_ROOM,
        npcs: SAMPLE_NPCS,
        characters: SAMPLE_CHARS,
        log: {
          id: 900 + npcCalls.length,
          actor_kind: 'ai_npc',
          msg_type: 'ic',
          is_secret: 0,
          content: '陈默，你也来说两句！',
        },
        user: { id: 10, role: 'user' },
        handlers,
      });
      assert.equal(echo.accepted, false);
      return {};
    },
  };

  // 人类玩家连续发 3 条短句（在 40ms 防抖窗口内）
  scheduler.onHumanLogCreated({
    roomId: 101,
    room: BASE_ROOM,
    npcs: SAMPLE_NPCS,
    characters: SAMPLE_CHARS,
    log: { id: 501, user_id: 10, actor_kind: 'human', msg_type: 'ic', is_secret: 0, content: '有人吗？' },
    user: { id: 10, role: 'user' },
    handlers,
  });
  scheduler.onHumanLogCreated({
    roomId: 101,
    room: BASE_ROOM,
    npcs: SAMPLE_NPCS,
    characters: SAMPLE_CHARS,
    log: { id: 502, user_id: 10, actor_kind: 'human', msg_type: 'ic', is_secret: 0, content: '诊所里的灯怎么闪了一下' },
    user: { id: 10, role: 'user' },
    handlers,
  });
  scheduler.onHumanLogCreated({
    roomId: 101,
    room: BASE_ROOM,
    npcs: SAMPLE_NPCS,
    characters: SAMPLE_CHARS,
    log: { id: 503, user_id: 10, actor_kind: 'human', msg_type: 'ic', is_secret: 0, content: '刚才手术台旁边有人影！' },
    user: { id: 10, role: 'user' },
    handlers,
  });

  await sleep(100);
  assert.equal(npcCalls.length, 1, '防抖合并后同一回合只允许 1 名 NPC 响应');
  assert.equal(npcCalls[0].npc.name, '林雾', '命中关键词「诊所/手术」的林雾应胜出');
  assert.ok(npcCalls[0].mergedText.includes('有人吗？') && npcCalls[0].mergedText.includes('手术台'));
  assert.equal(statusEvents[0].busy, true);
  assert.equal(statusEvents[statusEvents.length - 1].busy, false, 'finally 必须广播 busy:false');
});

test('防线 3：人类互聊静默 & @点名跳过冷却立即精准唤醒唯一 NPC', () => {
  const now = 1_700_000_000_000;
  // 人类阿哲对人类苏晴说话，未提及任何 NPC 名或关键词 -> 静默
  const chatBetweenHumans = pickNpcForHumanMessage(
    null,
    BASE_ROOM,
    { id: 601, user_id: 10, content: '苏晴，你刚才去车厢尾端看到什么了吗？' },
    { now, npcs: SAMPLE_NPCS, characters: SAMPLE_CHARS }
  );
  assert.equal(chatBetweenHumans, null, '人类互聊且未提 NPC 时应保持沉默');

  // mention 模式 NPC 未被提及不入选；命中关键词入选
  const mentionOnlyHit = pickNpcForHumanMessage(
    null,
    BASE_ROOM,
    { id: 602, user_id: 10, content: '我想打听一下黑市的情报' },
    { now, npcs: SAMPLE_NPCS, characters: SAMPLE_CHARS }
  );
  assert.equal(mentionOnlyHit?.npc?.name, '白鸦');

  // 显式 @ 点名解析（多个 @ 严格只唤醒正文中最先出现的第一个匹配启用 NPC）
  const explicit = parseExplicitMention('@白鸦 @林雾 出来聊聊', SAMPLE_NPCS);
  assert.equal(explicit?.type, 'npc');
  assert.equal(explicit?.npc?.name, '白鸦');

  const kpExplicit = parseExplicitMention('@KP 请推进一下搜证线索', SAMPLE_NPCS);
  assert.equal(kpExplicit?.type, 'kp');
});

test('防线 4：受控接力上限 MAX_CHAIN_DEPTH = 2 — KP 可 cue 1 名 NPC，但 NPC 绝不继续接力', async () => {
  assert.equal(MAX_CHAIN_DEPTH, 2);
  const trace = [];
  const scheduler = createTrpgAiScheduler({ debounceMs: 20 });

  const handlers = {
    findNpcById: (id) => SAMPLE_NPCS.find((n) => n.id === Number(id)),
    runKp: async ({ chainDepth }) => {
      trace.push({ actor: 'kp', chainDepth });
      return { cueNpcId: 2, cuePrompt: '请陈默回应安保监控问题' };
    },
    runNpc: async ({ npc, chainDepth }) => {
      trace.push({ actor: `npc:${npc.name}`, chainDepth });
      // 即使 NPC 错误返回了 cueNpcId，调度器也不得触发 depth=3
      return { cueNpcId: 1 };
    },
  };

  scheduler.onHumanLogCreated({
    roomId: 101,
    room: BASE_ROOM,
    npcs: SAMPLE_NPCS,
    characters: SAMPLE_CHARS,
    log: { id: 701, user_id: 10, actor_kind: 'human', msg_type: 'ic', is_secret: 0, content: '@KP 我要查门禁监控' },
    user: { id: 10, role: 'admin' },
    handlers,
  });

  await sleep(80);
  assert.deepEqual(trace, [
    { actor: 'kp', chainDepth: 1 },
    { actor: 'npc:陈默', chainDepth: 2 },
  ]);
});

test('防线 5：房间滑动窗口速率限制（每分钟上限 10 次）与 ai_auto_paused 总开关', async () => {
  let fakeNow = 1_700_000_000_000;
  let rateLimitedHits = 0;
  const scheduler = createTrpgAiScheduler({
    debounceMs: 5,
    rateLimitMax: 10,
    rateLimitWindowMs: 60_000,
    nowFn: () => fakeNow,
  });

  for (let i = 0; i < 10; i += 1) {
    assert.equal(scheduler.checkRoomRateLimit(202).allowed, true);
  }
  const blocked = scheduler.checkRoomRateLimit(202);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.error, /AI 冷却中/);

  // 超过 60 秒滑动窗口恢复可用
  fakeNow += 61_000;
  assert.equal(scheduler.checkRoomRateLimit(202).allowed, true);

  // 总开关 ai_auto_paused = 1 时拒绝自动触发
  const pausedRes = scheduler.onHumanLogCreated({
    roomId: 101,
    room: { ...BASE_ROOM, ai_auto_paused: 1 },
    npcs: SAMPLE_NPCS,
    characters: SAMPLE_CHARS,
    log: { id: 801, user_id: 10, actor_kind: 'human', msg_type: 'ic', is_secret: 0, content: '有人吗？' },
    user: { id: 10, role: 'user' },
    handlers: {
      onRateLimited: () => {
        rateLimitedHits += 1;
      },
      runNpc: async () => ({}),
    },
  });
  assert.equal(pausedRes.accepted, false);
  assert.equal(pausedRes.reason, 'auto_paused');
  assert.equal(rateLimitedHits, 0);
});
