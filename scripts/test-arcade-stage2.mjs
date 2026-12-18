/**
 * 游戏厅 NEON ARCADE 阶段 2 SDK + 宿主桥 + 两款样板游戏校验（Node 24 node:test）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-s2-'));
process.env.DB_PATH = path.join(tmpDir, 'arcade-s2.db');
process.env.SESSION_SECRET = 'arcade-stage2-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';

const { ROOT_DIR } = await import('../src/config.js');
const { initDatabase } = await import('../src/db/init.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { lintGameHtml, syncBuiltinGames, BUILTIN_GAMES_DIR } = await import('../src/utils/arcade.js');

test.before(() => {
  initDatabase();
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. neon-game-sdk.js 经典脚本规范、体积与零 ES Module 校验', () => {
  const sdkPath = path.join(ROOT_DIR, 'public', 'games', '_sdk', 'neon-game-sdk.js');
  const raw = fs.readFileSync(sdkPath, 'utf8');
  const rawBytes = Buffer.byteLength(raw, 'utf8');
  const gzipBytes = zlib.gzipSync(raw).length;

  assert.ok(!/\bexport\s+(default|function|const|class)\b/.test(raw), 'SDK 必须是经典脚本，禁止 ES Module export');
  assert.ok(!/\bimport\s+/.test(raw), 'SDK 必须是经典脚本，禁止 ES Module import');
  assert.ok(raw.includes('NeonGame'), 'SDK 必须挂载 window.NeonGame');
  assert.ok(raw.includes('__neon: 1'), 'SDK 必须使用 __neon:1 协议');
  assert.ok(raw.includes('captureCover'), 'SDK 必须实现 captureCover');
  assert.ok(rawBytes <= 11 * 1024 && gzipBytes <= 4096, `SDK v2 体积应 ≤ 11KB (raw=${rawBytes}B, gzip=${gzipBytes}B)`);
});

test('2. arcade-bridge.js 严格校验 event.source、无 origin 依赖、限流与清理逻辑', () => {
  const bridgePath = path.join(ROOT_DIR, 'public', 'js', 'modules', 'arcade-bridge.js');
  const raw = fs.readFileSync(bridgePath, 'utf8');

  assert.ok(raw.includes('export function createGameBridge'), '必须导出 createGameBridge');
  assert.ok(raw.includes('ev.source !== iframe.contentWindow'), '必须严格校验 event.source === iframe.contentWindow');
  assert.ok(raw.includes('MAX_MSGS_PER_SEC = 60'), '必须实现每秒 60 条限流');
  assert.ok(raw.includes('neon-arcade:'), '访客存档必须使用 neon-arcade:<slug>:<slot>');
  assert.ok(raw.includes('about:blank'), 'destroy() 必须将 iframe.src 置为 about:blank');
  assert.ok(raw.includes('MutationObserver'), '必须监听主题与低霓虹模式切换并实时推送');
});

test('3. 内置样板游戏 manifest 同步与静态体检（neon-snake 与 neon-gomoku 零错误零警告）', () => {
  const res = syncBuiltinGames(getDb(), BUILTIN_GAMES_DIR);
  assert.ok(res.added >= 3, `应自动同步 sdk-test、neon-snake 与 neon-gomoku 等内置游戏，实际 added=${res.added}`);

  const db = getDb();
  const snake = db.prepare("SELECT * FROM games WHERE slug = 'neon-snake'").get();
  const gomoku = db.prepare("SELECT * FROM games WHERE slug = 'neon-gomoku'").get();
  const sdkTest = db.prepare("SELECT * FROM games WHERE slug = 'sdk-test'").get();
  assert.ok(snake && snake.status === 'published' && snake.source === 'builtin');
  assert.ok(gomoku && gomoku.status === 'published' && gomoku.source === 'builtin');
  assert.ok(sdkTest && sdkTest.status === 'hidden' && sdkTest.source === 'builtin');

  const snakeHtml = fs.readFileSync(path.join(BUILTIN_GAMES_DIR, 'neon-snake', 'index.html'), 'utf8');
  const snakeLint = lintGameHtml(snakeHtml);
  assert.equal(snakeLint.ok, true, 'neon-snake 静态体检不得有 error');
  assert.equal(snakeLint.errors.length, 0);
  assert.equal(snakeLint.warnings.length, 0, `neon-snake 不应有 warn: ${JSON.stringify(snakeLint.warnings)}`);
  assert.equal(snakeLint.info.hasRequestAnimationFrame, true);

  const sdkHtml = fs.readFileSync(path.join(BUILTIN_GAMES_DIR, 'sdk-test', 'index.html'), 'utf8');
  const sdkLint = lintGameHtml(sdkHtml);
  assert.equal(sdkLint.ok, true, 'sdk-test 静态体检不得有 error');
  assert.equal(sdkLint.errors.length, 0);
});
