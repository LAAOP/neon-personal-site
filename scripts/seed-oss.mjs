#!/usr/bin/env node
/**
 * 开源兵器库 (#oss) 一键幂等数据导入与校验脚本
 *
 * 用法：
 *   node scripts/seed-oss.mjs           # 新增缺失条目，跳过已存在条目
 *   node scripts/seed-oss.mjs --force   # 同时更新已存在条目（不覆盖 likes / views）
 *
 * 可通过环境变量 DB_PATH 指定目标数据库（由 src/db/init.js 遵守）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OSS_SLUG_RE,
  OSS_CATEGORY_SET,
  parseGithubRepoUrl,
  validateSafeHttpUrl,
  validateLocalImageUrl,
} from '../src/utils/oss.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED_DIR = path.join(ROOT, 'scripts', 'oss-seed-data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PART_FILES = ['part1.json', 'part2.json', 'part3.json', 'part4.json'];

const EXTERNAL_REF_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const UNESCAPED_AMP_RE = /&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/;

/** 去除 JSON 文件可能残留的 ```json / ``` Markdown 围栏 */
function stripJsonFence(raw) {
  let text = String(raw).replace(/^\uFEFF/, '').trim();
  text = text.replace(/^(?:```(?:json)?\s*)+/i, '').replace(/(?:\s*```)+$/i, '').trim();
  return text;
}

function parsePartFile(filePath) {
  const parsed = JSON.parse(stripJsonFence(fs.readFileSync(filePath, 'utf8')));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of ['items', 'projects', 'data', 'oss_projects']) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
  }
  throw new Error('不是 JSON 数组，也未包含 items/projects/data 数组');
}

function testRegExp(re, value) {
  if (re instanceof RegExp) re.lastIndex = 0;
  return Boolean(re?.test?.(value));
}

function hasCategory(value) {
  if (OSS_CATEGORY_SET instanceof Set) return OSS_CATEGORY_SET.has(value);
  if (Array.isArray(OSS_CATEGORY_SET)) return OSS_CATEGORY_SET.includes(value);
  return Boolean(OSS_CATEGORY_SET?.has?.(value));
}

/** validateSafeHttpUrl 对非法链接抛错、对空值返回 ''（homepage_url 可选） */
function isValidSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const normalized = validateSafeHttpUrl(raw);
    return normalized === '' || typeof normalized === 'string';
  } catch {
    return false;
  }
}

/** validateLocalImageUrl 对非法路径抛错、对空值返回 '' */
function isValidLocalImageUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    return validateLocalImageUrl(raw) === raw.trim();
  } catch {
    return false;
  }
}

/** 校验本地 SVG 封面：无 <script>、无 on*= 事件、无外链、无未转义 & */
function checkSvgSafety(svg) {
  const errors = [];
  if (/<\s*script\b/i.test(svg)) errors.push('包含 <script> 标签');
  if (/\bon[a-z]+\s*=/i.test(svg)) errors.push('包含 on*= 事件属性');
  if (/<\s*!ENTITY\b/i.test(svg)) errors.push('包含外部实体声明');
  if (/<\s*!DOCTYPE[^>]*\b(?:SYSTEM|PUBLIC)\b/i.test(svg)) errors.push('包含外部 DOCTYPE 引用');

  // xmlns 命名空间是标准 http:// 声明，检查外链前剔除
  const withoutNs = svg.replace(/\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(["'])[^"']*\1/gi, '');
  for (const match of withoutNs.matchAll(/\b(?:href|xlink:href|src)\s*=\s*(["'])([\s\S]*?)\1/gi)) {
    const ref = match[2].trim();
    if (EXTERNAL_REF_RE.test(ref)) errors.push(`包含外链资源: ${ref.slice(0, 80)}`);
  }
  if (/\burl\(\s*(["'])?\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(withoutNs)) {
    errors.push('包含外链 url() 引用');
  }
  if (UNESCAPED_AMP_RE.test(svg)) errors.push('包含未转义的 &');
  return errors;
}

function validateSeedItem(item, tag) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return [`${tag}: 条目不是对象`];
  }
  if (typeof item.slug !== 'string' || !item.slug || !testRegExp(OSS_SLUG_RE, item.slug)) {
    errors.push(`${tag}: slug 非法 (${String(item.slug)})`);
  }
  if (typeof item.category !== 'string' || !hasCategory(item.category)) {
    errors.push(`${tag}: category 不在允许集合内 (${String(item.category)})`);
  }
  if (!parseGithubRepoUrl(item.repo_url)) {
    errors.push(`${tag}: repo_url 不是有效 GitHub 仓库地址 (${String(item.repo_url)})`);
  }
  if (!isValidSafeHttpUrl(item.homepage_url)) {
    errors.push(`${tag}: homepage_url 不是安全 HTTP(S) 地址 (${String(item.homepage_url)})`);
  }
  if (!isValidLocalImageUrl(item.cover_url)) {
    errors.push(`${tag}: cover_url 不是合法本地图片路径 (${String(item.cover_url)})`);
  } else {
    const coverPath = path.resolve(PUBLIC_DIR, item.cover_url.replace(/^\/+/, ''));
    if (coverPath !== PUBLIC_DIR && !coverPath.startsWith(PUBLIC_DIR + path.sep)) {
      errors.push(`${tag}: cover_url 越出 public 目录 (${item.cover_url})`);
    } else if (!fs.existsSync(coverPath) || !fs.statSync(coverPath).isFile()) {
      errors.push(`${tag}: 封面文件不存在 (${item.cover_url})`);
    } else if (path.extname(coverPath).toLowerCase() === '.svg') {
      const svg = fs.readFileSync(coverPath, 'utf8');
      for (const reason of checkSvgSafety(svg)) {
        errors.push(`${tag}: 封面 ${item.cover_url} ${reason}`);
      }
    }
  }
  return errors;
}

/** 读取并严格校验 part1.json ~ part4.json，合并返回种子数据 */
export function loadOssSeedItems() {
  const items = [];
  const errors = [];
  const seenSlugs = new Set();

  for (const file of PART_FILES) {
    const filePath = path.join(SEED_DIR, file);
    if (!fs.existsSync(filePath)) {
      errors.push(`${file}: 文件不存在 (${filePath})`);
      continue;
    }
    let list;
    try {
      list = parsePartFile(filePath);
    } catch (err) {
      errors.push(`${file}: JSON 解析失败 - ${err.message}`);
      continue;
    }
    list.forEach((item, index) => {
      const tag = `${file}#${index + 1}`;
      const itemErrors = validateSeedItem(item, tag);
      if (typeof item?.slug === 'string' && item.slug) {
        if (seenSlugs.has(item.slug)) itemErrors.push(`${tag}: slug 重复 (${item.slug})`);
        else seenSlugs.add(item.slug);
      }
      if (itemErrors.length) errors.push(...itemErrors);
      else items.push(item);
    });
  }

  if (errors.length) {
    throw new Error(`开源兵器库种子数据校验失败（${errors.length} 项）：\n- ${errors.join('\n- ')}`);
  }
  return items;
}

function toSqliteValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value) || (typeof value === 'object' && !(value instanceof Date))) {
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/** 幂等写入 oss_projects；已有条目默认跳过，--force 时更新且不覆盖 likes/views */
export function seedOssProjects(db, { force = false } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('seedOssProjects 需要已初始化的数据库实例');
  }
  const items = loadOssSeedItems();
  const columns = new Map(
    db.prepare('PRAGMA table_info(oss_projects)').all().map((col) => [String(col.name), col]),
  );
  if (!columns.size) throw new Error('oss_projects 表不存在，请先调用 initDatabase()');
  if (!columns.has('slug')) throw new Error('oss_projects 表缺少 slug 列');

  const protectedCols = new Set(['id', 'slug', 'likes', 'views', 'created_at', 'updated_at', 'deleted_at']);
  const dataCols = (item) =>
    Object.keys(item).filter((key) => columns.has(key) && !protectedCols.has(key));

  const deletedCol = columns.has('deleted_at') ? 'deleted_at' : null;
  const findStmt = db.prepare(
    `SELECT id${deletedCol ? ', deleted_at' : ''} FROM oss_projects WHERE slug = ?`,
  );

  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const existing = findStmt.get(item.slug);
      if (existing && !force) {
        skipped += 1;
        continue;
      }
      const cols = dataCols(item);
      if (existing) {
        const isDeleted = Boolean(deletedCol && existing[deletedCol] != null);
        const setCols = cols.map((col) => `${col} = ?`);
        const params = cols.map((col) => toSqliteValue(item[col]));
        if (columns.has('updated_at')) setCols.push("updated_at = datetime('now', '+8 hours')");
        if (isDeleted && deletedCol) setCols.push('deleted_at = NULL');
        db.prepare(`UPDATE oss_projects SET ${setCols.join(', ')} WHERE slug = ?`).run(
          ...params,
          item.slug,
        );
        updated += 1;
      } else {
        const insertCols = ['slug', ...cols];
        const placeholders = insertCols.map(() => '?').join(', ');
        const params = insertCols.map((col) => toSqliteValue(item[col]));
        db.prepare(`INSERT INTO oss_projects (${insertCols.join(', ')}) VALUES (${placeholders})`).run(
          ...params,
        );
        inserted += 1;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 忽略回滚异常，保留原始错误
    }
    throw err;
  }

  return { inserted, updated, skipped, total: items.length };
}

async function main() {
  const force = process.argv.includes('--force');
  // 延迟导入数据库模块，使 initDatabase() 读取调用时的 process.env.DB_PATH
  const { initDatabase } = await import('../src/db/init.js');
  const { closeDb } = await import('../src/db/index.js');
  const db = initDatabase();
  try {
    const stats = seedOssProjects(db, { force });
    console.log(
      `开源兵器库种子导入完成：新增 ${stats.inserted} / 更新 ${stats.updated} / 跳过 ${stats.skipped} / 总计 ${stats.total}`,
    );
    if (force) console.log('（--force 模式：已更新已有条目，保留用户 likes 与 views）');
  } finally {
    closeDb();
  }
}

const argvPath = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : '';
const selfPath = fileURLToPath(import.meta.url).toLowerCase();
if (argvPath === selfPath) {
  main().catch((err) => {
    console.error(`[seed-oss] 导入失败: ${err.message}`);
    process.exitCode = 1;
  });
}
