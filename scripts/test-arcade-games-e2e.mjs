import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BUILTIN_DIR = path.join(ROOT_DIR, 'public', 'games');

function readBuiltinPublishedManifests() {
  const out = [];
  for (const d of fs.readdirSync(BUILTIN_DIR, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('_')) continue;
    const mp = path.join(BUILTIN_DIR, d.name, 'manifest.json');
    if (!fs.existsSync(mp)) continue;
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    if (!m.status || m.status === 'published') {
      out.push({ slug: String(m.slug || d.name).trim().toLowerCase(), manifest: m });
    }
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

test('全量内置游戏 HTTP 端到端冒烟：同步上架、/play 隔离 CSP 与封面 200', async () => {
  const expectedGames = readBuiltinPublishedManifests();
  assert.ok(expectedGames.length >= 20, `预期至少 20 款公开内置游戏，实际 ${expectedGames.length}`);

  const port = 19100 + Math.floor(Math.random() * 700);
  const dbPath = path.join(ROOT_DIR, 'data', `ci-arcade-e2e-${process.pid}-${Date.now()}.db`);
  const cleanupDb = () => {
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
  };
  cleanupDb();

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: dbPath,
      SESSION_SECRET: 'ci-arcade-e2e-secret-0123456789abcdef',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const base = `http://127.0.0.1:${port}`;

  try {
    let listPayload = null;
    for (let i = 0; i < 50; i += 1) {
      try {
        const res = await fetch(`${base}/api/arcade/games`);
        if (res.ok) {
          listPayload = await res.json();
          break;
        }
      } catch {
        // wait for startup
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(listPayload, `服务未能在超时内就绪，stderr=${stderr}`);

    const apiGames = listPayload.games || [];
    assert.equal(
      apiGames.length,
      expectedGames.length,
      `接口返回公开游戏数 (${apiGames.length}) 与磁盘 manifest 数 (${expectedGames.length}) 不一致`
    );

    const bySlug = new Map(apiGames.map((g) => [g.slug, g]));
    for (const { slug, manifest } of expectedGames) {
      const item = bySlug.get(slug);
      assert.ok(item, `/api/arcade/games 缺少内置游戏: ${slug}`);
      assert.equal(item.genre, manifest.genre, `${slug} genre 同步不一致`);
      assert.equal(item.cover_url, manifest.cover_url, `${slug} cover_url 同步不一致`);

      // 验证 /play/:slug/v<ver>/ 隔离托管与严苛 CSP
      const ver = item.current_version || manifest.version || 1;
      const playRes = await fetch(`${base}/play/${slug}/v${ver}/`);
      assert.equal(playRes.status, 200, `/play/${slug}/v${ver}/ 应返回 200`);
      const csp = playRes.headers.get('content-security-policy') || '';
      assert.match(csp, /connect-src 'none'/, `/play/${slug}/v${ver}/ 必须包含 connect-src 'none'`);
      assert.match(csp, /form-action 'none'/, `/play/${slug}/v${ver}/ 必须包含 form-action 'none'`);
      assert.match(csp, /frame-ancestors 'self'/, `/play/${slug}/v${ver}/ 必须包含 frame-ancestors 'self'`);
      const html = await playRes.text();
      assert.match(html, /\/games\/_sdk\/neon-game-sdk\.js/, `${slug} 入口 HTML 应引入 NeonGame SDK`);

      // 验证专属封面图可正常加载
      assert.ok(manifest.cover_url, `${slug} 缺少 cover_url`);
      const coverRes = await fetch(`${base}${manifest.cover_url}`);
      assert.equal(coverRes.status, 200, `${slug} 封面 ${manifest.cover_url} 应返回 200`);
      const ct = coverRes.headers.get('content-type') || '';
      assert.match(ct, /^image\//, `${slug} 封面 Content-Type 应为 image/*，实际: ${ct}`);
    }

    // 验证创建者筛选与分类筛选
    const creators = new Set(expectedGames.map((x) => x.manifest.ai_credit).filter(Boolean));
    for (const creator of creators) {
      const expectedCount = expectedGames.filter((x) => x.manifest.ai_credit === creator).length;
      const res = await fetch(`${base}/api/arcade/games?creator=${encodeURIComponent(creator)}`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(
        (data.games || []).length,
        expectedCount,
        `?creator=${creator} 筛选数量不匹配`
      );
    }
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    cleanupDb();
  }
});
