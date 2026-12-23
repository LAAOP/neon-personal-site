#!/usr/bin/env node
/**
 * 霓虹游戏厅内置游戏全量静态与规范验收脚本
 *
 * 用法：
 *   node scripts/verify-arcade-games.mjs                  # 验收 public/games/* 下全部内置游戏（CI 默认）
 *   node scripts/verify-arcade-games.mjs <slug1> <slug2>  # 仅验收指定游戏
 *   node scripts/verify-arcade-games.mjs --strict <slug>  # 严格模式（新上架 / 外部 Agent 交付验收，强制 SDK 完整生命周期与纯中文主标题）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_GAMES_DIR,
  SLUG_REGEX,
  VALID_ASPECTS,
  VALID_GENRES,
  VALID_MULTIPLAYER_MODES,
  VALID_STATUSES,
  lintGameHtml,
} from '../src/utils/arcade.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const rawArgs = process.argv.slice(2);
const strictMode = rawArgs.includes('--strict');
const requestedSlugs = rawArgs.filter((a) => !a.startsWith('-'));

function discoverSlugs() {
  if (requestedSlugs.length) return requestedSlugs;
  if (!fs.existsSync(BUILTIN_GAMES_DIR)) return [];
  return fs
    .readdirSync(BUILTIN_GAMES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();
}

function checkCoverSvg(svgPath, issues, notes) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  if (!/<svg\b/i.test(svg)) {
    issues.push('cover.svg 缺少合法 <svg> 根标签');
  }
  if (!/viewBox\s*=\s*["']0\s+0\s+640\s+360["']/i.test(svg)) {
    issues.push('cover.svg 建议使用标准 16:9 viewBox="0 0 640 360"');
  }
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(svg)) {
    issues.push('cover.svg 包含未转义的 XML 字符 &（请改写为 &amp; 或英文 and）');
  }
  if (/<script\b/i.test(svg)) {
    issues.push('cover.svg 包含禁止使用的 <script> 标签');
  }
  if (/\bon[a-z]+\s*=/i.test(svg)) {
    issues.push('cover.svg 包含禁止使用的内联事件属性 (on*=)');
  }
  const stripped = svg.replace(/http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)/gi, '');
  if (/https?:\/\/|javascript:/i.test(stripped)) {
    issues.push('cover.svg 包含外链 URL 或 javascript: 伪协议');
  }
  notes.push(`cover=${(Buffer.byteLength(svg) / 1024).toFixed(1)}KB`);
}

function verifyGame(slug) {
  const dir = path.join(BUILTIN_GAMES_DIR, slug);
  const issues = [];
  const notes = [];

  if (!SLUG_REGEX.test(slug)) {
    issues.push(`非法 slug 格式: ${slug}`);
  }
  if (!fs.existsSync(dir)) {
    return { slug, ok: false, issues: [`目录不存在: public/games/${slug}`], notes };
  }

  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    issues.push('缺少 manifest.json');
  }

  let manifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const mSlug = String(manifest.slug || slug).trim().toLowerCase();
      if (mSlug !== slug) issues.push(`manifest.slug (${mSlug}) 与目录名 (${slug}) 不一致`);
      if (!manifest.title || !String(manifest.title).trim()) issues.push('manifest.title 不能为空');
      if (!manifest.summary || String(manifest.summary).trim().length < 12) {
        issues.push('manifest.summary 过短（至少 12 字）');
      }
      if (!VALID_GENRES.has(manifest.genre)) {
        issues.push(`非法 manifest.genre: ${manifest.genre}`);
      }
      if (!VALID_ASPECTS.has(manifest.aspect)) {
        issues.push(`非法 manifest.aspect: ${manifest.aspect}`);
      }
      if (manifest.status && !VALID_STATUSES.has(manifest.status)) {
        issues.push(`非法 manifest.status: ${manifest.status}`);
      }
      if (manifest.multiplayer_mode && !VALID_MULTIPLAYER_MODES.has(manifest.multiplayer_mode)) {
        issues.push(`非法 manifest.multiplayer_mode: ${manifest.multiplayer_mode}`);
      }
      if (!Array.isArray(manifest.tags) || manifest.tags.length === 0) {
        issues.push('manifest.tags 需为非空数组');
      }
      if (!Array.isArray(manifest.controls) || manifest.controls.length === 0) {
        issues.push('manifest.controls 需为非空数组');
      }

      const isPublished = !manifest.status || manifest.status === 'published';
      if (isPublished && !manifest.cover_url) {
        issues.push('已发布游戏缺少 manifest.cover_url');
      }

      if (manifest.cover_url) {
        const relCover = String(manifest.cover_url).replace(/^\/+/, '');
        const absCover = path.resolve(PUBLIC_DIR, relCover);
        if (!absCover.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(absCover)) {
          issues.push(`cover_url 指向的文件不存在: ${manifest.cover_url}`);
        } else if (absCover.toLowerCase().endsWith('.svg')) {
          checkCoverSvg(absCover, issues, notes);
        } else {
          const stat = fs.statSync(absCover);
          notes.push(`cover=${(stat.size / 1024).toFixed(1)}KB`);
        }
      }

      if (strictMode) {
        if (/[A-Za-z]{4,}/.test(String(manifest.title || ''))) {
          issues.push(`严格模式要求纯中文主标题（英文放 subtitle_en）: ${manifest.title}`);
        }
        if (!manifest.ai_credit || !String(manifest.ai_credit).trim()) {
          issues.push('严格模式要求填写 manifest.ai_credit（创建者）');
        }
        if (Array.isArray(manifest.tags) && manifest.tags.length < 3) {
          issues.push('严格模式要求 manifest.tags 至少 3 个标签');
        }
      }
    } catch (err) {
      issues.push(`manifest.json 解析失败: ${err.message}`);
    }
  }

  const entryFile = String(manifest?.entry || 'index.html').replace(/^\/+/, '');
  const htmlPath = path.join(dir, entryFile);
  if (!fs.existsSync(htmlPath)) {
    issues.push(`缺少入口文件: ${entryFile}`);
  } else {
    const html = fs.readFileSync(htmlPath, 'utf8');
    const mpMode = String(manifest?.multiplayer_mode || 'solo').toLowerCase();
    const isHidden = manifest?.status === 'hidden';
    const lint = lintGameHtml(html, { multiplayer_mode: mpMode });

    for (const err of lint.errors) {
      issues.push(`LINT ERROR [${err.code}]: ${err.message}`);
    }
    // 公开游戏强制 0 WARN；隐藏诊断机台（如 sdk-test）允许刻意触发沙箱拦截测试的警告
    if (!isHidden || strictMode) {
      for (const warn of lint.warnings) {
        issues.push(`LINT WARN [${warn.code}]: ${warn.message}`);
      }
    }

    // 校验所有内联 <script> 的真实 JS 语法
    const scriptRegex = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
    let scriptCount = 0;
    let m;
    while ((m = scriptRegex.exec(html)) !== null) {
      scriptCount += 1;
      try {
        new vm.Script(m[1], { filename: `${slug}:inline-script-${scriptCount}.js` });
      } catch (err) {
        issues.push(`内联脚本 #${scriptCount} 语法错误: ${err.message}`);
      }
    }
    if (scriptCount === 0) {
      issues.push('入口 HTML 未检测到内联 <script>');
    }

    if (strictMode) {
      if (!/--ng-primary/.test(html)) issues.push('缺少 --ng-primary 双主题 CSS 变量');
      if (!/NeonGame\.on\(\s*['"]settings['"]/.test(html)) issues.push('缺少 NeonGame.on("settings") 监听');
      if (!/NeonGame\.on\(\s*['"]pause['"]/.test(html)) issues.push('缺少 NeonGame.on("pause") 监听');
      if (!/NeonGame\.on\(\s*['"]restart['"]/.test(html)) issues.push('缺少 NeonGame.on("restart") 监听');
      if (!/NeonGame\.submitScore\s*\(/.test(html) || !/NeonGame\.gameOver\s*\(/.test(html)) {
        issues.push('缺少 NeonGame.submitScore / NeonGame.gameOver 结算调用');
      }
      if (mpMode === 'online' || mpMode === 'both') {
        for (const fn of ['on', 'broadcast', 'saveSnapshot', 'finishMatch']) {
          if (!new RegExp(`NeonGame\\.room\\.${fn}\\b`).test(html)) {
            issues.push(`联机游戏缺少 NeonGame.room.${fn} 调用`);
          }
        }
      }
      const ids = new Set([...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map((x) => x[1]));
      const refs = [...html.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((x) => x[1]);
      const missingIds = [...new Set(refs.filter((r) => !ids.has(r)))];
      if (missingIds.length) {
        issues.push(`getElementById 引用了未在静态 HTML 中定义的 id: ${missingIds.join(', ')}`);
      }
    }

    notes.push(`html=${lint.info.sizeKB}KB`, `scripts=${scriptCount}`, `genre=${manifest?.genre || '?'}`);
  }

  return { slug, ok: issues.length === 0, issues, notes };
}

const slugs = discoverSlugs();
if (slugs.length === 0) {
  console.error('[verify-arcade-games] 未发现任何游戏目录');
  process.exit(1);
}

let passed = 0;
let failed = 0;
for (const slug of slugs) {
  const res = verifyGame(slug);
  if (res.ok) {
    passed += 1;
    console.log(`[PASS] ${res.slug.padEnd(20)} (${res.notes.join(', ')})`);
  } else {
    failed += 1;
    console.error(`[FAIL] ${res.slug.padEnd(20)} (${res.notes.join(', ')})`);
    for (const issue of res.issues) {
      console.error(`       - ${issue}`);
    }
  }
}

console.log(`\n[verify-arcade-games] 总计 ${slugs.length} 款游戏${strictMode ? '（严格模式）' : ''}：通过 ${passed}，失败 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
