import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const BUILTIN_GAMES_DIR = path.resolve('./public/games');
const TMP_STEAM_DB = path.resolve(`./data/test-arcade-steam-${Date.now()}.db`);

// 必须在任何动态 import('../src/...') 之前设置环境变量，避免 config.js 提前缓存默认值
process.env.DB_PATH = TMP_STEAM_DB;
process.env.SESSION_SECRET = 'test-arcade-steam-secret-0123456789';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'steam-admin-password-123';

test('Sprint 15: all builtin manifests have Chinese titles, valid creator, and unique safe 16:9 SVG covers', () => {
  const dirs = fs
    .readdirSync(BUILTIN_GAMES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();

  assert.ok(dirs.length >= 20, `expected at least 20 builtin games, found ${dirs.length}`);

  const coverHashes = new Set();
  for (const slug of dirs) {
    const mPath = path.join(BUILTIN_GAMES_DIR, slug, 'manifest.json');
    assert.ok(fs.existsSync(mPath), `missing manifest.json for ${slug}`);
    const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));

    assert.equal(m.slug, slug);
    assert.ok(m.title && !m.title.includes('//'), `${slug} title should be clean Chinese without //: ${m.title}`);
    assert.ok(typeof m.subtitle_en === 'string' && m.subtitle_en.length > 0, `${slug} missing subtitle_en`);
    assert.ok(
      typeof m.ai_credit === 'string' && m.ai_credit.trim().length > 0 && m.ai_credit !== 'NEON ARCADE',
      `${slug} ai_credit should be a valid creator (not legacy NEON ARCADE), got: ${m.ai_credit}`
    );
    assert.ok(
      Array.from(String(m.summary || '')).length >= 25 && Array.from(String(m.summary || '')).length <= 120,
      `${slug} summary length out of range`
    );
    assert.ok(Array.isArray(m.tags) && m.tags.length >= 3 && m.tags.length <= 5, `${slug} should have 3-5 tags`);
    assert.equal(m.cover_url, `/games/${slug}/cover.svg`, `${slug} cover_url mismatch`);

    const coverFile = path.join(BUILTIN_GAMES_DIR, slug, 'cover.svg');
    assert.ok(fs.existsSync(coverFile), `missing cover.svg for ${slug}`);
    const svg = fs.readFileSync(coverFile, 'utf8');
    assert.ok(svg.includes('viewBox="0 0 640 360"'), `${slug} cover.svg must be 16:9 (640x360)`);
    assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(svg), `${slug} cover.svg contains unescaped '&' XML entity`);
    assert.ok(!/<script\b/i.test(svg), `${slug} cover.svg must not contain <script>`);
    assert.ok(!/\bon[a-z]+\s*=/i.test(svg), `${slug} cover.svg must not contain inline event handlers`);
    const strippedXmlns = svg.replace('http://www.w3.org/2000/svg', '');
    assert.ok(!/https?:\/\//i.test(strippedXmlns), `${slug} cover.svg must not reference external URLs`);

    const hash = crypto.createHash('sha256').update(svg).digest('hex');
    assert.ok(!coverHashes.has(hash), `${slug} cover.svg must be unique`);
    coverHashes.add(hash);
  }
});

test('Sprint 15: /play/* extension whitelist remains strict (no .svg allowed)', async () => {
  const { ALLOWED_PLAY_EXTENSIONS } = await import('../src/utils/arcade.js');
  assert.equal(ALLOWED_PLAY_EXTENSIONS.has('.svg'), false, '/play/* must NOT allow .svg');
  assert.equal(ALLOWED_PLAY_EXTENSIONS.has('.html'), true);
});

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'Sprint 15 E2E: syncBuiltinGames preserves admin_edited fields across restart & supports new sort/filters',
  { skip: !hasNodeSqlite },
  async () => {
    const tmpDb = TMP_STEAM_DB;

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { syncBuiltinGames } = await import('../src/utils/arcade.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: arcadeRoutes } = await import('../src/routes/arcade.js');

    const db = initDatabase();
    syncBuiltinGames(db);

    const app = express();
    app.use(express.json({ limit: '8mb' }));
    app.use(attachUser);
    app.use('/api/auth', authRoutes);
    app.use('/api/arcade', arcadeRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. 管理员登录并修改 neon-gomoku 创建者与副标
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'steam-admin-password-123' }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];

      const editRes = await fetch(`${base}/api/arcade/games/neon-gomoku`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          title: '站长精修五子棋',
          subtitle_en: 'CUSTOM GOMOKU',
          ai_credit: 'Codex',
          featured: true,
        }),
      });
      assert.equal(editRes.status, 200);
      const edited = (await editRes.json()).game;
      assert.equal(edited.ai_credit, 'Codex');
      assert.equal(edited.creator, 'Codex');
      assert.equal(edited.subtitle_en, 'CUSTOM GOMOKU');
      assert.equal(edited.admin_edited, true);

      // 2. 模拟服务重启再次执行 syncBuiltinGames(db)，验证站长修改未被还原
      syncBuiltinGames(getDb());
      const afterRestart = await (await fetch(`${base}/api/arcade/games/neon-gomoku`)).json();
      assert.equal(afterRestart.game.title, '站长精修五子棋');
      assert.equal(afterRestart.game.subtitle_en, 'CUSTOM GOMOKU');
      assert.equal(afterRestart.game.ai_credit, 'Codex');
      assert.equal(afterRestart.game.featured, true);
      assert.equal(afterRestart.game.cover_url, '/games/neon-gomoku/cover.svg');

      // 3. 验证筛选（creator / tag / playersMode）与排序（popular / latest / multiplayer / featured / name）
      const byCreator = await (await fetch(`${base}/api/arcade/games?creator=Codex`)).json();
      assert.equal(byCreator.games.length, 1);
      assert.equal(byCreator.games[0].slug, 'neon-gomoku');

      const byTag = await (await fetch(`${base}/api/arcade/games?tag=${encodeURIComponent('扫雷')}`)).json();
      assert.equal(byTag.games.length, 1);
      assert.equal(byTag.games[0].slug, 'mine-flags');

      const byParty = await (await fetch(`${base}/api/arcade/games?playersMode=party`)).json();
      assert.ok(byParty.games.length >= 6);
      assert.ok(byParty.games.every((g) => g.max_players >= 3));

      const bySolo = await (await fetch(`${base}/api/arcade/games?playersMode=solo`)).json();
      assert.ok(bySolo.games.some((g) => g.slug === 'neon-snake'));

      // 模拟游玩计数验证默认 popular 排序置顶
      getDb().prepare("UPDATE games SET play_count = 999 WHERE slug = 'neon-snake'").run();
      const defaultPopular = await (await fetch(`${base}/api/arcade/games`)).json();
      assert.equal(defaultPopular.games[0].slug, 'neon-snake');

      const mpSort = await (await fetch(`${base}/api/arcade/games?sort=multiplayer`)).json();
      assert.notEqual(mpSort.games[0].slug, 'neon-snake');

      const expectedPublishedCount = fs
        .readdirSync(BUILTIN_GAMES_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
        .map((d) => JSON.parse(fs.readFileSync(path.join(BUILTIN_GAMES_DIR, d.name, 'manifest.json'), 'utf8')))
        .filter((m) => !m.status || m.status === 'published').length;

      const nameSort = await (await fetch(`${base}/api/arcade/games?sort=name`)).json();
      assert.equal(nameSort.games.length, expectedPublishedCount);
      assert.ok(Array.isArray(nameSort.games[0].controls), 'list item should expose controls for hover preview');

      // 逗号分组 genre 筛选（如 派对休闲 = casual,party）
      const groupRes = await (await fetch(`${base}/api/arcade/games?genre=casual,party`)).json();
      assert.ok(groupRes.games.length >= 1);
      assert.ok(groupRes.games.every((g) => g.genre === 'casual' || g.genre === 'party'));
    } finally {
      server.close();
      closeDb();
      for (const f of [tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]) {
        fs.rmSync(f, { force: true });
      }
    }
  }
);
