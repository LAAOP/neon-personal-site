import { Router } from 'express';
import { getDb } from '../db/index.js';

const router = Router();

router.get('/health', (_req, res) => {
  const db = getDb();
  const dbCheck = db.prepare('SELECT 1 AS ok').get();
  const mem = process.memoryUsage();
  return res.json({
    status: 'ok',
    db: dbCheck?.ok === 1 ? 'connected' : 'error',
    uptimeSec: Math.floor(process.uptime()),
    memoryRssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    nodeVersion: process.version,
    timestamp: new Date().toISOString(),
  });
});

router.get('/stats', (req, res) => {
  const db = getDb();
  if (req.query.visit === '1') {
    db.prepare(
      `UPDATE site_stats SET value = value + 1 WHERE key = 'total_visits'`
    ).run();
  }

  const visitsRow = db
    .prepare(`SELECT value FROM site_stats WHERE key = 'total_visits'`)
    .get();
  const usersCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const slidesCount = db.prepare('SELECT COUNT(*) AS count FROM hero_slides').get().count;
  const guestbookCount = db.prepare('SELECT COUNT(*) AS count FROM guestbook').get().count;
  const roomsCount = db.prepare('SELECT COUNT(*) AS count FROM trpg_rooms').get().count;

  return res.json({
    stats: {
      totalVisits: visitsRow?.value || 0,
      usersCount,
      slidesCount,
      guestbookCount,
      roomsCount,
    },
  });
});

export default router;
