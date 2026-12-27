#!/usr/bin/env node
/**
 * 一次性零依赖图片体积巡检脚本（Sprint 16B）
 * - 仅使用 Node 内置模块，扫描 public/images、public/games、data/uploads、data/works
 * - 解析图片真实宽高（PNG / JPEG / WebP / GIF / SVG）并统计体积
 * - 列出所有超过阈值（默认 150 KB）的大图片，并给出本地 WebP 转换建议命令
 *
 * 用法：
 *   node scripts/optimize-images.mjs
 *   node scripts/optimize-images.mjs --threshold=150 --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.svg']);
const SCAN_DIRS = ['public/images', 'public/games', 'data/uploads', 'data/works'];

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const thresholdArg = args.find((a) => a.startsWith('--threshold='));
const thresholdKB = thresholdArg ? Math.max(1, Number(thresholdArg.split('=')[1]) || 150) : 150;
const thresholdBytes = thresholdKB * 1024;

function readImageDimensions(filePath, ext) {
  try {
    if (ext === '.svg') {
      const head = fs.readFileSync(filePath, 'utf8').slice(0, 4096);
      const vb = /viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(head);
      if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
      const wm = /\bwidth\s*=\s*["']([\d.]+)/i.exec(head);
      const hm = /\bheight\s*=\s*["']([\d.]+)/i.exec(head);
      return { width: wm ? Math.round(Number(wm[1])) : 0, height: hm ? Math.round(Number(hm[1])) : 0 };
    }

    const buf = fs.readFileSync(filePath);
    // PNG IHDR
    if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // GIF
    if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    // WebP
    if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
    }
    // JPEG SOF0..SOF15
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) break;
        while (off + 1 < buf.length && buf[off + 1] === 0xff) off += 1;
        const marker = buf[off + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const len = buf.readUInt16BE(off + 2);
        if (
          len >= 7 &&
          ((marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf))
        ) {
          return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
        }
        if (len < 2) break;
        off += 2 + len;
      }
    }
  } catch {
    // ignore malformed header
  }
  return { width: 0, height: 0 };
}

function walkImages(absDir, results) {
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === '.tmp') continue;
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkImages(abs, results);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!IMAGE_EXTS.has(ext)) continue;
      const st = fs.statSync(abs);
      const dims = readImageDimensions(abs, ext);
      results.push({
        relPath: path.relative(ROOT_DIR, abs).split(path.sep).join('/'),
        ext,
        sizeBytes: st.size,
        sizeKB: Number((st.size / 1024).toFixed(1)),
        width: dims.width,
        height: dims.height,
      });
    }
  }
}

const allImages = [];
for (const relDir of SCAN_DIRS) {
  walkImages(path.join(ROOT_DIR, relDir), allImages);
}

allImages.sort((a, b) => b.sizeBytes - a.sizeBytes);
const oversized = allImages.filter((item) => item.sizeBytes > thresholdBytes);
const totalBytes = allImages.reduce((sum, it) => sum + it.sizeBytes, 0);

if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        thresholdKB,
        totalImages: allImages.length,
        totalKB: Number((totalBytes / 1024).toFixed(1)),
        oversizedCount: oversized.length,
        oversized,
      },
      null,
      2
    )
  );
  process.exit(0);
}

console.log('================ 图片体积巡检报告 ================');
console.log(`扫描目录   : ${SCAN_DIRS.join(', ')}`);
console.log(`图片总数   : ${allImages.length} 张（总计 ${(totalBytes / 1024).toFixed(1)} KB）`);
console.log(`超标阈值   : > ${thresholdKB} KB`);
console.log(`超标数量   : ${oversized.length} 张`);
console.log('--------------------------------------------------');
if (!oversized.length) {
  console.log('✅ 所有图片均在 150 KB 阈值以内，无需瘦身。');
} else {
  console.log('提示：Node 内置模块不含 WebP 编码器，以下大图片建议手动转换为 WebP（质量 80–82）：\n');
  for (const img of oversized) {
    const dimText = img.width && img.height ? `${img.width}x${img.height}` : '未知尺寸';
    console.log(`  - ${img.relPath.padEnd(42)} ${String(img.sizeKB).padStart(7)} KB  (${dimText})`);
  }
  console.log('\n参考转换命令（如本机安装了 cwebp 或 ffmpeg）：');
  for (const img of oversized.slice(0, 6)) {
    const outWebp = img.relPath.replace(/\.[^.]+$/, '.webp');
    console.log(`  cwebp -q 82 "${img.relPath}" -o "${outWebp}"`);
  }
}
console.log('==================================================');
