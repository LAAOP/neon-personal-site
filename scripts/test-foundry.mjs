/**
 * 方案 6：NEON FOUNDRY（F0 底座 + F1 情报站）端到端回归测试（Node 24 node:test）
 *
 * 覆盖：
 *  1. FOUNDRY_TOKEN 开关守卫（未配置或 <32 字节全接口 404）与鉴权（无/错令牌 401，错令牌不占有效限流桶）
 *  2. 请求体积 >512KB 返回 413（Foundry 提示文案）、items 空或 >50 返回 400
 *  3. 同一有效令牌 1 分钟超 60 次返回 429（含 Retry-After）
 *  4. 9 种 kind 的合法导入、非法字段拦截与危险协议（javascript:/data:/vbscript: 含 Markdown/嵌套）拦截
 *  5. dedupe_key 幂等去重（duplicate: true 且不重复入库）
 *  6. 权限隔离（未登录、普通用户、游客访问 /api/foundry/admin/* 返回 403）
 *  7. 审核流、发布器与敏感词拦截：
 *     - PATCH 编辑保留 original_payload_json
 *     - intel_card 批量通过 -> sparks(is_public=1, user_id=admin.id) -> /api/garden?tag=情报 -> /api/chat /intel 命中
 *     - loungeGuard 内置与自定义敏感词阻止发布且不影响同批其余草稿
 *     - oss_candidate 批量通过 -> oss_projects(status='draft') 公开不可见，仅站长 includeDrafts=1 可见，转 published 后公开可见
 *     - 批量驳回必填 reject_reason，驳回理由与 editedFields 可通过 GET /api/foundry/feedback 取回
 *     - GET /api/foundry/context/:kind 严禁泄露私密灵感、私密待办或密码哈希
 *  8. Runner 骨架（evaluateHubPolicy、runDrySmokeJsonRepair）与 F1 纯函数（normalizeIntelUrl、parseFeedXml、verifyQuotesAgainstSource）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-foundry-test-'));
const tmpDbPath = path.join(tmpDir, 'foundry-test.db');

process.env.DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'foundry-test-secret-0123456789abcdef';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'foundry-admin-password-123';
process.env.NODE_ENV = 'test';
delete process.env.FOUNDRY_TOKEN;

const { initDatabase } = await import('../src/db/init.js');
const { closeDb, getDb } = await import('../src/db/index.js');
const { createApp } = await import('../src/server.js');
const { evaluateHubPolicy } = await import('./foundry/lib/hub.mjs');
const { runDrySmokeJsonRepair } = await import('./foundry/lib/json.mjs');
const { loadFoundryEnv } = await import('./foundry/lib/site.mjs');
const { resolveFoundryDataDir } = await import('./foundry/lib/store.mjs');
const { normalizeIntelUrl, parseFeedXml, verifyQuotesAgainstSource } = await import('./foundry/pipelines/intel.mjs');

const TOKEN_A = 'foundry-valid-token-alpha-0123456789abcdef';
const TOKEN_B = 'foundry-valid-token-bravo-0123456789abcdef';
const TOKEN_RATE = 'foundry-rate-limit-token-0123456789abcdef';

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

function createClient(baseUrl) {
  let cookie = '';
  async function req(method, urlPath, { body, rawBody, headers: extraHeaders = {} } = {}) {
    const headers = { ...extraHeaders };
    if (cookie && !headers.Cookie) headers.Cookie = cookie;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: payload,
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
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts) => req('POST', p, { ...opts, body }),
    put: (p, body, opts) => req('PUT', p, { ...opts, body }),
    patch: (p, body, opts) => req('PATCH', p, { ...opts, body }),
    raw: (method, p, rawBody, opts) => req(method, p, { ...opts, rawBody }),
  };
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function makeIntelDraft(suffix, overrides = {}) {
  return {
    kind: 'intel_card',
    target: 'garden',
    title: `情报标题 ${suffix}`,
    dedupe_key: `https://example.com/intel/${suffix}`,
    source: {
      worker: 'tokenhub',
      model: 'mock-model-a',
      promptVersion: 'v1',
      urls: [`https://example.com/intel/${suffix}`],
    },
    scores: { stars: 4, faithful: 0.95 },
    payload: {
      title: `情报标题 ${suffix}`,
      one_liner: `一句话总结 ${suffix}`,
      why_it_matters: `重要原因说明 ${suffix}`,
      key_points: [`核心要点 1 ${suffix}`, `核心要点 2 ${suffix}`],
      how_to_try: 'npm start',
      tags: ['AI', '开源'],
      category: 'AI 工具',
      stars: 4,
      quotes: [{ text: `原文摘录 ${suffix}`, from: '官方摘要' }],
      source_url: `https://example.com/intel/${suffix}`,
    },
    ...overrides,
  };
}

function buildKindTestCases() {
  return [
    {
      kind: 'intel_card',
      valid: makeIntelDraft('kind-intel-1'),
      invalid: {
        kind: 'intel_card',
        title: '缺少字段',
        dedupe_key: 'bad-intel-1',
        payload: { title: 'x', stars: 9 },
      },
      dangerous: makeIntelDraft('kind-intel-bad-proto', {
        payload: {
          ...makeIntelDraft('kind-intel-bad-proto').payload,
          quotes: [{ text: '点击 [恶意](javascript:alert(1))', from: '测试' }],
        },
      }),
    },
    {
      kind: 'oss_candidate',
      valid: {
        kind: 'oss_candidate',
        target: 'oss',
        title: 'Valid OSS Repo',
        dedupe_key: 'oss:kind-valid-1',
        payload: {
          name: 'Neon Demo Repo',
          repo_url: 'https://github.com/example-org/neon-demo-repo',
          tagline: '高质量自托管开源项目',
          category: 'AI 工具',
          tags: ['ai', 'self-hosted'],
          reason: '生态活跃且支持 Docker 一键部署',
          stars: 5,
        },
      },
      invalid: {
        kind: 'oss_candidate',
        title: 'Not GitHub',
        dedupe_key: 'oss:kind-invalid-1',
        payload: {
          name: 'Not GitHub',
          repo_url: 'https://gitlab.com/example/repo',
        },
      },
      dangerous: {
        kind: 'oss_candidate',
        title: 'Bad Protocol OSS',
        dedupe_key: 'oss:kind-danger-1',
        payload: {
          name: 'Danger OSS',
          repo_url: 'https://github.com/example-org/danger-oss',
          reason: '注意 [执行](data:text/html,<script>alert(1)</script>)',
        },
      },
    },
    {
      kind: 'arena_report',
      valid: {
        kind: 'arena_report',
        title: '本周免费模型竞技榜',
        dedupe_key: 'arena:2026-w52',
        payload: {
          period: '2026-W52',
          summary: '本周完成 4 赛道横向盲测对比。',
          tracks: [
            {
              name: '代码生成',
              rankings: [{ model: 'qwen-free', score: 92, note: '稳定输出 JSON' }],
            },
          ],
          models: ['qwen-free', 'glm-free'],
        },
      },
      invalid: {
        kind: 'arena_report',
        title: '空赛道',
        dedupe_key: 'arena:bad-1',
        payload: { period: '2026-W52', summary: '缺少 tracks', tracks: [] },
      },
      dangerous: {
        kind: 'arena_report',
        title: '危险协议战报',
        dedupe_key: 'arena:danger-1',
        payload: {
          period: '2026-W52',
          summary: '测试',
          tracks: [
            {
              name: '赛道',
              rankings: [{ model: 'm1', href: 'vbscript:msgbox(1)' }],
            },
          ],
        },
      },
    },
    {
      kind: 'game_pack',
      valid: {
        kind: 'game_pack',
        title: '暗网代号词库包',
        dedupe_key: 'pack:cyber-codenames:v1',
        payload: {
          game_slug: 'cyber-codenames',
          pack_key: 'cyber_pack_v1',
          title: '赛博朋克扩展词库',
          difficulty: 'normal',
          items: [{ word: '黑墙', hint: '隔离协议' }],
        },
      },
      invalid: {
        kind: 'game_pack',
        title: '非法 slug',
        dedupe_key: 'pack:bad-1',
        payload: {
          game_slug: 'INVALID_SLUG!',
          pack_key: 'ok_key',
          title: '无效',
          items: ['a'],
        },
      },
      dangerous: {
        kind: 'game_pack',
        title: '危险内容包',
        dedupe_key: 'pack:danger-1',
        payload: {
          game_slug: 'cyber-codenames',
          pack_key: 'danger_pack',
          title: '危险',
          items: [{ word: 'xss', payload: 'javascript:alert(1)' }],
        },
      },
    },
    {
      kind: 'lab_game',
      valid: {
        kind: 'lab_game',
        title: '实验游戏原型',
        dedupe_key: 'lab:neon-proto-1',
        payload: {
          slug: 'neon-proto-one',
          title: '霓虹原型一号',
          summary: '单文件实验性脉冲反应游戏。',
          genre: 'action',
          cover_svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#05050A"/></svg>',
        },
      },
      invalid: {
        kind: 'lab_game',
        title: '缺少必填 summary',
        dedupe_key: 'lab:bad-1',
        payload: {
          slug: 'neon-bad',
          title: '缺少字段',
          genre: 'action',
        },
      },
      dangerous: {
        kind: 'lab_game',
        title: '带脚本或危险协议的原型',
        dedupe_key: 'lab:danger-1',
        payload: {
          slug: 'neon-danger',
          title: '危险原型',
          summary: '含危险链接',
          genre: 'action',
          demo_url: 'data:text/html,<script>alert(1)</script>',
        },
      },
    },
    {
      kind: 'lore_entry',
      valid: {
        kind: 'lore_entry',
        title: '黑墙协议词条',
        dedupe_key: 'lore:blackwall-protocol',
        payload: {
          slug: 'blackwall-protocol',
          title: '黑墙协议',
          type: 'tech',
          summary: '隔离失控流窜 AI 的边境防火墙。',
          body_md: '## 背景\n黑墙由网监与独立骇客共同维护。',
          canon: 'canon',
          links: ['netwatch'],
        },
      },
      invalid: {
        kind: 'lore_entry',
        title: '非法 type',
        dedupe_key: 'lore:bad-1',
        payload: {
          slug: 'bad-lore',
          title: '非法类型',
          type: 'unknown_type',
          summary: '摘要',
          body_md: '正文',
        },
      },
      dangerous: {
        kind: 'lore_entry',
        title: '危险 Markdown 词条',
        dedupe_key: 'lore:danger-1',
        payload: {
          slug: 'danger-lore',
          title: '危险词条',
          type: 'tech',
          summary: '摘要',
          body_md: '查看 [档案](javascript:alert(1))',
        },
      },
    },
    {
      kind: 'trpg_script',
      valid: {
        kind: 'trpg_script',
        title: '零号车厢停电案',
        dedupe_key: 'trpg:train-zero-1',
        payload: {
          title: '零号车厢停电案',
          synopsis: '一列磁悬浮列车在隧道中停电 3 分钟后发生的失窃案。',
          acts: ['第一幕：车厢封锁', '第二幕：真相揭晓'],
          clues: [{ title: '烧毁的门禁卡', detail: '卡片芯片停留在 02:14', unlock_act: 1 }],
          npcs: [{ name: '林车长', role: '嫌疑人', bio: '值班乘务长' }],
        },
      },
      invalid: {
        kind: 'trpg_script',
        title: '空幕次剧本',
        dedupe_key: 'trpg:bad-1',
        payload: {
          title: '空幕次',
          synopsis: '无幕次',
          acts: [],
        },
      },
      dangerous: {
        kind: 'trpg_script',
        title: '危险线索剧本',
        dedupe_key: 'trpg:danger-1',
        payload: {
          title: '危险剧本',
          synopsis: '包含危险协议',
          acts: ['第一幕'],
          clues: [{ title: '链接线索', detail: '打开 [监控](vbscript:alert(1))', unlock_act: 1 }],
        },
      },
    },
    {
      kind: 'ops_report',
      valid: {
        kind: 'ops_report',
        title: '站点周度运维简报',
        dedupe_key: 'ops:2026-w52',
        payload: {
          period: '2026-W52',
          summary: '服务整体可用性 99.98%，无 P0 故障。',
          highlights: ['首屏体积下降 71%'],
          anomalies: [],
          suggestions: ['定期清理 30 天前错误指纹'],
        },
      },
      invalid: {
        kind: 'ops_report',
        title: '缺少 summary',
        dedupe_key: 'ops:bad-1',
        payload: {
          period: '2026-W52',
        },
      },
      dangerous: {
        kind: 'ops_report',
        title: '危险运维简报',
        dedupe_key: 'ops:danger-1',
        payload: {
          period: '2026-W52',
          summary: '测试',
          highlights: ['[修复脚本](javascript:alert(1))'],
        },
      },
    },
    {
      kind: 'pet_lines',
      valid: {
        kind: 'pet_lines',
        title: 'NEON-NEKO 夜间台词包',
        dedupe_key: 'pet:night-v1',
        payload: {
          audience: 'user',
          mood: 'chill',
          lines: ['夜深了，记得喝水喵。', '代码写完先跑一遍测试喵！'],
        },
      },
      invalid: {
        kind: 'pet_lines',
        title: '非法受众',
        dedupe_key: 'pet:bad-1',
        payload: {
          audience: 'robot',
          lines: ['hi'],
        },
      },
      dangerous: {
        kind: 'pet_lines',
        title: '危险台词包',
        dedupe_key: 'pet:danger-1',
        payload: {
          audience: 'all',
          lines: ['点这里 data:text/html,<script>alert(1)</script>'],
        },
      },
    },
  ];
}

let server;
let baseUrl;
let anon;
let adminClient;
let userClient;
let guestClient;

test.before(async () => {
  initDatabase();
  const app = createApp();
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  anon = createClient(baseUrl);
  adminClient = createClient(baseUrl);
  userClient = createClient(baseUrl);
  guestClient = createClient(baseUrl);

  const loginRes = await adminClient.post('/api/auth/login', {
    username: 'admin',
    password: 'foundry-admin-password-123',
  });
  assert.equal(loginRes.status, 200);

  const regRes = await userClient.post('/api/auth/register', {
    username: 'foundry_member',
    nickname: '工坊普通成员',
    password: 'Password123!',
  });
  assert.equal(regRes.status, 201);

  const guestRes = await guestClient.post('/api/auth/guest', { nickname: '工坊访客' });
  assert.equal(guestRes.status, 201);
});

test.after(async () => {
  delete process.env.FOUNDRY_TOKEN;
  if (server) {
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  closeDb();
  cleanupDbFiles(tmpDbPath);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. 开关守卫（未配或 <32B 全返回 404）与 Token 鉴权（无/错令牌 401）', async () => {
  // 1.1 未配置 FOUNDRY_TOKEN 时，所有 /api/foundry/* 一律返回 404
  delete process.env.FOUNDRY_TOKEN;
  for (const [method, endpoint, body] of [
    ['POST', '/api/foundry/drafts', { items: [makeIntelDraft('off-1')] }],
    ['GET', '/api/foundry/feedback', undefined],
    ['GET', '/api/foundry/context/intel_card', undefined],
    ['GET', '/api/foundry/admin/drafts', undefined],
  ]) {
    const res = method === 'POST'
      ? await anon.post(endpoint, body)
      : await adminClient.get(endpoint);
    assert.equal(res.status, 404, `未配置令牌时 ${method} ${endpoint} 必须返回 404`);
    assert.equal(res.data?.error, 'Foundry 功能未启用');
  }

  // 1.2 FOUNDRY_TOKEN 长度 < 32 字节时，同样全部返回 404
  process.env.FOUNDRY_TOKEN = 'too-short-token-under-32-bytes'; // 30 bytes
  for (const [method, endpoint, body] of [
    ['POST', '/api/foundry/drafts', { items: [makeIntelDraft('short-1')] }],
    ['GET', '/api/foundry/feedback', undefined],
    ['GET', '/api/foundry/context/intel_card', undefined],
    ['GET', '/api/foundry/admin/drafts', undefined],
  ]) {
    const res = method === 'POST'
      ? await anon.post(endpoint, body, { headers: authHeader(process.env.FOUNDRY_TOKEN) })
      : await adminClient.get(endpoint, { headers: authHeader(process.env.FOUNDRY_TOKEN) });
    assert.equal(res.status, 404, `令牌不足 32 字节时 ${method} ${endpoint} 必须返回 404`);
  }

  // 1.3 配置 >=32 字节有效令牌后，无令牌或错误令牌返回 401
  process.env.FOUNDRY_TOKEN = TOKEN_A;
  const noAuth = await anon.post('/api/foundry/drafts', { items: [makeIntelDraft('no-auth')] });
  assert.equal(noAuth.status, 401);

  for (const endpoint of ['/api/foundry/feedback', '/api/foundry/context/intel_card']) {
    const missingRes = await anon.get(endpoint);
    assert.equal(missingRes.status, 401, `${endpoint} 无令牌应返回 401`);
    const badRes = await anon.get(endpoint, { headers: authHeader('wrong-token-0123456789abcdef0123456789') });
    assert.equal(badRes.status, 401, `${endpoint} 错误令牌应返回 401`);
  }
});

test('2. 体积 >512KB 返回 413、空数组或 >50 条返回 400', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_A;

  // 构造超过 512KB 的合法 JSON 请求体
  const oversizedJson = JSON.stringify({
    items: [],
    pad: 'x'.repeat(530 * 1024),
  });
  const bigRes = await anon.raw('POST', '/api/foundry/drafts', oversizedJson, {
    headers: authHeader(TOKEN_A),
  });
  assert.equal(bigRes.status, 413);
  assert.equal(bigRes.data?.error, '请求体过大，单次请控制在 512 KB 以内');

  // 空数组 / 缺少 items
  const emptyRes1 = await anon.post('/api/foundry/drafts', { items: [] }, { headers: authHeader(TOKEN_A) });
  assert.equal(emptyRes1.status, 400);
  const emptyRes2 = await anon.post('/api/foundry/drafts', {}, { headers: authHeader(TOKEN_A) });
  assert.equal(emptyRes2.status, 400);

  // 超过 50 条
  const tooMany = Array.from({ length: 51 }, (_, i) => makeIntelDraft(`too-many-${i}`));
  const over50Res = await anon.post('/api/foundry/drafts', { items: tooMany }, { headers: authHeader(TOKEN_A) });
  assert.equal(over50Res.status, 400);
});

test('3. 9 种 kind Schema 校验、危险协议拦截与幂等 dedupe_key 去重', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_A;
  const cases = buildKindTestCases();
  assert.equal(cases.length, 9, '必须覆盖全部 9 种 kind');

  for (const tc of cases) {
    // 合法导入
    const okRes = await anon.post('/api/foundry/drafts', { items: [tc.valid] }, { headers: authHeader(TOKEN_A) });
    assert.equal(okRes.status, 201, `${tc.kind} 合法导入应返回 201: ${okRes.text}`);
    assert.equal(okRes.data.inserted, 1);
    assert.equal(okRes.data.failed, 0);
    assert.equal(okRes.data.results[0].ok, true);
    assert.equal(okRes.data.results[0].duplicate, false);

    // 缺少必填/非法字段拒收
    const badRes = await anon.post('/api/foundry/drafts', { items: [tc.invalid] }, { headers: authHeader(TOKEN_A) });
    assert.equal(badRes.status, 200);
    assert.equal(badRes.data.inserted, 0);
    assert.equal(badRes.data.failed, 1, `${tc.kind} 非法字段应失败`);
    assert.equal(badRes.data.results[0].ok, false);

    // 危险协议拦截（javascript:/data:/vbscript:）
    const dangerRes = await anon.post('/api/foundry/drafts', { items: [tc.dangerous] }, { headers: authHeader(TOKEN_A) });
    assert.equal(dangerRes.status, 200);
    assert.equal(dangerRes.data.inserted, 0);
    assert.equal(dangerRes.data.failed, 1, `${tc.kind} 危险协议应被拦截`);
    assert.equal(dangerRes.data.results[0].ok, false);
  }

  // 验证嵌套 source.urls 中的危险协议也被拦截
  const nestedDanger = makeIntelDraft('nested-source-danger', {
    source: { worker: 'tokenhub', urls: ['javascript:alert(1)'] },
  });
  const nestedRes = await anon.post('/api/foundry/drafts', { items: [nestedDanger] }, { headers: authHeader(TOKEN_A) });
  assert.equal(nestedRes.data.inserted, 0);
  assert.equal(nestedRes.data.failed, 1);

  // 幂等去重：重复导入相同 dedupe_key 返回 duplicate: true 且数据库不新增
  const db = getDb();
  const countBefore = db.prepare('SELECT COUNT(*) AS c FROM foundry_drafts').get().c;
  const dupRes = await anon.post('/api/foundry/drafts', { items: [cases[0].valid] }, { headers: authHeader(TOKEN_A) });
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.data.inserted, 0);
  assert.equal(dupRes.data.duplicates, 1);
  assert.equal(dupRes.data.results[0].ok, true);
  assert.equal(dupRes.data.results[0].duplicate, true);
  const countAfter = db.prepare('SELECT COUNT(*) AS c FROM foundry_drafts').get().c;
  assert.equal(countAfter, countBefore, '重复 dedupe_key 不得新增数据库记录');
});

test('4. 权限隔离：未登录、普通用户、游客访问 /api/foundry/admin/* 均返回 403', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_A;
  const clients = [
    ['未登录访客', anon],
    ['普通注册用户', userClient],
    ['临时游客', guestClient],
  ];

  for (const [label, cli] of clients) {
    const listRes = await cli.get('/api/foundry/admin/drafts');
    assert.equal(listRes.status, 403, `${label} GET /admin/drafts 必须返回 403`);

    const patchRes = await cli.patch('/api/foundry/admin/drafts/1', { title: '越权修改' });
    assert.equal(patchRes.status, 403, `${label} PATCH /admin/drafts/:id 必须返回 403`);

    const batchRes = await cli.post('/api/foundry/admin/drafts/batch', { ids: [1], action: 'approve' });
    assert.equal(batchRes.status, 403, `${label} POST /admin/drafts/batch 必须返回 403`);
  }
});

test('5. 审核流、发布器（花园 + /intel + OSS 草稿隔离）、敏感词拦截、反馈与上下文隐私隔离', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_B;
  const db = getDb();

  // 写入自定义敏感词到 site_settings.lounge_blocked_words
  db.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('lounge_blocked_words', ?)").run(
    '自定义违禁词ALPHA\n禁用词BETA'
  );

  // 写入站长与普通用户的私密灵感、私密待办，用于验证 /context 严禁泄密
  const normalUser = db.prepare("SELECT id FROM users WHERE username = 'foundry_member'").get();
  const adminUser = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
  db.prepare("INSERT INTO sparks (user_id, content, tags, is_public) VALUES (?, ?, '私密Tag', 0)").run(
    normalUser.id,
    'SECRET_USER_PRIVATE_SPARK_DO_NOT_LEAK'
  );
  db.prepare("INSERT INTO sparks (user_id, content, tags, is_public) VALUES (?, ?, '站长私密Tag', 0)").run(
    adminUser.id,
    'SECRET_ADMIN_PRIVATE_SPARK_DO_NOT_LEAK'
  );
  db.prepare("INSERT INTO todos (user_id, title, status) VALUES (?, ?, 'todo')").run(
    normalUser.id,
    'SECRET_PRIVATE_TODO_DO_NOT_LEAK'
  );

  // 5.1 批量导入 5 条草稿：正常情报卡、内置敏感词情报卡、自定义敏感词情报卡、待驳回情报卡、OSS 候选项目
  const cleanIntel = makeIntelDraft('flow-clean-1', {
    title: 'NeonFlow 神经网络推理加速器',
    dedupe_key: 'https://example.com/intel/flow-clean-1',
    payload: {
      title: 'NeonFlow 神经网络推理加速器',
      one_liner: '本地低显存推理速度提升 3 倍的开源引擎',
      why_it_matters: '支持消费级显卡零依赖部署大模型',
      key_points: ['支持 INT4 量化', '内置 HTTP SSE 流式接口'],
      how_to_try: 'docker run neonflow/engine',
      tags: ['LLM', '推理优化'],
      category: 'AI 工具',
      stars: 5,
      quotes: [{ text: '本地低显存推理速度提升 3 倍', from: '项目 README' }],
      source_url: 'https://example.com/intel/flow-clean-1',
    },
  });
  const builtinBlockedIntel = makeIntelDraft('flow-blocked-builtin', {
    title: '包含内置敏感词的草稿',
    payload: {
      ...makeIntelDraft('flow-blocked-builtin').payload,
      title: '伪装情报',
      one_liner: '这里暗藏澳门赌场引流词',
    },
  });
  const customBlockedIntel = makeIntelDraft('flow-blocked-custom', {
    title: '包含自定义敏感词的草稿',
    payload: {
      ...makeIntelDraft('flow-blocked-custom').payload,
      title: '自定义敏感测试',
      why_it_matters: '包含 自定义违禁词ALPHA 应被拦截',
    },
  });
  const toRejectIntel = makeIntelDraft('flow-reject-1', {
    title: '待驳回低质水文',
  });
  const ossCandidate = {
    kind: 'oss_candidate',
    target: 'oss',
    title: 'neon-radar-cli',
    dedupe_key: 'oss:https://github.com/example-org-not-exist-404/neon-radar-cli',
    payload: {
      name: 'Neon Radar CLI',
      repo_url: 'https://github.com/example-org-not-exist-404/neon-radar-cli',
      tagline: '命令行轻量级本地监控雷达',
      category: '系统工具',
      tags: ['cli', 'monitor'],
      reason: '零依赖、内存占用极低',
      stars: 4,
    },
  };

  const impRes = await anon.post(
    '/api/foundry/drafts',
    { items: [cleanIntel, builtinBlockedIntel, customBlockedIntel, toRejectIntel, ossCandidate] },
    { headers: authHeader(TOKEN_B) }
  );
  assert.equal(impRes.status, 201);
  assert.equal(impRes.data.inserted, 5);
  const [cleanId, builtinId, customId, rejectId, ossDraftId] = impRes.data.results.map((r) => r.id);

  // 5.2 站长编辑 cleanIntel，验证 original_payload_json 保留初稿
  const patchRes = await adminClient.patch(`/api/foundry/admin/drafts/${cleanId}`, {
    title: 'NeonFlow 本地推理加速器（站长精修版）',
    payload: {
      ...cleanIntel.payload,
      title: 'NeonFlow 本地推理加速器（站长精修版）',
      one_liner: '站长修改后的一句话：消费级显卡本地大模型推理速度提升 3 倍',
    },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.draft.has_edits, true);
  assert.equal(
    patchRes.data.draft.original_payload.one_liner,
    '本地低显存推理速度提升 3 倍的开源引擎',
    'original_payload 必须保留 AI 初稿内容'
  );

  // 5.3 批量通过（混入内置敏感词与自定义敏感词草稿，验证隔离不互相影响）
  const approveBatchRes = await adminClient.post('/api/foundry/admin/drafts/batch', {
    ids: [cleanId, builtinId, customId, ossDraftId],
    action: 'approve',
  });
  assert.equal(approveBatchRes.status, 200);
  const byId = new Map(approveBatchRes.data.results.map((r) => [r.id, r]));

  assert.equal(byId.get(cleanId).ok, true);
  assert.equal(byId.get(cleanId).status, 'published');
  assert.match(byId.get(cleanId).published_ref, /^spark:\d+$/);

  assert.equal(byId.get(builtinId).ok, false, '命中内置敏感词应阻止发布');
  assert.match(byId.get(builtinId).error, /敏感词/);
  assert.equal(byId.get(customId).ok, false, '命中自定义敏感词应阻止发布');
  assert.match(byId.get(customId).error, /敏感词/);

  assert.equal(byId.get(ossDraftId).ok, true);
  assert.equal(byId.get(ossDraftId).status, 'published');
  assert.match(byId.get(ossDraftId).published_ref, /^oss:\d+$/);

  // 验证 sparks 记录归属站长且公开可见
  const sparkId = Number(byId.get(cleanId).published_ref.split(':')[1]);
  const sparkRow = db.prepare('SELECT user_id, is_public, tags FROM sparks WHERE id = ?').get(sparkId);
  assert.equal(Number(sparkRow.user_id), Number(adminUser.id));
  assert.equal(Number(sparkRow.is_public), 1);

  // 验证出现在 GET /api/garden?tag=情报
  const gardenRes = await anon.get(`/api/garden?tag=${encodeURIComponent('情报')}`);
  assert.equal(gardenRes.status, 200);
  const foundCard = (gardenRes.data.sparks || []).find((s) => s.id === sparkId);
  assert.ok(foundCard, '发布后的 intel_card 必须出现在 GET /api/garden?tag=情报');
  assert.equal(foundCard.intel?.stars, 5);
  assert.equal(foundCard.intel?.one_liner, '站长修改后的一句话：消费级显卡本地大模型推理速度提升 3 倍');

  // 验证 /api/chat 的 /intel 指令可检索命中
  const sessRes = await userClient.post('/api/chat/sessions', { title: '情报检索测试', persona: 'cyber' });
  assert.equal(sessRes.status, 201);
  const chatRes = await userClient.post(`/api/chat/sessions/${sessRes.data.session.id}/messages`, {
    content: '/intel NeonFlow',
  });
  assert.equal(chatRes.status, 201);
  assert.match(chatRes.data.assistantMessage.content, /NeonFlow/);
  assert.match(chatRes.data.assistantMessage.content, /https:\/\/example\.com\/intel\/flow-clean-1/);

  // 5.4 验证 oss_candidate 草稿隔离与转公开
  const ossProjectId = Number(byId.get(ossDraftId).published_ref.split(':')[1]);
  const ossRow = db.prepare('SELECT id, slug, status FROM oss_projects WHERE id = ?').get(ossProjectId);
  assert.equal(ossRow.status, 'draft');
  const ossSlug = ossRow.slug;

  // 普通访客列表、详情、点赞、sitemap、/o/:slug 均不可见
  const pubOssList = await anon.get('/api/oss');
  assert.ok(!(pubOssList.data.projects || []).some((p) => p.id === ossProjectId), '公开 OSS 列表绝不可返回 draft 项目');
  assert.equal((await anon.get(`/api/oss/${ossSlug}`)).status, 404);
  assert.equal((await anon.post(`/api/oss/${ossProjectId}/like`, {})).status, 404);
  assert.equal((await anon.get(`/o/${ossSlug}`)).status, 404);
  const sitemapDraftRes = await anon.get('/sitemap.xml');
  assert.ok(!sitemapDraftRes.text.includes(`/o/${ossSlug}`), '草稿 OSS 绝不可出现在 sitemap.xml');
  const memberCardDraftRes = await anon.get('/api/profile/member-card');
  assert.equal(memberCardDraftRes.status, 200);
  assert.equal(memberCardDraftRes.data.siteSummary?.ossCount, 0, '草稿 OSS 绝不可计入 member-card siteSummary.ossCount');

  // 站长带 includeDrafts=1 可见
  const adminOssList = await adminClient.get('/api/oss?includeDrafts=1');
  assert.ok((adminOssList.data.projects || []).some((p) => p.id === ossProjectId && p.status === 'draft'));

  // 站长补全并切换为 published 后公开可见
  const pubUpdateRes = await adminClient.put(`/api/oss/${ossProjectId}`, {
    status: 'published',
    tagline: '命令行轻量级本地监控雷达（已核验公开）',
  });
  assert.equal(pubUpdateRes.status, 200);
  assert.equal(pubUpdateRes.data.project.status, 'published');

  assert.equal((await anon.get(`/api/oss/${ossSlug}`)).status, 200);
  assert.equal((await anon.get(`/o/${ossSlug}`)).status, 200);
  const pubOssListAfter = await anon.get('/api/oss');
  assert.ok((pubOssListAfter.data.projects || []).some((p) => p.id === ossProjectId));
  const sitemapPubRes = await anon.get('/sitemap.xml');
  assert.ok(sitemapPubRes.text.includes(`/o/${ossSlug}`), '转公开后应出现在 sitemap.xml');
  const memberCardPubRes = await anon.get('/api/profile/member-card');
  assert.equal(memberCardPubRes.status, 200);
  assert.equal(memberCardPubRes.data.siteSummary?.ossCount, 1, '转公开后应计入 member-card siteSummary.ossCount');

  // 5.5 批量驳回必须带 reject_reason，且 /api/foundry/feedback 可取回驳回理由与 editedFields
  const emptyReject = await adminClient.post('/api/foundry/admin/drafts/batch', {
    ids: [rejectId],
    action: 'reject',
    reject_reason: '   ',
  });
  assert.equal(emptyReject.status, 400);

  const okReject = await adminClient.post('/api/foundry/admin/drafts/batch', {
    ids: [rejectId],
    action: 'reject',
    reject_reason: '内容空洞缺少可验证细节',
  });
  assert.equal(okReject.status, 200);
  assert.equal(okReject.data.succeeded, 1);

  const fbRes = await anon.get('/api/foundry/feedback?kind=intel_card', { headers: authHeader(TOKEN_B) });
  assert.equal(fbRes.status, 200);
  const rejEntry = (fbRes.data.rejected || []).find((r) => r.id === rejectId);
  assert.ok(rejEntry, 'feedback 应返回已驳回记录');
  assert.equal(rejEntry.reject_reason, '内容空洞缺少可验证细节');

  const editEntry = (fbRes.data.edited || []).find((e) => e.id === cleanId);
  assert.ok(editEntry, 'feedback 应返回站长编辑过的记录');
  const oneLinerDiff = (editEntry.editedFields || []).find((d) => d.field === 'one_liner');
  assert.ok(oneLinerDiff, 'editedFields 应包含被编辑的 one_liner');
  assert.equal(oneLinerDiff.before, '本地低显存推理速度提升 3 倍的开源引擎');
  assert.equal(oneLinerDiff.after, '站长修改后的一句话：消费级显卡本地大模型推理速度提升 3 倍');

  // 5.6 GET /api/foundry/context/:kind 仅返回去重/标签上下文，严禁泄露私密内容或密码哈希
  for (const kind of ['intel_card', 'oss_candidate', 'game_pack', 'trpg_script']) {
    const ctxRes = await anon.get(`/api/foundry/context/${kind}`, { headers: authHeader(TOKEN_B) });
    assert.equal(ctxRes.status, 200);
    assert.ok(Array.isArray(ctxRes.data.dedupeKeys));
    assert.ok(!ctxRes.text.includes('SECRET_USER_PRIVATE_SPARK_DO_NOT_LEAK'));
    assert.ok(!ctxRes.text.includes('SECRET_ADMIN_PRIVATE_SPARK_DO_NOT_LEAK'));
    assert.ok(!ctxRes.text.includes('SECRET_PRIVATE_TODO_DO_NOT_LEAK'));
    assert.ok(!ctxRes.text.includes('私密Tag'));
    assert.ok(!ctxRes.text.includes('password_hash'));
    assert.ok(!ctxRes.text.includes('pbkdf2'));
  }
});

test('6. 限流：同一有效令牌 1 分钟超 60 次返回 429（含 Retry-After），且连续错误不占有效桶', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_RATE;

  // 先连续发送 5 次错误令牌（401），不应消耗 TOKEN_RATE 的 60/min 有效配额
  for (let i = 0; i < 5; i += 1) {
    const badRes = await anon.get('/api/foundry/feedback', {
      headers: authHeader(`wrong-token-${i}-0123456789abcdefgh`),
    });
    assert.equal(badRes.status, 401);
  }

  // 随后使用有效 TOKEN_RATE 连续发起 60 次请求，应全部放行
  for (let i = 0; i < 60; i += 1) {
    const okRes = await anon.get('/api/foundry/feedback', { headers: authHeader(TOKEN_RATE) });
    assert.equal(okRes.status, 200, `第 ${i + 1} 次有效请求应放行，错误令牌不得占用有效限流桶`);
  }

  // 第 61 次请求触发 429 限流并带 Retry-After
  const limitedRes = await anon.get('/api/foundry/feedback', { headers: authHeader(TOKEN_RATE) });
  assert.equal(limitedRes.status, 429);
  const retryAfter = Number(limitedRes.headers.get('retry-after'));
  assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, '429 必须返回合法 Retry-After 响应头');
});

test('7. Runner 骨架（evaluateHubPolicy / runDrySmokeJsonRepair）与 F1 纯函数验证', async () => {
  // 7.1 evaluateHubPolicy
  const paidDenied = evaluateHubPolicy({
    hub: { mode: 'free_first', paused: false },
    workers: [],
  });
  assert.equal(paidDenied.ok, false);
  assert.equal(paidDenied.code, 'MODE_NOT_FREE_ONLY');

  const pausedDenied = evaluateHubPolicy({
    hub: { mode: 'free_only', paused: true },
    workers: [],
  });
  assert.equal(pausedDenied.ok, false);
  assert.equal(pausedDenied.code, 'HUB_PAUSED');

  const noFreeWorker = evaluateHubPolicy({
    hub: { mode: 'free_only', paused: false },
    workers: [
      {
        id: 'claude-paid',
        name: 'Claude Paid',
        adapter: 'cli',
        enabled: true,
        costTier: 'paid',
        effectiveCostTier: 'paid',
        authStatus: 'authenticated',
        capabilities: ['text', 'analyze'],
      },
    ],
  });
  assert.equal(noFreeWorker.ok, false);
  assert.equal(noFreeWorker.code, 'NO_FREE_WORKER');

  const freeOk = evaluateHubPolicy({
    hub: { mode: 'free_only', paused: false },
    workers: [
      {
        id: 'tokenhub',
        name: 'TokenHub',
        adapter: 'openai-api',
        enabled: true,
        costTier: 'free',
        effectiveCostTier: 'free',
        authStatus: 'authenticated',
        status: 'idle',
        capabilities: ['text', 'analyze', 'doc'],
        availableModels: ['qwen-free', 'glm-free'],
      },
    ],
  });
  assert.equal(freeOk.ok, true);
  assert.equal(freeOk.primaryWorker.id, 'tokenhub');
  assert.equal(freeOk.modelA, 'qwen-free');
  assert.equal(freeOk.modelB, 'glm-free');

  // 7.2 runDrySmokeJsonRepair（JSON 提取 + 危险协议拦截 + followup 返修 1 次通过）
  const repairRes = await runDrySmokeJsonRepair();
  assert.equal(repairRes.ok, true);
  assert.equal(repairRes.repairs, 1);
  assert.equal(repairRes.data.source_url, 'https://github.com/example/neon-foundry-smoke');

  // 7.3 F1 纯函数：normalizeIntelUrl / parseFeedXml / verifyQuotesAgainstSource
  assert.equal(
    normalizeIntelUrl('https://github.com/Open-WebUI/Open-WebUI.git?utm_source=hn#readme'),
    'https://github.com/Open-WebUI/Open-WebUI'
  );
  assert.equal(
    normalizeIntelUrl('https://example.com/posts/hello/?utm_medium=rss&ref=top#sec'),
    'https://example.com/posts/hello'
  );
  assert.equal(
    normalizeIntelUrl('https://example.com/posts/hello?utm_medium=rss&id=42#sec'),
    'https://example.com/posts/hello?id=42'
  );
  assert.throws(() => normalizeIntelUrl('javascript:alert(1)'));

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Local AI Breakthrough &amp; Guide</title>
        <link>https://example.com/ai-guide?utm_source=rss</link>
        <description>&lt;p&gt;Run fast &lt;b&gt;local inference&lt;/b&gt; on 8GB VRAM.&lt;/p&gt;</description>
        <pubDate>Mon, 28 Dec 2026 10:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Unsafe Link</title>
        <link>javascript:alert(1)</link>
        <description>Should be dropped</description>
      </item>
    </channel></rss>`;
  const rssItems = parseFeedXml(rssXml, 'TechRSS');
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, 'Local AI Breakthrough & Guide');
  assert.equal(rssItems[0].url, 'https://example.com/ai-guide');
  assert.match(rssItems[0].summary, /Run fast local inference on 8GB VRAM/);

  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>arXiv Test Paper</title>
        <link rel="alternate" href="https://arxiv.org/abs/2612.00001?utm_campaign=feed"/>
        <summary>We propose NeonAttention for 3x speedup.</summary>
        <updated>2026-12-28T12:00:00Z</updated>
      </entry>
    </feed>`;
  const atomItems = parseFeedXml(atomXml, 'arXiv');
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0].url, 'https://arxiv.org/abs/2612.00001');

  assert.equal(
    verifyQuotesAgainstSource(
      [{ text: 'NeonAttention for 3x speedup', from: '摘要' }],
      'We propose NeonAttention for 3x speedup.',
      'arXiv Test Paper'
    ),
    true
  );
  assert.equal(
    verifyQuotesAgainstSource(
      [{ text: '这段摘录在原文里完全不存在', from: '幻觉' }],
      'We propose NeonAttention for 3x speedup.',
      'arXiv Test Paper'
    ),
    false
  );
});

test('8. Gate 2 回归：零宽绕过、HTML脚本/协议相对外链拦截与 FOUNDRY_DATA_DIR 解析', async () => {
  process.env.FOUNDRY_TOKEN = TOKEN_B;

  const rejectedPayloads = [
    // 零宽字符绕过 source_url 与 Markdown 链接
    makeIntelDraft('zw-url-bypass', {
      payload: {
        ...makeIntelDraft('zw-url-bypass').payload,
        source_url: 'java\u200bscript:alert(1)',
      },
    }),
    makeIntelDraft('zw-md-bypass', {
      payload: {
        ...makeIntelDraft('zw-md-bypass').payload,
        why_it_matters: '点击 [x](java\u200bscript:alert(1)) 测试绕过',
      },
    }),
    // lore_entry summary / body_md 含 <script> 或 <img onload=...>
    {
      kind: 'lore_entry',
      title: 'Lore Script Summary',
      dedupe_key: 'lore:zw-script-summary',
      payload: {
        slug: 'lore-script-summary',
        title: '脚本拦截测试',
        type: 'tech',
        summary: '<script>alert(1)</script>',
        body_md: '正常正文内容',
      },
    },
    {
      kind: 'lore_entry',
      title: 'Lore Img Onload Body',
      dedupe_key: 'lore:img-onload-body',
      payload: {
        slug: 'lore-img-onload',
        title: '事件处理器拦截测试',
        type: 'tech',
        summary: '正常摘要',
        body_md: '正文 <img src=x onload=alert(1)>',
      },
    },
    // lab_game summary 含 <script> / <img onload=...> 与 html 含协议相对外链 //evil.com/x.js
    {
      kind: 'lab_game',
      title: 'Lab Script Summary',
      dedupe_key: 'lab:script-summary',
      payload: {
        slug: 'lab-script-summary',
        title: '脚本摘要测试',
        summary: '<script>alert(1)</script>',
        genre: 'action',
      },
    },
    {
      kind: 'lab_game',
      title: 'Lab Img Onload Summary',
      dedupe_key: 'lab:img-onload-summary',
      payload: {
        slug: 'lab-img-onload',
        title: '事件摘要测试',
        summary: '预览 <img src=x onload=alert(1)>',
        genre: 'action',
      },
    },
    {
      kind: 'lab_game',
      title: 'Lab Protocol-Relative External Script',
      dedupe_key: 'lab:proto-rel-script',
      payload: {
        slug: 'lab-proto-rel',
        title: '协议相对外链测试',
        summary: '合法摘要',
        genre: 'action',
        html: '<!doctype html><html><body><script src="//evil.com/x.js"></script></body></html>',
      },
    },
  ];

  for (const item of rejectedPayloads) {
    const res = await anon.post('/api/foundry/drafts', { items: [item] }, { headers: authHeader(TOKEN_B) });
    assert.equal(res.status, 200, `${item.dedupe_key} 应返回 200 failed 报告`);
    assert.equal(res.data.inserted, 0, `${item.dedupe_key} 绝不可入库`);
    assert.equal(res.data.failed, 1, `${item.dedupe_key} 必须被拒绝`);
    assert.equal(res.data.results[0].ok, false);
  }

  // FOUNDRY_DATA_DIR 经 loadFoundryEnv() + resolveFoundryDataDir() 解析回归
  const prevDataDir = process.env.FOUNDRY_DATA_DIR;
  try {
    const customAbsDir = path.join(tmpDir, 'custom-foundry-archive');
    process.env.FOUNDRY_DATA_DIR = customAbsDir;
    const envObj = loadFoundryEnv({ requireSite: false });
    assert.equal(envObj.foundryDataDir, customAbsDir);
    assert.equal(resolveFoundryDataDir(envObj), customAbsDir);

    // 移除环境变量后再测仅传 envObj.foundryDataDir 场景
    delete process.env.FOUNDRY_DATA_DIR;
    assert.equal(resolveFoundryDataDir(envObj), customAbsDir);
  } finally {
    if (prevDataDir === undefined) delete process.env.FOUNDRY_DATA_DIR;
    else process.env.FOUNDRY_DATA_DIR = prevDataDir;
  }
});
