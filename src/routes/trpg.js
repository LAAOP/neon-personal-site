import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { ROOT_DIR } from '../config.js';
import { requireUser } from '../middleware/auth.js';
import { validateAndSanitizeImageBuffer } from '../utils/security.js';
import { notifyUser } from '../utils/notifications.js';
import {
  abortRoomAi,
  generateNpcReply,
  generateRoomNpcsDraft,
  isAllowedStationImageUrl,
  onHumanLogCreated,
  summonAiKp,
  summonKp,
  trpgAiScheduler,
} from '../utils/trpgAi.js';

const router = Router();
const DEFAULT_ACTS = ['第一幕：案发封锁', '第二幕：搜证调查', '第三幕：圆桌质证', '最终幕：投票指认与复盘'];
const DEFAULT_SKILLS = { 侦查: 65, 聆听: 55, 说服: 60, 潜行: 50, 黑客: 60 };
const VALID_CLUE_CATS = new Set(['物证', '口供', '监控', '密档']);
const VALID_NPC_MODES = new Set(['mention', 'auto', 'off']);
const VALID_ASSET_KINDS = new Set(['scene', 'clue', 'portrait']);
const VALID_KP_MODES = new Set(['manual', 'hybrid']);
const MAX_ROOM_NPCS = 8;
const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');
const PUBLIC_IMAGES_DIR = path.join(ROOT_DIR, 'public', 'images');
const DEFAULT_SCENE_PRESETS = [
  {
    file: 'hero-1.jpg',
    title: '霓虹雨夜街区',
    description: '高耸赛博楼宇与全息霓虹广告牌倒映在积水路面，适合案发现场、街头追踪与潜入开场。',
  },
  {
    file: 'hero-2.jpg',
    title: '暗影科技穹顶',
    description: '冷色调电子设施与隐秘数据通道，适合实验室调查、公司机密搜证与黑客对峙。',
  },
  {
    file: 'hero-3.jpg',
    title: '深空轨域视界',
    description: '孤立封闭的高维空间与警报微光，适合密室封锁、超自然异象或终局真相揭露。',
  },
];

export function seedDefaultRoomSceneAssets(db, roomId, uploaderId = null) {
  const existing = db
    .prepare('SELECT COUNT(*) AS c FROM trpg_assets WHERE room_id = ?')
    .get(roomId)?.c;
  if (existing > 0) return 0;

  const ins = db.prepare(
    `INSERT INTO trpg_assets (room_id, kind, title, description, image_url, uploader_id)
     VALUES (?, 'scene', ?, ?, ?, ?)`
  );
  let inserted = 0;
  for (const preset of DEFAULT_SCENE_PRESETS) {
    const absPath = path.join(PUBLIC_IMAGES_DIR, preset.file);
    if (fs.existsSync(absPath)) {
      ins.run(roomId, preset.title, preset.description, `/images/${preset.file}`, uploaderId);
      inserted += 1;
    }
  }
  return inserted;
}

// ==================== SSE 房间实时广播总线（评审 5.2：替代 3s 轮询） ====================
// Map<roomId, Set<{ res, userId, isHost }>>
const roomStreams = new Map();

function getOnlineUserIds(roomId) {
  const subs = roomStreams.get(roomId);
  if (!subs) return [];
  const ids = new Set();
  for (const s of subs) {
    if (s.userId > 0) ids.add(s.userId);
  }
  return Array.from(ids);
}

function sendSse(res, event, data, id = null) {
  if (res.writableEnded) return;
  if (id !== null) res.write(`id: ${id}\n`);
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcastRoomEvent(roomId, event, payloadBuilder) {
  const subs = roomStreams.get(roomId);
  if (!subs || !subs.size) return;
  for (const sub of subs) {
    const data = typeof payloadBuilder === 'function' ? payloadBuilder(sub) : payloadBuilder;
    if (data !== null && data !== undefined) {
      sendSse(sub.res, event, data, event === 'log' && data.log?.id ? data.log.id : null);
    }
  }
}

function broadcastLog(roomId, log) {
  broadcastRoomEvent(roomId, 'log', (sub) => {
    if (!log.is_secret) return { log };
    if (sub.isHost || sub.userId === log.user_id || (log.target_user_id && sub.userId === log.target_user_id)) {
      return { log };
    }
    return null;
  });
}

function broadcastSyncTrigger(roomId, reason = 'state', extra = {}) {
  broadcastRoomEvent(roomId, 'sync', {
    reason,
    onlineUserIds: getOnlineUserIds(roomId),
    ...extra,
  });
}

function broadcastAiStatus(roomId, status) {
  broadcastRoomEvent(roomId, 'ai_status', status);
}

function sanitizeNpcForViewer(npc, uid, isHost) {
  if (!npc) return null;
  const canSeeSecret = isHost || (uid > 0 && Number(npc.creator_id) === Number(uid));
  const out = {
    id: npc.id,
    room_id: npc.room_id,
    name: npc.name,
    role: npc.role,
    avatar_color: npc.avatar_color,
    avatar_url: npc.avatar_url || '',
    personality: npc.personality,
    public_bio: npc.public_bio,
    can_edit: canSeeSecret,
    trigger_mode: npc.trigger_mode,
    keywords: npc.keywords,
    cooldown_sec: npc.cooldown_sec,
    last_spoke_at: npc.last_spoke_at,
    creator_id: npc.creator_id,
    enabled: Number(npc.enabled) !== 0,
    created_at: npc.created_at,
  };
  if (canSeeSecret) {
    out.secret_info = npc.secret_info || '';
  }
  return out;
}

function loadRoomNpcs(db, roomId, uid, isHost) {
  const rows = db
    .prepare('SELECT * FROM trpg_npcs WHERE room_id = ? ORDER BY id ASC')
    .all(roomId);
  return rows.map((r) => sanitizeNpcForViewer(r, uid, isHost));
}

function loadRoomAssets(db, roomId) {
  return db
    .prepare('SELECT * FROM trpg_assets WHERE room_id = ? ORDER BY kind ASC, id DESC')
    .all(roomId);
}

function saveBase64Upload(imageData, prefix = 'trpg-asset') {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(imageData);
  if (!match) throw new Error('无效的 Base64 图片格式');
  const rawBuf = Buffer.from(match[1], 'base64');
  if (rawBuf.length === 0 || rawBuf.length > 4 * 1024 * 1024) {
    throw new Error('图片不能为空且不超过 4 MB');
  }
  const { ext, buffer } = validateAndSanitizeImageBuffer(rawBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

function buildRoomAiHandlers(db, roomId) {
  const rid = Number(roomId);
  const callbacks = {
    onBroadcastLog: (log) => broadcastLog(rid, log),
    onSync: (reason, extra = {}) => broadcastSyncTrigger(rid, reason, extra),
  };
  return {
    onStatus: (status) => broadcastAiStatus(rid, status),
    onRateLimited: (rate) => {
      broadcastAiStatus(rid, {
        busy: false,
        actorName: '',
        actorKind: '',
        npcId: null,
        notice: rate.error || 'AI 冷却中，请稍候',
      });
    },
    onError: (err) => {
      console.error(`[TRPG-AI room=${rid}]`, err?.message || err);
    },
    runKp: ({ instruction, isPrivate, focusIntent, turnId, user, signal, fallbackOnly }) =>
      summonAiKp({
        db,
        roomId: rid,
        user,
        promptText: instruction,
        isPrivate: Boolean(isPrivate),
        focusIntent: focusIntent || '',
        turnId,
        signal,
        fallbackOnly,
        callbacks,
      }),
    runNpc: ({ npc, triggerLog, mergedText, cuePrompt, turnId, chainDepth, signal, fallbackOnly }) =>
      generateNpcReply({
        db,
        roomId: rid,
        npc,
        triggerLog,
        mergedText,
        cuePrompt,
        turnId,
        chainDepth,
        signal,
        fallbackOnly,
        callbacks,
      }),
  };
}

function parseActs(raw) {
  try {
    const arr = JSON.parse(String(raw || '[]'));
    if (Array.isArray(arr) && arr.length >= 2) {
      return arr.slice(0, 8).map((s) => String(s || '').trim().slice(0, 28)).filter(Boolean);
    }
  } catch {
    // ignore
  }
  return DEFAULT_ACTS;
}

function parseSkills(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    for (const [k, v] of Object.entries(raw).slice(0, 12)) {
      const name = String(k).trim().slice(0, 14);
      if (name) out[name] = Math.min(Math.max(Number.parseInt(v, 10) || 50, 1), 99);
    }
    return Object.keys(out).length ? out : DEFAULT_SKILLS;
  }
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parseSkills(parsed);
  } catch {
    return DEFAULT_SKILLS;
  }
}

function hydrateRoom(row, isHost = false) {
  if (!row) return null;
  const acts = parseActs(row.acts_json);
  const current_act = Math.min(Math.max(Number(row.current_act || 1), 1), acts.length);
  const hydrated = {
    ...row,
    acts,
    current_act,
    online_count: getOnlineUserIds(row.id).length,
  };
  // 安全红线：隐藏真相大纲仅房主与 AI KP 可见，普通玩家接口绝不返回
  if (!isHost) {
    delete hydrated.ai_kp_outline;
  }
  return hydrated;
}

function hydrateCharacter(row) {
  if (!row) return null;
  return {
    ...row,
    hp_max: Math.max(Number(row.hp_max || 100), Number(row.hp || 100), 1),
    san_max: Math.max(Number(row.san_max || 80), Number(row.san || 80), 1),
    skills: parseSkills(row.skills_json),
  };
}

function isRoomHost(room, user) {
  if (!user || !room) return false;
  return user.role === 'admin' || (room.creator_id && room.creator_id === user.id);
}

function loadRoomPolls(db, roomId, userId) {
  const polls = db
    .prepare('SELECT * FROM trpg_polls WHERE room_id = ? ORDER BY id DESC LIMIT 10')
    .all(roomId);
  return polls.map((p) => {
    let options = [];
    try {
      options = JSON.parse(p.options_json || '[]');
    } catch {
      options = [];
    }
    const votes = db
      .prepare('SELECT user_id, voter_name, option_index FROM trpg_votes WHERE poll_id = ?')
      .all(p.id);
    const counts = options.map(() => 0);
    const votersByOpt = options.map(() => []);
    let myVote = -1;
    for (const v of votes) {
      if (v.option_index >= 0 && v.option_index < options.length) {
        counts[v.option_index] += 1;
        votersByOpt[v.option_index].push(v.voter_name);
      }
      if (userId && v.user_id === userId) {
        myVote = v.option_index;
      }
    }
    return {
      id: p.id,
      question: p.question,
      status: p.status,
      creator_name: p.creator_name,
      created_at: p.created_at,
      options,
      counts,
      votersByOpt,
      totalVotes: votes.length,
      myVote,
    };
  });
}

router.get('/rooms', (req, res) => {
  const db = getDb();
  const uid = req.user?.id || -1;
  const rooms = db
    .prepare(
      `SELECT r.*,
              (SELECT COUNT(*) FROM trpg_characters c WHERE c.room_id = r.id) AS player_count,
              (SELECT COUNT(*) FROM trpg_logs l WHERE l.room_id = r.id AND l.is_secret = 0) AS log_count,
              (SELECT MAX(l.created_at) FROM trpg_logs l WHERE l.room_id = r.id) AS last_active_at,
              EXISTS(SELECT 1 FROM trpg_characters c WHERE c.room_id = r.id AND c.user_id = ?) AS joined_by_me
       FROM trpg_rooms r
       ORDER BY r.id DESC`
    )
    .all(uid)
    .map((r) => {
      const players = db
        .prepare(
          `SELECT c.char_name, u.avatar_color
           FROM trpg_characters c JOIN users u ON u.id = c.user_id
           WHERE c.room_id = ? LIMIT 6`
        )
        .all(r.id);
      return { ...hydrateRoom(r), players, joined_by_me: Boolean(r.joined_by_me || r.creator_id === uid) };
    });
  return res.json({ rooms });
});

function createRoomWithPack(db, user, rawBody = {}) {
  const title = String(rawBody?.title || '').trim();
  const room_type = String(rawBody?.room_type || '剧本杀').trim().slice(0, 20);
  const synopsis = String(rawBody?.synopsis || '').trim().slice(0, 800);
  const max_players = Math.min(Math.max(Number.parseInt(rawBody?.max_players || '6', 10) || 6, 2), 16);
  const acts =
    Array.isArray(rawBody?.acts) && rawBody.acts.length >= 2
      ? rawBody.acts.slice(0, 8).map((s) => String(s).trim().slice(0, 28)).filter(Boolean)
      : DEFAULT_ACTS;
  const ai_kp_enabled = rawBody?.ai_kp_enabled === false || Number(rawBody?.ai_kp_enabled) === 0 ? 0 : 1;
  const ai_kp_persona = String(rawBody?.ai_kp_persona || '').trim().slice(0, 400);
  const ai_kp_outline = String(rawBody?.ai_kp_outline || '').trim().slice(0, 4000);

  const rawScene = rawBody?.scene && typeof rawBody.scene === 'object' ? rawBody.scene : null;
  const VALID_MOODS = new Set(['rain', 'synth', 'orbit', 'lofi']);
  const current_scene_title = rawScene ? String(rawScene.title || '').trim().slice(0, 80) : '';
  const current_scene_desc = rawScene ? String(rawScene.desc || '').trim().slice(0, 600) : '';
  const rawSceneImg = rawScene ? String(rawScene.image || '').trim().slice(0, 300) : '';
  const current_scene_image = rawSceneImg && isAllowedStationImageUrl(rawSceneImg) ? rawSceneImg : '';
  const current_scene_mood =
    rawScene && VALID_MOODS.has(String(rawScene.mood || '').trim())
      ? String(rawScene.mood).trim()
      : 'rain';

  if (!title || title.length > 60) {
    const err = new Error('剧本/房间名称必填且不超过 60 字');
    err.statusCode = 400;
    throw err;
  }

  const info = db
    .prepare(
      `INSERT INTO trpg_rooms (
         title, room_type, synopsis, status, max_players, creator_id, creator_name, current_act, acts_json,
         ai_kp_enabled, ai_kp_persona, ai_kp_outline,
         current_scene_title, current_scene_desc, current_scene_image, current_scene_mood
       )
       VALUES (?, ?, ?, 'recruiting', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      title,
      room_type,
      synopsis,
      max_players,
      user.id,
      user.nickname,
      JSON.stringify(acts),
      ai_kp_enabled,
      ai_kp_persona,
      ai_kp_outline,
      current_scene_title,
      current_scene_desc,
      current_scene_image,
      current_scene_mood
    );

  const roomId = Number(info.lastInsertRowid);
  seedDefaultRoomSceneAssets(db, roomId, user.id);
  if (current_scene_image) {
    db.prepare(
      `INSERT INTO trpg_assets (room_id, kind, title, description, image_url, uploader_id)
       VALUES (?, 'scene', ?, ?, ?, ?)`
    ).run(
      roomId,
      current_scene_title || title,
      current_scene_desc || synopsis.slice(0, 200),
      current_scene_image,
      user.id
    );
  }

  // 可选：从完整剧本包一次性装配预设 AI NPC（受 MAX_ROOM_NPCS 上限保护）
  let seededNpcCount = 0;
  if (Array.isArray(rawBody?.initial_npcs) && rawBody.initial_npcs.length) {
    const insNpc = db.prepare(
      `INSERT INTO trpg_npcs (
         room_id, name, role, avatar_color, personality, public_bio, secret_info,
         trigger_mode, keywords, cooldown_sec, creator_id, enabled
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    for (const raw of rawBody.initial_npcs.slice(0, MAX_ROOM_NPCS)) {
      if (!raw || typeof raw !== 'object') continue;
      const name = String(raw.name || '').trim().slice(0, 32);
      if (!name) continue;
      const role = String(raw.role || 'NPC').trim().slice(0, 48);
      const colorRaw = String(raw.avatar_color || '#b26bff').trim();
      const avatar_color = /^#[0-9a-fA-F]{3,8}$/.test(colorRaw) ? colorRaw : '#b26bff';
      const personality = String(raw.personality || '').trim().slice(0, 400);
      const public_bio = String(raw.public_bio || '').trim().slice(0, 500);
      const secret_info = String(raw.secret_info || '').trim().slice(0, 1200);
      const modeRaw = String(raw.trigger_mode || 'mention').trim().toLowerCase();
      const trigger_mode = VALID_NPC_MODES.has(modeRaw) ? modeRaw : 'mention';
      const keywords = String(raw.keywords || '').trim().slice(0, 160);
      const cooldown_sec = Math.min(Math.max(Number.parseInt(raw.cooldown_sec ?? '15', 10) || 15, 5), 120);
      insNpc.run(
        roomId,
        name,
        role,
        avatar_color,
        personality,
        public_bio,
        secret_info,
        trigger_mode,
        keywords,
        cooldown_sec,
        user.id
      );
      seededNpcCount += 1;
    }
  }

  // 可选：从完整剧本包一次性装配分幕线索卡（最多 12 条）
  let seededClueCount = 0;
  if (Array.isArray(rawBody?.initial_clues) && rawBody.initial_clues.length) {
    const insClue = db.prepare(
      `INSERT INTO trpg_clues (room_id, title, detail, author, category, unlock_act, image_url)
       VALUES (?, ?, ?, ?, ?, ?, '')`
    );
    for (const raw of rawBody.initial_clues.slice(0, 12)) {
      if (!raw || typeof raw !== 'object') continue;
      const cTitle = String(raw.title || '').trim().slice(0, 60);
      const cDetail = String(raw.detail ?? raw.content ?? '').trim().slice(0, 1000);
      if (!cTitle || !cDetail) continue;
      const catRaw = String(raw.category || '物证').trim();
      const category = VALID_CLUE_CATS.has(catRaw) ? catRaw : '物证';
      const unlock_act = Math.min(
        Math.max(Number.parseInt(raw.unlock_act ?? '1', 10) || 1, 1),
        acts.length
      );
      insClue.run(roomId, cTitle, cDetail, `${user.nickname} (剧本预设)`, category, unlock_act);
      seededClueCount += 1;
    }
  }

  const packSummary =
    seededNpcCount || seededClueCount
      ? `（已自动装配 AI KP 剧本大纲、${seededNpcCount} 名 AI NPC 与 ${seededClueCount} 条分幕线索）`
      : '';

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, actor_kind)
     VALUES (?, ?, ?, 'kp', ?, 0, 'system')`
  ).run(
    roomId,
    user.id,
    `${user.nickname} (房主/KP)`,
    `房间「${title}」已创建${packSummary}，当前处于【${acts[0]}】！欢迎各位玩家创建角色卡并加入推演。`
  );

  const room = hydrateRoom(db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId), true);
  return { room, seeded: { npcs: seededNpcCount, clues: seededClueCount } };
}

// 公开精选剧本库（仅返回无剧透展示字段，严禁泄露 ai_kp_outline 与 NPC secret_info）
router.get('/presets', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, title, summary, cover_url, tags, gen_meta, sort_order, views, likes
       FROM works
       WHERE kind = 'script' AND deleted_at IS NULL AND visibility = 'public'
       ORDER BY sort_order ASC, id DESC`
    )
    .all();

  const presets = [];
  for (const row of rows) {
    let meta = null;
    try {
      meta = row.gen_meta ? JSON.parse(row.gen_meta) : null;
    } catch {
      meta = null;
    }
    const pack = meta && typeof meta.trpg_pack === 'object' ? meta.trpg_pack : null;
    if (!pack) continue;

    let tags = [];
    try {
      const parsed = JSON.parse(row.tags || '[]');
      if (Array.isArray(parsed)) tags = parsed.map((t) => String(t)).slice(0, 6);
    } catch {
      tags = [];
    }

    const npcsPreview = Array.isArray(pack.initial_npcs)
      ? pack.initial_npcs.slice(0, MAX_ROOM_NPCS).map((n) => ({
          name: String(n?.name || '').slice(0, 32),
          role: String(n?.role || '').slice(0, 48),
          avatar_color: /^#[0-9a-fA-F]{3,8}$/.test(String(n?.avatar_color || ''))
            ? String(n.avatar_color)
            : '#b26bff',
        }))
      : [];

    presets.push({
      work_id: row.id,
      slug: String(pack.slug || ''),
      title: row.title,
      summary: row.summary || '',
      category: String(pack.category || (pack.room_type === 'TRPG跑团' ? '跑团' : '剧本杀')),
      room_type: String(pack.room_type || '剧本杀'),
      max_players: Number(pack.max_players) || 6,
      cover_url: isAllowedStationImageUrl(row.cover_url) ? row.cover_url : '',
      scene_title: String(pack.scene?.title || ''),
      tags,
      acts_count: Array.isArray(pack.acts) ? pack.acts.length : DEFAULT_ACTS.length,
      npc_count: npcsPreview.length,
      clue_count: Array.isArray(pack.initial_clues) ? pack.initial_clues.length : 0,
      npcs_preview: npcsPreview,
    });
  }

  return res.json({ presets });
});

// 从精选剧本库服务端一键开房（大纲与 NPC 秘密仅在服务端落库，不经由浏览器转发）
router.post('/rooms/from-preset/:workId', requireUser, (req, res) => {
  const workId = Number(req.params.workId);
  if (!Number.isInteger(workId) || workId <= 0) {
    return res.status(400).json({ error: '无效的剧本编号' });
  }
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, title, summary, gen_meta
       FROM works
       WHERE id = ? AND kind = 'script' AND deleted_at IS NULL AND visibility = 'public'`
    )
    .get(workId);
  if (!row) {
    return res.status(404).json({ error: '精选剧本不存在或未公开' });
  }
  let meta = null;
  try {
    meta = row.gen_meta ? JSON.parse(row.gen_meta) : null;
  } catch {
    meta = null;
  }
  const pack = meta && typeof meta.trpg_pack === 'object' ? meta.trpg_pack : null;
  if (!pack) {
    return res.status(400).json({ error: '该剧本暂未配置一键开房数据包' });
  }
  try {
    const result = createRoomWithPack(db, req.user, {
      title: Array.from(String(row.title || '原创剧本战局').trim()).slice(0, 60).join(''),
      room_type: pack.room_type || '剧本杀',
      max_players: Number(pack.max_players) || 6,
      synopsis: row.summary || '',
      acts: pack.acts,
      ai_kp_enabled: true,
      ai_kp_persona: pack.ai_kp_persona || '',
      ai_kp_outline: pack.ai_kp_outline || '',
      scene: pack.scene,
      initial_npcs: pack.initial_npcs,
      initial_clues: pack.initial_clues,
    });
    return res.status(201).json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || '创建房间失败' });
  }
});

router.post('/rooms', requireUser, (req, res) => {
  try {
    const result = createRoomWithPack(getDb(), req.user, req.body);
    return res.status(201).json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || '创建房间失败' });
  }
});

// 原生 SSE 房间实时事件流（支持 Last-Event-ID / ?after= 断线续传）
router.get('/rooms/:id/stream', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const rawRoom = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!rawRoom) return res.status(404).json({ error: '房间不存在' });

  const uid = req.user?.id || -1;
  const hostMode = isRoomHost(rawRoom, req.user);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sub = { res, userId: uid, isHost: hostMode };
  if (!roomStreams.has(id)) roomStreams.set(id, new Set());
  roomStreams.get(id).add(sub);

  // 断线续传补发遗漏日志
  const lastIdHeader = Number.parseInt(req.headers['last-event-id'] || req.query.after || '0', 10) || 0;
  if (lastIdHeader > 0) {
    const missed = hostMode
      ? db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 100').all(id, lastIdHeader)
      : db
          .prepare(
            `SELECT * FROM trpg_logs
             WHERE room_id = ? AND id > ? AND (is_secret = 0 OR user_id = ? OR target_user_id = ?)
             ORDER BY id ASC LIMIT 100`
          )
          .all(id, lastIdHeader, uid, uid);
    for (const log of missed) {
      sendSse(res, 'log', { log }, log.id);
    }
  }

  broadcastSyncTrigger(id, 'presence');

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 20000);
  heartbeat.unref?.();

  res.on('close', () => {
    clearInterval(heartbeat);
    const set = roomStreams.get(id);
    if (set) {
      set.delete(sub);
      if (set.size === 0) roomStreams.delete(id);
      else broadcastSyncTrigger(id, 'presence');
    }
  });
});

router.get('/rooms/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const rawRoom = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!rawRoom) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const uid = req.user?.id || -1;
  const hostMode = isRoomHost(rawRoom, req.user);
  const room = hydrateRoom(rawRoom, hostMode);

  const characters = db
    .prepare(
      `SELECT c.id, c.room_id, c.user_id, c.char_name, c.char_role,
              c.hp, c.hp_max, c.san, c.san_max, c.skills_json,
              CASE WHEN c.user_id = ? OR ? = 1 THEN c.secret_note ELSE '' END AS secret_note,
              u.nickname AS player_nickname, u.avatar_color
       FROM trpg_characters c
       JOIN users u ON u.id = c.user_id
       WHERE c.room_id = ?
       ORDER BY c.id ASC`
    )
    .all(uid, hostMode ? 1 : 0, id)
    .map(hydrateCharacter);

  const afterId = Number.parseInt(req.query.after || '0', 10) || 0;
  let logs;
  if (hostMode) {
    logs =
      afterId > 0
        ? db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 120').all(id, afterId)
        : db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? ORDER BY id DESC LIMIT 100').all(id).reverse();
  } else {
    logs =
      afterId > 0
        ? db
            .prepare(
              `SELECT * FROM trpg_logs
               WHERE room_id = ? AND id > ? AND (is_secret = 0 OR user_id = ? OR target_user_id = ?)
               ORDER BY id ASC LIMIT 120`
            )
            .all(id, afterId, uid, uid)
        : db
            .prepare(
              `SELECT * FROM trpg_logs
               WHERE room_id = ? AND (is_secret = 0 OR user_id = ? OR target_user_id = ?)
               ORDER BY id DESC LIMIT 100`
            )
            .all(id, uid, uid)
            .reverse();
  }

  // 线索过滤：未删除 + （KP全可见 OR (已到解锁幕次 且 (公开 或 定向发给自己))）
  const clues = hostMode
    ? db.prepare('SELECT * FROM trpg_clues WHERE room_id = ? AND deleted_at IS NULL ORDER BY id DESC').all(id)
    : db
        .prepare(
          `SELECT * FROM trpg_clues
           WHERE room_id = ? AND deleted_at IS NULL
             AND COALESCE(unlock_act, 1) <= ?
             AND (target_user_id IS NULL OR target_user_id = ?)
           ORDER BY id DESC`
        )
        .all(id, room.current_act, uid);

  const polls = loadRoomPolls(db, id, req.user?.id || null);
  const npcs = loadRoomNpcs(db, id, uid, hostMode);
  const assets = loadRoomAssets(db, id);
  const aiState = trpgAiScheduler.getRoomStateSnapshot(id);

  return res.json({
    room,
    characters,
    logs,
    clues,
    polls,
    npcs,
    assets,
    aiState,
    isHost: hostMode,
    onlineUserIds: getOnlineUserIds(id),
  });
});

// 推进 / 回退剧本幕次（插入醒目 act 分隔线并触发音景联动信号）
router.put('/rooms/:id/act', requireUser, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const rawRoom = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!rawRoom) return res.status(404).json({ error: '房间不存在' });
  if (!isRoomHost(rawRoom, req.user)) {
    return res.status(403).json({ error: '仅房主或管理员可切换剧本幕次' });
  }

  const acts =
    Array.isArray(req.body?.acts) && req.body.acts.length >= 2
      ? req.body.acts.slice(0, 8).map((s) => String(s).trim().slice(0, 28)).filter(Boolean)
      : parseActs(rawRoom.acts_json);
  const actNum = Math.min(Math.max(Number.parseInt(req.body?.act || rawRoom.current_act, 10) || 1, 1), acts.length);
  const status = actNum >= acts.length ? 'playing' : 'playing';

  db.prepare('UPDATE trpg_rooms SET current_act = ?, acts_json = ?, status = ? WHERE id = ?').run(
    actNum,
    JSON.stringify(acts),
    status,
    id
  );

  const logInfo = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'ACT // 幕次切换', 'act', ?, 0)`
    )
    .run(id, req.user.id, `═══ 🎬 第 ${actNum} 幕 · ${acts[actNum - 1]} ═══`);

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid);
  broadcastLog(id, log);
  broadcastSyncTrigger(id, 'act', { currentAct: actNum });

  const room = hydrateRoom(db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id), true);
  return res.json({ room });
});

// 创建 / 编辑角色卡（含 HP/SAN 上限与 COC 技能字典）
router.post('/rooms/:id/character', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const char_name = String(req.body?.char_name || '').trim().slice(0, 32);
  const char_role = String(req.body?.char_role || '调查员').trim().slice(0, 32);
  const hp_max = Math.min(Math.max(Number.parseInt(req.body?.hp_max ?? req.body?.hp ?? 100, 10) || 100, 1), 999);
  const hp = Math.min(Math.max(Number.parseInt(req.body?.hp ?? hp_max, 10) || 0, 0), hp_max);
  const san_max = Math.min(Math.max(Number.parseInt(req.body?.san_max ?? req.body?.san ?? 80, 10) || 80, 1), 999);
  const san = Math.min(Math.max(Number.parseInt(req.body?.san ?? san_max, 10) || 0, 0), san_max);
  const secret_note = String(req.body?.secret_note || '').trim().slice(0, 500);
  const skills = JSON.stringify(parseSkills(req.body?.skills));

  if (!char_name) return res.status(400).json({ error: '角色名称不能为空' });

  const existing = db
    .prepare('SELECT id FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);

  if (existing) {
    db.prepare(
      `UPDATE trpg_characters
       SET char_name = ?, char_role = ?, hp = ?, hp_max = ?, san = ?, san_max = ?, secret_note = ?, skills_json = ?
       WHERE id = ?`
    ).run(char_name, char_role, hp, hp_max, san, san_max, secret_note, skills, existing.id);
  } else {
    db.prepare(
      `INSERT INTO trpg_characters (room_id, user_id, char_name, char_role, hp, hp_max, san, san_max, secret_note, skills_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(roomId, req.user.id, char_name, char_role, hp, hp_max, san, san_max, secret_note, skills);

    const logInfo = db
      .prepare(
        `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
         VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
      )
      .run(roomId, req.user.id, `🎭 ${req.user.nickname} 化身【${char_name} · ${char_role}】入座桌面。`);
    broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
  }

  broadcastSyncTrigger(roomId, 'character');
  const character = hydrateCharacter(
    db.prepare('SELECT * FROM trpg_characters WHERE room_id = ? AND user_id = ?').get(roomId, req.user.id)
  );
  return res.json({ character });
});

router.patch('/rooms/:id/character/stats', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const char = db
    .prepare('SELECT * FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  if (!char) return res.status(404).json({ error: '请先创建本局角色卡' });

  const hpMax = Math.max(Number(char.hp_max || 100), 1);
  const sanMax = Math.max(Number(char.san_max || 80), 1);
  const hpDelta = Number.parseInt(req.body?.hpDelta || '0', 10) || 0;
  const sanDelta = Number.parseInt(req.body?.sanDelta || '0', 10) || 0;
  const nextHp = Math.min(Math.max(char.hp + hpDelta, 0), hpMax);
  const nextSan = Math.min(Math.max(char.san + sanDelta, 0), sanMax);

  db.prepare('UPDATE trpg_characters SET hp = ?, san = ? WHERE id = ?').run(nextHp, nextSan, char.id);

  const changes = [];
  if (hpDelta !== 0) changes.push(`HP ${hpDelta > 0 ? '+' : ''}${hpDelta} (${nextHp}/${hpMax})`);
  if (sanDelta !== 0) changes.push(`SAN ${sanDelta > 0 ? '+' : ''}${sanDelta} (${nextSan}/${sanMax})`);
  const sanAlert = nextSan <= 20 && sanDelta < 0 ? ' ⚠️【理智濒临崩溃！】' : '';

  if (changes.length) {
    const logInfo = db
      .prepare(
        `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
         VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
      )
      .run(roomId, req.user.id, `🩺 【${char.char_name}】状态变动：${changes.join('，')}${sanAlert}`);
    broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
  }

  broadcastSyncTrigger(roomId, 'character');
  const updated = hydrateCharacter(db.prepare('SELECT * FROM trpg_characters WHERE id = ?').get(char.id));
  return res.json({ character: updated });
});

router.post('/rooms/:id/logs', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const content = String(req.body?.content || '').trim();
  const typeRaw = String(req.body?.msg_type || 'ic').toLowerCase();
  let msg_type = ['ic', 'ooc', 'kp'].includes(typeRaw) ? typeRaw : 'ic';

  if (!content || content.length > 1000) {
    return res.status(400).json({ error: '发言内容不能为空且不超过 1000 字' });
  }

  const targetRaw = String(req.body?.target || 'all');
  let is_secret = 0;
  let target_user_id = null;
  let target_name = '';

  if (targetRaw === 'kp') {
    is_secret = 1;
    msg_type = 'whisper';
    target_user_id = room.creator_id || null;
    target_name = 'KP / 房主';
  } else if (/^\d+$/.test(targetRaw)) {
    const tid = Number(targetRaw);
    const targetUser = db.prepare('SELECT id, nickname FROM users WHERE id = ?').get(tid);
    if (!targetUser) return res.status(400).json({ error: '密语目标玩家不存在' });
    const targetChar = db
      .prepare('SELECT char_name FROM trpg_characters WHERE room_id = ? AND user_id = ?')
      .get(roomId, tid);
    is_secret = 1;
    msg_type = 'whisper';
    target_user_id = tid;
    target_name = targetChar ? targetChar.char_name : targetUser.nickname;
  }

  const char = db
    .prepare('SELECT char_name, char_role FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);

  let speaker = req.user.nickname;
  if (is_secret) {
    speaker = `${char ? char.char_name : req.user.nickname} ➔ 🔒 ${target_name}`;
  } else if (msg_type === 'ic' && char) {
    speaker = `${char.char_name} (${char.char_role})`;
  } else if (msg_type === 'kp') {
    speaker = `${req.user.nickname} [KP/DM]`;
  }

  const info = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name, actor_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'human')`
    )
    .run(roomId, req.user.id, speaker, msg_type, content, is_secret, target_user_id, target_name);

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  broadcastLog(roomId, log);

  // 站内通知触发：密语（绝不泄露正文）或 KP 公开点名玩家
  if (is_secret && target_user_id && Number(target_user_id) !== Number(req.user.id)) {
    notifyUser(db, {
      userId: target_user_id,
      kind: 'trpg_whisper',
      title: '🔒 跑团密语提醒',
      body: '你收到了一条密语',
      link: '#trpg',
      payload: { roomId },
    });
  } else if (!is_secret && msg_type === 'kp') {
    const mentions = Array.from(content.matchAll(/@([^\s@，。！？,.:;!?]{1,24})/g)).map((m) =>
      m[1].trim().toLowerCase()
    );
    if (mentions.length > 0) {
      const members = db
        .prepare(
          `SELECT DISTINCT c.user_id, c.char_name, u.nickname, u.username
           FROM trpg_characters c
           INNER JOIN users u ON u.id = c.user_id
           WHERE c.room_id = ?`
        )
        .all(roomId);
      const notified = new Set([Number(req.user.id)]);
      for (const m of members) {
        if (notified.has(Number(m.user_id))) continue;
        const keys = [m.char_name, m.nickname, m.username]
          .filter(Boolean)
          .map((s) => String(s).trim().toLowerCase());
        if (mentions.some((tok) => keys.includes(tok))) {
          notified.add(Number(m.user_id));
          notifyUser(db, {
            userId: m.user_id,
            kind: 'trpg_turn',
            title: '🎲 跑团轮到你行动',
            body: `KP 在房间《${room.title}》点名了你`,
            link: '#trpg',
            payload: { roomId },
          });
        }
      }
    }
  }

  // 异步触发多 AI 防共振调度（绝不阻塞玩家发言 HTTP 响应；OOC 与密语会在入口被硬隔离拦截）
  const triggerUser = req.user;
  setImmediate(() => {
    try {
      onHumanLogCreated({
        db: getDb(),
        roomId,
        log,
        user: triggerUser,
        handlers: buildRoomAiHandlers(getDb(), roomId),
      });
    } catch (err) {
      console.error('[TRPG-AI log trigger error]', err?.message || err);
    }
  });

  return res.status(201).json({ log });
});

// 防作弊真随机掷骰 + COC 角色技能绑定自动判定（评审 3.5 #15 & 4.3.1）
router.post('/rooms/:id/roll', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const skillName = String(req.body?.skill || '').trim().slice(0, 20);
  const exprRaw = skillName ? '1d100' : String(req.body?.expr || '1d100').trim().toLowerCase();
  const reason = skillName || String(req.body?.reason || '').trim().slice(0, 40);
  const isSecret = Boolean(req.body?.secret);
  const match = /^(\d{1,2})d(\d{1,3})([+-]\d{1,3})?$/.exec(exprRaw);
  if (!match) {
    return res.status(400).json({ error: '骰子表达式无效，例如 1d100、1d20、2d6+2' });
  }

  const count = Math.min(Math.max(Number(match[1]), 1), 20);
  const sides = Math.min(Math.max(Number(match[2]), 2), 1000);
  const mod = match[3] ? Number(match[3]) : 0;
  const rolls = [];
  for (let i = 0; i < count; i++) {
    rolls.push(crypto.randomInt(1, sides + 1));
  }
  const total = rolls.reduce((a, b) => a + b, 0) + mod;

  const charRow = db
    .prepare('SELECT char_name, skills_json FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  const skills = charRow ? parseSkills(charRow.skills_json) : {};
  const skillTarget = skillName && skills[skillName] ? Number(skills[skillName]) : null;

  let badge = '';
  let isFumble = false;
  if (count === 1 && sides === 100) {
    if (skillTarget) {
      if (total === 1 || (total <= 5 && total <= skillTarget)) badge = ' ✨【大成功】';
      else if (total === 100 || (total >= 96 && skillTarget < 50)) {
        badge = ' 💀【大失败】';
        isFumble = true;
      } else if (total <= Math.floor(skillTarget / 5)) badge = ' 💎【极难成功】';
      else if (total <= Math.floor(skillTarget / 2)) badge = ' 🔥【困难成功】';
      else if (total <= skillTarget) badge = ' ✅【普通成功】';
      else badge = ' ❌【失败】';
    } else {
      if (total <= 5) badge = ' ✨【大成功】';
      else if (total >= 96) {
        badge = ' 💀【大失败】';
        isFumble = true;
      }
    }
  } else if (count === 1 && sides === 20) {
    if (rolls[0] === 20) badge = ' ✨【大成功 NAT 20】';
    else if (rolls[0] === 1) {
      badge = ' 💀【大失败 NAT 1】';
      isFumble = true;
    }
  }

  const baseSpeaker = charRow ? charRow.char_name : req.user.nickname;
  const speaker = isSecret ? `${baseSpeaker} [🕵️ 暗骰 · 仅本人与KP可见]` : baseSpeaker;
  const modText = mod ? (mod > 0 ? `+${mod}` : `${mod}`) : '';
  const targetDesc = skillTarget ? ` [技能 ${skillName} ${skillTarget}]` : reason ? ` [${reason}]` : '';
  const text = `${isSecret ? '🕵️ 暗骰' : '🎲 检定'}${targetDesc} ${count}d${sides}${modText} → 🎯 ${total}${badge}`;

  const info = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name, actor_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'human')`
    )
    .run(
      roomId,
      req.user.id,
      speaker,
      isSecret ? 'whisper' : 'roll',
      text,
      isSecret ? 1 : 0,
      isSecret ? room.creator_id || null : null,
      isSecret ? 'KP' : ''
    );

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  broadcastLog(roomId, log);

  // 公开掷骰异步通知防共振引擎（暗骰 is_secret=1 会被入口硬隔离自动拦截）
  const triggerUser = req.user;
  setImmediate(() => {
    try {
      onHumanLogCreated({
        db: getDb(),
        roomId,
        log,
        user: triggerUser,
        handlers: buildRoomAiHandlers(getDb(), roomId),
      });
    } catch (err) {
      console.error('[TRPG-AI roll trigger error]', err?.message || err);
    }
  });

  return res.status(201).json({
    log,
    result: { rolls, mod, total, secret: isSecret, skillTarget, isFumble },
  });
});

// 线索板新增（支持按第 N 幕自动解锁 + 配图 + 定向私密）
router.post('/rooms/:id/clues', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const title = String(req.body?.title || '').trim().slice(0, 60);
  const detail = String(req.body?.detail || '').trim().slice(0, 600);
  const catRaw = String(req.body?.category || '物证').trim();
  const category = VALID_CLUE_CATS.has(catRaw) ? catRaw : '物证';
  const targetUserId = /^\d+$/.test(String(req.body?.target_user_id || ''))
    ? Number(req.body.target_user_id)
    : null;
  const unlockAct = Math.min(Math.max(Number.parseInt(req.body?.unlock_act || '1', 10) || 1, 1), 8);

  if (!title || !detail) {
    return res.status(400).json({ error: '线索标题与内容不能为空' });
  }

  let image_url = '';
  const imageData = String(req.body?.imageData || '').trim();
  if (imageData) {
    try {
      const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(imageData);
      if (!match) throw new Error('无效的配图格式');
      const rawBuf = Buffer.from(match[1], 'base64');
      if (rawBuf.length > 4 * 1024 * 1024) throw new Error('线索配图不超过 4 MB');
      const { ext, buffer } = validateAndSanitizeImageBuffer(rawBuf);
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const filename = `clue-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
      image_url = `/uploads/${filename}`;
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  const info = db
    .prepare(
      `INSERT INTO trpg_clues (room_id, title, detail, category, target_user_id, unlock_act, image_url, author)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(roomId, title, detail, category, targetUserId, unlockAct, image_url, req.user.nickname);

  const curAct = Number(room.current_act || 1);
  if (unlockAct <= curAct) {
    if (targetUserId) {
      const logInfo = db
        .prepare(
          `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name)
           VALUES (?, ?, 'SYSTEM // 密档分发', 'whisper', ?, 1, ?, '指定玩家')`
        )
        .run(roomId, req.user.id, `🔒 你收到了一份定向私密线索：【${title}】(${category})`, targetUserId);
      broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
      // 站内通知：定向线索绝不泄露私密线索标题与正文
      if (Number(targetUserId) !== Number(req.user.id)) {
        notifyUser(db, {
          userId: targetUserId,
          kind: 'trpg_clue',
          title: '🔎 跑团定向线索提醒',
          body: '你在跑团房间中收到了一条私密线索',
          link: '#trpg',
          payload: { roomId },
        });
      }
    } else {
      const logInfo = db
        .prepare(
          `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
           VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
        )
        .run(roomId, req.user.id, `🔎 新公开线索 [${category}]：【${title}】（由 ${req.user.nickname} 提交）`);
      broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
    }
  }

  broadcastSyncTrigger(roomId, 'clue');
  const clue = db.prepare('SELECT * FROM trpg_clues WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ clue });
});

// 线索软删除（支持 5 秒撤销恢复）
router.delete('/rooms/:id/clues/:clueId', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const clueId = Number(req.params.clueId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const clue = db
    .prepare('SELECT * FROM trpg_clues WHERE id = ? AND room_id = ? AND deleted_at IS NULL')
    .get(clueId, roomId);
  if (!room || !clue) return res.status(404).json({ error: '线索不存在' });
  if (!isRoomHost(room, req.user) && clue.author !== req.user.nickname) {
    return res.status(403).json({ error: '仅房主或线索提交者可删除' });
  }
  db.prepare(`UPDATE trpg_clues SET deleted_at = datetime('now', '+8 hours') WHERE id = ?`).run(clueId);
  broadcastSyncTrigger(roomId, 'clue');
  return res.json({ ok: true, undoKind: 'clue', undoId: clueId });
});

// ==================== 投票系统 ====================
router.post('/rooms/:id/polls', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const question = String(req.body?.question || '').trim().slice(0, 120);
  const rawOptions = Array.isArray(req.body?.options)
    ? req.body.options
    : String(req.body?.options || '').split(/\r?\n|[,，]/);
  const options = rawOptions.map((s) => String(s || '').trim().slice(0, 48)).filter(Boolean).slice(0, 10);

  if (!question || options.length < 2) {
    return res.status(400).json({ error: '请填写投票主题，并至少提供 2 个选项' });
  }

  const info = db
    .prepare(
      `INSERT INTO trpg_polls (room_id, question, options_json, status, creator_id, creator_name)
       VALUES (?, ?, ?, 'open', ?, ?)`
    )
    .run(roomId, question, JSON.stringify(options), req.user.id, req.user.nickname);

  const logInfo = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'SYSTEM // 投票台', 'system', ?, 0)`
    )
    .run(roomId, req.user.id, `🗳️ ${req.user.nickname} 发起了投票：【${question}】（请在左栏「投票」Tab 参与）`);

  broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
  broadcastSyncTrigger(roomId, 'poll');

  const polls = loadRoomPolls(db, roomId, req.user.id);
  const poll = polls.find((p) => p.id === Number(info.lastInsertRowid));
  return res.status(201).json({ poll });
});

router.post('/rooms/:id/polls/:pollId/vote', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const pollId = Number(req.params.pollId);
  const optionIndex = Number.parseInt(req.body?.option_index, 10);
  const db = getDb();

  const poll = db.prepare('SELECT * FROM trpg_polls WHERE id = ? AND room_id = ?').get(pollId, roomId);
  if (!poll) return res.status(404).json({ error: '投票不存在' });
  if (poll.status !== 'open') return res.status(400).json({ error: '该投票已结束封盘' });

  const options = JSON.parse(poll.options_json || '[]');
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
    return res.status(400).json({ error: '无效的投票选项' });
  }

  const char = db
    .prepare('SELECT char_name FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  const voterName = char ? char.char_name : req.user.nickname;

  db.prepare(
    `INSERT INTO trpg_votes (poll_id, user_id, voter_name, option_index)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(poll_id, user_id) DO UPDATE SET option_index = excluded.option_index, voter_name = excluded.voter_name`
  ).run(pollId, req.user.id, voterName, optionIndex);

  broadcastSyncTrigger(roomId, 'poll');
  const polls = loadRoomPolls(db, roomId, req.user.id);
  return res.json({ poll: polls.find((p) => p.id === pollId) });
});

router.post('/rooms/:id/polls/:pollId/close', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const pollId = Number(req.params.pollId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const poll = db.prepare('SELECT * FROM trpg_polls WHERE id = ? AND room_id = ?').get(pollId, roomId);
  if (!room || !poll) return res.status(404).json({ error: '投票不存在' });
  if (!isRoomHost(room, req.user) && poll.creator_id !== req.user.id) {
    return res.status(403).json({ error: '仅房主或投票发起人可封盘公示' });
  }

  db.prepare("UPDATE trpg_polls SET status = 'closed' WHERE id = ?").run(pollId);
  const hydrated = loadRoomPolls(db, roomId, req.user.id).find((p) => p.id === pollId);
  const summaryText = hydrated.options
    .map((opt, idx) => `${opt}(${hydrated.counts[idx]}票)`)
    .join(' · ');

  const logInfo = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'SYSTEM // 投票公示', 'kp', ?, 0)`
    )
    .run(roomId, req.user.id, `🏁 投票【${hydrated.question}】已封盘！最终结果：${summaryText}`);

  broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
  broadcastSyncTrigger(roomId, 'poll');
  return res.json({ poll: hydrated });
});

router.delete('/rooms/:id', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (room.creator_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: '仅房主或管理员可删除房间' });
  }
  db.prepare('DELETE FROM trpg_rooms WHERE id = ?').run(roomId);
  return res.json({ ok: true });
});

// ==================== AI KP 召唤、控制、设置与暂停 ====================
router.post('/rooms/:id/ai/summon-kp', requireUser, async (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (Number(room.ai_kp_enabled) === 0) {
    return res.status(400).json({ error: '房主已关闭本房间的 AI KP 功能' });
  }

  const prompt = String(req.body?.prompt || '').trim().slice(0, 800);
  const isPrivate = Boolean(req.body?.isPrivate);
  const intent = String(req.body?.intent || '').trim().slice(0, 32);

  try {
    const result = await summonKp({
      db,
      roomId,
      user: req.user,
      instruction: prompt,
      isPrivate,
      focusIntent: intent,
      handlers: buildRoomAiHandlers(db, roomId),
      awaitResult: true,
    });
    return res.status(201).json({
      log: result?.log || null,
      actions: result?.actions || null,
    });
  } catch (err) {
    const status = Number(err?.statusCode) || (err?.name === 'AbortError' ? 499 : 500);
    return res.status(status).json({ error: err?.message || '召唤 AI KP 失败' });
  }
});

router.post('/rooms/:id/ai/cancel', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const aborted = abortRoomAi(roomId);
  broadcastAiStatus(roomId, { busy: false, actorName: '', actorKind: '', npcId: null });
  return res.json({ ok: true, aborted });
});

router.put('/rooms/:id/ai/settings', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (!isRoomHost(room, req.user)) {
    return res.status(403).json({ error: '仅房主或管理员可修改 AI KP 配置' });
  }

  const ai_kp_enabled =
    req.body?.ai_kp_enabled !== undefined
      ? req.body.ai_kp_enabled
        ? 1
        : 0
      : Number(room.ai_kp_enabled ?? 1);
  const modeRaw = String(req.body?.ai_kp_mode ?? room.ai_kp_mode ?? 'manual').trim();
  const ai_kp_mode = VALID_KP_MODES.has(modeRaw) ? modeRaw : 'manual';
  const ai_kp_persona = String(req.body?.ai_kp_persona ?? room.ai_kp_persona ?? '')
    .trim()
    .slice(0, 400);
  const ai_kp_outline = String(req.body?.ai_kp_outline ?? room.ai_kp_outline ?? '')
    .trim()
    .slice(0, 4000);
  const ai_kp_allow_act =
    req.body?.ai_kp_allow_act !== undefined
      ? req.body.ai_kp_allow_act
        ? 1
        : 0
      : Number(room.ai_kp_allow_act ?? 0);
  const ai_auto_paused =
    req.body?.ai_auto_paused !== undefined
      ? req.body.ai_auto_paused
        ? 1
        : 0
      : Number(room.ai_auto_paused ?? 0);

  db.prepare(
    `UPDATE trpg_rooms
     SET ai_kp_enabled = ?, ai_kp_mode = ?, ai_kp_persona = ?, ai_kp_outline = ?,
         ai_kp_allow_act = ?, ai_auto_paused = ?
     WHERE id = ?`
  ).run(
    ai_kp_enabled,
    ai_kp_mode,
    ai_kp_persona,
    ai_kp_outline,
    ai_kp_allow_act,
    ai_auto_paused,
    roomId
  );

  broadcastSyncTrigger(roomId, 'ai_config');
  const updated = hydrateRoom(db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId), true);
  return res.json({ room: updated });
});

router.put('/rooms/:id/ai/pause', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const hostMode = isRoomHost(room, req.user);
  const hasChar = Boolean(
    db.prepare('SELECT 1 FROM trpg_characters WHERE room_id = ? AND user_id = ?').get(roomId, req.user.id)
  );
  if (!hostMode && !hasChar) {
    return res.status(403).json({ error: '仅房主或已入座玩家可切换 AI 自动接话暂停状态' });
  }

  const nextPaused =
    req.body?.paused !== undefined
      ? req.body.paused
        ? 1
        : 0
      : Number(room.ai_auto_paused) === 1
        ? 0
        : 1;

  db.prepare('UPDATE trpg_rooms SET ai_auto_paused = ? WHERE id = ?').run(nextPaused, roomId);
  if (nextPaused === 1) {
    abortRoomAi(roomId);
  }
  broadcastSyncTrigger(roomId, 'ai_config', { ai_auto_paused: nextPaused });
  return res.json({ ok: true, ai_auto_paused: nextPaused });
});

// ==================== AI NPC 管理 CRUD & 一键生成 ====================
router.get('/rooms/:id/npcs', (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const uid = req.user?.id || -1;
  const hostMode = isRoomHost(room, req.user);
  return res.json({ npcs: loadRoomNpcs(db, roomId, uid, hostMode) });
});

router.post('/rooms/:id/npcs', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const currentCount = db.prepare('SELECT COUNT(*) AS c FROM trpg_npcs WHERE room_id = ?').get(roomId).c;
  if (currentCount >= MAX_ROOM_NPCS) {
    return res.status(400).json({ error: `单个房间最多创建 ${MAX_ROOM_NPCS} 名 AI NPC` });
  }

  const name = String(req.body?.name || '').trim().slice(0, 24);
  if (!name) return res.status(400).json({ error: 'NPC 名称不能为空' });

  const role = String(req.body?.role || 'NPC').trim().slice(0, 32) || 'NPC';
  const colorRaw = String(req.body?.avatar_color || '#b26bff').trim();
  const avatar_color = /^#[0-9a-f]{3,6}$/i.test(colorRaw) ? colorRaw : '#b26bff';
  const avatarUrlRaw = String(req.body?.avatar_url || '').trim().slice(0, 260);
  if (avatarUrlRaw && !isAllowedStationImageUrl(avatarUrlRaw)) {
    return res.status(400).json({ error: 'NPC 头像路径必须为站内受管图片路径' });
  }
  const personality = String(req.body?.personality || '').trim().slice(0, 400);
  const public_bio = String(req.body?.public_bio || '').trim().slice(0, 300);
  const secret_info = String(req.body?.secret_info || '').trim().slice(0, 600);
  const modeRaw = String(req.body?.trigger_mode || 'mention').trim();
  const trigger_mode = VALID_NPC_MODES.has(modeRaw) ? modeRaw : 'mention';
  const keywords = String(req.body?.keywords || '').trim().slice(0, 160);
  const cooldown_sec = Math.min(Math.max(Number.parseInt(req.body?.cooldown_sec ?? '15', 10) || 15, 5), 300);
  const enabled = req.body?.enabled === false || Number(req.body?.enabled) === 0 ? 0 : 1;

  const info = db
    .prepare(
      `INSERT INTO trpg_npcs (
         room_id, name, role, avatar_color, avatar_url, personality, public_bio, secret_info,
         trigger_mode, keywords, cooldown_sec, creator_id, enabled
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      roomId,
      name,
      role,
      avatar_color,
      avatarUrlRaw,
      personality,
      public_bio,
      secret_info,
      trigger_mode,
      keywords,
      cooldown_sec,
      req.user.id,
      enabled
    );

  const created = db.prepare('SELECT * FROM trpg_npcs WHERE id = ?').get(info.lastInsertRowid);
  broadcastSyncTrigger(roomId, 'npc');
  return res.status(201).json({ npc: sanitizeNpcForViewer(created, req.user.id, isRoomHost(room, req.user)) });
});

router.post('/rooms/:id/npcs/generate', requireUser, async (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const existingRows = db.prepare('SELECT id, name FROM trpg_npcs WHERE room_id = ?').all(roomId);
  const hostMode = isRoomHost(room, req.user);
  if (!hostMode && existingRows.length > 0) {
    return res.status(403).json({ error: '房间已有 NPC，仅房主可继续一键生成' });
  }

  const remainingSlots = MAX_ROOM_NPCS - existingRows.length;
  if (remainingSlots <= 0) {
    return res.status(400).json({ error: `单房间 NPC 数量已达上限 (${MAX_ROOM_NPCS})` });
  }

  try {
    const drafts = await generateRoomNpcsDraft({
      db,
      room,
      existingNames: existingRows.map((r) => r.name),
    });

    const ins = db.prepare(
      `INSERT INTO trpg_npcs (
         room_id, name, role, avatar_color, personality, public_bio, secret_info,
         trigger_mode, keywords, cooldown_sec, creator_id, enabled
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 15, ?, 1)`
    );

    const createdNpcs = [];
    for (const d of drafts.slice(0, Math.min(3, remainingSlots))) {
      const info = ins.run(
        roomId,
        d.name,
        d.role,
        d.avatar_color || '#b26bff',
        d.personality,
        d.public_bio,
        d.secret_info,
        d.trigger_mode,
        d.keywords,
        req.user.id
      );
      const row = db.prepare('SELECT * FROM trpg_npcs WHERE id = ?').get(info.lastInsertRowid);
      createdNpcs.push(sanitizeNpcForViewer(row, req.user.id, hostMode));
    }

    const logInfo = db
      .prepare(
        `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, actor_kind)
         VALUES (?, ?, 'SYSTEM // NPC 入场', 'system', ?, 0, 'system')`
      )
      .run(
        roomId,
        req.user.id,
        `🎭 已生成 ${createdNpcs.length} 位关键 NPC：${createdNpcs.map((n) => `【${n.name} · ${n.role}】`).join('、')}，输入 @名字 即可直接对话！`
      );
    broadcastLog(roomId, db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(logInfo.lastInsertRowid));
    broadcastSyncTrigger(roomId, 'npc');
    return res.status(201).json({ npcs: createdNpcs });
  } catch (err) {
    return res.status(500).json({ error: `一键生成 NPC 失败: ${err.message}` });
  }
});

router.put('/rooms/:id/npcs/:npcId', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const npcId = Number(req.params.npcId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const npc = db.prepare('SELECT * FROM trpg_npcs WHERE id = ? AND room_id = ?').get(npcId, roomId);
  if (!room || !npc) return res.status(404).json({ error: 'NPC 不存在' });

  const hostMode = isRoomHost(room, req.user);
  if (!hostMode && Number(npc.creator_id) !== Number(req.user.id)) {
    return res.status(403).json({ error: '仅房主或该 NPC 创建者可编辑' });
  }

  const name = String(req.body?.name ?? npc.name).trim().slice(0, 24) || npc.name;
  const role = String(req.body?.role ?? npc.role).trim().slice(0, 32) || npc.role;
  const colorRaw = String(req.body?.avatar_color ?? npc.avatar_color).trim();
  const avatar_color = /^#[0-9a-f]{3,6}$/i.test(colorRaw) ? colorRaw : npc.avatar_color;
  const avatarUrlRaw = String(req.body?.avatar_url ?? npc.avatar_url ?? '').trim().slice(0, 260);
  if (avatarUrlRaw && !isAllowedStationImageUrl(avatarUrlRaw)) {
    return res.status(400).json({ error: 'NPC 头像路径必须为站内受管图片路径' });
  }
  const personality = String(req.body?.personality ?? npc.personality).trim().slice(0, 400);
  const public_bio = String(req.body?.public_bio ?? npc.public_bio).trim().slice(0, 300);
  const secret_info = String(req.body?.secret_info ?? npc.secret_info).trim().slice(0, 600);
  const modeRaw = String(req.body?.trigger_mode ?? npc.trigger_mode).trim();
  const trigger_mode = VALID_NPC_MODES.has(modeRaw) ? modeRaw : npc.trigger_mode;
  const keywords = String(req.body?.keywords ?? npc.keywords).trim().slice(0, 160);
  const cooldown_sec = Math.min(
    Math.max(Number.parseInt(req.body?.cooldown_sec ?? npc.cooldown_sec, 10) || 15, 5),
    300
  );
  const enabled =
    req.body?.enabled !== undefined
      ? req.body.enabled === false || Number(req.body.enabled) === 0
        ? 0
        : 1
      : Number(npc.enabled);

  db.prepare(
    `UPDATE trpg_npcs
     SET name = ?, role = ?, avatar_color = ?, avatar_url = ?, personality = ?, public_bio = ?,
         secret_info = ?, trigger_mode = ?, keywords = ?, cooldown_sec = ?, enabled = ?
     WHERE id = ? AND room_id = ?`
  ).run(
    name,
    role,
    avatar_color,
    avatarUrlRaw,
    personality,
    public_bio,
    secret_info,
    trigger_mode,
    keywords,
    cooldown_sec,
    enabled,
    npcId,
    roomId
  );

  const updated = db.prepare('SELECT * FROM trpg_npcs WHERE id = ?').get(npcId);
  broadcastSyncTrigger(roomId, 'npc');
  return res.json({ npc: sanitizeNpcForViewer(updated, req.user.id, hostMode) });
});

router.delete('/rooms/:id/npcs/:npcId', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const npcId = Number(req.params.npcId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const npc = db.prepare('SELECT * FROM trpg_npcs WHERE id = ? AND room_id = ?').get(npcId, roomId);
  if (!room || !npc) return res.status(404).json({ error: 'NPC 不存在' });

  if (!isRoomHost(room, req.user) && Number(npc.creator_id) !== Number(req.user.id)) {
    return res.status(403).json({ error: '仅房主或该 NPC 创建者可删除' });
  }

  db.prepare('DELETE FROM trpg_npcs WHERE id = ? AND room_id = ?').run(npcId, roomId);
  broadcastSyncTrigger(roomId, 'npc');
  return res.json({ ok: true });
});

// ==================== 房间图片素材库 CRUD ====================
router.get('/rooms/:id/assets', (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  return res.json({ assets: loadRoomAssets(db, roomId) });
});

router.post('/rooms/:id/assets', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const kindRaw = String(req.body?.kind || 'scene').trim();
  const kind = VALID_ASSET_KINDS.has(kindRaw) ? kindRaw : 'scene';
  const title = String(req.body?.title || '').trim().slice(0, 48);
  const description = String(req.body?.description || '').trim().slice(0, 200);
  if (!title) return res.status(400).json({ error: '素材名称不能为空' });

  let imageUrl = '';
  const imageData = String(req.body?.imageData || '').trim();
  const refUrl = String(req.body?.image_url || '').trim().slice(0, 260);

  if (imageData) {
    try {
      imageUrl = saveBase64Upload(imageData, 'trpg-asset');
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  } else if (refUrl) {
    if (!isAllowedStationImageUrl(refUrl)) {
      return res.status(400).json({ error: '仅允许引用站内图片路径（/images/、/uploads/、/media/works/）' });
    }
    imageUrl = refUrl;
  } else {
    return res.status(400).json({ error: '请上传图片或选择站内图片素材' });
  }

  const info = db
    .prepare(
      `INSERT INTO trpg_assets (room_id, kind, title, description, image_url, uploader_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(roomId, kind, title, description, imageUrl, req.user.id);

  const asset = db.prepare('SELECT * FROM trpg_assets WHERE id = ?').get(info.lastInsertRowid);
  broadcastSyncTrigger(roomId, 'asset');
  return res.status(201).json({ asset });
});

router.delete('/rooms/:id/assets/:assetId', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const assetId = Number(req.params.assetId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const asset = db.prepare('SELECT * FROM trpg_assets WHERE id = ? AND room_id = ?').get(assetId, roomId);
  if (!room || !asset) return res.status(404).json({ error: '素材不存在' });

  if (!isRoomHost(room, req.user) && Number(asset.uploader_id) !== Number(req.user.id)) {
    return res.status(403).json({ error: '仅房主或素材上传者可删除' });
  }

  db.prepare('DELETE FROM trpg_assets WHERE id = ? AND room_id = ?').run(assetId, roomId);
  broadcastSyncTrigger(roomId, 'asset');
  return res.json({ ok: true });
});

export default router;
