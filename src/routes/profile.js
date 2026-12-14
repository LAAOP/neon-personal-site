import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
const VALID_STATUS_COLORS = new Set(['#00ff9d', '#00f0ff', '#ff007f', '#fcee0a', '#b56bff', '#fb923c']);

router.get('/', (_req, res) => {
  const db = getDb();
  const profile = db.prepare('SELECT * FROM site_profile WHERE id = 1').get();
  return res.json({ profile });
});

router.put('/', requireAdmin, (req, res) => {
  const site_title = String(req.body?.site_title || '').trim();
  const display_name = String(req.body?.display_name || '').trim();
  const tagline = String(req.body?.tagline || '').trim();
  const bio = String(req.body?.bio || '').trim();
  const location = String(req.body?.location || '').trim();
  const email = String(req.body?.email || '').trim();
  const github_url = String(req.body?.github_url || '').trim();

  if (!site_title || !display_name || !tagline) {
    return res.status(400).json({ error: '站点标题、昵称和签名不能为空' });
  }

  const db = getDb();
  db.prepare(`
    UPDATE site_profile
    SET site_title = ?, display_name = ?, tagline = ?, bio = ?,
        location = ?, email = ?, github_url = ?,
        updated_at = datetime('now', '+8 hours')
    WHERE id = 1
  `).run(site_title, display_name, tagline, bio, location, email, github_url);

  const profile = db.prepare('SELECT * FROM site_profile WHERE id = 1').get();
  return res.json({ profile });
});

router.put('/status', requireAdmin, (req, res) => {
  const status_emoji = String(req.body?.status_emoji || '⚡').trim().slice(0, 8) || '⚡';
  const status_text = String(req.body?.status_text || '').trim().slice(0, 40);
  const colorRaw = String(req.body?.status_color || '#00ff9d').trim();
  const status_color = VALID_STATUS_COLORS.has(colorRaw) ? colorRaw : '#00ff9d';

  if (!status_text) {
    return res.status(400).json({ error: '状态文案不能为空' });
  }

  const db = getDb();
  db.prepare(`
    UPDATE site_profile
    SET status_emoji = ?, status_text = ?, status_color = ?,
        updated_at = datetime('now', '+8 hours')
    WHERE id = 1
  `).run(status_emoji, status_text, status_color);

  const profile = db.prepare('SELECT * FROM site_profile WHERE id = 1').get();
  return res.json({ profile });
});

export default router;
