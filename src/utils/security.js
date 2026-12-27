import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const ENC_PREFIX = 'enc:';
const KEY_BUF = crypto.scryptSync(config.sessionSecret, 'neon-static-key-salt', 32);

export function encryptSecret(plainText) {
  const str = String(plainText || '');
  if (!str) return '';
  if (str.startsWith(ENC_PREFIX)) return str;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY_BUF, iv);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored) {
  const str = String(stored || '');
  if (!str) return '';
  if (!str.startsWith(ENC_PREFIX)) return str;
  try {
    const parts = str.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const data = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY_BUF, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * 剥离 JPEG APP1 (EXIF/GPS/XMP)、APP13 (IPTC) 与 COM (注释) 段，同时尝试提取宽高
 */
export function stripJpegExif(buf) {
  const chunks = [buf.subarray(0, 2)]; // FF D8
  let offset = 2;
  let width = 0;
  let height = 0;

  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      chunks.push(buf.subarray(offset));
      break;
    }
    // 跳过填充 0xFF
    while (offset + 1 < buf.length && buf[offset + 1] === 0xff) {
      offset += 1;
    }
    const marker = buf[offset + 1];
    // SOS (FF DA) 或 EOI (FF D9)：后续是图像压缩流，直接拼接并结束
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(buf.subarray(offset));
      break;
    }
    // 无长度独立标记
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(buf.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    if (offset + 4 > buf.length) {
      chunks.push(buf.subarray(offset));
      break;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2 || offset + 2 + segLen > buf.length) {
      chunks.push(buf.subarray(offset));
      break;
    }
    // 提取 SOFn 帧宽高
    if (
      width === 0 &&
      segLen >= 7 &&
      ((marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf))
    ) {
      height = buf.readUInt16BE(offset + 5);
      width = buf.readUInt16BE(offset + 7);
    }
    // 跳过 APP1 (0xE1 EXIF/XMP)、APP13 (0xED IPTC) 与 COM (0xFE 注释)
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) {
      chunks.push(buf.subarray(offset, offset + 2 + segLen));
    }
    offset += 2 + segLen;
  }
  return { buffer: Buffer.concat(chunks), width, height };
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_STRIP_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf']);

/**
 * 剥离 PNG 中的 tEXt / iTXt / zTXt / eXIf 块（AI 工作流与相机 EXIF），并提取 IHDR 宽高
 */
export function stripPngMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('无效的 PNG 文件头');
  }
  const out = [buf.subarray(0, 8)];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const dataLen = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const totalChunkLen = 12 + dataLen;
    if (dataLen > 0x7fffffff || offset + totalChunkLen > buf.length) {
      throw new Error('损坏的 PNG 数据块长度');
    }

    if (!sawIhdr) {
      if (type !== 'IHDR' || dataLen !== 13) {
        throw new Error('PNG 缺少合法的 IHDR 头');
      }
      sawIhdr = true;
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
    }

    if (!PNG_STRIP_CHUNKS.has(type)) {
      out.push(buf.subarray(offset, offset + totalChunkLen));
    }

    offset += totalChunkLen;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend) {
    throw new Error('不完整的 PNG 文件结构');
  }
  return { buffer: Buffer.concat(out), width, height };
}

const WEBP_STRIP_CHUNKS = new Set(['EXIF', 'XMP ']);

/**
 * 剥离 WebP RIFF 容器中的 EXIF 与 'XMP ' 块，同步清除 VP8X 元数据标志位并重算 RIFF 长度
 */
export function stripWebpMetadata(buf) {
  if (
    !Buffer.isBuffer(buf) ||
    buf.length < 16 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('无效的 WebP 文件头');
  }

  const header = Buffer.from(buf.subarray(0, 12));
  const chunks = [header];
  let offset = 12;
  let width = 0;
  let height = 0;

  while (offset + 8 <= buf.length) {
    const fourCC = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const pad = chunkSize % 2 === 1 ? 1 : 0;
    const nextOffset = offset + 8 + chunkSize + pad;

    if (offset + 8 + chunkSize > buf.length) {
      break;
    }

    if (fourCC === 'VP8X' && chunkSize >= 10) {
      const copy = Buffer.from(buf.subarray(offset, Math.min(nextOffset, buf.length)));
      // 清除 bit 3 (0x08 EXIF) 与 bit 2 (0x04 XMP)
      copy[8] = copy[8] & ~(0x08 | 0x04);
      width = 1 + copy.readUIntLE(12, 3);
      height = 1 + copy.readUIntLE(15, 3);
      chunks.push(copy);
    } else if (!WEBP_STRIP_CHUNKS.has(fourCC)) {
      chunks.push(buf.subarray(offset, Math.min(nextOffset, buf.length)));
    }

    offset = nextOffset;
  }

  const result = Buffer.concat(chunks);
  result.writeUInt32LE(result.length - 8, 4);
  return { buffer: result, width, height };
}

function isAvifHeader(buf) {
  if (buf.length < 16 || buf.toString('ascii', 4, 8) !== 'ftyp') return false;
  const major = buf.toString('ascii', 8, 12);
  if (major === 'avif' || major === 'avis') return true;
  if (major === 'mif1' || major === 'msf1') {
    const boxSize = Math.min(buf.length, Math.max(16, buf.readUInt32BE(0)));
    for (let i = 16; i + 4 <= Math.min(boxSize, 64); i += 4) {
      const brand = buf.toString('ascii', i, i + 4);
      if (brand === 'avif' || brand === 'avis') return true;
    }
  }
  return false;
}

/**
 * 校验图片二进制魔数（PNG / JPEG / GIF / WebP / AVIF），并剥离 JPEG/PNG/WebP 隐私及工作流元数据块
 */
export function validateAndSanitizeImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('无效的图片二进制数据');
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.subarray(0, 8).equals(PNG_SIG)) {
    const { buffer, width, height } = stripPngMetadata(buf);
    return { ext: 'png', mime: 'image/png', buffer, width, height };
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return { ext: 'gif', mime: 'image/gif', buffer: buf, width, height };
  }

  // WebP: RIFF....WEBP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const { buffer, width, height } = stripWebpMetadata(buf);
    return { ext: 'webp', mime: 'image/webp', buffer, width, height };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const { buffer, width, height } = stripJpegExif(buf);
    return { ext: 'jpg', mime: 'image/jpeg', buffer, width, height };
  }

  // AVIF: ....ftypavif / ftypavis
  if (isAvifHeader(buf)) {
    return { ext: 'avif', mime: 'image/avif', buffer: buf, width: 0, height: 0 };
  }

  throw new Error('图片文件头校验未通过（仅允许真实的 PNG / JPG / WebP / GIF / AVIF）');
}

const FORBIDDEN_EXTENSIONS = new Set([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.shtml',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.sh',
  '.bash',
  '.msi',
  '.com',
  '.scr',
  '.php',
  '.jsp',
  '.asp',
  '.aspx',
  '.wasm',
]);

function hasExecutableOrDangerousMagic(head) {
  if (head.length < 4) return false;
  // Windows MZ PE/COFF
  if (head[0] === 0x4d && head[1] === 0x5a) return true;
  // ELF
  if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return true;
  // Mach-O 32/64 & Fat binary
  const u32 = head.readUInt32BE(0);
  if (
    u32 === 0xfeedface ||
    u32 === 0xfeedfacf ||
    u32 === 0xcefaedfe ||
    u32 === 0xcffaedfe
  ) {
    return true;
  }
  // WebAssembly \0asm
  if (head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) return true;
  // Shellbang #!
  if (head[0] === 0x23 && head[1] === 0x21) return true;
  return false;
}

function hasSvgOrHtmlPayload(sampleBuf) {
  // 去掉可选 UTF-8 BOM 后检查前 4KB 文本特征，防止将 SVG / HTML / 脚本伪装成其他格式
  let str = sampleBuf.toString('utf8');
  if (str.charCodeAt(0) === 0xfeff) str = str.slice(1);
  const trimmed = str.trimStart().slice(0, 2048).toLowerCase();
  if (
    trimmed.startsWith('<svg') ||
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<script') ||
    trimmed.startsWith('<iframe') ||
    (trimmed.startsWith('<?xml') && /<svg[\s>]/i.test(trimmed)) ||
    /xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function detectBinaryMagic64(head, sample4k, fileSize, originalExt, contextKind, contextRole) {
  // 1. 明确拦截可执行文件与 SVG/HTML 伪装载荷
  if (hasExecutableOrDangerousMagic(head)) {
    throw new Error('安全拦截：禁止上传可执行文件或脚本程序');
  }
  if (hasSvgOrHtmlPayload(sample4k)) {
    throw new Error('安全拦截：明确禁止上传 SVG 或 HTML 内容');
  }

  // 2. 图片类魔数（前 64 字节）
  if (head.length >= 8 && head.subarray(0, 8).equals(PNG_SIG)) {
    return { category: 'image', ext: 'png', mime: 'image/png', needsImageSanitize: true };
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { category: 'image', ext: 'jpg', mime: 'image/jpeg', needsImageSanitize: true };
  }
  if (
    head.length >= 12 &&
    head.toString('ascii', 0, 4) === 'RIFF' &&
    head.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { category: 'image', ext: 'webp', mime: 'image/webp', needsImageSanitize: true };
  }
  if (
    head.length >= 6 &&
    head[0] === 0x47 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x38 &&
    (head[4] === 0x37 || head[4] === 0x39) &&
    head[5] === 0x61
  ) {
    return { category: 'image', ext: 'gif', mime: 'image/gif', needsImageSanitize: false };
  }
  if (isAvifHeader(head)) {
    return { category: 'image', ext: 'avif', mime: 'image/avif', needsImageSanitize: false };
  }

  // 3. ISO BMFF (offset 4 === 'ftyp')：区分 M4A 音频 与 MP4/MOV 视频
  if (head.length >= 12 && head.toString('ascii', 4, 8) === 'ftyp') {
    const brand = head.toString('ascii', 8, 12);
    if (brand === 'M4A ' || brand === 'M4B ') {
      return { category: 'audio', ext: 'm4a', mime: 'audio/mp4' };
    }
    if (brand === 'qt  ') {
      return { category: 'video', ext: 'mov', mime: 'video/quicktime' };
    }
    // 排除未知非媒体 ftyp（如 heic 若未授权）以外的标准 MP4 品牌
    return { category: 'video', ext: 'mp4', mime: 'video/mp4' };
  }

  // 4. WebM 视频 (EBML 1A 45 DF A3)
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    return { category: 'video', ext: 'webm', mime: 'video/webm' };
  }

  // 5. 音频类：WAV / OGG / FLAC / MP3
  if (
    head.length >= 12 &&
    head.toString('ascii', 0, 4) === 'RIFF' &&
    head.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return { category: 'audio', ext: 'wav', mime: 'audio/wav' };
  }
  if (head.length >= 4 && head.toString('ascii', 0, 4) === 'OggS') {
    return { category: 'audio', ext: 'ogg', mime: 'audio/ogg' };
  }
  if (head.length >= 4 && head.toString('ascii', 0, 4) === 'fLaC') {
    return { category: 'audio', ext: 'flac', mime: 'audio/flac' };
  }
  if (
    (head.length >= 3 && head.toString('ascii', 0, 3) === 'ID3') ||
    (head.length >= 3 &&
      head[0] === 0xff &&
      (head[1] & 0xe0) === 0xe0 &&
      ((head[1] >> 1) & 0x03) !== 0 &&
      ((head[2] >> 4) & 0x0f) !== 0x0f)
  ) {
    return { category: 'audio', ext: 'mp3', mime: 'audio/mpeg' };
  }

  // 6. 3D 模型二进制类：GLB / Blender (.blend & zstd .blend) / FBX / 二进制 STL
  if (head.length >= 12 && head.toString('ascii', 0, 4) === 'glTF') {
    const ver = head.readUInt32LE(4);
    if (ver === 1 || ver === 2) {
      return { category: 'model', ext: 'glb', mime: 'model/gltf-binary' };
    }
  }
  if (
    (head.length >= 7 && head.toString('ascii', 0, 7) === 'BLENDER') ||
    (head.length >= 4 &&
      head[0] === 0x28 &&
      head[1] === 0xb5 &&
      head[2] === 0x2f &&
      head[3] === 0xfd &&
      (contextKind === 'model' || contextRole === 'source' || originalExt === '.blend'))
  ) {
    return { category: 'model', ext: 'blend', mime: 'application/x-blender' };
  }
  if (head.length >= 18 && head.toString('ascii', 0, 18) === 'Kaydara FBX Binary') {
    return { category: 'model', ext: 'fbx', mime: 'application/octet-stream' };
  }

  // 7. 文档与压缩附件类：PDF / ZIP / DOCX
  if (head.length >= 4 && head.toString('ascii', 0, 4) === '%PDF') {
    return { category: 'doc', ext: 'pdf', mime: 'application/pdf' };
  }
  if (
    head.length >= 4 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    head[2] === 0x03 &&
    head[3] === 0x04
  ) {
    if (originalExt === '.docx') {
      return {
        category: 'doc',
        ext: 'docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    return { category: 'archive', ext: 'zip', mime: 'application/zip' };
  }

  // 二进制 STL：80 字节头 + 4 字节三角面数量 N，满足 84 + N * 50 === fileSize
  if (sample4k.length >= 84 && fileSize >= 134) {
    const triCount = sample4k.readUInt32LE(80);
    if (triCount > 0 && 84 + triCount * 50 === fileSize) {
      const prefixTrim = sample4k.toString('ascii', 0, 16).trimStart().toLowerCase();
      if (!prefixTrim.startsWith('solid ')) {
        return { category: 'model', ext: 'stl', mime: 'model/stl' };
      }
    }
  }

  return null;
}

function isAllowedCategoryForUpload(detected, kind, role) {
  if (role === 'thumb' || role === 'poster') {
    return detected.category === 'image';
  }
  if (role === 'source' || role === 'extra') {
    // 源文件与附加包允许白名单内的模型源文件(.blend/.fbx)、压缩包(.zip)、文档、媒体或文本
    return ['image', 'video', 'audio', 'model', 'doc', 'archive', 'text'].includes(
      detected.category
    );
  }
  // role in ('main', 'gallery', 'preview')
  if ((role === 'preview' || role === 'gallery') && detected.category === 'image') {
    return true;
  }
  if (kind === 'image') return detected.category === 'image';
  if (kind === 'video') return detected.category === 'video';
  if (kind === 'audio') return detected.category === 'audio';
  if (kind === 'model') return detected.category === 'model';
  if (kind === 'script') return detected.category === 'text' || detected.category === 'doc';
  return false;
}

/**
 * 对流式落盘的临时文件执行魔数白名单校验 + 图片元数据清洗，返回标准化信息与可选清洗后 Buffer
 */
export async function inspectAndSanitizeUploadedWorkFile(
  tmpPath,
  { kind, role, originalName = '', gltfMaxBytes = 20 * 1024 * 1024 }
) {
  const stat = await fs.promises.stat(tmpPath);
  if (stat.size === 0) {
    throw new Error('不允许上传空文件');
  }

  const origExt = path.extname(String(originalName || '')).toLowerCase();
  if (FORBIDDEN_EXTENSIONS.has(origExt)) {
    throw new Error(`安全拦截：明确禁止上传 ${origExt} 类型文件`);
  }

  const fh = await fs.promises.open(tmpPath, 'r');
  let sample4k;
  try {
    const readLen = Math.min(stat.size, 4096);
    sample4k = Buffer.alloc(readLen);
    await fh.read(sample4k, 0, readLen, 0);
  } finally {
    await fh.close();
  }

  const head64 = sample4k.subarray(0, Math.min(64, sample4k.length));
  let detected = detectBinaryMagic64(head64, sample4k, stat.size, origExt, kind, role);

  // 若非二进制魔数，按文本白名单逐项严格判定（glTF JSON / ASCII STL / Wavefront OBJ / Markdown & TXT）
  if (!detected) {
    // glTF JSON (≤20MB) 或文本文件（若超过 20MB 且未命中二进制魔数，直接拒绝避免大文件读入内存）
    if (stat.size > gltfMaxBytes) {
      throw new Error('文件头魔数未命中白名单格式');
    }

    const fullBuf = await fs.promises.readFile(tmpPath);
    if (fullBuf.includes(0x00)) {
      throw new Error('文件头魔数校验未通过（未知的二进制格式）');
    }

    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(fullBuf);
    } catch {
      throw new Error('文本文件必须为严格合法的 UTF-8 编码');
    }

    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    if (hasSvgOrHtmlPayload(Buffer.from(text.slice(0, 4096), 'utf8')) || text.startsWith('#!')) {
      throw new Error('安全拦截：禁止上传 SVG、HTML 或可执行脚本内容');
    }

    const trimmed = text.trimStart();

    // 1) glTF JSON：以 '{' 开头且能解析出 asset.version (≤20MB)
    if (trimmed.startsWith('{')) {
      let parsed = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.asset?.version === 'string'
      ) {
        detected = { category: 'model', ext: 'gltf', mime: 'model/gltf+json' };
      }
    }

    // 2) ASCII STL：以 'solid' 开头且包含 'facet normal'
    if (!detected && /^solid(?:\s|$)/i.test(trimmed) && /\bfacet\s+normal\b/i.test(trimmed.slice(0, 8192))) {
      detected = { category: 'model', ext: 'stl', mime: 'model/stl' };
    }

    // 3) Wavefront OBJ：行首为 v / # / o / vt / vn / mtllib 等，且含真实顶点行 'v x y z'
    if (
      !detected &&
      /^(?:#|v\s|vt\s|vn\s|vp\s|o\s|g\s|mtllib\s|usemtl\s|s\s)/m.test(trimmed.slice(0, 2048)) &&
      /^v\s+[-+]?\d*\.?\d+/m.test(text)
    ) {
      detected = { category: 'model', ext: 'obj', mime: 'model/obj' };
    }

    // 4) 纯文本 Markdown / TXT（仅在 script 或 source/extra 允许，避免伪装成图片/视频/模型通过）
    if (!detected) {
      if (kind === 'script' || role === 'source' || role === 'extra') {
        const isMd = origExt === '.md' || origExt === '.markdown';
        detected = {
          category: 'text',
          ext: isMd ? 'md' : 'txt',
          mime: isMd ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
        };
      } else {
        throw new Error(`文件头魔数与目标作品类型 (${kind}/${role}) 不匹配`);
      }
    }
  }

  if (!isAllowedCategoryForUpload(detected, kind, role)) {
    throw new Error(`检测到的文件类型 (.${detected.ext}) 不允许用于 ${kind} (${role})`);
  }

  // 对图片执行元数据清洗（剥离 JPEG EXIF / PNG tEXt·iTXt·zTXt·eXIf / WebP EXIF·XMP）
  if (detected.category === 'image') {
    const rawBuf = await fs.promises.readFile(tmpPath);
    const sanitized = validateAndSanitizeImageBuffer(rawBuf);
    return {
      ext: sanitized.ext,
      mime: sanitized.mime,
      width: sanitized.width || 0,
      height: sanitized.height || 0,
      sanitizedBuffer: sanitized.buffer,
      sizeBytes: sanitized.buffer.length,
    };
  }

  return {
    ext: detected.ext,
    mime: detected.mime,
    width: 0,
    height: 0,
    sanitizedBuffer: null,
    sizeBytes: stat.size,
  };
}

export function getClientIp(req) {
  const raw = String(
    req?.ip || req?.socket?.remoteAddress || req?.connection?.remoteAddress || ''
  ).trim();
  if (!raw) return 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function clientFingerprint(req) {
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 120);
  return crypto
    .createHmac('sha256', config.sessionSecret)
    .update(`${ip}|${ua}`)
    .digest('hex')
    .slice(0, 24);
}

// 通用滑动窗口/固定窗口 IP 限速器
export function checkIpRateLimit(storeMap, ipKey, maxCount, windowMs) {
  const now = Date.now();
  const rec = storeMap.get(ipKey);
  if (!rec || now > rec.resetAt) {
    storeMap.set(ipKey, { count: 1, resetAt: now + windowMs });
    if (storeMap.size > 2000) storeMap.clear();
    return { allowed: true };
  }
  if (rec.count >= maxCount) {
    const waitSec = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
    return { allowed: false, waitSec };
  }
  rec.count += 1;
  return { allowed: true };
}

// 登录失败限速器（IP + 用户名维度：5 分钟内失败 6 次）
const loginAttempts = new Map();
export function checkLoginRateLimit(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return { allowed: true };
  if (Date.now() > rec.resetAt) {
    loginAttempts.delete(key);
    return { allowed: true };
  }
  if (rec.count >= 6) {
    const waitSec = Math.max(1, Math.ceil((rec.resetAt - Date.now()) / 1000));
    return { allowed: false, waitSec };
  }
  return { allowed: true };
}

export function recordLoginFailure(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    rec.count += 1;
  }
  if (loginAttempts.size > 1000) loginAttempts.clear();
}

export function clearLoginFailures(key) {
  loginAttempts.delete(key);
}

// 登录失败按用户名维度锁定（与 IP 无关：15 分钟内失败 10 次即锁 15 分钟）
const USER_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const USER_LOGIN_LOCK_MS = 15 * 60 * 1000;
const USER_LOGIN_MAX_FAILURES = 10;
const userLoginAttempts = new Map();

function normalizeUsernameKey(username) {
  return String(username || '').trim().toLowerCase();
}

export function checkUserLoginLock(username) {
  const key = normalizeUsernameKey(username);
  if (!key) return { allowed: true };
  const now = Date.now();
  const rec = userLoginAttempts.get(key);
  if (!rec) return { allowed: true };

  if (rec.lockedUntil) {
    if (now < rec.lockedUntil) {
      const waitSec = Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000));
      return { allowed: false, waitSec };
    }
    userLoginAttempts.delete(key);
    return { allowed: true };
  }

  if (now > rec.windowResetAt) {
    userLoginAttempts.delete(key);
    return { allowed: true };
  }
  return { allowed: true };
}

export function recordUserLoginFailure(username) {
  const key = normalizeUsernameKey(username);
  if (!key) return { locked: false, count: 0, waitSec: 0 };
  const now = Date.now();
  let rec = userLoginAttempts.get(key);
  if (!rec || now > rec.windowResetAt) {
    rec = { count: 1, windowResetAt: now + USER_LOGIN_WINDOW_MS, lockedUntil: 0 };
    userLoginAttempts.set(key, rec);
  } else {
    rec.count += 1;
  }

  if (rec.count >= USER_LOGIN_MAX_FAILURES) {
    rec.lockedUntil = now + USER_LOGIN_LOCK_MS;
    rec.windowResetAt = rec.lockedUntil;
  }
  if (userLoginAttempts.size > 2000) userLoginAttempts.clear();

  return {
    locked: Boolean(rec.lockedUntil && now < rec.lockedUntil),
    count: rec.count,
    waitSec: rec.lockedUntil ? Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) : 0,
  };
}

export function clearUserLoginFailures(username) {
  const key = normalizeUsernameKey(username);
  if (key) userLoginAttempts.delete(key);
}

// 普通用户每日云端 LLM 配额限制（保护站长 API 额度；支持按 scope 区分 chat / trpg）
const llmDailyQuota = new Map();
export function checkAndConsumeLlmQuota(user, dailyLimit = 30, scope = 'chat') {
  if (user?.role === 'admin') return { allowed: true, remaining: Infinity, limit: dailyLimit };
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const key = `${day}:${scope}:${user?.id || 'anon'}`;
  const used = llmDailyQuota.get(key) || 0;
  if (used >= dailyLimit) {
    return { allowed: false, remaining: 0, limit: dailyLimit };
  }
  llmDailyQuota.set(key, used + 1);
  if (llmDailyQuota.size > 4000) llmDailyQuota.clear();
  return { allowed: true, remaining: dailyLimit - used - 1, limit: dailyLimit };
}
