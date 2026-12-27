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

async function createJsonRequest(baseUrl, pathname, { method = 'GET', cookie = '', body = null } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const data = await res.json().catch(() => null);
  return { status: res.status, data, cookie: setCookie ? setCookie.split(';')[0] : '' };
}

test(
  'Sprint 18 Stage 1: 成就持久化（白名单校验、防伪造文案、重复解锁、隐藏成就、游客与限流、admin_edited 保护）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-player-sys-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-player-system-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'ps_admin';
    process.env.ADMIN_PASSWORD = 'PsAdminPassword123!';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: arcadeRoutes } = await import('../src/routes/arcade.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');

    initDatabase();
    syncBuiltinGames(getDb());

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    app.use('/api/arcade', arcadeRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. 验证 4 款内置游戏已同步成就白名单
      await t.test('1. 内置游戏 manifest.achievements 正确同步入库', async () => {
        for (const slug of ['neon-snake', 'mine-flags', 'cyber-pinball', 'quantum-2048']) {
          const r = await createJsonRequest(baseUrl, `/api/arcade/games/${slug}/achievements`);
          assert.equal(r.status, 200, `${slug} 应返回 200`);
          assert.ok(Array.isArray(r.data.achievements) && r.data.achievements.length >= 4, `${slug} 至少 4 项成就`);
        }
      });

      // 2. 未登录无法提交成就，且隐藏成就未解锁前显示为 ???
      await t.test('2. 未登录返回 401，隐藏成就未解锁前脱敏为 ???', async () => {
        const postRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          body: { ach_id: 'snake-100' },
        });
        assert.equal(postRes.status, 401);

        const listRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements');
        assert.equal(listRes.status, 200);
        const hiddenAch = listRes.data.achievements.find((a) => a.id === 'snake-length-20');
        assert.ok(hiddenAch, '应包含隐藏成就 snake-length-20');
        assert.equal(hiddenAch.hidden, true);
        assert.equal(hiddenAch.unlocked, false);
        assert.equal(hiddenAch.title, '???');
        assert.equal(hiddenAch.icon, '❓');
      });

      // 注册正式用户 A 与游客用户 B
      const regA = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: {
          username: 'ach_player_a',
          password: 'Password123!',
          nickname: '成就玩家A',
        },
      });
      assert.equal(regA.status, 201);
      const cookieA = regA.cookie;
      assert.ok(cookieA);

      const guestB = await createJsonRequest(baseUrl, '/api/auth/guest', {
        method: 'POST',
        body: { nickname: '临时访客B' },
      });
      assert.equal(guestB.status, 201);
      const cookieB = guestB.cookie;
      assert.ok(cookieB);

      // 3. 白名单校验 + 伪造 title/desc 完全忽略
      await t.test('3. 拒绝非白名单 ach_id，且忽略客户端伪造 title/desc', async () => {
        const badRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          cookie: cookieA,
          body: {
            ach_id: 'not-in-whitelist-hack',
            title: '<script>alert(1)</script>',
            desc: '伪造描述',
          },
        });
        assert.equal(badRes.status, 400);

        const okRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          cookie: cookieA,
          body: {
            ach_id: 'snake-100',
            title: '我伪造的超级标题',
            desc: '我伪造的超级描述',
          },
        });
        assert.equal(okRes.status, 201);
        assert.equal(okRes.data.ok, true);
        assert.equal(okRes.data.already, false);
        assert.equal(okRes.data.achievement.id, 'snake-100');
        assert.equal(okRes.data.achievement.title, '霓虹猎手');
        assert.equal(okRes.data.achievement.desc, '单局突破 100 分');

        const dbRow = getDb()
          .prepare('SELECT title, desc FROM game_achievements WHERE ach_id = ?')
          .get('snake-100');
        assert.equal(dbRow.title, '霓虹猎手');
        assert.equal(dbRow.desc, '单局突破 100 分');
      });

      // 4. 重复解锁幂等返回 already: true，不写入重复行
      await t.test('4. 重复解锁返回 already: true 且数据库无重复记录', async () => {
        const dupRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          cookie: cookieA,
          body: { ach_id: 'snake-100' },
        });
        assert.equal(dupRes.status, 200);
        assert.equal(dupRes.data.ok, true);
        assert.equal(dupRes.data.already, true);

        const cnt = getDb()
          .prepare('SELECT COUNT(*) AS c FROM game_achievements WHERE ach_id = ?')
          .get('snake-100').c;
        assert.equal(cnt, 1);
      });

      // 5. 隐藏成就解锁后对本人展示真实标题，对他人仍为 ???；游客可解锁并计入解锁率
      await t.test('5. 隐藏成就按用户可见性隔离 + 游客可解锁 + 解锁率统计', async () => {
        const unlockHidden = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          cookie: cookieA,
          body: { ach_id: 'snake-length-20' },
        });
        assert.equal(unlockHidden.status, 201);
        assert.equal(unlockHidden.data.already, false);
        assert.equal(unlockHidden.data.achievement.title, '数据巨蟒');

        // 玩家 A 查看可见真实标题
        const listA = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          cookie: cookieA,
        });
        const hiddenForA = listA.data.achievements.find((a) => a.id === 'snake-length-20');
        assert.equal(hiddenForA.unlocked, true);
        assert.equal(hiddenForA.title, '数据巨蟒');
        assert.equal(hiddenForA.desc, '单局蛇身长度达到 20 节');

        // 游客 B 也可解锁普通成就
        const guestUnlock = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          method: 'POST',
          cookie: cookieB,
          body: { ach_id: 'snake-first-bite' },
        });
        assert.equal(guestUnlock.status, 201);
        assert.equal(guestUnlock.data.already, false);

        // 游客 B 看隐藏成就仍应为 ???，且 snake-first-bite 解锁率应为 50%（2 名玩家中 1 名解锁）
        const listB = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
          cookie: cookieB,
        });
        const hiddenForB = listB.data.achievements.find((a) => a.id === 'snake-length-20');
        assert.equal(hiddenForB.unlocked, false);
        assert.equal(hiddenForB.title, '???');

        const biteForB = listB.data.achievements.find((a) => a.id === 'snake-first-bite');
        assert.equal(biteForB.unlocked, true);
        assert.equal(biteForB.unlockedUsers, 1);
        assert.equal(biteForB.unlockRate, 50);
      });

      // 6. 单人单游戏 10 次/分钟限流（第 11 次返回 429）
      await t.test('6. 每人每游戏每分钟 10 次成就上报限流', async () => {
        const regC = await createJsonRequest(baseUrl, '/api/auth/register', {
          method: 'POST',
          body: {
            username: 'ach_rate_user',
            password: 'Password123!',
            nickname: '限流测试员',
          },
        });
        assert.equal(regC.status, 201);
        const cookieC = regC.cookie;

        for (let i = 0; i < 10; i += 1) {
          const r = await createJsonRequest(baseUrl, '/api/arcade/games/quantum-2048/achievements', {
            method: 'POST',
            cookie: cookieC,
            body: { ach_id: 'q2048-tile-256' },
          });
          assert.equal(r.status, i === 0 ? 201 : 200, `第 ${i + 1} 次应放行`);
        }

        const r11 = await createJsonRequest(baseUrl, '/api/arcade/games/quantum-2048/achievements', {
          method: 'POST',
          cookie: cookieC,
          body: { ach_id: 'q2048-tile-256' },
        });
        assert.equal(r11.status, 429, '第 11 次必须触发 429 限流');
      });

      // 7. 站长在工作室编辑成就白名单后，syncBuiltinGames 遵守 admin_edited 保护
      await t.test('7. admin_edited 保护：站长自定义成就白名单不被内置同步覆盖', async () => {
        const loginAdmin = await createJsonRequest(baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { username: 'ps_admin', password: 'PsAdminPassword123!' },
        });
        assert.equal(loginAdmin.status, 200);
        const adminCookie = loginAdmin.cookie;

        const customAchs = [
          { id: 'custom-vip', title: '站长特制勋章', desc: '仅限工作室配置', icon: '👑', hidden: false },
        ];
        const putRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake', {
          method: 'PUT',
          cookie: adminCookie,
          body: { achievements: customAchs },
        });
        assert.equal(putRes.status, 200);
        assert.equal(putRes.data.game.achievements.length, 1);
        assert.equal(putRes.data.game.achievements[0].id, 'custom-vip');

        // 模拟重启再次执行内置同步
        syncBuiltinGames(getDb());

        const afterSync = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements');
        assert.equal(afterSync.status, 200);
        assert.equal(afterSync.data.achievements.length, 1);
        assert.equal(afterSync.data.achievements[0].id, 'custom-vip');
        assert.equal(afterSync.data.achievements[0].title, '站长特制勋章');
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 18 Stage 2: 玩家档案页（聚合统计、跨游戏徽章、联机战绩、隐私关闭 404、游客仅本人可见、玩家搜索）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-player-profile-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-player-profile-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'pp_admin';
    process.env.ADMIN_PASSWORD = 'PpAdminPassword123!';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: arcadeRoutes } = await import('../src/routes/arcade.js');
    const { default: playersRoutes } = await import('../src/routes/players.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');

    initDatabase();
    syncBuiltinGames(getDb());

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    app.use('/api/arcade', arcadeRoutes);
    app.use('/api/players', playersRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const regAlice = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: 'cyber_alice', password: 'Password123!', nickname: '赛博爱丽丝' },
      });
      assert.equal(regAlice.status, 201);
      const cookieAlice = regAlice.cookie;
      const aliceId = regAlice.data.user.id;

      const regBob = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: 'neon_bob', password: 'Password123!', nickname: '霓虹鲍勃' },
      });
      assert.equal(regBob.status, 201);
      const cookieBob = regBob.cookie;

      const guestRes = await createJsonRequest(baseUrl, '/api/auth/guest', {
        method: 'POST',
        body: { nickname: '一次性访客' },
      });
      assert.equal(guestRes.status, 201);
      const cookieGuest = guestRes.cookie;
      const guestUsername = guestRes.data.user.username;

      // 给 Alice 写入 5 款不同游戏的成绩与 1 条成就（测试最常玩 5 款 + 霓虹新人徽章）
      const db = getDb();
      const fiveSlugs = ['neon-snake', 'quantum-2048', 'cyber-pinball', 'mine-flags', 'neon-gomoku'];
      const gameIds = fiveSlugs.map(
        (slug) => db.prepare('SELECT id FROM games WHERE slug = ?').get(slug).id
      );
      const insertScore = db.prepare(
        `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
         VALUES (?, ?, '赛博爱丽丝', ?, 'default', ?)`
      );
      insertScore.run(gameIds[0], aliceId, 180, 45000);
      insertScore.run(gameIds[0], aliceId, 260, 55000);
      insertScore.run(gameIds[1], aliceId, 4096, 120000);
      insertScore.run(gameIds[2], aliceId, 15000, 90000);
      insertScore.run(gameIds[3], aliceId, 1240, 80000);
      insertScore.run(gameIds[4], aliceId, 100, 30000);

      const unlockRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/achievements', {
        method: 'POST',
        cookie: cookieAlice,
        body: { ach_id: 'snake-100' },
      });
      assert.equal(unlockRes.status, 201);

      await t.test('1. 公开档案仅返回公开字段，正确聚合统计、成就墙与跨游戏徽章，无联机数据时省略 multiplayer', async () => {
        const res = await createJsonRequest(baseUrl, '/api/players/cyber_alice');
        assert.equal(res.status, 200);
        assert.equal(res.data.player.username, 'cyber_alice');
        assert.equal(res.data.player.nickname, '赛博爱丽丝');
        assert.equal(res.data.player.password_hash, undefined);
        assert.equal(res.data.player.token_version, undefined);
        assert.equal(res.data.stats.totalPlays, 6);
        assert.equal(res.data.stats.totalDurationMs, 420000);
        assert.equal(res.data.stats.gamesPlayedCount, 5);
        assert.equal(res.data.stats.achievementsUnlocked, 1);
        assert.equal(res.data.topGames.length, 5);
        assert.equal(res.data.topGames[0].slug, 'neon-snake');
        assert.equal(res.data.topGames[0].bestScore, 260);
        assert.equal(res.data.achievementWall.length, 1);
        assert.equal(res.data.achievementWall[0].items[0].id, 'snake-100');
        assert.equal(res.data.multiplayer, undefined, '无联机结算数据时应省略 multiplayer 字段');

        const rookieBadge = res.data.badges.find((b) => b.id === 'neon_rookie');
        assert.ok(rookieBadge && rookieBadge.unlocked === true, '玩过 5 款游戏应解锁霓虹新人徽章');
      });

      await t.test('2. arcade_room_events 存在结算数据时正确统计联机局数与胜场', async () => {
        // 写入 2 局模拟联机结算事件（1 胜 1 负）
        const roomInfo = db
          .prepare(
            `INSERT INTO arcade_rooms (code, game_id, game_slug, host_user_id, min_players, max_players, status, round_no)
             VALUES ('TEST99', ?, 'mine-flags', ?, 2, 2, 'finished', 2)`
          )
          .run(gameIds[3], aliceId);
        const insEv = db.prepare(
          `INSERT INTO arcade_room_events (room_id, seq, round_no, from_seat, target_seat, event_type, payload_json)
           VALUES (?, 0, ?, -1, NULL, 'match_finished', ?)`
        );
        insEv.run(
          roomInfo.lastInsertRowid,
          1,
          JSON.stringify({ winnerSeats: [0], winnerUserIds: [aliceId], participantUserIds: [aliceId, 999] })
        );
        insEv.run(
          roomInfo.lastInsertRowid,
          2,
          JSON.stringify({ winnerSeats: [1], winnerUserIds: [999], participantUserIds: [aliceId, 999] })
        );

        const res = await createJsonRequest(baseUrl, '/api/players/cyber_alice');
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.multiplayer, { matches: 2, wins: 1, winRate: 50 });
      });

      await t.test('3. 排行榜对公开用户返回 username，对关闭公开的用户隐藏 username 并对他人返回 404', async () => {
        const scoresBefore = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores');
        assert.equal(scoresBefore.status, 200);
        assert.equal(scoresBefore.data.scores[0].username, 'cyber_alice');

        // Alice 关闭「公开我的档案」
        const hideRes = await createJsonRequest(baseUrl, '/api/auth/me', {
          method: 'PUT',
          cookie: cookieAlice,
          body: { nickname: '赛博爱丽丝', bio: '低调模式', profile_public: false },
        });
        assert.equal(hideRes.status, 200);
        assert.equal(hideRes.data.user.profile_public, 0);

        // 未登录和 Bob 访问均返回 404
        const anonGet = await createJsonRequest(baseUrl, '/api/players/cyber_alice');
        assert.equal(anonGet.status, 404);
        const bobGet = await createJsonRequest(baseUrl, '/api/players/cyber_alice', { cookie: cookieBob });
        assert.equal(bobGet.status, 404);

        // 本人仍可访问
        const selfGet = await createJsonRequest(baseUrl, '/api/players/cyber_alice', { cookie: cookieAlice });
        assert.equal(selfGet.status, 200);
        assert.equal(selfGet.data.player.isOwner, true);
        assert.equal(selfGet.data.player.profile_public, false);

        // 排行榜与玩家搜索均不再暴露已隐藏公开档案的 username
        const scoresAfter = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores');
        assert.equal(scoresAfter.data.scores[0].username, null);

        const searchAlice = await createJsonRequest(baseUrl, '/api/players?q=alice');
        assert.equal(searchAlice.status, 200);
        assert.equal(searchAlice.data.players.length, 0);

        const searchBob = await createJsonRequest(baseUrl, '/api/players?q=bob');
        assert.equal(searchBob.status, 200);
        assert.equal(searchBob.data.players.length, 1);
        assert.equal(searchBob.data.players[0].username, 'neon_bob');
      });

      await t.test('4. 游客档案仅本人可见，他人与匿名访问返回 404 且不出现在玩家搜索中', async () => {
        const anonGuest = await createJsonRequest(baseUrl, `/api/players/${guestUsername}`);
        assert.equal(anonGuest.status, 404);

        const bobGuest = await createJsonRequest(baseUrl, `/api/players/${guestUsername}`, { cookie: cookieBob });
        assert.equal(bobGuest.status, 404);

        const selfGuest = await createJsonRequest(baseUrl, `/api/players/${guestUsername}`, { cookie: cookieGuest });
        assert.equal(selfGuest.status, 200);
        assert.equal(selfGuest.data.player.is_guest, true);
        assert.equal(selfGuest.data.player.isOwner, true);

        const searchGuest = await createJsonRequest(baseUrl, `/api/players?q=${encodeURIComponent(guestUsername)}`);
        assert.equal(searchGuest.status, 200);
        assert.equal(searchGuest.data.players.length, 0);
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 18 Stage 3: 每日挑战与周赛（跨天种子变化、拒绝非今日提交、每人每天仅取最佳、周榜聚合、SDK 单机容错）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-daily-weekly-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-daily-weekly-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'dw_admin';
    process.env.ADMIN_PASSWORD = 'DwAdminPassword123!';

    const vm = await import('node:vm');
    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: arcadeRoutes } = await import('../src/routes/arcade.js');
    const {
      beijingDateString,
      beijingIsoWeekString,
      computeDailySeed,
      isoWeekDateRange,
      pickDailyFeaturedGame,
      syncBuiltinGames,
    } = await import('../src/utils/arcade.js');

    initDatabase();
    syncBuiltinGames(getDb());

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    app.use('/api/arcade', arcadeRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      await t.test('1. 每日种子跨天变化、同日确定性一致，且 3 款单机游戏正确同步 supportsDaily', async () => {
        const s1 = computeDailySeed('neon-snake', '2026-12-27', 'sec');
        const s1Repeat = computeDailySeed('neon-snake', '2026-12-27', 'sec');
        const s2 = computeDailySeed('neon-snake', '2026-12-28', 'sec');
        const sOther = computeDailySeed('quantum-2048', '2026-12-27', 'sec');
        assert.match(s1, /^[0-9a-f]{8}$/);
        assert.equal(s1, s1Repeat);
        assert.notEqual(s1, s2, '跨天种子必须变化');
        assert.notEqual(s1, sOther, '不同游戏同天种子必须不同');

        const dailyRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/daily');
        assert.equal(dailyRes.status, 200);
        assert.equal(dailyRes.data.date, beijingDateString());
        assert.match(dailyRes.data.seed, /^[0-9a-f]{8}$/);
        assert.equal(dailyRes.data.supportsDaily, true);

        const globalDaily = await createJsonRequest(baseUrl, '/api/arcade/daily-challenge');
        assert.equal(globalDaily.status, 200);
        assert.ok(globalDaily.data.challenge?.game, '今日挑战应轮换出 1 款 supportsDaily 游戏');
        assert.ok(globalDaily.data.challenge.totalDailyGames >= 3, '至少 3 款游戏支持每日挑战');

        const sample = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
        const d1 = pickDailyFeaturedGame(sample, '2026-12-27').slug;
        const d2 = pickDailyFeaturedGame(sample, '2026-12-28').slug;
        const d3 = pickDailyFeaturedGame(sample, '2026-12-29').slug;
        assert.equal(new Set([d1, d2, d3]).size, 3, '连续 3 天应确定性轮换不同游戏');
      });

      const regP1 = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: 'daily_ace', password: 'Password123!', nickname: '每日先锋' },
      });
      assert.equal(regP1.status, 201);
      const cookieP1 = regP1.cookie;
      const p1Id = regP1.data.user.id;

      const today = beijingDateString();
      const week = beijingIsoWeekString(today);

      await t.test('2. 提交非今日日期与直接提交 weekly 模式均被服务端拒绝 (400)', async () => {
        const pastRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 200, mode: 'daily:2025-01-01', duration_ms: 12000 },
        });
        assert.equal(pastRes.status, 400);

        const futureRes = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 200, mode: 'daily:2099-12-31', duration_ms: 12000 },
        });
        assert.equal(futureRes.status, 400);

        const weeklyDirect = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 200, mode: `weekly:${week}`, duration_ms: 12000 },
        });
        assert.equal(weeklyDirect.status, 400);
      });

      await t.test('3. 每日挑战每人每天仅保留最佳一条，低分不覆盖高分，更高分原地更新', async () => {
        const r1 = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 120, mode: `daily:${today}`, duration_ms: 15000 },
        });
        assert.equal(r1.status, 201);
        assert.equal(r1.data.personalBest, 120);
        assert.equal(r1.data.isNewBest, true);

        const r2 = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 80, mode: `daily:${today}`, duration_ms: 15000 },
        });
        assert.equal(r2.status, 200);
        assert.equal(r2.data.isNewBest, false);
        assert.equal(r2.data.personalBest, 120);

        const r3 = await createJsonRequest(baseUrl, '/api/arcade/games/neon-snake/scores', {
          method: 'POST',
          cookie: cookieP1,
          body: { score: 260, mode: `daily:${today}`, duration_ms: 18000 },
        });
        assert.equal(r3.status, 200);
        assert.equal(r3.data.isNewBest, true);
        assert.equal(r3.data.personalBest, 260);

        const db = getDb();
        const snake = db.prepare("SELECT id FROM games WHERE slug = 'neon-snake'").get();
        const rows = db
          .prepare('SELECT score FROM game_scores WHERE game_id = ? AND user_id = ? AND mode = ?')
          .all(snake.id, p1Id, `daily:${today}`);
        assert.equal(rows.length, 1, '每人每天每日挑战数据库只保留 1 条最佳记录');
        assert.equal(rows[0].score, 260);
      });

      await t.test('4. 周赛榜 weekly:YYYY-Www 自动聚合当周多日每日挑战成绩并同步到首页周赛榜', async () => {
        const db = getDb();
        const snake = db.prepare("SELECT id FROM games WHERE slug = 'neon-snake'").get();
        const weekDates = isoWeekDateRange(week);
        const anotherDay = weekDates.find((d) => d !== today);
        assert.ok(anotherDay, '当周应存在另一天');

        // 模拟同一周另一天的每日挑战成绩 140（合计应为 260 + 140 = 400）
        db.prepare(
          `INSERT INTO game_scores (game_id, user_id, nickname, score, mode, duration_ms)
           VALUES (?, ?, '每日先锋', 140, ?, 15000)`
        ).run(snake.id, p1Id, `daily:${anotherDay}`);

        const weeklyRes = await createJsonRequest(
          baseUrl,
          `/api/arcade/games/neon-snake/scores?mode=${encodeURIComponent(`weekly:${week}`)}`
        );
        assert.equal(weeklyRes.status, 200);
        assert.equal(weeklyRes.data.scores.length, 1);
        assert.equal(weeklyRes.data.scores[0].score, 400);
        assert.equal(weeklyRes.data.scores[0].days_played, 2);

        const hlRes = await createJsonRequest(baseUrl, '/api/arcade/weekly-highlight');
        assert.equal(hlRes.status, 200);
        assert.equal(hlRes.data.highlight.isWeeklyChallenge, true);
        assert.equal(hlRes.data.highlight.week, week);
        assert.equal(hlRes.data.highlight.top3[0].score, 400);
      });

      await t.test('5. SDK NeonGame.daily 单机独立模式 available=false 且 submit 不抛异常', async () => {
        const sdkCode = fs.readFileSync(
          path.join(PROJECT_ROOT, 'public/games/_sdk/neon-game-sdk.js'),
          'utf8'
        );
        const sandboxWin = {
          addEventListener() {},
          navigator: { maxTouchPoints: 0 },
          document: {
            documentElement: { style: { setProperty() {} } },
            addEventListener() {},
            querySelectorAll() {
              return [];
            },
          },
          console,
        };
        sandboxWin.window = sandboxWin;
        sandboxWin.parent = sandboxWin; // 独立单机模式
        vm.runInNewContext(sdkCode, sandboxWin);

        assert.ok(sandboxWin.NeonGame && sandboxWin.NeonGame.daily, 'SDK 必须暴露 NeonGame.daily');
        assert.equal(sandboxWin.NeonGame.daily.available, false);
        assert.equal(sandboxWin.NeonGame.daily.date, '');
        assert.equal(sandboxWin.NeonGame.daily.seed, '');
        const submitRes = await sandboxWin.NeonGame.daily.submit(999);
        assert.equal(submitRes.available, false);
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);

test(
  'Sprint 18 Stage 4: 站内通知中心（单播隔离、SSE 连接上限 3、密语/定向线索不泄露正文、6 大触发点、200 条上限与已读）',
  { skip: !hasNodeSqlite },
  async (t) => {
    const tmpDb = path.join(DATA_DIR, `test-notifications-${process.pid}-${Date.now()}.db`);
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-notifications-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'nt_admin';
    process.env.ADMIN_PASSWORD = 'NtAdminPassword123!';

    const http = await import('node:http');
    const { config } = await import('../src/config.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { syncBuiltinGames, beijingDateString } = await import('../src/utils/arcade.js');
    const { notifyUser } = await import('../src/utils/notifications.js');
    const { createApp } = await import('../src/server.js');

    const db = initDatabase();
    syncBuiltinGames(db);
    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    function openSse(cookie) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/notifications/stream',
            method: 'GET',
            headers: { Cookie: cookie, Accept: 'text/event-stream' },
          },
          (res) => {
            const chunks = [];
            res.setEncoding('utf8');
            res.on('data', (chunk) => chunks.push(chunk));
            resolve({
              status: res.statusCode,
              headers: res.headers,
              chunks,
              close: () => {
                req.destroy();
                res.destroy();
              },
            });
          }
        );
        req.on('error', reject);
        req.end();
      });
    }

    try {
      const loginAdmin = await createJsonRequest(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: config.adminUser, password: config.adminPassword },
      });
      assert.equal(loginAdmin.status, 200);
      const cookieAdmin = loginAdmin.cookie;

      const regA = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: 'notif_user_a', password: 'Password123!', nickname: '通知玩家A' },
      });
      assert.equal(regA.status, 201);
      const cookieA = regA.cookie;
      const userAId = regA.data.user.id;

      const regB = await createJsonRequest(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: 'notif_user_b', password: 'Password123!', nickname: '通知玩家B' },
      });
      assert.equal(regB.status, 201);
      const cookieB = regB.cookie;
      const userBId = regB.data.user.id;

      await t.test('1. SSE 连接上限：同一用户最多 3 条并发 SSE 连接，第 4 条返回 429，断开后可重连', async () => {
        const c1 = await openSse(cookieB);
        const c2 = await openSse(cookieB);
        const c3 = await openSse(cookieB);
        assert.equal(c1.status, 200);
        assert.equal(c2.status, 200);
        assert.equal(c3.status, 200);

        const c4 = await openSse(cookieB);
        assert.equal(c4.status, 429, '同一用户第 4 条 SSE 连接必须返回 429');
        c4.close();

        c3.close();
        await new Promise((r) => setTimeout(r, 80));

        const c5 = await openSse(cookieB);
        assert.equal(c5.status, 200, '释放一条连接后应允许重新建立 SSE');

        c1.close();
        c2.close();
        c5.close();
        await new Promise((r) => setTimeout(r, 80));
      });

      await t.test('2. 通知仅推给本人（SSE 单播隔离）+ 联机房间邀请 / 聊天室 @ / 留言回复触发', async () => {
        const sseA = await openSse(cookieA);
        const sseB = await openSse(cookieB);
        await new Promise((r) => setTimeout(r, 60));

        // (a) 联机房间邀请通知：A 开房并邀请 B
        const createRoom = await createJsonRequest(baseUrl, '/api/arcade/rooms', {
          method: 'POST',
          cookie: cookieA,
          body: { slug: 'mine-flags', maxPlayers: 2 },
        });
        assert.equal(createRoom.status, 201);
        const roomCode = createRoom.data.room.code;

        const invRes = await createJsonRequest(
          baseUrl,
          `/api/arcade/rooms/${roomCode}/invite`,
          {
            method: 'POST',
            cookie: cookieA,
            body: { username: 'notif_user_b' },
          }
        );
        assert.equal(invRes.status, 200);

        // (b) 聊天室 @通知：A 在大厅 @通知玩家B
        const loungeMsg = await createJsonRequest(baseUrl, '/api/lounge/messages', {
          method: 'POST',
          cookie: cookieA,
          body: { channel: 'general', content: '嗨 @通知玩家B 来开黑！' },
        });
        assert.equal(loungeMsg.status, 201);

        // (c) 留言被站长回复：B 留言，admin 回复
        const gbPost = await createJsonRequest(baseUrl, '/api/guestbook', {
          method: 'POST',
          cookie: cookieB,
          body: { message: '站长好，测试通知系统！', mood: '👋 路过' },
        });
        assert.equal(gbPost.status, 201);
        const gbReply = await createJsonRequest(
          baseUrl,
          `/api/guestbook/${gbPost.data.entry.id}/reply`,
          {
            method: 'PUT',
            cookie: cookieAdmin,
            body: { reply_text: '收到啦，欢迎常来！' },
          }
        );
        assert.equal(gbReply.status, 200);

        await new Promise((r) => setTimeout(r, 100));
        const textA = sseA.chunks.join('');
        const textB = sseB.chunks.join('');
        sseA.close();
        sseB.close();

        assert.ok(textB.includes('room_invite'), 'B 的 SSE 应收到联机房间邀请');
        assert.ok(textB.includes('lounge_mention'), 'B 的 SSE 应收到聊天室 @ 通知');
        assert.ok(textB.includes('guestbook_reply'), 'B 的 SSE 应收到留言回复通知');
        assert.ok(!textA.includes('room_invite'), 'A 的 SSE 绝不能收到推给 B 的通知');
        assert.ok(!textA.includes('lounge_mention'), 'A 的 SSE 绝不能收到推给 B 的 @ 通知');
        assert.ok(!textA.includes('guestbook_reply'), 'A 的 SSE 绝不能收到推给 B 的留言回复通知');

        const listA = await createJsonRequest(baseUrl, '/api/notifications', { cookie: cookieA });
        assert.equal(listA.data.notifications.length, 0, 'A 不应看到 B 的任何通知');
        const listB = await createJsonRequest(baseUrl, '/api/notifications', { cookie: cookieB });
        assert.equal(listB.data.notifications.length, 3);
        assert.equal(listB.data.unreadCount, 3);
      });

      await t.test('3. 隐私铁律：跑团密语与定向私密线索绝不将正文或标题写进通知', async () => {
        const roomRes = await createJsonRequest(baseUrl, '/api/trpg/rooms', {
          method: 'POST',
          cookie: cookieA,
          body: { title: '隐私测试团', room_type: '跑团' },
        });
        assert.equal(roomRes.status, 201);
        const trpgRoomId = roomRes.data.room.id;

        const secretWhisperText = 'TOP_SECRET_WHISPER_CODE_998877';
        const whisperRes = await createJsonRequest(
          baseUrl,
          `/api/trpg/rooms/${trpgRoomId}/logs`,
          {
            method: 'POST',
            cookie: cookieA,
            body: { content: secretWhisperText, msg_type: 'ic', target: String(userBId) },
          }
        );
        assert.equal(whisperRes.status, 201);

        const secretClueTitle = 'SECRET_CLUE_TITLE_XYZ';
        const secretClueDetail = 'SECRET_CLUE_DETAIL_ABC123';
        const clueRes = await createJsonRequest(
          baseUrl,
          `/api/trpg/rooms/${trpgRoomId}/clues`,
          {
            method: 'POST',
            cookie: cookieA,
            body: {
              title: secretClueTitle,
              detail: secretClueDetail,
              category: '密档',
              target_user_id: userBId,
              unlock_act: 1,
            },
          }
        );
        assert.equal(clueRes.status, 201);

        const listB = await createJsonRequest(baseUrl, '/api/notifications', { cookie: cookieB });
        const serialized = JSON.stringify(listB.data.notifications);
        assert.ok(!serialized.includes(secretWhisperText), '密语正文绝不可出现在通知中');
        assert.ok(!serialized.includes(secretClueTitle), '定向私密线索标题绝不可出现在通知中');
        assert.ok(!serialized.includes(secretClueDetail), '定向私密线索正文绝不可出现在通知中');

        const whisperNotif = listB.data.notifications.find((n) => n.kind === 'trpg_whisper');
        assert.ok(whisperNotif, '应生成 trpg_whisper 通知');
        assert.equal(whisperNotif.body, '你收到了一条密语');

        const clueNotif = listB.data.notifications.find((n) => n.kind === 'trpg_clue');
        assert.ok(clueNotif, '应生成 trpg_clue 通知');
      });

      await t.test('4. 周榜第一被超越 & 稀有成就(<5%)触发通知 + 单条/全部已读 + 200 条上限裁剪', async () => {
        const today = beijingDateString();
        // A 先拿 quantum-2048 今日/周赛第一 (1500)，B 提交 3200 超越 A
        const sA = await createJsonRequest(baseUrl, '/api/arcade/games/quantum-2048/scores', {
          method: 'POST',
          cookie: cookieA,
          body: { score: 1500, mode: `daily:${today}`, duration_ms: 12000 },
        });
        assert.equal(sA.status, 201);

        const sB = await createJsonRequest(baseUrl, '/api/arcade/games/quantum-2048/scores', {
          method: 'POST',
          cookie: cookieB,
          body: { score: 3200, mode: `daily:${today}`, duration_ms: 12000 },
        });
        assert.equal(sB.status, 201);

        const listA1 = await createJsonRequest(baseUrl, '/api/notifications', { cookie: cookieA });
        const overtakeNotif = listA1.data.notifications.find((n) => n.kind === 'weekly_overtaken');
        assert.ok(overtakeNotif, '周榜第一被超越时原榜首 A 应收到 weekly_overtaken 通知');

        // 让 quantum-2048 play_count = 30，使首个解锁者解锁率 1/30 = 3.3% < 5% 触发稀有成就通知
        db.prepare("UPDATE games SET play_count = 30 WHERE slug = 'quantum-2048'").run();
        const rareUnlock = await createJsonRequest(
          baseUrl,
          '/api/arcade/games/quantum-2048/achievements',
          {
            method: 'POST',
            cookie: cookieA,
            body: { ach_id: 'q2048-combo-5' },
          }
        );
        assert.equal(rareUnlock.status, 201);
        const listA2 = await createJsonRequest(baseUrl, '/api/notifications', { cookie: cookieA });
        const rareNotif = listA2.data.notifications.find((n) => n.kind === 'rare_achievement');
        assert.ok(rareNotif, '解锁率 <5% 的稀有成就应触发 rare_achievement 通知');

        // 单条标记已读 + 全部标为已读
        const readOne = await createJsonRequest(baseUrl, '/api/notifications/read', {
          method: 'POST',
          cookie: cookieA,
          body: { id: rareNotif.id },
        });
        assert.equal(readOne.status, 200);
        assert.equal(readOne.data.unreadCount, 1);

        const readAll = await createJsonRequest(baseUrl, '/api/notifications/read', {
          method: 'POST',
          cookie: cookieA,
          body: { all: true },
        });
        assert.equal(readAll.status, 200);
        assert.equal(readAll.data.unreadCount, 0);

        // 验证每用户最多保留 200 条通知
        for (let i = 0; i < 205; i += 1) {
          notifyUser(db, {
            userId: userAId,
            kind: 'system',
            title: `批量压测通知 #${i}`,
          });
        }
        const totalForA = db
          .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ?')
          .get(userAId).c;
        assert.equal(totalForA, 200, '每用户数据库最多保留最近 200 条通知');
      });
    } finally {
      server.close();
      closeDb();
      cleanupDbFiles(tmpDb);
    }
  }
);
