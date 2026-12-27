import assert from 'node:assert/strict';
import fs from 'node:fs';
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

test(
  'Sprint 19 Stage 1: 前端错误上报（仅 JSON、字段截断 2KB、指纹合并累加、按 IP 限流、30 天自动清理）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-ops-s1-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-ops-growth-s1-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'ops_admin';
    process.env.ADMIN_PASSWORD = 'OpsAdminPassword123!';

    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { cleanupOldClientErrors } = await import('../src/routes/telemetry.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      await t.test('1. 非 application/json 返回 415，空消息返回 400', async () => {
        const nonJson = await fetch(`${baseUrl}/api/telemetry/error`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: 'plain text error',
        });
        assert.equal(nonJson.status, 415);

        const emptyMsg = await fetch(`${baseUrl}/api/telemetry/error`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '   ', stack: 'at foo.js:1' }),
        });
        assert.equal(emptyMsg.status, 400);
      });

      await t.test('2. 超长 message(>300) 与 stack(>2KB) 截断，同指纹合并累加计数，不存 IP/用户信息', async () => {
        const longMsg = 'BoomError: ' + 'A'.repeat(500);
        const longStack = 'at gameLoop (/play/neon-snake/v1/index.html:120:4)\n' + 'X'.repeat(5000);

        const r1 = await fetch(`${baseUrl}/api/telemetry/error`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36',
          },
          body: JSON.stringify({
            message: longMsg,
            stack: longStack,
            source: 'arcade:neon-snake@v1',
            route: 'arcade/neon-snake?token=secret123',
            userId: 999,
            username: 'should_be_ignored',
          }),
        });
        assert.equal(r1.status, 202);
        const d1 = await r1.json();
        assert.ok(d1.fingerprint);

        // 相同消息 + 相同首行堆栈 + 同来源（后续堆栈行不同），仍应合并到同一指纹
        const r2 = await fetch(`${baseUrl}/api/telemetry/error`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36',
          },
          body: JSON.stringify({
            message: longMsg,
            stack: 'at gameLoop (/play/neon-snake/v1/index.html:120:4)\nsecond-call-different-tail',
            source: 'arcade:neon-snake@v1',
            route: 'arcade/neon-snake',
          }),
        });
        assert.equal(r2.status, 202);
        const d2 = await r2.json();
        assert.equal(d2.fingerprint, d1.fingerprint);

        const row = db
          .prepare('SELECT * FROM client_errors WHERE fingerprint = ?')
          .get(d1.fingerprint);
        assert.ok(row);
        assert.equal(row.count, 2, '相同指纹应累加 count=2');
        assert.equal(row.message.length, 300, 'message 应截断至 300 字符');
        assert.ok(Buffer.byteLength(row.stack, 'utf8') <= 2048, 'stack 必须截断至 ≤ 2048 字节');
        assert.equal(row.ua_family, 'Chrome');
        assert.equal(row.route, 'arcade/neon-snake', 'route 应剥离查询串');
        assert.ok(!JSON.stringify(row).includes('127.0.0.1'), '绝不存储客户端 IP');
        assert.ok(!JSON.stringify(row).includes('should_be_ignored'), '绝不存储用户信息');
      });

      await t.test('3. 30 天未再出现的错误自动清理，近期错误保留', () => {
        db.prepare(
          `INSERT INTO client_errors (fingerprint, message, stack, source, route, ua_family, count, first_seen, last_seen)
           VALUES ('old-stale-fp-31d', 'Old error', '', 'window', 'home', 'Chrome', 3, datetime('now', '+8 hours', '-40 days'), datetime('now', '+8 hours', '-31 days'))`
        ).run();

        const removed = cleanupOldClientErrors(db);
        assert.equal(removed, 1, '应清理 31 天前的过期错误');
        const stale = db
          .prepare("SELECT 1 FROM client_errors WHERE fingerprint = 'old-stale-fp-31d'")
          .get();
        assert.equal(stale, undefined);
        const remaining = db.prepare('SELECT COUNT(*) AS c FROM client_errors').get().c;
        assert.equal(remaining, 1, '近期错误应保留');
      });

      await t.test('4. 按 IP 限流（20 次/分钟后返回 429）', async () => {
        // 前面子测试已消耗 3 次（含 emptyMsg 的 400 不计或计入：前 2 次成功 + 1 次 400 共 3 次），连续发送直到触发 429
        let hit429 = false;
        for (let i = 0; i < 25; i += 1) {
          const r = await fetch(`${baseUrl}/api/telemetry/error`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: `Rate test error #${i}`, source: 'window' }),
          });
          if (r.status === 429) {
            hit429 = true;
            break;
          }
          assert.equal(r.status, 202);
        }
        assert.equal(hit429, true, '超出单 IP 限流阈值后必须返回 429');
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 19 Stage 2: 自托管访问统计（无 Cookie/不存 IP/路由归一化/批处理写库/站长看板/健康检查零泄露）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-ops-s2-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-ops-growth-s2-secret-0123456789abcdef';

    const { config } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const {
      flushPendingPageViews,
      normalizePvRoute,
      resetInMemoryPvStateForTest,
    } = await import('../src/routes/telemetry.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);
    resetInMemoryPvStateForTest();

    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      await t.test('1. normalizePvRoute 仅保留一级板块及作品/游戏/OSS 详情标识', () => {
        assert.equal(normalizePvRoute('#home'), 'home');
        assert.equal(normalizePvRoute('arcade/neon-snake?daily=1'), 'arcade/neon-snake');
        assert.equal(normalizePvRoute('arcade/room/ABC234'), 'arcade');
        assert.equal(normalizePvRoute('works/42'), 'works/42');
        assert.equal(normalizePvRoute('oss/open-webui'), 'oss/open-webui');
        assert.equal(normalizePvRoute('u/alice_private'), 'u');
        assert.equal(normalizePvRoute('garden'), 'garden');
      });

      await t.test('2. PV 批处理写库、同访客 UV 去重，且数据库绝不出现 IP', async () => {
        const ua1 = 'Mozilla/5.0 Chrome/131.0';
        const ua2 = 'Mozilla/5.0 Firefox/133.0';

        // 同一访客访问两次 arcade/neon-snake + 一次 home
        for (const r of ['arcade/neon-snake', 'arcade/neon-snake', 'home']) {
          const res = await fetch(`${baseUrl}/api/telemetry/pv`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': ua1 },
            body: JSON.stringify({ route: r }),
          });
          assert.equal(res.status, 202);
        }
        // 另一 UA 访客访问一次 arcade/neon-snake
        const res2 = await fetch(`${baseUrl}/api/telemetry/pv`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': ua2 },
          body: JSON.stringify({ route: 'arcade/neon-snake' }),
        });
        assert.equal(res2.status, 202);

        const flushed = flushPendingPageViews(db);
        assert.ok(flushed >= 3);

        const rows = db.prepare('SELECT * FROM page_views_daily').all();
        const snakeRow = rows.find((r) => r.route === 'arcade/neon-snake');
        const siteRow = rows.find((r) => r.route === '__site__');
        assert.equal(snakeRow.views, 3);
        assert.equal(snakeRow.uniques, 2);
        assert.equal(siteRow.uniques, 2);

        // 确认 page_views_daily 表列及全部行中无任何 IP
        const cols = db.prepare('PRAGMA table_info(page_views_daily)').all().map((c) => c.name);
        assert.deepEqual(cols, ['day', 'route', 'views', 'uniques']);
        assert.ok(!JSON.stringify(rows).includes('127.0.0.1'), '统计库绝不能出现任何 IP');
      });

      await t.test('3. 站长数据看板权限保护、30天趋势返回、错误标记已处理，且 /api/health 零泄露统计', async () => {
        // /api/health 不暴露统计数据
        const healthRes = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
        assert.deepEqual(Object.keys(healthRes), ['status']);

        // 未登录访问站长看板 403
        const unauth = await fetch(`${baseUrl}/api/telemetry/admin/analytics`);
        assert.equal(unauth.status, 403);

        // 站长登录
        const login = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: config.adminUser, password: config.adminPassword }),
        });
        assert.equal(login.status, 200);
        const adminCookie = (login.headers.get('set-cookie') || '').split(';')[0];

        // 插入 1 条前端错误供看板展示与标记已处理
        db.prepare(
          `INSERT INTO client_errors (fingerprint, message, stack, source, route, ua_family, count)
           VALUES ('fp-test-resolve-01', 'Test Dashboard Error', 'at app.js:10', 'window', 'home', 'Chrome', 4)`
        ).run();

        const data = await fetch(`${baseUrl}/api/telemetry/admin/analytics`, {
          headers: { Cookie: adminCookie },
        }).then((r) => r.json());

        assert.equal(data.dailySeries.length, 30);
        assert.ok(data.summary.totalViews30d >= 4);
        assert.equal(data.summary.totalUniques30d, 2);
        assert.ok(!data.topRoutes.some((r) => r.route === '__site__'));
        assert.ok(Array.isArray(data.topGames) && data.topGames.length > 0);
        assert.equal(data.errors[0].fingerprint, 'fp-test-resolve-01');
        assert.equal(data.errors[0].resolved_at, null);

        // 标记为已处理
        const resolveRes = await fetch(
          `${baseUrl}/api/telemetry/admin/errors/fp-test-resolve-01/resolve`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ resolved: true }),
          }
        );
        assert.equal(resolveRes.status, 200);
        const resolvedBody = await resolveRes.json();
        assert.ok(resolvedBody.error.resolved_at, '标记后 resolved_at 应有时间戳');
      });
    } finally {
      resetInMemoryPvStateForTest();
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 19 Stage 3: 数字花园权限与公开流、RSS XML 转义、robots/sitemap、/g/:slug 与 /o/:slug 零内联脚本落地页',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-ops-s3-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-ops-growth-s3-secret-0123456789abcdef';

    const { config } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);

    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // 登录站长与普通用户
      const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: config.adminUser, password: config.adminPassword }),
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];

      const regUser = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'garden_user', password: 'Password123!', nickname: '普通访客' }),
      });
      assert.equal(regUser.status, 201);
      const userCookie = (regUser.headers.get('set-cookie') || '').split(';')[0];

      await t.test('1. 数字花园仅返回站长公开灵感，非站长尝试发布返回 403', async () => {
        // 普通用户创建灵感并尝试发布 -> 403
        const uSpark = await fetch(`${baseUrl}/api/sparks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ content: '普通用户的私密灵感 #secret' }),
        }).then((r) => r.json());
        const uSparkId = uSpark.spark.id;

        const forbid1 = await fetch(`${baseUrl}/api/sparks/${uSparkId}/public`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ is_public: true }),
        });
        assert.equal(forbid1.status, 403);

        const forbid2 = await fetch(`${baseUrl}/api/sparks/${uSparkId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: JSON.stringify({ is_public: true }),
        });
        assert.equal(forbid2.status, 403);

        // 站长创建 2 条灵感：1 条私密、1 条公开
        const aPriv = await fetch(`${baseUrl}/api/sparks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ content: '站长未公开草稿 #draft' }),
        }).then((r) => r.json());
        const aPub = await fetch(`${baseUrl}/api/sparks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ content: '关于 <script>alert(1)</script> & 架构的公开思考 #架构 #AI' }),
        }).then((r) => r.json());

        const pubRes = await fetch(`${baseUrl}/api/sparks/${aPub.spark.id}/public`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ is_public: true }),
        });
        assert.equal(pubRes.status, 200);

        // 匿名访问 /api/garden 只能看到站长公开的那 1 条
        const g1 = await fetch(`${baseUrl}/api/garden`).then((r) => r.json());
        assert.equal(g1.sparks.length, 1);
        assert.equal(g1.sparks[0].id, aPub.spark.id);
        assert.ok(g1.tags.some((t) => t.name === '架构'));
        assert.ok(!g1.sparks.some((s) => s.id === aPriv.spark.id));

        // 按标签筛选
        const gTag = await fetch(`${baseUrl}/api/garden?tag=${encodeURIComponent('架构')}`).then((r) =>
          r.json()
        );
        assert.equal(gTag.sparks.length, 1);
        const gMiss = await fetch(`${baseUrl}/api/garden?tag=not-exist`).then((r) => r.json());
        assert.equal(gMiss.sparks.length, 0);
      });

      // 插入 1 个公开作品和 1 个 OSS 项目用于 RSS / sitemap / /o/:slug 测试
      const workInfo = db
        .prepare(
          `INSERT INTO works (kind, title, summary, visibility)
           VALUES ('image', 'XSS <script>alert("w&1")</script> 作品', '测试摘要 & 描述', 'public')`
        )
        .run();
      const workId = Number(workInfo.lastInsertRowid);

      db.prepare(
        `INSERT INTO oss_projects (slug, name, tagline, repo_url, category, language, stars_count)
         VALUES ('demo-oss-tool', 'Demo OSS <Tool>', '好用 & 轻量的开源工具', 'https://github.com/example/demo', '开发效率', 'Rust', 1234)`
      ).run();

      await t.test('2. /feed.xml 返回合法 RSS 2.0 且严格转义 XML 中的 <script> 与 &', async () => {
        const res = await fetch(`${baseUrl}/feed.xml`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/rss\+xml/i);
        const xml = await res.text();
        assert.ok(xml.includes('<rss version="2.0"'));
        assert.ok(!xml.includes('<script>'), 'feed.xml 中绝不可出现未转义的 <script>');
        assert.ok(xml.includes('&lt;script&gt;alert('), '应将 <script> 正确转义为 XML 实体');
        assert.ok(xml.includes(`/w/${workId}`), '应包含公开作品短链');
        assert.ok(xml.includes('/g/neon-snake'), '应包含已发布游戏短链');
        assert.ok(xml.includes('/#garden'), '应包含数字花园公开灵感链接');
      });

      await t.test('3. /robots.txt、/sitemap.xml、/favicon.svg 与首页 SEO meta 标签完整', async () => {
        const robots = await fetch(`${baseUrl}/robots.txt`);
        assert.equal(robots.status, 200);
        const robotsTxt = await robots.text();
        assert.ok(robotsTxt.includes('Disallow: /api/'));
        assert.ok(robotsTxt.includes('Sitemap:'));

        const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
        assert.equal(sitemap.status, 200);
        assert.match(sitemap.headers.get('content-type') || '', /application\/xml/i);
        const smXml = await sitemap.text();
        assert.ok(smXml.includes(`/w/${workId}`));
        assert.ok(smXml.includes('/g/neon-snake'));
        assert.ok(smXml.includes('/o/demo-oss-tool'));
        assert.ok(smXml.includes('/#garden'));

        const fav = await fetch(`${baseUrl}/favicon.svg`);
        assert.equal(fav.status, 200);
        const favTxt = await fav.text();
        assert.ok(favTxt.includes('<svg'));

        const homeHtml = await fetch(`${baseUrl}/`).then((r) => r.text());
        assert.ok(homeHtml.includes('rel="alternate" type="application/rss+xml"'));
        assert.ok(homeHtml.includes('name="description"'));
        assert.ok(homeHtml.includes('rel="icon"'));
      });

      await t.test('4. /g/:slug 与 /o/:slug 不存在返回 404，存在时输出 OG+meta refresh 且零内联脚本', async () => {
        const g404 = await fetch(`${baseUrl}/g/non-existent-game-xyz`);
        assert.equal(g404.status, 404);
        const o404 = await fetch(`${baseUrl}/o/non-existent-oss-xyz`);
        assert.equal(o404.status, 404);

        const gOk = await fetch(`${baseUrl}/g/neon-snake`);
        assert.equal(gOk.status, 200);
        const gHtml = await gOk.text();
        assert.ok(gHtml.includes('property="og:title"'));
        assert.ok(gHtml.includes('http-equiv="refresh"'));
        assert.ok(gHtml.includes('/#arcade/neon-snake'));
        assert.ok(!/<script\b/i.test(gHtml), '/g/:slug 落地页不得包含任何 <script> 标签');

        const oOk = await fetch(`${baseUrl}/o/demo-oss-tool`);
        assert.equal(oOk.status, 200);
        const oHtml = await oOk.text();
        assert.ok(oHtml.includes('property="og:title"'));
        assert.ok(oHtml.includes('&lt;Tool&gt;'), '项目名特殊字符需 HTML 属性转义');
        assert.ok(oHtml.includes('http-equiv="refresh"'));
        assert.ok(oHtml.includes('/#oss/demo-oss-tool'));
        assert.ok(!/<script\b/i.test(oHtml), '/o/:slug 落地页不得包含任何 <script> 标签');
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 19 Stage 4: 账号自助（全量导出不含敏感/他人数据、游客转正保留资产、注销吊销旧 Cookie 并匿名保留成绩）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-ops-s4-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-ops-growth-s4-secret-0123456789abcdef';

    const { config } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);

    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: config.adminUser, password: config.adminPassword }),
      });
      const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];

      // 写入加密 API Key 到 site_settings，验证导出绝不包含它
      db.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('llm_api_key_enc', 'ENCRYPTED_SECRET_KEY_VALUE_999')").run();

      // 注册用户 A 与用户 B
      const regA = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'self_user_a', password: 'PasswordA123!', nickname: '自助玩家A' }),
      });
      assert.equal(regA.status, 201);
      const cookieA = (regA.headers.get('set-cookie') || '').split(';')[0];
      const userAId = (await regA.json()).user.id;

      const regB = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'self_user_b', password: 'PasswordB123!', nickname: '他人玩家B' }),
      });
      assert.equal(regB.status, 201);
      const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];

      // 给 A 和 B 各写入业务数据
      await fetch(`${baseUrl}/api/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ title: 'A 的私有待办' }),
      });
      await fetch(`${baseUrl}/api/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieB },
        body: JSON.stringify({ title: 'B_PRIVATE_TODO_SECRET' }),
      });
      await fetch(`${baseUrl}/api/sparks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: 'A 的私有灵感 #self' }),
      });
      await fetch(`${baseUrl}/api/guestbook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ message: 'A 的公开留言', email: 'secret-a@example.com' }),
      });

      const snake = db.prepare("SELECT id FROM games WHERE slug = 'neon-snake'").get();
      db.prepare(
        `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
         VALUES (?, ?, '自助玩家A', 220, 'default', 15000)`
      ).run(snake.id, userAId);
      db.prepare(
        `INSERT INTO game_saves (user_id, game_id, slot, data_json)
         VALUES (?, ?, 'main', '{"bestScore":220}')`
      ).run(userAId, snake.id);
      db.prepare(
        `INSERT INTO game_achievements (game_id, user_id, ach_id, title, desc)
         VALUES (?, ?, 'snake-100', '霓虹猎手', '单局突破 100 分')`
      ).run(snake.id, userAId);
      const sessInfo = db
        .prepare("INSERT INTO chat_sessions (user_id, title) VALUES (?, 'A 的对话')")
        .run(userAId);
      db.prepare(
        "INSERT INTO chat_messages (session_id, role, content) VALUES (?, 'user', '你好 AI')"
      ).run(sessInfo.lastInsertRowid);

      await t.test('1. GET /api/account/export 打包完整个人数据，绝不含密码哈希、API 密钥或他人数据', async () => {
        const expRes = await fetch(`${baseUrl}/api/account/export`, {
          headers: { Cookie: cookieA },
        });
        assert.equal(expRes.status, 200);
        assert.match(expRes.headers.get('content-disposition') || '', /attachment/i);
        const exp = await expRes.json();
        const serialized = JSON.stringify(exp);

        assert.equal(exp.profile.username, 'self_user_a');
        assert.equal(exp.todos.length, 1);
        assert.equal(exp.sparks.length, 1);
        assert.equal(exp.chatSessions.length, 1);
        assert.equal(exp.chatSessions[0].messages.length, 1);
        assert.equal(exp.gameScores.length, 1);
        assert.equal(exp.gameSaves.length, 1);
        assert.equal(exp.gameAchievements.length, 1);
        assert.equal(exp.guestbook.length, 1);

        assert.ok(!serialized.includes('password_hash'), '绝不能包含 password_hash');
        assert.ok(!serialized.includes('token_version'), '绝不能包含 token_version');
        assert.ok(!serialized.includes('ENCRYPTED_SECRET_KEY_VALUE_999'), '绝不能包含加密 API 密钥');
        assert.ok(!serialized.includes('B_PRIVATE_TODO_SECRET'), '绝不能包含他人数据');
        assert.ok(!serialized.includes('secret-a@example.com'), '留言导出不应泄露 email');
      });

      await t.test('2. 游客升级为正式账号：保留原有战绩、云存档与成就，可用新账密登录', async () => {
        const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nickname: '临时跑团客' }),
        });
        assert.equal(guestRes.status, 201);
        const guestCookie = (guestRes.headers.get('set-cookie') || '').split(';')[0];
        const guestId = (await guestRes.json()).user.id;

        // 给游客写入成绩、存档、成就
        db.prepare(
          `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
           VALUES (?, ?, '临时跑团客', 330, 'default', 20000)`
        ).run(snake.id, guestId);
        db.prepare(
          `INSERT INTO game_saves (user_id, game_id, slot, data_json)
           VALUES (?, ?, 'best', '{"bestScore":330}')`
        ).run(guestId, snake.id);
        db.prepare(
          `INSERT INTO game_achievements (game_id, user_id, ach_id, title, desc)
           VALUES (?, ?, 'snake-first-bite', '首次充能', '吞食第一颗能量果实')`
        ).run(snake.id, guestId);

        const upgRes = await fetch(`${baseUrl}/api/account/upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
          body: JSON.stringify({
            username: 'upgraded_hero',
            nickname: '转正大神',
            password: 'NewPassword123!',
            confirmPassword: 'NewPassword123!',
          }),
        });
        assert.equal(upgRes.status, 200);
        const upgData = await upgRes.json();
        assert.equal(upgData.user.id, guestId);
        assert.equal(upgData.user.username, 'upgraded_hero');
        assert.equal(upgData.user.is_guest, 0);

        // 验证新账密可登录且全部游戏资产保留
        const loginNew = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'upgraded_hero', password: 'NewPassword123!' }),
        });
        assert.equal(loginNew.status, 200);
        const newCookie = (loginNew.headers.get('set-cookie') || '').split(';')[0];

        const expNew = await fetch(`${baseUrl}/api/account/export`, {
          headers: { Cookie: newCookie },
        }).then((r) => r.json());
        assert.equal(expNew.gameScores.length, 1);
        assert.equal(expNew.gameScores[0].score, 330);
        assert.equal(expNew.gameSaves.length, 1);
        assert.equal(expNew.gameAchievements.length, 1);
      });

      await t.test('3. 账号注销：站长禁止注销(403)、错密拒绝(400)、成功后改名/软删/匿名保留成绩/旧 Cookie 失效', async () => {
        // 站长不能注销
        const adminDel = await fetch(`${baseUrl}/api/account/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ confirm: true, password: config.adminPassword }),
        });
        assert.equal(adminDel.status, 403);

        // 密码错误被拒绝
        const wrongPwd = await fetch(`${baseUrl}/api/account/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify({ confirm: true, password: 'WrongPassword!' }),
        });
        assert.equal(wrongPwd.status, 400);

        // 正确密码 + 二次确认注销成功
        const okDel = await fetch(`${baseUrl}/api/account/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify({ confirm: true, password: 'PasswordA123!' }),
        });
        assert.equal(okDel.status, 200);

        // 旧 Cookie 立即失效（token_version 已递增）
        const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Cookie: cookieA },
        }).then((r) => r.json());
        assert.equal(meAfter.authenticated, false, '注销后旧 Cookie 必须失效');

        // 核对数据库脱敏与软删除结果
        const uRow = db.prepare('SELECT username, nickname, profile_public FROM users WHERE id = ?').get(userAId);
        assert.equal(uRow.username, `deleted_${userAId}`);
        assert.equal(uRow.nickname, '已注销用户');
        assert.equal(uRow.profile_public, 0);

        const activeTodos = db
          .prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND deleted_at IS NULL')
          .get(userAId).c;
        const activeSparks = db
          .prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ? AND deleted_at IS NULL')
          .get(userAId).c;
        assert.equal(activeTodos, 0);
        assert.equal(activeSparks, 0);

        // 匿名化游戏成绩必须保留
        const scoreRow = db
          .prepare('SELECT nickname, score FROM game_scores WHERE user_id = ?')
          .get(userAId);
        assert.equal(scoreRow.score, 220);
        assert.equal(scoreRow.nickname, '已注销用户');
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);
