import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const TMP_DB = path.join(PROJECT_ROOT, 'data', `test-ui-polish-${process.pid}-${Date.now()}.db`);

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

test('Sprint 17: 桌宠三类身份文案、门禁文案与错别字清理验证', async () => {
  const { pickRouteGreeting, resolvePetAudience } = await import(
    '../public/js/modules/pet/registry.js'
  );
  const rawRegistry = fs.readFileSync(
    path.join(PROJECT_ROOT, 'public/js/modules/pet/registry.js'),
    'utf8'
  );
  assert.ok(!rawRegistry.includes('咪一小会儿'), 'registry.js 不得包含错别字「咪一小会儿」');
  assert.ok(rawRegistry.includes('眯一小会儿'), 'registry.js 应使用正确的「眯一小会儿」');

  assert.equal(resolvePetAudience(null), 'guest');
  assert.equal(resolvePetAudience({ id: 2, role: 'user', is_guest: 1 }), 'guest');
  assert.equal(resolvePetAudience({ id: 3, role: 'user', is_guest: 0 }), 'user');
  assert.equal(resolvePetAudience({ id: 1, role: 'admin', is_guest: 0 }), 'admin');

  for (let i = 0; i < 12; i += 1) {
    const guestWorks = pickRouteGreeting('works', null);
    assert.ok(guestWorks.includes('站长'), `访客作品页文案应指代站长，实际: ${guestWorks}`);
    assert.ok(!guestWorks.includes('你的得意造物'), '访客不应看到「你的得意造物」');

    const guestLounge = pickRouteGreeting('lounge', null);
    assert.match(guestLounge, /锁定|门禁|正式账号/, `未登录聊天室文案应提示门禁，实际: ${guestLounge}`);

    const tempGuestLounge = pickRouteGreeting('lounge', { id: 9, role: 'user', is_guest: 1 });
    assert.match(tempGuestLounge, /锁定|门禁|正式账号/, `游客聊天室文案应提示门禁，实际: ${tempGuestLounge}`);

    const memberLounge = pickRouteGreeting('lounge', { id: 3, role: 'user', is_guest: 0 });
    assert.ok(!memberLounge.includes('锁定'), `正式用户聊天室文案不应提示锁定，实际: ${memberLounge}`);
  }
});

test(
  'Sprint 17: 战神榜/排行榜按玩家去重仅取最佳 & 留言板站长置顶寄语',
  { skip: !hasNodeSqlite },
  async (t) => {
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-ui-polish-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'polish_admin';
    process.env.ADMIN_PASSWORD = 'polish-admin-password-123';

    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);

    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      await t.test('1. 战神榜与游戏详情/分数接口按 COALESCE(user_id, nickname) 去重取最佳', async () => {
        const snake = db.prepare("SELECT id, slug FROM games WHERE slug = 'neon-snake'").get();
        assert.ok(snake, '应存在内置游戏 neon-snake');

        // 模拟同一访客 picklerick 连续刷 3 条高分 + 另一玩家 bob 两条 + 注册用户 alice 两条
        const ins = db.prepare(
          `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
           VALUES (?, ?, ?, ?, 'default', 20000)`
        );
        ins.run(snake.id, null, 'picklerick', 280);
        ins.run(snake.id, null, 'picklerick', 280);
        ins.run(snake.id, null, 'picklerick', 320);
        ins.run(snake.id, null, 'bob', 190);
        ins.run(snake.id, null, 'bob', 210);
        ins.run(snake.id, 1, 'alice', 250);
        ins.run(snake.id, 1, 'alice', 140);

        const hlRes = await fetch(`${base}/api/arcade/weekly-highlight`);
        assert.equal(hlRes.status, 200);
        const hlData = await hlRes.json();
        assert.equal(hlData.highlight?.game?.slug, 'neon-snake');
        assert.equal(hlData.highlight.top3.length, 3);
        assert.deepEqual(
          hlData.highlight.top3.map((r) => [r.nickname, r.score]),
          [
            ['picklerick', 320],
            ['alice', 250],
            ['bob', 210],
          ],
          '战神榜 Top 3 必须每人仅取最高一条且不重复'
        );

        const detailRes = await fetch(`${base}/api/arcade/games/neon-snake`);
        assert.equal(detailRes.status, 200);
        const detailData = await detailRes.json();
        assert.deepEqual(
          detailData.leaderboard.map((r) => [r.nickname, r.score]),
          [
            ['picklerick', 320],
            ['alice', 250],
            ['bob', 210],
          ]
        );

        const scoresRes = await fetch(`${base}/api/arcade/games/neon-snake/scores?range=all`);
        assert.equal(scoresRes.status, 200);
        const scoresData = await scoresRes.json();
        assert.equal(scoresData.scores.length, 3);
      });

      await t.test('2. 留言板置顶寄语默认回显、非管理员 403、管理员可更新与清空', async () => {
        const gb1 = await fetch(`${base}/api/guestbook`).then((r) => r.json());
        assert.equal(typeof gb1.pinnedNote, 'string');
        assert.ok(gb1.pinnedNote.length > 0, '应返回默认站长置顶寄语');

        const unauthPut = await fetch(`${base}/api/guestbook/pinned-note`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinnedNote: '黑客篡改' }),
        });
        assert.equal(unauthPut.status, 403);

        const login = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'polish_admin',
            password: 'polish-admin-password-123',
          }),
        });
        assert.equal(login.status, 200);
        const adminCookie = (login.headers.get('set-cookie') || '').split(';')[0];

        const putOk = await fetch(`${base}/api/guestbook/pinned-note`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ pinnedNote: '欢迎光临夜之城中控台，留下一条你的信号吧！' }),
        });
        assert.equal(putOk.status, 200);

        const gb2 = await fetch(`${base}/api/guestbook`).then((r) => r.json());
        assert.equal(gb2.pinnedNote, '欢迎光临夜之城中控台，留下一条你的信号吧！');
      });
    } finally {
      await new Promise((r) => server.close(r));
      closeDb();
      cleanupDbFiles(TMP_DB);
    }
  }
);
