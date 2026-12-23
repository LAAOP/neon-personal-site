import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  checkSensitiveWords,
  createLoungeRateGuard,
  invalidateBlockedWordsCache,
  normalizeTextForFilter,
  sanitizeAndValidateMessage,
} from '../src/utils/loungeGuard.js';
import { renderSafeLoungeContent } from '../public/js/modules/lounge.js';

test('Lounge message sanitizer: zero-width, length, char flood, dangerous protocols, max 3 links', () => {
  const ok = sanitizeAndValidateMessage('  你好\u200B世界\n\n\n\n看看 https://github.com/expressjs/express 。 ');
  assert.equal(ok.content, '你好世界\n\n看看 https://github.com/expressjs/express 。');
  assert.deepEqual(ok.links, ['https://github.com/expressjs/express']);

  assert.throws(() => sanitizeAndValidateMessage({ img: 'x' }), /纯文本/);
  assert.throws(() => sanitizeAndValidateMessage('   \u200B  '), /不能为空/);
  assert.throws(() => sanitizeAndValidateMessage('a'.repeat(501)), /500/);
  assert.throws(() => sanitizeAndValidateMessage('哈'.repeat(25)), /重复字符/);

  for (const bad of [
    '点击 javascript:alert(1)',
    '点击 j a v a s c r i p t :alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => sanitizeAndValidateMessage(bad), /不安全的协议/, `should block: ${bad}`);
  }

  const threeOk = sanitizeAndValidateMessage('https://a.example https://b.example https://c.example');
  assert.equal(threeOk.links.length, 3);
  assert.throws(
    () =>
      sanitizeAndValidateMessage(
        'https://a.example https://b.example https://c.example https://d.example'
      ),
    /最多允许包含 3 个链接/
  );
});

test('Lounge sensitive word filter blocks obfuscation (spaces, symbols, zero-width, full-width NFKC)', () => {
  invalidateBlockedWordsCache();
  assert.equal(normalizeTextForFilter('ＡＢＣ * _ - 博 彩'), 'abc博彩');

  assert.equal(checkSensitiveWords('欢迎参加 博 彩 活动').blocked, true);
  assert.equal(checkSensitiveWords('博*._彩 推荐').blocked, true);
  assert.equal(checkSensitiveWords('博\u200B彩').blocked, true);
  assert.equal(checkSensitiveWords('试试 ｓｐａｍ_ｂｏｔ 吧', 'spambot').blocked, true);
  assert.equal(
    checkSensitiveWords('今晚 8 点来开一局赛博五子棋，仓库 https://github.com/nodejs/node').blocked,
    false
  );
});

test('Lounge rate guard enforces 3/10s short window, duplicate block, and 60s auto-cooldown', () => {
  const guard = createLoungeRateGuard();
  const t0 = 1_700_000_000_000;

  assert.equal(guard.checkAndRecord(101, '第一条消息', { now: t0 }).allowed, true);
  assert.equal(guard.checkAndRecord(101, '第二条消息', { now: t0 + 1000 }).allowed, true);
  assert.equal(guard.checkAndRecord(101, '第三条消息', { now: t0 + 2000 }).allowed, true);

  // 10s 内第 4 条触发限流（违规 #1）
  const r4 = guard.checkAndRecord(101, '第四条消息', { now: t0 + 3000 });
  assert.equal(r4.allowed, false);
  assert.equal(r4.code, 'RATE_LIMIT');

  // 30s 内重复内容拦截（违规 #2）
  const dup = guard.checkAndRecord(101, '  第 二 条 消 息  ', { now: t0 + 12_000 });
  assert.equal(dup.allowed, false);
  assert.equal(dup.code, 'DUPLICATE_MESSAGE');

  // 累计 3 次违规触发 60 秒自动冷却
  const rAuto = guard.checkAndRecord(101, '第一条消息', { now: t0 + 13_000 });
  assert.equal(rAuto.allowed, false);
  assert.equal(rAuto.code, 'AUTO_COOLDOWN');
  assert.equal(rAuto.action, 'auto_mute');
  assert.equal(rAuto.retryAfterSec, 60);

  // 冷却期内新内容继续拦截
  const duringCool = guard.checkAndRecord(101, '全新内容尝试', { now: t0 + 20_000 });
  assert.equal(duringCool.allowed, false);
  assert.equal(duringCool.code, 'AUTO_COOLDOWN');

  // 60s 后解除冷却
  const afterCool = guard.checkAndRecord(101, '冷却结束后的新消息', { now: t0 + 75_000 });
  assert.equal(afterCool.allowed, true);
});

test('Lounge frontend safe link renderer escapes XSS and linkifies only http(s)', () => {
  const html = renderSafeLoungeContent(
    '看这里 <img src=x onerror=alert(1)> javascript:alert(1) https://github.com/expressjs/express @Alice'
  );
  assert.ok(!html.includes('<img '), 'raw img tag must be escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(
    html.includes(
      '<a class="lounge-link" href="https://github.com/expressjs/express" target="_blank" rel="noopener noreferrer nofollow">https://github.com/expressjs/express</a>'
    )
  );
  assert.ok(html.includes('<span class="lounge-mention">@Alice</span>'));
});

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'Lounge E2E API: auth/guest redlines, text/link rules, sensitive words, rate limit, mute & real SSE',
  { skip: !hasNodeSqlite },
  async () => {
    const tmpDb = path.resolve(`./data/test-lounge-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-lounge-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'admin';
    process.env.ADMIN_PASSWORD = 'lounge-admin-password-123';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: loungeRoutes } = await import('../src/routes/lounge.js');
    const { loungeRateGuard } = await import('../src/utils/loungeGuard.js');

    loungeRateGuard.reset();
    initDatabase();
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    app.use('/api/lounge', loungeRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const sseAbort = new AbortController();

    try {
      // 1. 身份红线：未登录访问全部聊天室接口（含 SSE、历史、发消息、删消息）均返回 401
      for (const [method, endpoint] of [
        ['GET', '/api/lounge/messages'],
        ['GET', '/api/lounge/stream'],
        ['POST', '/api/lounge/messages'],
        ['DELETE', '/api/lounge/messages/1'],
      ]) {
        const res = await fetch(`${base}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'POST' ? JSON.stringify({ channel: 'general', content: 'hi' }) : undefined,
        });
        assert.equal(res.status, 401, `anon ${method} ${endpoint} must return 401`);
        assert.equal((await res.json()).code, 'AUTH_REQUIRED');
      }

      // 2. 身份红线：免注册临时游客 is_guest=1 访问全部聊天室接口（含 SSE 与发消息）均返回 403
      const guestLogin = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '路过游客' }),
      });
      assert.equal(guestLogin.status, 201);
      const guestCookie = guestLogin.headers.get('set-cookie').split(';')[0];

      for (const [method, endpoint] of [
        ['GET', '/api/lounge/messages'],
        ['GET', '/api/lounge/stream'],
        ['POST', '/api/lounge/messages'],
        ['DELETE', '/api/lounge/messages/1'],
      ]) {
        const res = await fetch(`${base}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
          body: method === 'POST' ? JSON.stringify({ channel: 'general', content: 'hi' }) : undefined,
        });
        assert.equal(res.status, 403, `guest ${method} ${endpoint} must return 403`);
        assert.equal((await res.json()).code, 'GUEST_FORBIDDEN');
      }

      // 3. 正式用户与站长登录
      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice_01', nickname: 'Alice', password: 'password123' }),
      });
      assert.equal(regRes.status, 201);
      const alice = (await regRes.json()).user;
      const userCookie = regRes.headers.get('set-cookie').split(';')[0];

      const adminLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'lounge-admin-password-123' }),
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

      // 4. 开启站长 SSE 实时监听流，验证广播事件（presence / message / delete）
      const sseRes = await fetch(`${base}/api/lounge/stream`, {
        headers: { Cookie: adminCookie },
        signal: sseAbort.signal,
      });
      assert.equal(sseRes.status, 200);
      const sseReader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      const readUntilContains = async (needle, timeoutMs = 3000) => {
        const deadline = Date.now() + timeoutMs;
        while (!sseBuffer.includes(needle) && Date.now() < deadline) {
          const { value, done } = await Promise.race([
            sseReader.read(),
            new Promise((r) => setTimeout(() => r({ value: null, done: true }), 400)),
          ]);
          if (value) sseBuffer += decoder.decode(value, { stream: true });
          if (done) break;
        }
        assert.ok(sseBuffer.includes(needle), `SSE stream should contain: ${needle}`);
      };
      await readUntilContains('event: presence');

      // 5. 纯文本与安全链接约束（含 javascript: / >3 链接 / >500 字 / >=25 重复字）
      for (const badContent of [
        '危险链接 javascript:alert(1)',
        'https://a.test https://b.test https://c.test https://d.test',
        'x'.repeat(501),
        '啊'.repeat(25),
      ]) {
        const badRes = await fetch(`${base}/api/lounge/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ channel: 'general', content: badContent }),
        });
        assert.equal(badRes.status, 400);
      }

      // 6. 敏感词与防绕过（直接词、插空格/符号、站长热更新自定义词 + 全角变体）
      for (const sens of ['欢迎参与博彩', '来玩 博 * _ 彩 吧']) {
        const res = await fetch(`${base}/api/lounge/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ channel: 'general', content: sens }),
        });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'SENSITIVE_CONTENT');
      }

      const saveWords = await fetch(`${base}/api/lounge/moderation/words`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ words: 'cyberspam\n代练推广' }),
      });
      assert.equal(saveWords.status, 200);

      const fullWidthBlocked = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '联系 ｃｙｂｅｒ_ｓｐａｍ 领取' }),
      });
      assert.equal(fullWidthBlocked.status, 400);
      assert.equal((await fullWidthBlocked.json()).code, 'SENSITIVE_CONTENT');

      // 7. 正常发送 + 安全链接提取 + SSE 实时送达
      const m1Res = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({
          channel: 'general',
          content: '分享项目 https://github.com/expressjs/express',
        }),
      });
      assert.equal(m1Res.status, 201);
      const { message: msg1 } = await m1Res.json();
      assert.deepEqual(msg1.links, ['https://github.com/expressjs/express']);
      await readUntilContains(`"id":${msg1.id}`);

      // 8. 防刷屏：重复拦截 + 10s 第 4 条 429 + 累计 3 次触发自动冷却
      const dupRes = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({
          channel: 'general',
          content: '分享项目 https://github.com/expressjs/express',
        }),
      });
      assert.equal(dupRes.status, 429);
      assert.equal((await dupRes.json()).code, 'DUPLICATE_MESSAGE');

      const m2Res = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '第二条正常消息' }),
      });
      assert.equal(m2Res.status, 201);
      const { message: msg2 } = await m2Res.json();

      assert.equal(
        (await fetch(`${base}/api/lounge/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ channel: 'general', content: '第三条正常消息' }),
        })).status,
        201
      );

      // 第 4 条触发短窗限流（违规 #2）
      const m4Res = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '第四条超频消息' }),
      });
      assert.equal(m4Res.status, 429);
      assert.equal((await m4Res.json()).code, 'RATE_LIMIT');

      // 第 5 条继续超频 -> 违规 #3 -> 自动 60 秒冷却
      const m5Res = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '第五条触发自动冷却' }),
      });
      assert.equal(m5Res.status, 429);
      assert.equal((await m5Res.json()).code, 'AUTO_COOLDOWN');

      // 9. 本人 2 分钟内撤回 + 站长删除他人消息均广播 SSE delete 事件
      const recallRes = await fetch(`${base}/api/lounge/messages/${msg1.id}`, {
        method: 'DELETE',
        headers: { Cookie: userCookie },
      });
      assert.equal(recallRes.status, 200);
      await readUntilContains(`event: delete\ndata: {"id":${msg1.id}`);

      const adminDelRes = await fetch(`${base}/api/lounge/messages/${msg2.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(adminDelRes.status, 200);
      await readUntilContains(`"id":${msg2.id}`);

      // 10. 站长手动禁言 & 解除禁言 + 审计日志核验
      loungeRateGuard.reset();
      const muteRes = await fetch(`${base}/api/lounge/moderation/mute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ userId: alice.id, durationMin: 15, reason: '测试禁言' }),
      });
      assert.equal(muteRes.status, 200);

      const mutedSend = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '被禁言后尝试发言' }),
      });
      assert.equal(mutedSend.status, 403);
      assert.equal((await mutedSend.json()).code, 'USER_MUTED');

      const unmuteRes = await fetch(`${base}/api/lounge/moderation/mute/${alice.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(unmuteRes.status, 200);

      const afterUnmute = await fetch(`${base}/api/lounge/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: userCookie },
        body: JSON.stringify({ channel: 'general', content: '解禁后的第一条消息' }),
      });
      assert.equal(afterUnmute.status, 201);

      const modData = await (
        await fetch(`${base}/api/lounge/moderation`, { headers: { Cookie: adminCookie } })
      ).json();
      assert.equal(modData.mutes.length, 0);
      assert.ok(modData.auditLogs.some((a) => a.action === 'blocked_word'));
      assert.ok(modData.auditLogs.some((a) => a.action === 'auto_mute'));
      assert.ok(modData.auditLogs.some((a) => a.action === 'admin_mute'));
      assert.ok(modData.auditLogs.some((a) => a.action === 'admin_delete'));
    } finally {
      sseAbort.abort();
      server.close();
      closeDb();
      for (const f of [tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]) {
        fs.rmSync(f, { force: true });
      }
    }
  }
);
