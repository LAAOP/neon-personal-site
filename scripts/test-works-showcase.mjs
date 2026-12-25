#!/usr/bin/env node
/**
 * 成果展示样板包（3D 模型 / 视频 / 概念原画 / 算法艺术）端到端回归测试
 * 用法：node scripts/test-works-showcase.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SEED_DIR = path.join(__dirname, 'works-seed-data');

test('1. 4 件样板展品源素材完整且符合安全格式魔数', async () => {
  const expected = [
    { file: 'orbital-relay.glb', kind: 'model', minBytes: 50_000 },
    { file: 'orbital-relay-poster.png', kind: 'image', minBytes: 20_000 },
    { file: 'blackwall-singularity.webm', kind: 'video', minBytes: 50_000 },
    { file: 'blackwall-singularity-poster.png', kind: 'image', minBytes: 50_000 },
    { file: 'rainy-kowloon-viaduct.jpg', kind: 'image', minBytes: 100_000 },
    { file: 'lorenz-neon-field.png', kind: 'image', minBytes: 200_000 },
  ];
  for (const e of expected) {
    const abs = path.join(SEED_DIR, e.file);
    assert.ok(fs.existsSync(abs), `缺少素材 ${e.file}`);
    const st = fs.statSync(abs);
    assert.ok(st.size >= e.minBytes, `${e.file} 体积过小 (${st.size})`);
  }
  // 校验 GLB 魔数 "glTF" 与 WebM EBML 魔数
  const glb = fs.readFileSync(path.join(SEED_DIR, 'orbital-relay.glb'));
  assert.equal(glb.subarray(0, 4).toString('ascii'), 'glTF', 'orbital-relay.glb 必须为标准 GLB 魔数');
  const webm = fs.readFileSync(path.join(SEED_DIR, 'blackwall-singularity.webm'));
  assert.deepEqual([...webm.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], 'blackwall-singularity.webm 必须为标准 EBML/WebM 魔数');
});

test('2. seed-works-showcase.mjs 幂等双跑并通过 HTTP /api/works 与 /media/works 正常交付', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-showcase-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const env = { ...process.env, DB_PATH: dbPath, NODE_ENV: 'test' };
  try {
    const out1 = execFileSync(process.execPath, [path.join(__dirname, 'seed-works-showcase.mjs')], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
    });
    assert.match(out1, /新增 4，更新 0，跳过 0/);
    const out2 = execFileSync(process.execPath, [path.join(__dirname, 'seed-works-showcase.mjs')], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
    });
    assert.match(out2, /新增 0，更新 0，跳过 4/);

    // 挂载真实 Express 路由验证 API 与媒体流
    process.env.DB_PATH = dbPath;
    const express = (await import('express')).default;
    const { closeDb } = await import('../src/db/index.js');
    const { initDatabase } = await import('../src/db/init.js');
    const { default: worksRouter, worksMediaRouter } = await import('../src/routes/works.js');
    closeDb();
    initDatabase();
    const app = express();
    app.use('/api/works', worksRouter);
    app.use('/media/works', worksMediaRouter);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const listRes = await fetch(`${base}/api/works?limit=50`);
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      const titles = new Set((listJson.works || []).map((w) => w.title));
      for (const t of [
        '轨道量子中继站 // ORBITAL RELAY',
        '黑墙奇点 · 引力透镜演算 // BLACKWALL SINGULARITY',
        '雨夜九龙 · 霓虹高架 // RAINY KOWLOON VIADUCT',
        '奇异吸引子 · 洛伦兹霓虹场 // LORENZ NEON FIELD',
      ]) {
        assert.ok(titles.has(t), `列表缺少展品：${t}`);
      }
      for (const w of listJson.works) {
        if (!w.cover_url) continue;
        const cr = await fetch(`${base}${w.cover_url}`);
        assert.equal(cr.status, 200, `封面 200 失败：${w.cover_url}`);
        const detail = await (await fetch(`${base}/api/works/${w.id}`)).json();
        const assets = detail.work?.assets || detail.assets || [];
        assert.ok(assets.length >= 1, `展品 ${w.title} 缺少 assets`);
        for (const a of assets) {
          const ar = await fetch(`${base}${a.url}`);
          assert.equal(ar.status, 200, `资产 200 失败：${a.url}`);
        }
      }
    } finally {
      server.close();
      closeDb();
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
