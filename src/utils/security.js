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
 * 校验图片二进制魔数（PNG / JPEG / GIF / WebP），并自动剥离 JPEG APP1 (EXIF/GPS) 元数据段
 */
export function validateAndSanitizeImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('无效的图片二进制数据');
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { ext: 'png', buffer: buf };
  }

  // GIF: GIF87a / GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return { ext: 'gif', buffer: buf };
  }

  // WebP: RIFF....WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: 'webp', buffer: buf };
  }

  // JPEG: FF D8 FF -> 剥离所有 APP1 (FF E1, EXIF/XMP) 与 APP13 (FF ED, IPTC) 隐私元数据段
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', buffer: stripJpegExif(buf) };
  }

  throw new Error('图片文件头校验未通过（仅允许真实的 PNG / JPG / WebP / GIF）');
}

function stripJpegExif(buf) {
  const chunks = [buf.subarray(0, 2)]; // FF D8
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      chunks.push(buf.subarray(offset));
      break;
    }
    const marker = buf[offset + 1];
    // SOS (Start of Scan, FF DA) 或 EOI (FF D9)：后续是图像压缩流，直接拼接并结束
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
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2 || offset + 2 + segLen > buf.length) {
      chunks.push(buf.subarray(offset));
      break;
    }
    // 跳过 APP1 (0xE1 EXIF/GPS) 与 APP13 (0xED) 与 COM (0xFE 注释)
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) {
      chunks.push(buf.subarray(offset, offset + 2 + segLen));
    }
    offset += 2 + segLen;
  }
  return Buffer.concat(chunks);
}

export function clientFingerprint(req) {
  const ip = req.ip || req.socket?.remoteAddress || '0.0.0.0';
  const ua = String(req.headers['user-agent'] || '').slice(0, 120);
  return crypto
    .createHmac('sha256', config.sessionSecret)
    .update(`${ip}|${ua}`)
    .digest('hex')
    .slice(0, 24);
}

// 登录失败限速器
const loginAttempts = new Map();
export function checkLoginRateLimit(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return { allowed: true };
  if (Date.now() > rec.resetAt) {
    loginAttempts.delete(key);
    return { allowed: true };
  }
  if (rec.count >= 6) {
    const waitSec = Math.ceil((rec.resetAt - Date.now()) / 1000);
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

// 普通用户每日云端 LLM 配额限制（保护站长 API 额度）
const llmDailyQuota = new Map();
export function checkAndConsumeLlmQuota(user, dailyLimit = 30) {
  if (user?.role === 'admin') return { allowed: true, remaining: Infinity };
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const key = `${day}:${user?.id || 'anon'}`;
  const used = llmDailyQuota.get(key) || 0;
  if (used >= dailyLimit) {
    return { allowed: false, remaining: 0, limit: dailyLimit };
  }
  llmDailyQuota.set(key, used + 1);
  if (llmDailyQuota.size > 2000) llmDailyQuota.clear();
  return { allowed: true, remaining: dailyLimit - used - 1, limit: dailyLimit };
}
