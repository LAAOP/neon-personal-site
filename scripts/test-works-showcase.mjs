#!/usr/bin/env node
/**
 * 成果展示样板包（7 件 3D 模型 / 5 首黑胶音频 / 3 件动态视频 / 8 幅原画与算法艺术，共 23 件）端到端回归测试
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

test('1. 23 件跨模态成果展示展品源素材完整且符合安全格式魔数', async () => {
  const expected = [
    // 原有 10 件
    { file: 'orbital-relay.glb', minBytes: 50_000 },
    { file: 'orbital-relay-poster.png', minBytes: 20_000 },
    { file: 'ronin-helmet.glb', minBytes: 50_000 },
    { file: 'ronin-helmet-poster.png', minBytes: 20_000 },
    { file: 'monolith-archive.glb', minBytes: 50_000 },
    { file: 'monolith-archive-poster.png', minBytes: 20_000 },
    { file: 'blackwall-singularity.webm', minBytes: 50_000 },
    { file: 'blackwall-singularity-poster.png', minBytes: 50_000 },
    { file: 'cyber-rain-train.webm', minBytes: 50_000 },
    { file: 'cyber-rain-train-poster.png', minBytes: 50_000 },
    { file: 'neural-hud-boot.webm', minBytes: 50_000 },
    { file: 'neural-hud-boot-poster.png', minBytes: 50_000 },
    { file: 'rainy-kowloon-viaduct.jpg', minBytes: 100_000 },
    { file: 'deep-space-nebula-port.jpg', minBytes: 100_000 },
    { file: 'lorenz-neon-field.png', minBytes: 200_000 },
    { file: 'blackwall-topo-map.png', minBytes: 100_000 },
    // 策展季新增 4 件 3D
    { file: 'cyber-eye-core.glb', minBytes: 80_000 },
    { file: 'cyber-eye-core-poster.png', minBytes: 40_000 },
    { file: 'neural-helix.glb', minBytes: 80_000 },
    { file: 'neural-helix-poster.png', minBytes: 40_000 },
    { file: 'holo-tesseract.glb', minBytes: 80_000 },
    { file: 'holo-tesseract-poster.png', minBytes: 40_000 },
    { file: 'mecha-reactor.glb', minBytes: 80_000 },
    { file: 'mecha-reactor-poster.png', minBytes: 40_000 },
    // 策展季新增 5 首黑胶音乐
    { file: 'neon-rain-overture.wav', minBytes: 500_000 },
    { file: 'neon-rain-overture-poster.png', minBytes: 50_000 },
    { file: 'midnight-netrunner.wav', minBytes: 500_000 },
    { file: 'midnight-netrunner-poster.png', minBytes: 50_000 },
    { file: 'blackwall-pulse.wav', minBytes: 500_000 },
    { file: 'blackwall-pulse-poster.png', minBytes: 50_000 },
    { file: 'overdrive-chase.wav', minBytes: 500_000 },
    { file: 'overdrive-chase-poster.png', minBytes: 50_000 },
    { file: 'orbital-lullaby.wav', minBytes: 500_000 },
    { file: 'orbital-lullaby-poster.png', minBytes: 50_000 },
    // 策展季新增 4 幅视觉画册
    { file: 'cyber-market-alley.jpg', minBytes: 100_000 },
    { file: 'cyber-atelier-studio.jpg', minBytes: 100_000 },
    { file: 'orbital-elevator.jpg', minBytes: 100_000 },
    { file: 'blackwall-gate.png', minBytes: 200_000 },
  ];
  for (const e of expected) {
    const abs = path.join(SEED_DIR, e.file);
    assert.ok(fs.existsSync(abs), `缺少素材 ${e.file}`);
    const st = fs.statSync(abs);
    assert.ok(st.size >= e.minBytes, `${e.file} 体积过小 (${st.size})`);
  }
  for (const gf of [
    'orbital-relay.glb',
    'ronin-helmet.glb',
    'monolith-archive.glb',
    'cyber-eye-core.glb',
    'neural-helix.glb',
    'holo-tesseract.glb',
    'mecha-reactor.glb',
  ]) {
    const glb = fs.readFileSync(path.join(SEED_DIR, gf));
    assert.equal(glb.subarray(0, 4).toString('ascii'), 'glTF', `${gf} 必须为标准 GLB 魔数`);
  }
  for (const wf of ['blackwall-singularity.webm', 'cyber-rain-train.webm', 'neural-hud-boot.webm']) {
    const webm = fs.readFileSync(path.join(SEED_DIR, wf));
    assert.deepEqual([...webm.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], `${wf} 必须为标准 EBML/WebM 魔数`);
  }
  for (const af of [
    'neon-rain-overture.wav',
    'midnight-netrunner.wav',
    'blackwall-pulse.wav',
    'overdrive-chase.wav',
    'orbital-lullaby.wav',
  ]) {
    const wav = fs.readFileSync(path.join(SEED_DIR, af));
    assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF', `${af} 必须为标准 RIFF 魔数`);
    assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE', `${af} 必须为标准 WAVE 魔数`);
  }
});

test('2. seed-works-showcase.mjs 幂等双跑并通过 HTTP /api/works、waveform 与 /media/works (含 Range 206) 正常交付', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-showcase-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const worksDir = path.join(tmpDir, 'works');
  const env = { ...process.env, DB_PATH: dbPath, WORKS_DATA_DIR: worksDir, NODE_ENV: 'test' };
  try {
    const out1 = execFileSync(process.execPath, [path.join(__dirname, 'seed-works-showcase.mjs')], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
    });
    assert.match(out1, /新增 23，更新 0，跳过 0/);
    const out2 = execFileSync(process.execPath, [path.join(__dirname, 'seed-works-showcase.mjs')], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
    });
    assert.match(out2, /新增 0，更新 0，跳过 23/);

    process.env.DB_PATH = dbPath;
    process.env.WORKS_DATA_DIR = worksDir;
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
      assert.equal((listJson.works || []).length, 23, '应返回全部 23 件跨模态展品');

      const byKind = { model: 0, audio: 0, video: 0, image: 0 };
      const titles = new Set();
      for (const w of listJson.works) {
        titles.add(w.title);
        if (w.kind in byKind) byKind[w.kind] += 1;
      }
      assert.deepEqual(byKind, { model: 7, audio: 5, video: 3, image: 8 });

      for (const t of [
        '轨道量子中继站 // ORBITAL RELAY',
        '赛博义眼核心 // OPTIC MATRIX K-09',
        '神经双螺旋 // QUANTUM SYNAPSE',
        '维度超立方体 // HYPERCUBE ARCHIVE',
        '赤霄聚变炉 // MECHA CORE MK-IX',
        '霓虹雨夜序曲 // NEON RAIN OVERTURE',
        '午夜黑客电台 // MIDNIGHT NETRUNNER',
        '黑墙深空脉冲 // BLACKWALL PULSE',
        '过载追缉令 // OVERDRIVE CHASE',
        '轨道休眠舱摇篮曲 // ORBITAL LULLABY',
        '九龙暗网夜市 · 霓虹摊位 // CYBER KOWLOON MARKET',
        '神经造物工坊 · 义体雕塑室 // CYBER ATELIER STUDIO',
        '天穹轨道电梯 · 晨曦发射台 // ORBITAL ELEVATOR DAWN',
        '黑墙巨门 · 数据边界 // BLACKWALL DATA GATE',
      ]) {
        assert.ok(titles.has(t), `列表缺少展品：${t}`);
      }

      let audioRangeVerified = false;
      for (const w of listJson.works) {
        if (w.cover_url) {
          const cr = await fetch(`${base}${w.cover_url}`);
          assert.equal(cr.status, 200, `封面 200 失败：${w.cover_url}`);
        }
        const detail = await (await fetch(`${base}/api/works/${w.id}`)).json();
        const workObj = detail.work || detail;
        const assets = workObj.assets || detail.assets || [];
        assert.ok(assets.length >= 1, `展品 ${w.title} 缺少 assets`);
        if (w.kind === 'audio') {
          const wf = JSON.parse(workObj.waveform_json || '[]');
          assert.equal(wf.length, 128, `音频 ${w.title} 应具备 128 桶波形数据`);
          const audioAsset = assets.find((a) => a.role === 'main');
          assert.ok(audioAsset, `音频 ${w.title} 缺少 main 资产`);
          const rr = await fetch(`${base}${audioAsset.url}`, { headers: { Range: 'bytes=0-1023' } });
          assert.equal(rr.status, 206, `音频 Range 206 失败：${audioAsset.url}`);
          audioRangeVerified = true;
        }
        for (const a of assets) {
          const ar = await fetch(`${base}${a.url}`);
          assert.equal(ar.status, 200, `资产 200 失败：${a.url}`);
        }
      }
      assert.ok(audioRangeVerified, '至少应完成一次音频 Range 206 流式播放校验');
    } finally {
      server.close();
      closeDb();
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
