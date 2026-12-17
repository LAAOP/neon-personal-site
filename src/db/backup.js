import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDb } from './index.js';
import { ROOT_DIR } from '../config.js';

const BACKUP_DIR = path.join(ROOT_DIR, 'data', 'backups');
const WORKS_DIR = path.join(ROOT_DIR, 'data', 'works');
const GAMES_DIR = path.join(ROOT_DIR, 'data', 'games');
const MAX_BACKUPS = 7;

function sha256FileSync(absPath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(absPath, 'r');
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function walkWorksFiles(dir, relBase = '', out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.tmp') continue;
    const abs = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkWorksFiles(abs, rel, out);
    } else if (entry.isFile()) {
      const st = fs.statSync(abs);
      out.push({ abs, rel, sizeBytes: st.size });
    }
  }
  return out;
}

export function listWorksManifests() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('works-manifest-') && f.endsWith('.json'))
    .map((f) => {
      const full = path.join(BACKUP_DIR, f);
      const st = fs.statSync(full);
      let summary = null;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        summary = {
          totalFiles: Number(parsed.totalFiles || 0),
          totalBytes: Number(parsed.totalBytes || 0),
          createdAt: parsed.createdAt || '',
        };
      } catch {
        summary = null;
      }
      return {
        filename: f,
        sizeBytes: st.size,
        totalFiles: summary?.totalFiles ?? 0,
        totalBytes: summary?.totalBytes ?? 0,
        createdAt:
          summary?.createdAt ||
          new Date(st.mtimeMs + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19),
      };
    })
    .sort((a, b) => b.filename.localeCompare(a.filename));
}

function pruneOldManifests() {
  const all = listWorksManifests();
  if (all.length <= MAX_BACKUPS) return;
  for (const old of all.slice(MAX_BACKUPS)) {
    fs.rmSync(path.join(BACKUP_DIR, old.filename), { force: true });
  }
}

/**
 * 生成 data/works/ 作品文件完整性清单（路径、大小、sha256），存放于 data/backups/
 */
export function createWorksArchiveManifest(reason = 'manual') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeReason = String(reason).replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'snap';
  const filename = `works-manifest-${stamp}-${safeReason}.json`;
  const targetPath = path.join(BACKUP_DIR, filename);

  const rawFiles = walkWorksFiles(WORKS_DIR);
  let totalBytes = 0;
  const files = rawFiles.map((f) => {
    totalBytes += f.sizeBytes;
    return {
      path: f.rel,
      sizeBytes: f.sizeBytes,
      sha256: sha256FileSync(f.abs),
    };
  });

  const createdAt = now.toISOString().replace('T', ' ').slice(0, 19);
  const payload = {
    version: 1,
    createdAt,
    reason: safeReason,
    root: 'data/works',
    totalFiles: files.length,
    totalBytes,
    files,
  };
  fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  pruneOldManifests();

  return {
    filename,
    createdAt,
    totalFiles: files.length,
    totalBytes,
  };
}

export function getWorksStorageStats() {
  const files = walkWorksFiles(WORKS_DIR);
  const totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
  const manifests = listWorksManifests();
  const latestManifest = manifests[0] || null;
  return {
    totalFiles: files.length,
    totalBytes,
    latestManifest,
  };
}

export function getGamesStorageStats() {
  const files = walkWorksFiles(GAMES_DIR);
  const totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
  return {
    totalFiles: files.length,
    totalBytes,
  };
}

export function createSqliteBackup(reason = 'manual') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeReason = String(reason).replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'snap';
  const filename = `site-${stamp}-${safeReason}.db`;
  const targetPath = path.join(BACKUP_DIR, filename);

  const db = getDb();
  const escaped = targetPath.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  pruneOldBackups();

  const stat = fs.statSync(targetPath);
  return {
    filename,
    sizeBytes: stat.size,
    createdAt: now.toISOString().replace('T', ' ').slice(0, 19),
  };
}

export function listSqliteBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const full = path.join(BACKUP_DIR, f);
      const st = fs.statSync(full);
      return {
        filename: f,
        sizeBytes: st.size,
        createdAt: new Date(st.mtimeMs + 8 * 3600 * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19),
      };
    })
    .sort((a, b) => b.filename.localeCompare(a.filename));
}

function pruneOldBackups() {
  const all = listSqliteBackups();
  if (all.length <= MAX_BACKUPS) return;
  for (const old of all.slice(MAX_BACKUPS)) {
    fs.rmSync(path.join(BACKUP_DIR, old.filename), { force: true });
  }
}

let backupTimer = null;
export function scheduleDailyBackup() {
  if (backupTimer) return;
  try {
    const existing = listSqliteBackups();
    const todayPrefix = `site-${new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)}`;
    if (!existing.some((b) => b.filename.startsWith(todayPrefix))) {
      createSqliteBackup('auto');
      createWorksArchiveManifest('auto');
    }
  } catch (err) {
    console.error('[Backup] initial auto-backup skipped:', err.message);
  }

  backupTimer = setInterval(() => {
    try {
      createSqliteBackup('daily');
      createWorksArchiveManifest('daily');
    } catch (err) {
      console.error('[Backup] daily backup failed:', err.message);
    }
  }, 24 * 3600 * 1000);
  backupTimer.unref?.();
}
