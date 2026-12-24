import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// 隔离测试数据库：绝对路径落在项目 data/ 下，绝不触碰 data/site.db
const TMP_DB = path.join(
  path.resolve(import.meta.dirname, '..'),
  'data',
  `test-auth-${process.pid}-${Date.now()}.db`
);
const ADMIN_USER = 'auth_admin';
const ADMIN_PASSWORD = 'auth-admin-pass-123';

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'Auth E2E: register/login/me, guest, profile/export, password rotation, RBAC & logout',
  { skip: !hasNodeSqlite },
  async (t) => {
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-auth-secret-0123456789abcdef';
    process.env.ADMIN_USER = ADMIN_USER;
    process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;

    const { default: express } = await import('express');
    const { config } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const {
      attachUser,
      parseCookies,
      requireRegisteredUser,
      verifySessionToken,
    } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');

    initDatabase();
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    // 仅测试挂载：验证 requireRegisteredUser 中间件的游客红线
    app.get('/api/auth/registered-only', requireRegisteredUser, (req, res) => {
      res.json({ ok: true, id: req.user.id });
    });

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
      return {
        status: res.status,
        setCookie: res.headers.get('set-cookie') || '',
        data: await res.json(),
      };
    };
    const cookieOf = (setCookie) => setCookie.split(';')[0];
    const assertNoPasswordHash = (payload) => {
      const raw = JSON.stringify(payload);
      assert.ok(!raw.includes('password_hash'), '响应不得包含 password_hash 字段');
      const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(payload?.id);
      if (row) {
        assert.ok(!raw.includes(row.password_hash), '响应不得泄露密码哈希值');
      }
    };

    let memberId;
    let registrationCookie;
    let memberCookie;
    let guestCookie;
    let guestId;
    let freshMemberCookie;

    try {
      await t.test('1. 注册、重复用户名拦截、登录 HttpOnly Cookie 与 /me 脱敏回显', async () => {
        const anonMe = await req('GET', '/api/auth/me');
        assert.equal(anonMe.status, 200);
        assert.deepEqual(anonMe.data, { authenticated: false, user: null });

        const reg = await req('POST', '/api/auth/register', {
          body: { username: 'Auth_Member', nickname: '赛博旅人', password: 'password123' },
        });
        assert.equal(reg.status, 201);
        assert.match(
          reg.setCookie,
          new RegExp(`^${config.cookieName}=[^;]+;\\s*HttpOnly;\\s*SameSite=Lax;\\s*Path=/;\\s*Max-Age=\\d+`, 'i')
        );
        assert.equal(reg.data.authenticated, true);
        assert.equal(reg.data.user.username, 'auth_member');
        assert.equal(reg.data.user.nickname, '赛博旅人');
        assert.equal(reg.data.user.role, 'user');
        assert.equal(reg.data.user.is_guest, 0);
        assert.equal(reg.data.user.token_version, 1);
        assertNoPasswordHash(reg.data.user);
        memberId = reg.data.user.id;
        registrationCookie = cookieOf(reg.setCookie);

        // 重复用户名（含大小写归一化）与蜜罐字段拦截
        const dup = await req('POST', '/api/auth/register', {
          body: { username: 'auth_member', password: 'password123' },
        });
        assert.equal(dup.status, 409);
        const dupUpper = await req('POST', '/api/auth/register', {
          body: { username: 'AUTH_MEMBER', password: 'password123' },
        });
        assert.equal(dupUpper.status, 409);
        const honeypot = await req('POST', '/api/auth/register', {
          body: { username: 'bot_member', password: 'password123', website: 'https://spam.example' },
        });
        assert.equal(honeypot.status, 400);
        const weakPwd = await req('POST', '/api/auth/register', {
          body: { username: 'weak_member', password: '123' },
        });
        assert.equal(weakPwd.status, 400);

        const badLogin = await req('POST', '/api/auth/login', {
          body: { username: 'auth_member', password: 'wrong-password' },
        });
        assert.equal(badLogin.status, 401);

        const login = await req('POST', '/api/auth/login', {
          body: { username: 'AUTH_MEMBER', password: 'password123' },
        });
        assert.equal(login.status, 200);
        assert.match(login.setCookie, /HttpOnly/i);
        assert.match(login.setCookie, /SameSite=Lax/i);
        assert.equal(login.data.authenticated, true);
        assert.equal(login.data.user.id, memberId);
        assertNoPasswordHash(login.data.user);
        memberCookie = cookieOf(login.setCookie);

        const me = await req('GET', '/api/auth/me', { cookie: memberCookie });
        assert.equal(me.status, 200);
        assert.equal(me.data.authenticated, true);
        assert.equal(me.data.user.id, memberId);
        assert.equal(me.data.user.username, 'auth_member');
        assert.equal(me.data.user.role, 'user');
        assert.equal(me.data.user.is_guest, 0);
        assert.equal(me.data.user.token_version, 1);
        assertNoPasswordHash(me.data.user);
      });

      await t.test('2. 免注册游客接口创建 is_guest=1 会话并受游客权限约束', async () => {
        const missingNickname = await req('POST', '/api/auth/guest', { body: { nickname: '   ' } });
        assert.equal(missingNickname.status, 400);

        const guest = await req('POST', '/api/auth/guest', { body: { nickname: '跑团访客' } });
        assert.equal(guest.status, 201);
        assert.match(guest.setCookie, /HttpOnly/i);
        assert.equal(guest.data.authenticated, true);
        assert.match(guest.data.user.username, /^guest_[0-9a-f]{6}$/);
        assert.equal(guest.data.user.nickname, '跑团访客');
        assert.equal(guest.data.user.is_guest, 1);
        assert.equal(guest.data.user.role, 'user');
        assertNoPasswordHash(guest.data.user);
        guestCookie = cookieOf(guest.setCookie);
        guestId = guest.data.user.id;

        const row = getDb().prepare('SELECT is_guest FROM users WHERE id = ?').get(guestId);
        assert.equal(row.is_guest, 1);

        const guestMe = await req('GET', '/api/auth/me', { cookie: guestCookie });
        assert.equal(guestMe.data.authenticated, true);
        assert.equal(guestMe.data.user.is_guest, 1);

        const guestLounge = await req('GET', '/api/auth/registered-only', { cookie: guestCookie });
        assert.equal(guestLounge.status, 403);
        assert.equal(guestLounge.data.code, 'GUEST_FORBIDDEN');
        const memberLounge = await req('GET', '/api/auth/registered-only', { cookie: memberCookie });
        assert.equal(memberLounge.status, 200);
      });

      await t.test('3. 登录用户更新资料与导出个人数据', async () => {
        const invalid = await req('PUT', '/api/auth/me', {
          cookie: memberCookie,
          body: { nickname: '' },
        });
        assert.equal(invalid.status, 400);

        const updated = await req('PUT', '/api/auth/me', {
          cookie: memberCookie,
          body: { nickname: '霓虹行者', bio: '来自第七区', avatar_color: '#ff2a6d' },
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.data.user.nickname, '霓虹行者');
        assert.equal(updated.data.user.bio, '来自第七区');
        assert.equal(updated.data.user.avatar_color, '#ff2a6d');
        assertNoPasswordHash(updated.data.user);

        const badColor = await req('PUT', '/api/auth/me', {
          cookie: memberCookie,
          body: { nickname: '霓虹行者', bio: '来自第七区', avatar_color: '#000000' },
        });
        assert.equal(badColor.status, 200);
        assert.equal(badColor.data.user.avatar_color, '#ff2a6d');

        const me = await req('GET', '/api/auth/me', { cookie: memberCookie });
        assert.equal(me.data.user.nickname, '霓虹行者');
        assert.equal(me.data.user.bio, '来自第七区');

        // 写入临时 DB 验证导出确实包含本人数据
        getDb().prepare('INSERT INTO todos (user_id, title) VALUES (?, ?)').run(memberId, '导出回归待办');
        getDb().prepare('INSERT INTO sparks (user_id, content) VALUES (?, ?)').run(memberId, '导出回归灵感');

        const exported = await req('GET', '/api/auth/export', { cookie: memberCookie });
        assert.equal(exported.status, 200);
        assert.match(exported.data.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
        assert.equal(exported.data.user.username, 'auth_member');
        assert.equal(exported.data.user.nickname, '霓虹行者');
        assert.ok(!JSON.stringify(exported.data.user).includes('password_hash'));
        assert.ok(exported.data.todos.some((item) => item.title === '导出回归待办'));
        assert.ok(exported.data.sparks.some((item) => item.content === '导出回归灵感'));
        assert.equal(exported.data.chatSessionsCount, 0);
      });

      await t.test('4. 改密红线：旧密码校验、token_version 递增与旧会话立即失效', async () => {
        // registrationCookie 与 memberCookie 模拟同一账号的两台设备，均为 token_version=1
        assert.equal(verifySessionToken(parseCookies(registrationCookie)[config.cookieName]).tv, 1);
        assert.equal(verifySessionToken(parseCookies(memberCookie)[config.cookieName]).tv, 1);

        const wrongCurrent = await req('POST', '/api/auth/password', {
          cookie: registrationCookie,
          body: { currentPassword: 'wrong-password', newPassword: 'newPassword456', confirmPassword: 'newPassword456' },
        });
        assert.equal(wrongCurrent.status, 400);
        assert.equal(getDb().prepare('SELECT token_version FROM users WHERE id = ?').get(memberId).token_version, 1);
        assert.equal((await req('GET', '/api/auth/me', { cookie: registrationCookie })).data.authenticated, true);

        const mismatch = await req('POST', '/api/auth/password', {
          cookie: registrationCookie,
          body: { currentPassword: 'password123', newPassword: 'newPassword456', confirmPassword: 'different456' },
        });
        assert.equal(mismatch.status, 400);
        const tooShort = await req('POST', '/api/auth/password', {
          cookie: registrationCookie,
          body: { currentPassword: 'password123', newPassword: '12345' },
        });
        assert.equal(tooShort.status, 400);

        const rotated = await req('POST', '/api/auth/password', {
          cookie: registrationCookie,
          body: { currentPassword: 'password123', newPassword: 'newPassword456', confirmPassword: 'newPassword456' },
        });
        assert.equal(rotated.status, 200);
        assert.equal(rotated.data.ok, true);
        assert.match(rotated.setCookie, /HttpOnly/i);
        const rotatedCookie = cookieOf(rotated.setCookie);
        assert.equal(
          getDb().prepare('SELECT token_version FROM users WHERE id = ?').get(memberId).token_version,
          2
        );
        assert.equal(verifySessionToken(parseCookies(rotatedCookie)[config.cookieName]).tv, 2);

        // 两个旧 Cookie 立即失效，无法访问受保护接口或再次改密
        for (const stale of [registrationCookie, memberCookie]) {
          const staleMe = await req('GET', '/api/auth/me', { cookie: stale });
          assert.equal(staleMe.data.authenticated, false);
          assert.equal(staleMe.data.user, null);
          assert.equal((await req('GET', '/api/auth/export', { cookie: stale })).status, 401);
          assert.equal(
            (await req('POST', '/api/auth/password', {
              cookie: stale,
              body: { currentPassword: 'newPassword456', newPassword: 'anotherPass789' },
            })).status,
            401
          );
        }

        const rotatedMe = await req('GET', '/api/auth/me', { cookie: rotatedCookie });
        assert.equal(rotatedMe.data.authenticated, true);
        assert.equal(rotatedMe.data.user.token_version, 2);

        // 必须用新密码重新登录，旧密码被拒
        const oldPwdLogin = await req('POST', '/api/auth/login', {
          body: { username: 'auth_member', password: 'password123' },
        });
        assert.equal(oldPwdLogin.status, 401);
        const newPwdLogin = await req('POST', '/api/auth/login', {
          body: { username: 'auth_member', password: 'newPassword456' },
        });
        assert.equal(newPwdLogin.status, 200);
        freshMemberCookie = cookieOf(newPwdLogin.setCookie);
        assert.equal((await req('GET', '/api/auth/me', { cookie: freshMemberCookie })).data.user.token_version, 2);
      });

      await t.test('5. 权限边界与会话令牌安全（401 / 403 / 200）', async () => {
        assert.equal((await req('GET', '/api/auth/export')).status, 401);
        assert.equal((await req('GET', '/api/auth/registered-only')).status, 401);
        assert.equal((await req('PUT', '/api/auth/me', { body: { nickname: '匿名' } })).status, 401);
        assert.equal(
          (await req('POST', '/api/auth/password', {
            body: { currentPassword: 'password123', newPassword: 'newPassword456' },
          })).status,
          401
        );
        // requireAdmin 对未登录请求统一返回 403
        assert.equal((await req('GET', '/api/auth/users')).status, 403);

        for (const [label, cookie] of [['普通用户', freshMemberCookie], ['游客', guestCookie]]) {
          const res = await req('GET', '/api/auth/users', { cookie });
          assert.equal(res.status, 403, `${label}访问管理员接口必须返回 403`);
          assert.equal(res.data.error, '需要管理员权限');
        }

        const adminLogin = await req('POST', '/api/auth/login', {
          body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
        });
        assert.equal(adminLogin.status, 200);
        assert.equal(adminLogin.data.user.role, 'admin');
        assertNoPasswordHash(adminLogin.data.user);
        const adminCookie = cookieOf(adminLogin.setCookie);

        const usersRes = await req('GET', '/api/auth/users', { cookie: adminCookie });
        assert.equal(usersRes.status, 200);
        assert.ok(Array.isArray(usersRes.data.users));
        assert.ok(usersRes.data.users.some((u) => u.id === memberId && u.username === 'auth_member'));
        assert.ok(usersRes.data.users.some((u) => u.id === guestId && u.is_guest === 1));
        assert.ok(!JSON.stringify(usersRes.data).includes('password_hash'));

        // HMAC 篡改与过期令牌均不得通过 attachUser
        const payload = Buffer.from(
          JSON.stringify({ id: memberId, username: 'auth_member', role: 'admin', tv: 2, exp: Date.now() - 1000 })
        ).toString('base64url');
        const sig = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
        const expiredCookie = `${config.cookieName}=${encodeURIComponent(`${payload}.${sig}`)}`;
        const forgedCookie = `${config.cookieName}=${encodeURIComponent(`${payload}.bad-signature`)}`;
        assert.equal((await req('GET', '/api/auth/me', { cookie: expiredCookie })).data.authenticated, false);
        assert.equal((await req('GET', '/api/auth/me', { cookie: forgedCookie })).data.authenticated, false);
        assert.equal((await req('GET', '/api/auth/users', { cookie: forgedCookie })).status, 403);
      });

      await t.test('6. 登出清空 HttpOnly Cookie 后会话不再有效', async () => {
        const logout = await req('POST', '/api/auth/logout', { cookie: freshMemberCookie });
        assert.equal(logout.status, 200);
        assert.equal(logout.data.ok, true);
        assert.match(logout.setCookie, new RegExp(`^${config.cookieName}=;\\s*HttpOnly;`, 'i'));
        assert.match(logout.setCookie, /SameSite=Lax/i);
        assert.match(logout.setCookie, /Path=\//);
        assert.match(logout.setCookie, /Max-Age=0/i);

        const clearedCookie = cookieOf(logout.setCookie);
        assert.equal(verifySessionToken(parseCookies(clearedCookie)[config.cookieName]), null);
        const me = await req('GET', '/api/auth/me', { cookie: clearedCookie });
        assert.equal(me.data.authenticated, false);
        assert.equal(me.data.user, null);
        assert.equal((await req('GET', '/api/auth/export', { cookie: clearedCookie })).status, 401);
      });
    } finally {
      server.close();
      closeDb();
      for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
        fs.rmSync(f, { force: true });
      }
    }
  }
);
