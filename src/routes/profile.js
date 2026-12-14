import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();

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

export default router;
