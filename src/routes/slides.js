import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { ROOT_DIR } from '../config.js';
import { requireAdmin } from '../middleware/auth.js';
import { validateAndSanitizeImageBuffer } from '../utils/security.js';

const router = Router();
const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');

function saveDataUrlImage(dataUrl) {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) {
    throw new Error('仅支持有效的 Base64 图片数据');
  }
  const rawBuf = Buffer.from(match[1], 'base64');
  if (rawBuf.length > 5 * 1024 * 1024) {
    throw new Error('图片大小不能超过 5 MB');
  }
  // 真实文件头魔数校验 + 自动剥离 JPEG EXIF/GPS 隐私数据
  const { ext, buffer } = validateAndSanitizeImageBuffer(rawBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `slide-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

router.get('/', (_req, res) => {
  const db = getDb();
  const slides = db
    .prepare('SELECT * FROM hero_slides ORDER BY sort_order ASC, id ASC')
    .all();
  return res.json({ slides });
});

router.post('/', requireAdmin, (req, res) => {
  const title = String(req.body?.title || '').trim();
  const subtitle = String(req.body?.subtitle || '').trim().slice(0, 200);
  const tag = String(req.body?.tag || 'FEATURED').trim().slice(0, 32);
  const location = String(req.body?.location || '').trim().slice(0, 60);
  const shot_date = String(req.body?.shot_date || '').trim().slice(0, 32);
  const sort_order = Number.parseInt(req.body?.sort_order ?? 100, 10) || 100;
  let image_url = String(req.body?.image_url || '').trim();
  const imageData = String(req.body?.imageData || '').trim();

  if (!title) {
    return res.status(400).json({ error: '请填写照片标题' });
  }

  try {
    if (imageData) {
      image_url = saveDataUrlImage(imageData);
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  if (!image_url || (!image_url.startsWith('/') && !/^https?:\/\//i.test(image_url))) {
    return res.status(400).json({ error: '请上传图片或提供合法的 http/https 图片链接' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO hero_slides (title, subtitle, tag, image_url, location, shot_date, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(title, subtitle, tag, image_url, location, shot_date, sort_order);

  const slide = db.prepare('SELECT * FROM hero_slides WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ slide });
});

router.put('/reorder', requireAdmin, (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (!ids.length) {
    return res.status(400).json({ error: '缺少排序 ID 列表' });
  }
  const db = getDb();
  const stmt = db.prepare('UPDATE hero_slides SET sort_order = ? WHERE id = ?');
  ids.forEach((id, index) => {
    stmt.run(index + 1, id);
  });
  const slides = db.prepare('SELECT * FROM hero_slides ORDER BY sort_order ASC, id ASC').all();
  return res.json({ slides });
});

// 支持编辑已有轮播照片信息（评审 3.6 #20）
router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM hero_slides WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '照片不存在' });

  const title = String(req.body?.title ?? existing.title).trim();
  const subtitle = String(req.body?.subtitle ?? existing.subtitle).trim().slice(0, 200);
  const tag = String(req.body?.tag ?? existing.tag).trim().slice(0, 32);
  const location = String(req.body?.location ?? existing.location).trim().slice(0, 60);
  const shot_date = String(req.body?.shot_date ?? existing.shot_date).trim().slice(0, 32);
  let image_url = String(req.body?.image_url ?? existing.image_url).trim();
  const imageData = String(req.body?.imageData || '').trim();

  if (!title) return res.status(400).json({ error: '照片标题不能为空' });

  try {
    if (imageData) {
      image_url = saveDataUrlImage(imageData);
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  db.prepare(
    `UPDATE hero_slides SET title = ?, subtitle = ?, tag = ?, location = ?, shot_date = ?, image_url = ? WHERE id = ?`
  ).run(title, subtitle, tag, location, shot_date, image_url, id);

  const slide = db.prepare('SELECT * FROM hero_slides WHERE id = ?').get(id);
  return res.json({ slide });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的照片 ID' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM hero_slides WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: '照片不存在' });
  }

  db.prepare('DELETE FROM hero_slides WHERE id = ?').run(id);
  if (existing.image_url?.startsWith('/uploads/')) {
    const filePath = path.join(UPLOADS_DIR, path.basename(existing.image_url));
    fs.rmSync(filePath, { force: true });
  }
  return res.json({ ok: true });
});

export default router;
