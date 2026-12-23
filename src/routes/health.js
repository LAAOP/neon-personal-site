import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import {
  createSqliteBackup,
  createWorksArchiveManifest,
  getGamesStorageStats,
  getWorksStorageStats,
  listSqliteBackups,
} from '../db/backup.js';

const router = Router();

// 公开健康检查：遵循评审 5.4，不暴露 Node 版本、端口、内存等侦察指纹
router.get('/health', (_req, res) => {
  const db = getDb();
  const ok = db.prepare('SELECT 1 AS ok').get()?.ok === 1;
  return res.status(ok ? 200 : 500).json({ status: ok ? 'ok' : 'error' });
});

// 站点生命力指标（遵循评审 2.3，展示专注分钟、灵感沉淀、活跃战局等更有生命力的数据）
router.get('/stats', (req, res) => {
  const db = getDb();
  if (req.query.visit === '1') {
    db.prepare(`UPDATE site_stats SET value = value + 1 WHERE key = 'total_visits'`).run();
  }

  const totalVisits =
    db.prepare(`SELECT value FROM site_stats WHERE key = 'total_visits'`).get()?.value || 0;
  const totalPomodoros =
    db.prepare('SELECT COALESCE(SUM(pomodoros), 0) AS c FROM todos WHERE deleted_at IS NULL').get()?.c || 0;
  const sparksCount =
    db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE deleted_at IS NULL').get()?.c || 0;
  const roomsCount = db.prepare('SELECT COUNT(*) AS c FROM trpg_rooms').get()?.c || 0;
  const guestbookCount =
    db.prepare('SELECT COUNT(*) AS c FROM guestbook WHERE deleted_at IS NULL').get()?.c || 0;

  return res.json({
    stats: {
      totalVisits,
      focusMinutes: totalPomodoros * 25,
      sparksCount,
      roomsCount,
      guestbookCount,
    },
  });
});

// 通用 5 秒软删除撤销恢复接口（评审 3.6：撤销优于确认）
router.post('/undo', requireUser, (req, res) => {
  const kind = String(req.body?.kind || '');
  const id = Number(req.body?.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的恢复目标' });
  }

  const db = getDb();
  let changes = 0;

  if (kind === 'todo') {
    changes = db
      .prepare('UPDATE todos SET deleted_at = NULL WHERE id = ? AND user_id = ?')
      .run(id, req.user.id).changes;
  } else if (kind === 'spark') {
    changes = db
      .prepare('UPDATE sparks SET deleted_at = NULL WHERE id = ? AND user_id = ?')
      .run(id, req.user.id).changes;
  } else if (kind === 'chat_session') {
    changes = db
      .prepare('UPDATE chat_sessions SET deleted_at = NULL WHERE id = ? AND user_id = ?')
      .run(id, req.user.id).changes;
  } else if (kind === 'guestbook' && req.admin) {
    changes = db
      .prepare('UPDATE guestbook SET deleted_at = NULL WHERE id = ?')
      .run(id).changes;
  } else if (kind === 'work' && req.admin) {
    changes = db
      .prepare(
        "UPDATE works SET deleted_at = NULL, updated_at = datetime('now', '+8 hours') WHERE id = ?"
      )
      .run(id).changes;
  } else if (kind === 'game' && req.admin) {
    changes = db
      .prepare(
        "UPDATE games SET deleted_at = NULL, updated_at = datetime('now', '+8 hours') WHERE id = ?"
      )
      .run(id).changes;
  } else if (kind === 'oss' && req.admin) {
    changes = db
      .prepare(
        "UPDATE oss_projects SET deleted_at = NULL, updated_at = datetime('now', '+8 hours') WHERE id = ?"
      )
      .run(id).changes;
  } else if (kind === 'clue') {
    changes = db
      .prepare('UPDATE trpg_clues SET deleted_at = NULL WHERE id = ?')
      .run(id).changes;
  } else {
    return res.status(400).json({ error: '不支持的恢复类型' });
  }

  if (!changes) {
    return res.status(404).json({ error: '记录不存在或无权恢复' });
  }
  return res.json({ ok: true });
});

// 站长专属：系统遥测 + 在线一致性 SQLite 备份与作品文件清单管理（评审 5.3 + Sprint 10）
router.get('/admin/telemetry', requireAdmin, (_req, res) => {
  const mem = process.memoryUsage();
  return res.json({
    uptimeSec: Math.floor(process.uptime()),
    memoryRssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    nodeVersion: process.version,
    backups: listSqliteBackups(),
    worksStorage: getWorksStorageStats(),
    gamesStorage: getGamesStorageStats(),
  });
});

router.post('/admin/backup', requireAdmin, (_req, res) => {
  try {
    const backup = createSqliteBackup('manual');
    const manifest = createWorksArchiveManifest('manual');
    return res.status(201).json({
      backup,
      manifest,
      backups: listSqliteBackups(),
      worksStorage: getWorksStorageStats(),
      gamesStorage: getGamesStorageStats(),
    });
  } catch (err) {
    return res.status(500).json({ error: `备份失败: ${err.message}` });
  }
});

export default router;
