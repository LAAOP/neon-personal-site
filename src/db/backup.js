import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './index.js';
import { ROOT_DIR } from '../config.js';

const BACKUP_DIR = path.join(ROOT_DIR, 'data', 'backups');
const MAX_BACKUPS = 7;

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
    }
  } catch (err) {
    console.error('[Backup] initial auto-backup skipped:', err.message);
  }

  backupTimer = setInterval(() => {
    try {
      createSqliteBackup('daily');
    } catch (err) {
      console.error('[Backup] daily backup failed:', err.message);
    }
  }, 24 * 3600 * 1000);
  backupTimer.unref?.();
}
