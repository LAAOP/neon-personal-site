import { Router } from 'express';
import { getDb } from '../db/index.js';
import { normalizeAchievements } from '../utils/arcade.js';

const router = Router();

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * 公开玩家搜索（供 Ctrl+K 命令面板调用）：
 * 仅返回 profile_public = 1 且 is_guest = 0 的正式玩家，仅暴露公开字段
 */
router.get('/', (req, res) => {
  const q = String(req.query?.q || '').trim().toLowerCase().slice(0, 40);
  const limit = Math.min(Math.max(Number.parseInt(req.query?.limit || '8', 10) || 8, 1), 20);
  const db = getDb();

  let rows;
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    rows = db
      .prepare(
        `SELECT username, nickname, avatar_color, bio, role, created_at
         FROM users
         WHERE COALESCE(is_guest, 0) = 0
           AND COALESCE(profile_public, 1) = 1
           AND (lower(username) LIKE ? ESCAPE '\\' OR lower(nickname) LIKE ? ESCAPE '\\')
         ORDER BY CASE WHEN lower(username) = ? THEN 0 WHEN lower(nickname) = ? THEN 1 ELSE 2 END, id ASC
         LIMIT ?`
      )
      .all(like, like, q, q, limit);
  } else {
    rows = db
      .prepare(
        `SELECT username, nickname, avatar_color, bio, role, created_at
         FROM users
         WHERE COALESCE(is_guest, 0) = 0
           AND COALESCE(profile_public, 1) = 1
         ORDER BY id ASC
         LIMIT ?`
      )
      .all(limit);
  }

  return res.json({
    players: rows.map((r) => ({
      username: r.username,
      nickname: r.nickname,
      avatar_color: r.avatar_color || '#00f0ff',
      bio: r.bio || '',
      role: r.role || 'user',
      created_at: r.created_at,
    })),
  });
});

function computeMultiplayerStats(db, userId) {
  const finishRows = db
    .prepare(
      `SELECT e.room_id, e.round_no, e.payload_json, r.game_id, g.genre
       FROM arcade_room_events e
       LEFT JOIN arcade_rooms r ON r.id = e.room_id
       LEFT JOIN games g ON g.id = r.game_id
       WHERE e.event_type = 'match_finished'`
    )
    .all();

  let matches = 0;
  let wins = 0;
  const mpGameIds = new Set();
  const mpGenres = new Set();

  if (!finishRows.length) {
    return { stats: null, mpGameIds, mpGenres };
  }

  const seatsStmt = db.prepare(
    'SELECT seat_index, user_id FROM arcade_room_seats WHERE room_id = ? AND is_bot = 0'
  );
  const seatsCache = new Map();

  for (const row of finishRows) {
    const payload = safeJsonParse(row.payload_json, null);
    if (!payload || typeof payload !== 'object') continue;

    let participated = false;
    let won = false;

    if (Array.isArray(payload.participantUserIds)) {
      const pIds = payload.participantUserIds.map((v) => Number(v));
      if (pIds.includes(Number(userId))) {
        participated = true;
        if (Array.isArray(payload.winnerUserIds)) {
          won = payload.winnerUserIds.map((v) => Number(v)).includes(Number(userId));
        }
      }
    } else if (Array.isArray(payload.winnerSeats)) {
      let seats = seatsCache.get(row.room_id);
      if (!seats) {
        seats = seatsStmt.all(row.room_id);
        seatsCache.set(row.room_id, seats);
      }
      const mySeat = seats.find((s) => Number(s.user_id) === Number(userId));
      if (mySeat) {
        participated = true;
        won = payload.winnerSeats.map((n) => Number(n)).includes(Number(mySeat.seat_index));
      }
    }

    if (participated) {
      matches += 1;
      if (won) wins += 1;
      if (row.game_id) mpGameIds.add(Number(row.game_id));
      if (row.genre) mpGenres.add(String(row.genre));
    }
  }

  if (matches === 0) {
    return { stats: null, mpGameIds, mpGenres };
  }

  return {
    stats: {
      matches,
      wins,
      winRate: Math.round((wins / matches) * 100),
    },
    mpGameIds,
    mpGenres,
  };
}

function buildCrossGameBadges({ gamesPlayedCount, genresPlayedCount, mpMatches, achievementsCount, totalPlays }) {
  return [
    {
      id: 'first_spark',
      icon: '⚡',
      title: '初登街机',
      desc: '完成首局游戏或解锁首个成就',
      unlocked: totalPlays > 0 || achievementsCount > 0,
      progress: Math.min(1, totalPlays + achievementsCount),
      target: 1,
    },
    {
      id: 'neon_rookie',
      icon: '🎮',
      title: '霓虹新人',
      desc: '累计玩过 5 款不同游戏',
      unlocked: gamesPlayedCount >= 5,
      progress: gamesPlayedCount,
      target: 5,
    },
    {
      id: 'all_rounder',
      icon: '🌈',
      title: '全能玩家',
      desc: '10 个不同游戏分类都玩过',
      unlocked: genresPlayedCount >= 10,
      progress: genresPlayedCount,
      target: 10,
    },
    {
      id: 'multiplayer_ace',
      icon: '🌐',
      title: '联机达人',
      desc: '累计完成 50 局在线联机对战',
      unlocked: mpMatches >= 50,
      progress: mpMatches,
      target: 50,
    },
    {
      id: 'ach_hunter',
      icon: '🏆',
      title: '成就猎人',
      desc: '跨游戏累计解锁 30 个成就',
      unlocked: achievementsCount >= 30,
      progress: achievementsCount,
      target: 30,
    },
  ];
}

/**
 * 玩家公开档案接口：GET /api/players/:username
 * - 仅返回公开字段
 * - profile_public = 0 的档案对非本人返回 404
 * - 游客账号（is_guest = 1）的档案仅本人可见，他人访问返回 404
 */
router.get('/:username', (req, res) => {
  const rawUsername = String(req.params.username || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,32}$/.test(rawUsername)) {
    return res.status(404).json({ error: '玩家不存在或档案未公开' });
  }

  const db = getDb();
  const target = db
    .prepare(
      `SELECT id, username, nickname, role, bio, avatar_color, is_guest, profile_public, created_at
       FROM users
       WHERE lower(username) = ?`
    )
    .get(rawUsername);

  if (!target) {
    return res.status(404).json({ error: '玩家不存在或档案未公开' });
  }

  const isOwner = Boolean(req.user && Number(req.user.id) === Number(target.id));
  const isGuest = Number(target.is_guest || 0) === 1;
  const isPublic = Number(target.profile_public ?? 1) === 1;

  if ((isGuest || !isPublic) && !isOwner) {
    return res.status(404).json({ error: '玩家不存在或档案未公开' });
  }

  // 1. 聚合该玩家在各游戏的成绩、游玩局数与时长
  const scoreRows = db
    .prepare(
      `SELECT s.game_id, s.score, s.duration_ms, s.created_at,
              g.slug, g.title, g.genre, g.cover_url, g.score_label, g.score_order
       FROM game_scores s
       INNER JOIN games g ON g.id = s.game_id
       WHERE s.user_id = ? AND g.deleted_at IS NULL
       ORDER BY s.created_at DESC, s.id DESC`
    )
    .all(target.id);

  let totalPlays = 0;
  let totalDurationMs = 0;
  const perGameMap = new Map();
  const playedGameIds = new Set();
  const playedGenres = new Set();

  for (const r of scoreRows) {
    totalPlays += 1;
    const dur = Math.max(0, Number(r.duration_ms || 0));
    totalDurationMs += dur;
    playedGameIds.add(Number(r.game_id));
    if (r.genre) playedGenres.add(String(r.genre));

    let entry = perGameMap.get(r.game_id);
    if (!entry) {
      entry = {
        gameId: r.game_id,
        slug: r.slug,
        title: r.title,
        genre: r.genre,
        cover_url: r.cover_url || '',
        score_label: r.score_label || '分数',
        score_order: r.score_order === 'asc' ? 'asc' : 'desc',
        plays: 0,
        durationMs: 0,
        bestScore: r.score,
        bestAt: r.created_at,
        lastPlayedAt: r.created_at,
      };
      perGameMap.set(r.game_id, entry);
    }
    entry.plays += 1;
    entry.durationMs += dur;
    if (r.created_at > entry.lastPlayedAt) entry.lastPlayedAt = r.created_at;
    const better =
      entry.score_order === 'asc' ? r.score < entry.bestScore : r.score > entry.bestScore;
    if (better) {
      entry.bestScore = r.score;
      entry.bestAt = r.created_at;
    }
  }

  // 云存档记录过的游戏也计入「玩过」
  const saveGames = db
    .prepare(
      `SELECT DISTINCT g.id, g.genre
       FROM game_saves gs
       INNER JOIN games g ON g.id = gs.game_id
       WHERE gs.user_id = ? AND g.deleted_at IS NULL`
    )
    .all(target.id);
  for (const sg of saveGames) {
    playedGameIds.add(Number(sg.id));
    if (sg.genre) playedGenres.add(String(sg.genre));
  }

  // 2. 成就墙（按游戏分组）
  const achRows = db
    .prepare(
      `SELECT ga.game_id, ga.ach_id, ga.title, ga.desc, ga.unlocked_at,
              g.slug, g.title AS game_title, g.genre, g.cover_url, g.achievements_json
       FROM game_achievements ga
       INNER JOIN games g ON g.id = ga.game_id
       WHERE ga.user_id = ? AND g.deleted_at IS NULL
       ORDER BY ga.unlocked_at DESC, ga.id DESC`
    )
    .all(target.id);

  const achGroupMap = new Map();
  for (const r of achRows) {
    playedGameIds.add(Number(r.game_id));
    if (r.genre) playedGenres.add(String(r.genre));

    let group = achGroupMap.get(r.game_id);
    if (!group) {
      const whitelist = normalizeAchievements(safeJsonParse(r.achievements_json, []));
      const wlMap = new Map(whitelist.map((w) => [w.id, w]));
      group = {
        slug: r.slug,
        title: r.game_title,
        cover_url: r.cover_url || '',
        totalCount: whitelist.length,
        unlockedCount: 0,
        _wlMap: wlMap,
        items: [],
      };
      achGroupMap.set(r.game_id, group);
    }
    const wlItem = group._wlMap.get(r.ach_id);
    group.unlockedCount += 1;
    group.items.push({
      id: r.ach_id,
      title: wlItem?.title || r.title,
      desc: wlItem?.desc || r.desc || '',
      icon: wlItem?.icon || '🏆',
      hidden: Boolean(wlItem?.hidden),
      unlocked_at: r.unlocked_at,
    });
  }

  const achievementWall = Array.from(achGroupMap.values()).map(({ _wlMap, ...rest }) => rest);

  // 3. 联机战绩（arcade_room_events 有结算数据才返回，没有则省略/null）
  const { stats: multiplayer, mpGameIds, mpGenres } = computeMultiplayerStats(db, target.id);
  for (const gid of mpGameIds) playedGameIds.add(gid);
  for (const gn of mpGenres) playedGenres.add(gn);

  const perGameList = Array.from(perGameMap.values());
  const topGames = [...perGameList]
    .sort((a, b) => b.plays - a.plays || b.durationMs - a.durationMs || b.lastPlayedAt.localeCompare(a.lastPlayedAt))
    .slice(0, 5)
    .map(({ gameId, ...rest }) => rest);

  const bestScores = [...perGameList]
    .sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt))
    .map(({ gameId, ...rest }) => rest);

  const badges = buildCrossGameBadges({
    gamesPlayedCount: playedGameIds.size,
    genresPlayedCount: playedGenres.size,
    mpMatches: multiplayer ? multiplayer.matches : 0,
    achievementsCount: achRows.length,
    totalPlays,
  });

  const payload = {
    player: {
      username: target.username,
      nickname: target.nickname,
      avatar_color: target.avatar_color || '#00f0ff',
      bio: target.bio || '',
      role: target.role || 'user',
      is_guest: isGuest,
      profile_public: isPublic,
      isOwner,
      created_at: target.created_at,
    },
    stats: {
      totalPlays,
      totalDurationMs,
      gamesPlayedCount: playedGameIds.size,
      genresPlayedCount: playedGenres.size,
      achievementsUnlocked: achRows.length,
    },
    topGames,
    bestScores,
    achievementWall,
    badges,
  };

  if (multiplayer) {
    payload.multiplayer = multiplayer;
  }

  return res.json(payload);
});

export default router;
