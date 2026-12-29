#!/usr/bin/env node
/**
 * 剧本杀 / 跑团原创剧本包一键幂等导入脚本（写入成果展示 works 表 kind='script'）
 *
 * 用法（需 Node.js 24+）：
 *   node scripts/seed-trpg-scripts.mjs           # 幂等导入：已存在同名 script 作品则跳过，保留 views/likes
 *   node scripts/seed-trpg-scripts.mjs --update  # 强制更新已存在条目正文与 trpg_pack，仍保留 views/likes
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from '../src/db/init.js';
import { closeDb, getDb } from '../src/db/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, 'trpg-seed-data');
const ORDERED_FILES = [
  'blackout-express.json',
  'glass-requiem.json',
  'rain-clinic.json',
  'submerged-line-4.json',
  'orbital-ark-9.json',
  'snowbound-server.json',
  'chrono-loop-09.json',
  'crimson-opera.json',
  'abyss-rig-7.json',
  'paper-bride-2099.json',
  'titan-mutiny.json',
];

const forceUpdate = process.argv.includes('--update');

function loadPacks() {
  return ORDERED_FILES.map((filename, idx) => {
    const abs = path.join(DATA_DIR, filename);
    if (!fs.existsSync(abs)) {
      throw new Error(`缺少剧本数据文件：${abs}`);
    }
    const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    if (!raw.slug || !raw.title || !raw.body_md) {
      throw new Error(`剧本数据字段不完整：${filename}`);
    }
    return { ...raw, _sortOrder: 10 + idx };
  });
}

function buildWorkRecord(pack) {
  const bodyMd = String(pack.body_md || '').trim();
  const wordCount = bodyMd.replace(/\s+/g, '').length;
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 400));
  const trpgPack = {
    slug: pack.slug,
    category: pack.category,
    room_type: pack.room_type,
    max_players: pack.max_players,
    acts: pack.acts,
    ai_kp_persona: pack.ai_kp_persona,
    ai_kp_outline: pack.ai_kp_outline,
    scene: pack.scene,
    initial_npcs: pack.initial_npcs,
    initial_clues: pack.initial_clues,
  };
  const genMeta = JSON.stringify({
    preset_slug: pack.slug,
    category: pack.category,
    trpg_pack: trpgPack,
  });
  if (Buffer.byteLength(genMeta, 'utf8') > 16384) {
    throw new Error(`剧本 ${pack.slug} 的 gen_meta 超出 16 KB 上限`);
  }
  const statsJson = JSON.stringify({
    wordCount,
    readingMinutes,
    category: pack.category,
    npcCount: Array.isArray(pack.initial_npcs) ? pack.initial_npcs.length : 0,
    clueCount: Array.isArray(pack.initial_clues) ? pack.initial_clues.length : 0,
  });
  return {
    title: String(pack.title).trim(),
    summary: String(pack.summary || '').trim(),
    body_md: bodyMd,
    cover_url: String(pack.cover_url || '').trim(),
    tags: JSON.stringify(Array.isArray(pack.tags) ? pack.tags : []),
    ai_tool: 'AI Dispatch Hub + Antigravity 逻辑精修',
    gen_meta: genMeta,
    stats_json: statsJson,
    sort_order: pack._sortOrder,
  };
}

initDatabase();
const db = getDb();

const packs = loadPacks();
const findStmt = db.prepare(
  "SELECT id, views, likes FROM works WHERE kind = 'script' AND title = ? AND deleted_at IS NULL LIMIT 1"
);
const insertStmt = db.prepare(
  `INSERT INTO works (
     kind, title, summary, body_md, cover_url, tags,
     ai_tool, gen_meta, is_ai_generated,
     width, height, duration_sec, waveform_json, stats_json,
     visibility, featured, allow_download, license, sort_order, views, likes
   ) VALUES (
     'script', ?, ?, ?, ?, ?,
     ?, ?, 1,
     640, 360, 0, '', ?,
     'public', 1, 1, 'CC BY-NC-SA 4.0', ?, 0, 0
   )`
);
const updateStmt = db.prepare(
  `UPDATE works
   SET summary = ?, body_md = ?, cover_url = ?, tags = ?,
       ai_tool = ?, gen_meta = ?, stats_json = ?, sort_order = ?,
       updated_at = datetime('now', '+8 hours')
   WHERE id = ?`
);

let inserted = 0;
let updated = 0;
let skipped = 0;

db.exec('BEGIN');
try {
  for (const pack of packs) {
    const rec = buildWorkRecord(pack);
    const existing = findStmt.get(rec.title);
    if (!existing) {
      insertStmt.run(
        rec.title,
        rec.summary,
        rec.body_md,
        rec.cover_url,
        rec.tags,
        rec.ai_tool,
        rec.gen_meta,
        rec.stats_json,
        rec.sort_order
      );
      inserted += 1;
    } else if (forceUpdate) {
      updateStmt.run(
        rec.summary,
        rec.body_md,
        rec.cover_url,
        rec.tags,
        rec.ai_tool,
        rec.gen_meta,
        rec.stats_json,
        rec.sort_order,
        existing.id
      );
      updated += 1;
    } else {
      skipped += 1;
    }
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  closeDb();
  throw err;
}

const totalScripts = db
  .prepare("SELECT COUNT(*) AS c FROM works WHERE kind = 'script' AND deleted_at IS NULL")
  .get().c;
console.log(
  `原创剧本包导入完成：新增 ${inserted} / 更新 ${updated} / 跳过 ${skipped} / 库内剧本总计 ${totalScripts}`
);
closeDb();
