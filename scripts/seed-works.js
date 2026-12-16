#!/usr/bin/env node
/**
 * 开发环境成果展示压测种子脚本（严禁在生产环境运行）
 *
 * 用法（需 Node.js 24+）：
 *   node scripts/seed-works.js --count=1000          # 写入 1000 条带 [SEED_WORK] 标记的测试作品
 *   node scripts/seed-works.js --bench               # 对列表核心 SQL 连续执行 100 次查询并统计 P50/P95/P99
 *   node scripts/seed-works.js --clean               # 清理所有测试种子作品
 */
import { performance } from 'node:perf_hooks';
import { initDatabase } from '../src/db/init.js';
import { closeDb, getDb } from '../src/db/index.js';

const args = process.argv.slice(2);
const forceFlag = args.includes('--force');
const cleanFlag = args.includes('--clean');
const benchFlag = args.includes('--bench');
const countArg = args.find((a) => a.startsWith('--count='));
const count = Math.min(5000, Math.max(1, Number.parseInt(countArg?.split('=')[1] || '1000', 10) || 1000));

if (process.env.NODE_ENV === 'production' && !forceFlag) {
  console.error('❌ 拒绝在 NODE_ENV=production 环境下写入测试种子数据（如确需运行请显式加 --force）');
  process.exit(1);
}

const KINDS = ['image', 'video', 'model', 'audio', 'script'];
const TOOLS = {
  image: ['Midjourney', 'Flux', 'Stable Diffusion'],
  video: ['Kling', 'Sora', 'Runway'],
  model: ['Blender', 'Meshy', 'Tripo'],
  audio: ['Suno', 'Udio'],
  script: ['Claude', 'Gemini', 'ChatGPT'],
};
const TAG_POOL = ['赛博朋克', '概念设计', '霓虹', '机甲', '暗黑合成', '硬科幻', '跑团模组', '场景原画', '角色建模', '雨夜'];

initDatabase();
const db = getDb();

if (cleanFlag) {
  const res = db.prepare("DELETE FROM works WHERE title LIKE '[SEED_WORK]%'").run();
  console.log(`🧹 已清理 ${res.changes} 条测试种子作品。`);
  closeDb();
  process.exit(0);
}

if (!benchFlag || countArg) {
  console.log(`⚡ 正在写入 ${count} 条开发环境测试作品…`);
  const insert = db.prepare(
    `INSERT INTO works (
      kind, title, summary, body_md, cover_url, tags,
      ai_tool, gen_meta, is_ai_generated,
      width, height, duration_sec, waveform_json, stats_json,
      visibility, featured, allow_download, license, sort_order, views, likes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const t0 = performance.now();
  db.exec('BEGIN');
  try {
    for (let i = 1; i <= count; i += 1) {
      const kind = KINDS[i % KINDS.length];
      const toolList = TOOLS[kind];
      const aiTool = toolList[i % toolList.length];
      const tags = [TAG_POOL[i % TAG_POOL.length], TAG_POOL[(i * 3) % TAG_POOL.length]];
      const visibility = i % 20 === 0 ? 'private' : i % 15 === 0 ? 'unlisted' : 'public';
      const featured = i <= 3 && visibility === 'public' ? 1 : 0;
      const bodyMd =
        kind === 'script'
          ? `# 测试剧本 ${i}\n【场景：雨夜数据中心】\n（冷蓝色指示灯闪烁）\n调查员：这是第 ${i} 份压力测试剧本档案。`
          : '';
      const statsJson =
        kind === 'model'
          ? JSON.stringify({ triangles: 12000 + i * 35, vertices: 6400 + i * 18, materials: 2, textures: 3 })
          : kind === 'script'
            ? JSON.stringify({ wordCount: 1600, readingMinutes: 4 })
            : '{}';
      const genMeta = JSON.stringify({
        prompt: `cyberpunk neon scene #${i}, ultra detailed, volumetric fog`,
        seed: String(100000 + i),
        steps: '28',
      });

      insert.run(
        kind,
        `[SEED_WORK] 赛博造物样本 #${String(i).padStart(4, '0')}`,
        `开发环境压测样本 #${i}（${kind} / ${aiTool}）`,
        bodyMd,
        '',
        JSON.stringify(tags),
        aiTool,
        genMeta,
        1,
        kind === 'image' ? 1024 : kind === 'video' ? 1920 : 0,
        kind === 'image' ? 1024 : kind === 'video' ? 1080 : 0,
        kind === 'video' ? 18 : kind === 'audio' ? 142 : 0,
        kind === 'audio' ? JSON.stringify(Array.from({ length: 64 }, (_, k) => (k * 17 + i) % 255)) : '',
        statsJson,
        visibility,
        featured,
        0,
        'CC BY-NC 4.0',
        100 + i,
        i % 300,
        i % 80
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`✅ 写入完成，耗时 ${(performance.now() - t0).toFixed(1)} ms。`);
}

if (benchFlag) {
  const total = db.prepare('SELECT COUNT(*) AS c FROM works WHERE deleted_at IS NULL').get().c;
  const listStmt = db.prepare(
    `SELECT w.id, w.kind, w.title, w.summary, w.cover_url, w.tags,
            w.ai_tool, w.gen_meta, w.is_ai_generated, w.width, w.height,
            w.duration_sec, w.waveform_json, w.stats_json, w.visibility,
            w.featured, w.sort_order, w.views, w.likes, w.created_at
     FROM works w
     WHERE w.deleted_at IS NULL AND w.visibility = 'public'
     ORDER BY w.id DESC
     LIMIT 25`
  );
  const facetKindStmt = db.prepare(
    `SELECT w.kind, COUNT(*) AS cnt FROM works w WHERE w.deleted_at IS NULL AND w.visibility = 'public' GROUP BY w.kind`
  );
  const facetTagStmt = db.prepare(
    `SELECT j.value AS name, COUNT(*) AS count
     FROM works w, json_each(CASE WHEN json_valid(w.tags) THEN w.tags ELSE '[]' END) j
     WHERE w.deleted_at IS NULL AND w.visibility = 'public' AND typeof(j.value) = 'text' AND length(trim(j.value)) > 0
     GROUP BY j.value
     ORDER BY count DESC, name ASC
     LIMIT 20`
  );

  const runs = 100;
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const s = performance.now();
    listStmt.all();
    facetKindStmt.all();
    facetTagStmt.all();
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(runs * 0.5)];
  const p95 = times[Math.floor(runs * 0.95)];
  const p99 = times[Math.floor(runs * 0.99)];
  console.log(
    `📊 列表接口核心查询基准（库内总作品 ${total} 条，${runs} 次迭代）：P50 = ${p50.toFixed(2)} ms · P95 = ${p95.toFixed(2)} ms · P99 = ${p99.toFixed(2)} ms`
  );
  if (p95 >= 50) {
    console.error(`⚠️ P95 (${p95.toFixed(2)} ms) 超出 50ms 性能预算！`);
    closeDb();
    process.exit(1);
  }
}

closeDb();
