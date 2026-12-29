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

function safeScalar(db, sql, params = [], fallback = 0) {
  try {
    const row = db.prepare(sql).get(...params);
    if (!row) return fallback;
    const firstVal = Object.values(row)[0];
    return Number(firstVal ?? fallback) || 0;
  } catch {
    return fallback;
  }
}

router.get('/member-card', (req, res) => {
  const db = getDb();
  const profile = db
    .prepare(
      'SELECT id, site_title, display_name, tagline, bio, location, email, github_url, status_emoji, status_text, status_color FROM site_profile WHERE id = 1'
    )
    .get();

  const worksByKind = { image: 0, video: 0, model: 0, audio: 0, script: 0 };
  try {
    const rows = db
      .prepare("SELECT kind, COUNT(*) AS c FROM works WHERE deleted_at IS NULL AND visibility = 'public' GROUP BY kind")
      .all();
    for (const r of rows) {
      if (Object.prototype.hasOwnProperty.call(worksByKind, r.kind)) {
        worksByKind[r.kind] = Number(r.c || 0);
      }
    }
  } catch {
    // ignore
  }

  const siteSummary = {
    worksCount: Object.values(worksByKind).reduce((a, b) => a + b, 0),
    worksByKind,
    gamesCount: safeScalar(db, "SELECT COUNT(*) AS c FROM games WHERE deleted_at IS NULL AND status = 'published'"),
    totalGamePlays: safeScalar(db, "SELECT COALESCE(SUM(play_count), 0) AS s FROM games WHERE deleted_at IS NULL AND status = 'published'"),
    ossCount: safeScalar(db, "SELECT COUNT(*) AS c FROM oss_projects WHERE deleted_at IS NULL AND COALESCE(status, 'published') = 'published'"),
    roomsCount: safeScalar(db, 'SELECT COUNT(*) AS c FROM trpg_rooms'),
    membersCount: safeScalar(db, 'SELECT COUNT(*) AS c FROM users WHERE COALESCE(is_guest, 0) = 0'),
  };

  let member = null;
  if (req.user && Number(req.user.id) > 0) {
    const uid = Number(req.user.id);
    const u = db
      .prepare('SELECT id, username, nickname, role, bio, avatar_color, is_guest, created_at FROM users WHERE id = ?')
      .get(uid);
    if (u) {
      const todosTotal = safeScalar(db, 'SELECT COUNT(*) AS c FROM todos WHERE user_id = ?', [uid]);
      const todosDone = safeScalar(
        db,
        "SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND (status = 'done' OR completed = 1)",
        [uid]
      );
      const focusMinutes =
        safeScalar(db, 'SELECT COALESCE(SUM(pomodoros), 0) AS s FROM todos WHERE user_id = ?', [uid]) * 25;
      const sparksCount = safeScalar(db, 'SELECT COUNT(*) AS c FROM sparks WHERE user_id = ?', [uid]);
      const trpgRooms = safeScalar(
        db,
        'SELECT COUNT(DISTINCT room_id) AS c FROM trpg_characters WHERE user_id = ?',
        [uid]
      );
      const trpgHosted = safeScalar(db, 'SELECT COUNT(*) AS c FROM trpg_rooms WHERE creator_id = ?', [uid]);
      const arcadeScores = safeScalar(db, 'SELECT COUNT(*) AS c FROM game_scores WHERE user_id = ?', [uid]);
      const arcadeBestScore = safeScalar(
        db,
        'SELECT COALESCE(MAX(score), 0) AS m FROM game_scores WHERE user_id = ?',
        [uid]
      );
      const arcadeGamesPlayed = safeScalar(
        db,
        'SELECT COUNT(DISTINCT game_id) AS c FROM game_scores WHERE user_id = ?',
        [uid]
      );
      const loungeMessages = safeScalar(
        db,
        'SELECT COUNT(*) AS c FROM lounge_messages WHERE user_id = ? AND deleted_at IS NULL',
        [uid]
      );

      member = {
        id: u.id,
        nickname: u.nickname || u.username || '旅人',
        role: u.role || 'member',
        bio: u.bio || '',
        avatar_color: u.avatar_color || '#00f0ff',
        is_guest: Number(u.is_guest || 0) === 1,
        created_at: u.created_at || '',
        stats: {
          todosTotal,
          todosDone,
          focusMinutes,
          sparksCount,
          trpgRooms: trpgRooms + trpgHosted,
          arcadeScores,
          arcadeBestScore,
          arcadeGamesPlayed,
          loungeMessages,
        },
      };
    }
  }

  return res.json({ profile, siteSummary, member });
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
