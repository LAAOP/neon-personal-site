import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// 隔离测试数据库：绝对路径落在系统临时目录，绝不触碰 data/site.db
const TMP_DB = path.join(os.tmpdir(), `personal-site-chat-e2e-${process.pid}-${Date.now()}.db`);

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'Chat E2E: 人设列表、LLM 密钥安全红线、会话全生命周期与跨用户隔离、本地兜底对话与斜杠指令、消息转灵感',
  { skip: !hasNodeSqlite },
  async (t) => {
    // 必须在导入任何 src/ 模块之前设置，config.dbPath 与 sessionSecret 在模块加载时即固定
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-chat-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'chat_admin';
    process.env.ADMIN_PASSWORD = 'chat-admin-pass-123';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { getDb, closeDb } = await import('../src/db/index.js');
    const { decryptSecret } = await import('../src/utils/security.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: healthRoutes } = await import('../src/routes/health.js');
    const { default: chatRoutes } = await import('../src/routes/chat.js');
    const { default: sparksRoutes } = await import('../src/routes/sparks.js');

    initDatabase();
    const app = express();
    app.use(express.json({ limit: '8mb' }));
    app.use(attachUser);
    app.use('/api', healthRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/chat', chatRoutes);
    app.use('/api/sparks', sparksRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    const req = async (method, endpoint, { cookie, body } = {}) => {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${endpoint}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const rawText = await res.text();
      let data = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = rawText;
      }
      return { status: res.status, setCookie: res.headers.get('set-cookie') || '', data, rawText };
    };
    const cookieOf = (setCookie) => setCookie.split(';')[0];

    let adminCookie;
    let cookieA;
    let cookieB;
    let userA;
    let userB;
    let sessionA;
    let assistantMsgA;

    try {
      const loginAdmin = await req('POST', '/api/auth/login', {
        body: { username: 'chat_admin', password: 'chat-admin-pass-123' },
      });
      assert.equal(loginAdmin.status, 200);
      assert.equal(loginAdmin.data.user.role, 'admin');
      adminCookie = cookieOf(loginAdmin.setCookie);

      const regA = await req('POST', '/api/auth/register', {
        body: { username: 'chat_owner_a', nickname: '用户A', password: 'chat-pass-123' },
      });
      assert.equal(regA.status, 201);
      cookieA = cookieOf(regA.setCookie);
      userA = regA.data.user;

      const regB = await req('POST', '/api/auth/register', {
        body: { username: 'chat_owner_b', nickname: '用户B', password: 'chat-pass-123' },
      });
      assert.equal(regB.status, 201);
      cookieB = cookieOf(regB.setCookie);
      userB = regB.data.user;

      await t.test('1. GET /api/chat/personas 正常返回预设人设', async () => {
        const res = await req('GET', '/api/chat/personas');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.personas));
        assert.deepEqual(
          res.data.personas.map((p) => p.id),
          ['cyber', 'kp', 'coder', 'writer']
        );
        for (const persona of res.data.personas) {
          assert.ok(persona.name && persona.desc && persona.prompt);
          assert.ok(Array.isArray(persona.samples) && persona.samples.length > 0);
        }
      });

      await t.test(
        '2. LLM 配置安全红线：非管理员 403、明文密钥零回显、数据库 AES-256-GCM 密文',
        async () => {
          const PLAIN_KEY = 'sk-live-chat-e2e-9f8e7d6c5b4a3210';

          // 非管理员与未登录用户均不得读写云端大模型配置
          for (const [method, endpoint, body] of [
            ['GET', '/api/chat/llm-config', undefined],
            ['PUT', '/api/chat/llm-config', {
              apiUrl: 'https://api.example.com/v1',
              model: 'test-model',
              apiKey: PLAIN_KEY,
            }],
          ]) {
            assert.equal((await req(method, endpoint, { cookie: cookieA, body })).status, 403);
            assert.equal((await req(method, endpoint, { body })).status, 403);
          }

          const put = await req('PUT', '/api/chat/llm-config', {
            cookie: adminCookie,
            body: {
              apiUrl: 'https://api.example.com/v1',
              model: 'test-model',
              apiKey: PLAIN_KEY,
            },
          });
          assert.equal(put.status, 200);
          assert.deepEqual(put.data, { ok: true });
          assert.ok(!put.rawText.includes(PLAIN_KEY), 'PUT 响应不得回显明文 API Key');

          const get = await req('GET', '/api/chat/llm-config', { cookie: adminCookie });
          assert.equal(get.status, 200);
          assert.equal(get.data.config.hasApiKey, true);
          assert.equal(get.data.config.apiUrl, 'https://api.example.com/v1');
          assert.equal(get.data.config.model, 'test-model');
          assert.equal('apiKey' in get.data.config, false, '接口不得返回 apiKey 字段');
          assert.equal('imgApiKey' in get.data.config, false, '接口不得返回 imgApiKey 字段');
          assert.ok(!get.rawText.includes(PLAIN_KEY), 'GET 响应不得回显明文 API Key');
          assert.ok(!get.rawText.includes('enc:'), 'GET 响应不得回显密文载荷');

          const db = getDb();
          const stored = db.prepare("SELECT value FROM site_settings WHERE key = 'llm_api_key'").get()?.value || '';
          // enc:<12 字节 IV hex>:<16 字节 GCM AuthTag hex>:<密文 hex>
          assert.match(stored, /^enc:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
          assert.ok(!stored.includes(PLAIN_KEY));
          assert.equal(decryptSecret(stored), PLAIN_KEY, 'AES-256-GCM 密文应可正确解密还原');

          const cloudSessions = await req('GET', '/api/chat/sessions', { cookie: cookieA });
          assert.equal(cloudSessions.data.engine.mode, 'cloud');
          assert.equal(cloudSessions.data.engine.model, 'test-model');

          // 清除密钥，确保后续场景运行在无外网 API Key 的本地兜底模式
          const clear = await req('PUT', '/api/chat/llm-config', {
            cookie: adminCookie,
            body: { apiUrl: '', model: '', clearKey: true },
          });
          assert.equal(clear.status, 200);
          const afterClear = await req('GET', '/api/chat/llm-config', { cookie: adminCookie });
          assert.equal(afterClear.data.config.hasApiKey, false);
          assert.ok(!afterClear.rawText.includes(PLAIN_KEY));
          assert.equal((await req('GET', '/api/chat/sessions', { cookie: cookieA })).data.engine.mode, 'local');
        }
      );

      await t.test('3. 会话全生命周期与跨用户隔离', async () => {
        const created = await req('POST', '/api/chat/sessions', {
          cookie: cookieA,
          body: { title: 'A 的秘密会话', persona: 'kp', system_prompt: '保持悬疑语气' },
        });
        assert.equal(created.status, 201);
        sessionA = created.data.session;
        assert.equal(sessionA.user_id, userA.id);
        assert.equal(sessionA.title, 'A 的秘密会话');
        assert.equal(sessionA.persona, 'kp');
        assert.equal(sessionA.system_prompt, '保持悬疑语气');

        const renamed = await req('PUT', `/api/chat/sessions/${sessionA.id}`, {
          cookie: cookieA,
          body: { title: 'A 的加密档案', persona: 'writer' },
        });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.data.session.title, 'A 的加密档案');
        assert.equal(renamed.data.session.persona, 'writer');

        const seed = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '/status' },
        });
        assert.equal(seed.status, 201);
        assert.ok(
          (await req('GET', `/api/chat/sessions/${sessionA.id}/messages`, { cookie: cookieA })).data
            .messages.length >= 2
        );

        const cleared = await req('DELETE', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
        });
        assert.equal(cleared.status, 200);
        assert.deepEqual(cleared.data, { ok: true });
        assert.equal(
          (await req('GET', `/api/chat/sessions/${sessionA.id}/messages`, { cookie: cookieA })).data
            .messages.length,
          0
        );

        const del = await req('DELETE', `/api/chat/sessions/${sessionA.id}`, { cookie: cookieA });
        assert.equal(del.status, 200);
        assert.deepEqual(del.data, { ok: true, undoKind: 'chat_session', undoId: sessionA.id });
        assert.equal(
          (await req('GET', `/api/chat/sessions/${sessionA.id}/messages`, { cookie: cookieA })).status,
          404
        );
        assert.equal(
          (await req('PUT', `/api/chat/sessions/${sessionA.id}`, {
            cookie: cookieA,
            body: { title: '软删除后不可编辑' },
          })).status,
          404
        );
        assert.equal(
          (await req('GET', '/api/chat/sessions', { cookie: cookieA })).data.sessions.some(
            (s) => s.id === sessionA.id
          ),
          false
        );

        const undo = await req('POST', '/api/undo', {
          cookie: cookieA,
          body: { kind: 'chat_session', id: sessionA.id },
        });
        assert.equal(undo.status, 200);
        assert.deepEqual(undo.data, { ok: true });
        const restored = await req('GET', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
        });
        assert.equal(restored.status, 200);
        assert.equal(restored.data.session.title, 'A 的加密档案');

        // 用户 B 不可见、不可读写、不可删除或撤销用户 A 的会话
        assert.equal(
          (await req('GET', '/api/chat/sessions', { cookie: cookieB })).data.sessions.some(
            (s) => s.id === sessionA.id
          ),
          false
        );
        for (const [method, endpoint, body] of [
          ['GET', `/api/chat/sessions/${sessionA.id}/messages`, undefined],
          ['PUT', `/api/chat/sessions/${sessionA.id}`, { title: 'B 篡改' }],
          ['DELETE', `/api/chat/sessions/${sessionA.id}`, undefined],
          ['DELETE', `/api/chat/sessions/${sessionA.id}/messages`, undefined],
          ['POST', `/api/chat/sessions/${sessionA.id}/messages`, { content: 'B 越权发言' }],
          ['POST', '/api/undo', { kind: 'chat_session', id: sessionA.id }],
        ]) {
          const res = await req(method, endpoint, { cookie: cookieB, body });
          assert.equal(res.status, 404, `用户 B 调用 ${method} ${endpoint} 必须被拒绝`);
        }
        assert.equal((await req('GET', '/api/chat/sessions')).status, 401);
      });

      await t.test('4. 本地兜底模式对话与斜杠指令真实落库', async () => {
        const engine = (await req('GET', '/api/chat/sessions', { cookie: cookieA })).data.engine;
        assert.equal(engine.mode, 'local');

        const chat = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '你好，本地兜底模式' },
        });
        assert.equal(chat.status, 201);
        assert.equal(chat.data.userMessage.role, 'user');
        assert.equal(chat.data.userMessage.content, '你好，本地兜底模式');
        assert.equal(chat.data.assistantMessage.role, 'assistant');
        assert.equal(chat.data.assistantMessage.engine_label, 'LOCAL');
        assert.ok(chat.data.assistantMessage.content.includes('已收到'));
        assistantMsgA = chat.data.assistantMessage;

        const roll = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '/roll 1d100' },
        });
        assert.equal(roll.status, 201);
        assert.equal(roll.data.assistantMessage.engine_label, 'LOCAL · CMD');
        assert.match(roll.data.assistantMessage.content, /1d100/);
        const dice = /＝ \*\*(\d+)\*\*/.exec(roll.data.assistantMessage.content);
        assert.ok(dice, '掷骰回复应包含总点数');
        assert.ok(Number(dice[1]) >= 1 && Number(dice[1]) <= 100);

        const status = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '/status' },
        });
        assert.equal(status.status, 201);
        assert.equal(status.data.assistantMessage.engine_label, 'LOCAL · CMD');
        assert.match(status.data.assistantMessage.content, /终端态势简报/);
        assert.ok(status.data.assistantMessage.content.includes('用户A'));

        const todo = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '/todo 测试待办' },
        });
        assert.equal(todo.status, 201);
        assert.match(todo.data.assistantMessage.content, /测试待办/);

        const spark = await req('POST', `/api/chat/sessions/${sessionA.id}/messages`, {
          cookie: cookieA,
          body: { content: '/spark 测试灵感' },
        });
        assert.equal(spark.status, 201);
        assert.match(spark.data.assistantMessage.content, /测试灵感/);

        const db = getDb();
        assert.ok(
          db.prepare('SELECT id FROM todos WHERE user_id = ? AND title = ?').get(userA.id, '测试待办'),
          '/todo 应真实写入 todos 表'
        );
        assert.ok(
          db.prepare('SELECT id FROM sparks WHERE user_id = ? AND content = ?').get(userA.id, '测试灵感'),
          '/spark 应真实写入 sparks 表'
        );
        assert.equal(
          (await req('GET', `/api/chat/sessions/${sessionA.id}/messages`, { cookie: cookieA })).data
            .messages.length,
          10,
          '5 轮问答（每轮 user + assistant）应全部持久化'
        );

        // 本地 SSE 流式接口同样可用且落库
        const sseRes = await fetch(`${base}/api/chat/sessions/${sessionA.id}/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify({ content: '/help' }),
        });
        assert.equal(sseRes.status, 200);
        assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
        const events = (await sseRes.text())
          .trim()
          .split(/\n\n+/)
          .map((block) => ({
            event: /^event: (.+)$/m.exec(block)?.[1],
            data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1]),
          }));
        assert.equal(events[0].event, 'user');
        assert.ok(events.some((e) => e.event === 'delta'), 'SSE 应输出打字机 delta 事件');
        const done = events.at(-1);
        assert.equal(done.event, 'done');
        assert.equal(done.data.message.engine_label, 'LOCAL · CMD');
        assert.ok(done.data.message.content.includes('/todo <内容>'));
        assert.ok(
          db.prepare('SELECT id FROM chat_messages WHERE id = ?').get(done.data.message.id),
          'SSE 回复应真实落库'
        );
      });

      await t.test('5. POST /api/chat/messages/:msgId/to-spark 生成灵感记录', async () => {
        const res = await req('POST', `/api/chat/messages/${assistantMsgA.id}/to-spark`, {
          cookie: cookieA,
        });
        assert.equal(res.status, 201);
        const spark = res.data.spark;
        assert.equal(spark.user_id, userA.id);
        assert.equal(spark.content, assistantMsgA.content.slice(0, 2800));
        assert.equal(spark.tags, 'AI对话摘录');
        assert.equal(spark.color, 'purple');

        const list = await req('GET', '/api/sparks', { cookie: cookieA });
        assert.equal(list.status, 200);
        assert.ok(list.data.sparks.some((s) => s.id === spark.id), '生成的灵感应出现在用户灵感列表中');

        assert.equal(
          (await req('POST', `/api/chat/messages/${assistantMsgA.id}/to-spark`, { cookie: cookieB }))
            .status,
          404,
          '用户 B 不得将用户 A 的消息转为灵感'
        );
        assert.equal(
          (await req('POST', '/api/chat/messages/999999999/to-spark', { cookie: cookieA })).status,
          404
        );
        assert.ok(userB.id !== userA.id);
      });
    } finally {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections?.();
      });
      closeDb();
      for (const file of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
        fs.rmSync(file, { force: true });
      }
    }
  }
);
