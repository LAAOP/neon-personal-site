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

const sessionSecret =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'change-me-to-a-long-random-secret'
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port,
  dbPath,
  sessionSecret,
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin123456',
  cookieName: 'ps_session',
  sessionMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
};
