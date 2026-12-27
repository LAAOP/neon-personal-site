import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body?.status === 'ok') return res;
      }
    } catch {
      // 等待进程就绪
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`服务未在 ${timeoutMs}ms 内就绪: ${baseUrl}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

test(
  'Security Hardening: trust proxy, XFF anti-bypass, username lock & default admin password',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-sec-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-security-hardening-secret-0123456789';
    process.env.ADMIN_USER = 'sec_admin';
    process.env.ADMIN_PASSWORD = 'admin123456';
    process.env.TRUST_PROXY = '';

    const { default: express } = await import('express');
    const { config, parseTrustProxy } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: guestbookRoutes } = await import('../src/routes/guestbook.js');
    const { default: ossRoutes } = await import('../src/routes/oss.js');
    const { default: worksRoutes } = await import('../src/routes/works.js');

    initDatabase();

    // 1. parseTrustProxy 解析验证
    await t.test('1. parseTrustProxy 配置解析覆盖未设置 / loopback / 跳数 / CIDR 列表', () => {
      assert.equal(parseTrustProxy(undefined), false);
      assert.equal(parseTrustProxy(''), false);
      assert.equal(parseTrustProxy('false'), false);
      assert.equal(parseTrustProxy('0'), false);
      assert.equal(parseTrustProxy('true'), true);
      assert.equal(parseTrustProxy('1'), 1);
      assert.equal(parseTrustProxy('2'), 2);
      assert.equal(parseTrustProxy('loopback'), 'loopback');
      assert.deepEqual(parseTrustProxy('127.0.0.1, ::1'), ['127.0.0.1', '::1']);
      assert.deepEqual(parseTrustProxy('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8']);
      assert.equal(config.trustProxy, false);
    });

    // 构建默认 trust proxy = false 的测试应用
    const appNoProxy = express();
    appNoProxy.set('trust proxy', parseTrustProxy(undefined));
    appNoProxy.use(express.json({ limit: '1mb' }));
    appNoProxy.use(attachUser);
    appNoProxy.use('/api/auth', authRoutes);
    appNoProxy.use('/api/guestbook', guestbookRoutes);
    appNoProxy.use('/api/oss', ossRoutes);
    appNoProxy.use('/api/works', worksRoutes);

    const serverNoProxy = await new Promise((resolve) => {
      const s = appNoProxy.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseNoProxy = `http://127.0.0.1:${serverNoProxy.address().port}`;

    // 构建模拟反代（trust proxy = true）的测试应用，专门验证纯用户名维度失败锁
    const appWithProxy = express();
    appWithProxy.set('trust proxy', true);
    appWithProxy.use(express.json({ limit: '1mb' }));
    appWithProxy.use(attachUser);
    appWithProxy.use('/api/auth', authRoutes);

    const serverWithProxy = await new Promise((resolve) => {
      const s = appWithProxy.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseWithProxy = `http://127.0.0.1:${serverWithProxy.address().port}`;

    const reqJson = async (base, method, endpoint, { cookie, body, headers = {} } = {}) => {
      const hdrs = { ...headers };
      if (cookie) hdrs.Cookie = cookie;
      if (body !== undefined) hdrs['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${endpoint}`, {
        method,
        headers: hdrs,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return {
        status: res.status,
        headers: res.headers,
        setCookie: res.headers.get('set-cookie') || '',
        data: await res.json(),
      };
    };

    try {
      await t.test('2. TRUST_PROXY 未设置时伪造不同 X-Forwarded-For 连续登录失败必返回 429', async () => {
        const reg = await reqJson(baseNoProxy, 'POST', '/api/auth/register', {
          body: { username: 'xff_victim', nickname: '测试员', password: 'correct-password' },
        });
        assert.equal(reg.status, 201);

        let hit429 = false;
        let lastRes = null;
        for (let i = 1; i <= 12; i += 1) {
          lastRes = await reqJson(baseNoProxy, 'POST', '/api/auth/login', {
            headers: { 'X-Forwarded-For': `198.51.100.${i}` },
            body: { username: 'xff_victim', password: 'wrong-password' },
          });
          if (lastRes.status === 429) {
            hit429 = true;
            assert.ok(i <= 7, `直连忽略 XFF 后应在 7 次内触发限流，实际第 ${i} 次`);
            assert.ok(Number(lastRes.data.retryAfterSec) > 0, '429 响应应含剩余等待秒数');
            assert.ok(Number(lastRes.headers.get('retry-after')) > 0, '应设置 Retry-After 响应头');
            break;
          }
          assert.equal(lastRes.status, 401);
        }
        assert.equal(hit429, true, '伪造 XFF 连续失败必须触发 429');
      });

      await t.test('3. 纯用户名失败锁：多出口 IP 连续失败 10 次后锁定 15 分钟，登录成功清零', async () => {
        const regTarget = await reqJson(baseWithProxy, 'POST', '/api/auth/register', {
          body: { username: 'user_lock_case', nickname: '被撞库号', password: 'good-password-1' },
        });
        assert.equal(regTarget.status, 201);

        const regClean = await reqJson(baseWithProxy, 'POST', '/api/auth/register', {
          body: { username: 'user_clean_case', nickname: '正常账号', password: 'good-password-2' },
        });
        assert.equal(regClean.status, 201);

        // 模拟 10 个完全不同 IP 对同一用户名失败 10 次
        for (let i = 1; i <= 10; i += 1) {
          const r = await reqJson(baseWithProxy, 'POST', '/api/auth/login', {
            headers: { 'X-Forwarded-For': `203.0.113.${10 + i}` },
            body: { username: 'user_lock_case', password: 'bad-password' },
          });
          assert.equal(r.status, 401, `第 ${i} 次失败应返回 401`);
        }

        // 第 11 次即便换全新 IP 且密码正确，也必须被用户名锁拦截返回 429（~900 秒）
        const lockedRes = await reqJson(baseWithProxy, 'POST', '/api/auth/login', {
          headers: { 'X-Forwarded-For': '203.0.113.250' },
          body: { username: 'user_lock_case', password: 'good-password-1' },
        });
        assert.equal(lockedRes.status, 429);
        assert.ok(lockedRes.data.retryAfterSec >= 800, '用户名锁定应持续 15 分钟（约 900 秒）');
        assert.match(lockedRes.data.error, /锁定|秒/);

        // 其他用户名失败 5 次后成功登录 -> 计数应清零（再换 IP 失败 9 次仍不锁，第 11 次才锁）
        for (let i = 1; i <= 5; i += 1) {
          const r = await reqJson(baseWithProxy, 'POST', '/api/auth/login', {
            headers: { 'X-Forwarded-For': `198.18.0.${i}` },
            body: { username: 'user_clean_case', password: 'wrong' },
          });
          assert.equal(r.status, 401);
        }
        const okLogin = await reqJson(baseWithProxy, 'POST', '/api/auth/login', {
          headers: { 'X-Forwarded-For': '198.18.0.99' },
          body: { username: 'user_clean_case', password: 'good-password-2' },
        });
        assert.equal(okLogin.status, 200);

        for (let i = 1; i <= 9; i += 1) {
          const r = await reqJson(baseWithProxy, 'POST', '/api/auth/login', {
            headers: { 'X-Forwarded-For': `198.18.1.${i}` },
            body: { username: 'user_clean_case', password: 'wrong' },
          });
          assert.equal(r.status, 401, `登录清零后第 ${i} 次失败不应提前触发锁定`);
        }
      });

      await t.test('4. TRUST_PROXY 未设置时伪造 XFF 不改变留言板频控与点赞去重结果', async () => {
        const ua = 'SecurityHardeningTestAgent/1.0';
        const post1 = await reqJson(baseNoProxy, 'POST', '/api/guestbook', {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '10.10.10.1' },
          body: { nickname: '访客A', message: '第一条测试信号' },
        });
        assert.equal(post1.status, 201);
        const gbId = post1.data.entry.id;

        // 立刻伪造不同 XFF 再发留言，必须被 12 秒频控拦下
        const post2 = await reqJson(baseNoProxy, 'POST', '/api/guestbook', {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '10.10.10.2' },
          body: { nickname: '访客B', message: '尝试绕过频控' },
        });
        assert.equal(post2.status, 429);

        // 留言点赞去重不受伪造 XFF 影响
        const like1 = await reqJson(baseNoProxy, 'POST', `/api/guestbook/${gbId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '10.20.30.1' },
        });
        assert.equal(like1.status, 200);
        assert.equal(like1.data.alreadyLiked, false);
        assert.equal(like1.data.likes, 1);

        const like2 = await reqJson(baseNoProxy, 'POST', `/api/guestbook/${gbId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '10.20.30.99' },
        });
        assert.equal(like2.status, 200);
        assert.equal(like2.data.alreadyLiked, true);
        assert.equal(like2.data.likes, 1);

        // OSS 点赞去重不受伪造 XFF 影响
        const db = getDb();
        const ossInfo = db
          .prepare(
            `INSERT INTO oss_projects (slug, name, tagline, repo_url, category)
             VALUES ('sec-oss-demo', 'SecDemo', '测试项目', 'https://github.com/octocat/Hello-World', 'tools')`
          )
          .run();
        const ossId = Number(ossInfo.lastInsertRowid);

        const ossLike1 = await reqJson(baseNoProxy, 'POST', `/api/oss/${ossId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '192.0.2.1' },
        });
        assert.equal(ossLike1.status, 200);
        assert.equal(ossLike1.data.alreadyLiked, false);
        assert.equal(ossLike1.data.likes, 1);

        const ossLike2 = await reqJson(baseNoProxy, 'POST', `/api/oss/${ossId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '192.0.2.222' },
        });
        assert.equal(ossLike2.status, 200);
        assert.equal(ossLike2.data.alreadyLiked, true);
        assert.equal(ossLike2.data.likes, 1);

        // Works 点赞去重不受伪造 XFF 影响
        const workInfo = db
          .prepare(
            `INSERT INTO works (kind, title, visibility)
             VALUES ('script', '安全测试剧本', 'public')`
          )
          .run();
        const workId = Number(workInfo.lastInsertRowid);

        const wLike1 = await reqJson(baseNoProxy, 'POST', `/api/works/${workId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '198.51.100.1' },
        });
        assert.equal(wLike1.status, 200);

        const wLike2 = await reqJson(baseNoProxy, 'POST', `/api/works/${workId}/like`, {
          headers: { 'User-Agent': ua, 'X-Forwarded-For': '198.51.100.200' },
        });
        assert.equal(wLike2.status, 409);
        assert.equal(wLike2.data.alreadyLiked, true);
      });

      await t.test('5. 默认管理员密码标记 mustChangePassword=true，改密后变为 false', async () => {
        const login = await reqJson(baseNoProxy, 'POST', '/api/auth/login', {
          body: { username: 'sec_admin', password: 'admin123456' },
        });
        assert.equal(login.status, 200);
        assert.equal(login.data.mustChangePassword, true);
        const adminCookie = login.setCookie.split(';')[0];

        const meBefore = await reqJson(baseNoProxy, 'GET', '/api/auth/me', {
          cookie: adminCookie,
        });
        assert.equal(meBefore.status, 200);
        assert.equal(meBefore.data.authenticated, true);
        assert.equal(meBefore.data.mustChangePassword, true);

        const chg = await reqJson(baseNoProxy, 'POST', '/api/auth/password', {
          cookie: adminCookie,
          body: {
            currentPassword: 'admin123456',
            newPassword: 'StrongAdminPassword!2026',
            confirmPassword: 'StrongAdminPassword!2026',
          },
        });
        assert.equal(chg.status, 200);
        assert.equal(chg.data.mustChangePassword, false);
        const newCookie = chg.setCookie.split(';')[0];

        const meAfter = await reqJson(baseNoProxy, 'GET', '/api/auth/me', {
          cookie: newCookie,
        });
        assert.equal(meAfter.status, 200);
        assert.equal(meAfter.data.authenticated, true);
        assert.equal(meAfter.data.mustChangePassword, false);
      });
    } finally {
      await new Promise((r) => serverNoProxy.close(r));
      await new Promise((r) => serverWithProxy.close(r));
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Security Hardening: SESSION_SECRET file persistence across restart & HTTPS switches (COOKIE_SECURE/HSTS)',
  { skip: !hasNodeSqlite },
  async () => {
    const stamp = `${process.pid}-${Date.now()}`;
    const tmpDb = path.join(DATA_DIR, `test-sec-proc-${stamp}.db`);
    const tmpSecretFile = path.join(DATA_DIR, `.test-session-secret-${stamp}`);
    const port1 = await getFreePort();
    const port2 = await getFreePort();
    const base1 = `http://127.0.0.1:${port1}`;
    const base2 = `http://127.0.0.1:${port2}`;

    const baseEnv = {
      ...process.env,
      HOST: '127.0.0.1',
      DB_PATH: tmpDb,
      SESSION_SECRET: '',
      SESSION_SECRET_FILE: tmpSecretFile,
      ADMIN_USER: 'boot_admin',
      ADMIN_PASSWORD: 'admin123456',
      TRUST_PROXY: 'false',
    };

    let child1 = null;
    let child2 = null;

    try {
      // 第一次启动：不配 SESSION_SECRET、关闭 COOKIE_SECURE/HSTS
      let logs1 = '';
      child1 = spawn(process.execPath, [path.join(PROJECT_ROOT, 'src', 'server.js')], {
        cwd: PROJECT_ROOT,
        env: { ...baseEnv, PORT: String(port1), COOKIE_SECURE: '0', HSTS: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child1.stdout.on('data', (d) => { logs1 += d.toString('utf8'); });
      child1.stderr.on('data', (d) => { logs1 += d.toString('utf8'); });

      const health1 = await waitForHealth(base1);
      assert.equal(
        health1.headers.get('strict-transport-security'),
        null,
        'HSTS 未开启时不得返回 Strict-Transport-Security'
      );
      assert.ok(fs.existsSync(tmpSecretFile), '未配 SESSION_SECRET 时应自动持久化密钥文件');
      const persistedSecret = fs.readFileSync(tmpSecretFile, 'utf8').trim();
      assert.match(persistedSecret, /^[0-9a-f]{64}$/i, '持久化密钥应为 32 字节十六进制串');
      assert.match(logs1, /建议在 \.env 中显式配置 SESSION_SECRET/, '控制台应输出 SESSION_SECRET 告警');
      assert.match(logs1, /仍在使用默认密码/, '默认管理员密码时控制台应输出醒目告警');

      // 登录拿到旧 Cookie（验证非 HTTPS 模式不带 Secure）
      const login1 = await fetch(`${base1}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'boot_admin', password: 'admin123456' }),
      });
      assert.equal(login1.status, 200);
      const setCookie1 = login1.headers.get('set-cookie') || '';
      assert.ok(!/;\s*Secure\b/i.test(setCookie1), 'COOKIE_SECURE=0 时不应包含 Secure 属性');
      const savedCookie = setCookie1.split(';')[0];
      const loginData1 = await login1.json();
      assert.equal(loginData1.mustChangePassword, true);

      await stopChild(child1);
      child1 = null;

      // 第二次重启：仍不传 SESSION_SECRET，但开启 COOKIE_SECURE=1 & HSTS=1
      child2 = spawn(process.execPath, [path.join(PROJECT_ROOT, 'src', 'server.js')], {
        cwd: PROJECT_ROOT,
        env: { ...baseEnv, PORT: String(port2), COOKIE_SECURE: '1', HSTS: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const health2 = await waitForHealth(base2);
      assert.equal(
        health2.headers.get('strict-transport-security'),
        'max-age=15552000',
        'HSTS=1 时应返回 Strict-Transport-Security: max-age=15552000'
      );
      assert.equal(
        fs.readFileSync(tmpSecretFile, 'utf8').trim(),
        persistedSecret,
        '重启后应复用同一个持久化密钥文件'
      );

      // 使用第一次启动签发的旧 Cookie 访问 /api/auth/me，依然有效！
      const me2 = await fetch(`${base2}/api/auth/me`, {
        headers: { Cookie: savedCookie },
      });
      assert.equal(me2.status, 200);
      const meData2 = await me2.json();
      assert.equal(meData2.authenticated, true, '重启进程后旧 Cookie 应依然有效');
      assert.equal(meData2.user.username, 'boot_admin');
      assert.equal(meData2.mustChangePassword, true);

      // COOKIE_SECURE=1 时登录和登出的 Set-Cookie 均应包含 Secure
      const login2 = await fetch(`${base2}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'boot_admin', password: 'admin123456' }),
      });
      assert.equal(login2.status, 200);
      const setCookie2 = login2.headers.get('set-cookie') || '';
      assert.match(setCookie2, /;\s*Secure\b/i, 'COOKIE_SECURE=1 时登录 Cookie 必须包含 Secure');

      const logout2 = await fetch(`${base2}/api/auth/logout`, { method: 'POST' });
      assert.equal(logout2.status, 200);
      assert.match(
        logout2.headers.get('set-cookie') || '',
        /;\s*Secure\b/i,
        'COOKIE_SECURE=1 时登出 Cookie 必须包含 Secure'
      );
    } finally {
      await stopChild(child1);
      await stopChild(child2);
      cleanupDbFiles(tmpDb);
      fs.rmSync(tmpSecretFile, { force: true });
    }
  }
);
