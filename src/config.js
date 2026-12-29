import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFile(envFilePath) {
  if (!fs.existsSync(envFilePath)) return;
  const lines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

const port = Number.parseInt(process.env.PORT || '9000', 10);
if (Number.isNaN(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}

const dbPathRaw = process.env.DB_PATH || './data/site.db';
const dbPath = path.isAbsolute(dbPathRaw)
  ? dbPathRaw
  : path.resolve(ROOT_DIR, dbPathRaw);

export const DEFAULT_ADMIN_PASSWORD = 'admin123456';
const PLACEHOLDER_SESSION_SECRET = 'change-me-to-a-long-random-secret';

export function parseTrustProxy(raw) {
  if (raw === undefined || raw === null) return false;
  const val = String(raw).trim();
  if (!val) return false;
  const lower = val.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }
  if (lower === 'true') return true;
  if (/^\d+$/.test(val)) {
    return Number.parseInt(val, 10);
  }
  if (val.includes(',')) {
    const list = val
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (list.length === 0) return false;
    return list.length === 1 ? list[0] : list;
  }
  return val;
}

export function resolveSessionSecret({
  envSecret = process.env.SESSION_SECRET,
  secretFilePath,
} = {}) {
  const trimmed = String(envSecret || '').trim();
  if (trimmed && trimmed !== PLACEHOLDER_SESSION_SECRET) {
    return { secret: trimmed, fromFile: false, secretFile: null };
  }

  const rawFile = secretFilePath || process.env.SESSION_SECRET_FILE || './data/.session-secret';
  const targetFile = path.isAbsolute(rawFile)
    ? rawFile
    : path.resolve(ROOT_DIR, rawFile);

  let persisted = '';
  if (fs.existsSync(targetFile)) {
    try {
      const content = fs.readFileSync(targetFile, 'utf8').trim();
      if (content.length >= 32) {
        persisted = content;
      }
    } catch {
      persisted = '';
    }
  }

  if (!persisted) {
    persisted = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, `${persisted}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(targetFile, 0o600);
    } catch {
      // Windows NTFS 可能忽略 POSIX mode，静默降级
    }
  }

  console.warn(
    `[Security] 未配置有效的 SESSION_SECRET，已使用持久化随机密钥 (${path.relative(ROOT_DIR, targetFile)})；建议在 .env 中显式配置 SESSION_SECRET`
  );
  return { secret: persisted, fromFile: true, secretFile: targetFile };
}

const { secret: sessionSecret, secretFile: sessionSecretFile } = resolveSessionSecret();
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
const cookieSecure = /^(1|true)$/i.test(String(process.env.COOKIE_SECURE || '').trim());
const hstsEnabled = /^(1|true)$/i.test(String(process.env.HSTS || '').trim());

const DEFAULT_RETRO_STUN_URLS = [
  'stun:stun.miwifi.com:3478',
  'stun:stun.qq.com:3478',
  'stun:stun.l.google.com:19302',
];

function parseCsvList(raw, fallback = []) {
  const s = String(raw || '').trim();
  if (!s) return [...fallback];
  return s
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port,
  dbPath,
  sessionSecret,
  sessionSecretFile,
  trustProxy,
  cookieSecure,
  hstsEnabled,
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD,
  cookieName: 'ps_session',
  sessionMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  retro: {
    stunUrls: parseCsvList(process.env.RETRO_STUN_URLS, DEFAULT_RETRO_STUN_URLS),
    turnUrls: parseCsvList(process.env.RETRO_TURN_URL, []),
    turnUser: String(process.env.RETRO_TURN_USER || '').trim(),
    turnPass: String(process.env.RETRO_TURN_PASS || '').trim(),
    turnSecret: String(process.env.RETRO_TURN_SECRET || '').trim(),
  },
};
