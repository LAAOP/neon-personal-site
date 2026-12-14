import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();
const DEFAULT_ACTS = ['第一幕：案发封锁', '第二幕：搜证调查', '第三幕：圆桌质证', '最终幕：投票指认与复盘'];
const VALID_CLUE_CATS = new Set(['物证', '口供', '监控', '密档']);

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

function hydrateRoom(row) {
  if (!row) return null;
  const acts = parseActs(row.acts_json);
  const current_act = Math.min(Math.max(Number(row.current_act || 1), 1), acts.length);
  return { ...row, acts, current_act };
}

function isRoomHost(room, user) {
  if (!user) return false;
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

router.get('/rooms', (_req, res) => {
  const db = getDb();
  const rooms = db
    .prepare(
      `SELECT r.*,
              (SELECT COUNT(*) FROM trpg_characters c WHERE c.room_id = r.id) AS player_count,
              (SELECT COUNT(*) FROM trpg_logs l WHERE l.room_id = r.id AND l.is_secret = 0) AS log_count
       FROM trpg_rooms r
       ORDER BY r.id DESC`
    )
    .all()
    .map(hydrateRoom);
  return res.json({ rooms });
});

router.post('/rooms', requireUser, (req, res) => {
  const title = String(req.body?.title || '').trim();
  const room_type = String(req.body?.room_type || '剧本杀').trim().slice(0, 20);
  const synopsis = String(req.body?.synopsis || '').trim().slice(0, 600);
  const max_players = Math.min(Math.max(Number.parseInt(req.body?.max_players || '6', 10) || 6, 2), 16);
  const acts = Array.isArray(req.body?.acts) && req.body.acts.length >= 2
    ? req.body.acts.slice(0, 8).map((s) => String(s).trim().slice(0, 28)).filter(Boolean)
    : DEFAULT_ACTS;

  if (!title || title.length > 60) {
    return res.status(400).json({ error: '剧本/房间名称必填且不超过 60 字' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO trpg_rooms (title, room_type, synopsis, status, max_players, creator_id, creator_name, current_act, acts_json)
       VALUES (?, ?, ?, 'recruiting', ?, ?, ?, 1, ?)`
    )
    .run(title, room_type, synopsis, max_players, req.user.id, req.user.nickname, JSON.stringify(acts));

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
     VALUES (?, ?, ?, 'kp', ?, 0)`
  ).run(
    info.lastInsertRowid,
    req.user.id,
    `${req.user.nickname} (房主/KP)`,
    `房间「${title}」已创建，当前处于【${acts[0]}】！欢迎各位玩家创建角色卡并加入推演。`
  );

  const room = hydrateRoom(db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(info.lastInsertRowid));
  return res.status(201).json({ room });
});

router.get('/rooms/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const rawRoom = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!rawRoom) {
    return res.status(404).json({ error: '房间不存在' });
  }
  const room = hydrateRoom(rawRoom);
  const uid = req.user?.id || -1;
  const hostMode = isRoomHost(room, req.user);

  const characters = db
    .prepare(
      `SELECT c.id, c.room_id, c.user_id, c.char_name, c.char_role, c.hp, c.san,
              CASE WHEN c.user_id = ? OR ? = 1 THEN c.secret_note ELSE '' END AS secret_note,
              u.nickname AS player_nickname, u.avatar_color
       FROM trpg_characters c
       JOIN users u ON u.id = c.user_id
       WHERE c.room_id = ?
       ORDER BY c.id ASC`
    )
    .all(uid, hostMode ? 1 : 0, id);

  // 严格过滤密语与暗骰：仅公开内容 OR 发送者本人 OR 指定接收者 OR 房主/KP 可见
  const afterId = Number.parseInt(req.query.after || '0', 10) || 0;
  let logs;
  if (hostMode) {
    logs = afterId > 0
      ? db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 120').all(id, afterId)
      : db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? ORDER BY id DESC LIMIT 100').all(id).reverse();
  } else {
    logs = afterId > 0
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

  // 线索过滤：公开线索 OR 定向发给自己的密档 OR 房主可见
  const clues = hostMode
    ? db.prepare('SELECT * FROM trpg_clues WHERE room_id = ? ORDER BY id DESC').all(id)
    : db
        .prepare(
          'SELECT * FROM trpg_clues WHERE room_id = ? AND (target_user_id IS NULL OR target_user_id = ?) ORDER BY id DESC'
        )
        .all(id, uid);

  const polls = loadRoomPolls(db, id, req.user?.id || null);

  return res.json({ room, characters, logs, clues, polls, isHost: hostMode });
});

// 推进 / 切换幕次（仅房主或管理员）
router.put('/rooms/:id/act', requireUser, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const rawRoom = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!rawRoom) return res.status(404).json({ error: '房间不存在' });
  if (!isRoomHost(rawRoom, req.user)) {
    return res.status(403).json({ error: '仅房主或管理员可推进剧本幕次' });
  }

  const acts = Array.isArray(req.body?.acts) && req.body.acts.length >= 2
    ? req.body.acts.slice(0, 8).map((s) => String(s).trim().slice(0, 28)).filter(Boolean)
    : parseActs(rawRoom.acts_json);
  const actNum = Math.min(Math.max(Number.parseInt(req.body?.act || rawRoom.current_act, 10) || 1, 1), acts.length);

  db.prepare('UPDATE trpg_rooms SET current_act = ?, acts_json = ? WHERE id = ?').run(
    actNum,
    JSON.stringify(acts),
    id
  );

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
     VALUES (?, ?, 'SYSTEM // 场控', 'system', ?, 0)`
  ).run(id, req.user.id, `🎬 剧情推进至【${acts[actNum - 1]}】！请各位调查员注意新的时间线与行动目标。`);

  const room = hydrateRoom(db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id));
  return res.json({ room });
});

// 创建 / 编辑角色卡
router.post('/rooms/:id/character', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const char_name = String(req.body?.char_name || '').trim().slice(0, 32);
  const char_role = String(req.body?.char_role || '调查员').trim().slice(0, 32);
  const hp = Math.min(Math.max(Number.parseInt(req.body?.hp ?? 100, 10) || 100, 0), 999);
  const san = Math.min(Math.max(Number.parseInt(req.body?.san ?? 80, 10) || 80, 0), 999);
  const secret_note = String(req.body?.secret_note || '').trim().slice(0, 400);

  if (!char_name) return res.status(400).json({ error: '角色名称不能为空' });

  const existing = db
    .prepare('SELECT id FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);

  if (existing) {
    db.prepare(
      'UPDATE trpg_characters SET char_name = ?, char_role = ?, hp = ?, san = ?, secret_note = ? WHERE id = ?'
    ).run(char_name, char_role, hp, san, secret_note, existing.id);
  } else {
    db.prepare(
      `INSERT INTO trpg_characters (room_id, user_id, char_name, char_role, hp, san, secret_note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(roomId, req.user.id, char_name, char_role, hp, san, secret_note);

    db.prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
    ).run(roomId, req.user.id, `玩家 ${req.user.nickname} 化身【${char_name} · ${char_role}】加入了战局。`);
  }

  const character = db
    .prepare('SELECT * FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  return res.json({ character });
});

// 快捷增减 HP / SAN 状态
router.patch('/rooms/:id/character/stats', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const char = db
    .prepare('SELECT * FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  if (!char) return res.status(404).json({ error: '请先创建本局角色卡' });

  const hpDelta = Number.parseInt(req.body?.hpDelta || '0', 10) || 0;
  const sanDelta = Number.parseInt(req.body?.sanDelta || '0', 10) || 0;
  const nextHp = Math.min(Math.max(char.hp + hpDelta, 0), 999);
  const nextSan = Math.min(Math.max(char.san + sanDelta, 0), 999);

  db.prepare('UPDATE trpg_characters SET hp = ?, san = ? WHERE id = ?').run(nextHp, nextSan, char.id);

  const changes = [];
  if (hpDelta !== 0) changes.push(`HP ${hpDelta > 0 ? '+' : ''}${hpDelta} → ${nextHp}`);
  if (sanDelta !== 0) changes.push(`SAN ${sanDelta > 0 ? '+' : ''}${sanDelta} → ${nextSan}`);
  const sanAlert = nextSan <= 20 && sanDelta < 0 ? ' ⚠️【理智濒临崩溃！】' : '';

  if (changes.length) {
    db.prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
    ).run(roomId, req.user.id, `🩺 【${char.char_name}】状态变化：${changes.join('，')}${sanAlert}`);
  }

  const updated = db.prepare('SELECT * FROM trpg_characters WHERE id = ?').get(char.id);
  return res.json({ character: updated });
});

// 发言（支持全员公开 IC/OOC/KP 与 私聊密语 Whisper）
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
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(roomId, req.user.id, speaker, msg_type, content, is_secret, target_user_id, target_name);

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ log });
});

// 掷骰（支持公开掷骰 + 🕵️ 真·暗骰 Secret Roll）
router.post('/rooms/:id/roll', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) return res.status(404).json({ error: '房间不存在' });

  const exprRaw = String(req.body?.expr || '1d100').trim().toLowerCase();
  const reason = String(req.body?.reason || '').trim().slice(0, 40);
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

  let badge = '';
  if (count === 1 && sides === 100) {
    if (total <= 5) badge = ' ✨【大成功】';
    else if (total >= 96) badge = ' 💀【大失败】';
  } else if (count === 1 && sides === 20) {
    if (rolls[0] === 20) badge = ' ✨【大成功 NAT 20】';
    else if (rolls[0] === 1) badge = ' 💀【大失败 NAT 1】';
  }

  const char = db
    .prepare('SELECT char_name FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  const baseSpeaker = char ? char.char_name : req.user.nickname;
  const speaker = isSecret ? `${baseSpeaker} [🕵️ 暗骰 · 仅本人与KP可见]` : baseSpeaker;
  const modText = mod ? (mod > 0 ? `+${mod}` : `${mod}`) : '';
  const text = `${isSecret ? '🕵️ 暗骰 ' : '🎲 '}${reason ? `[${reason}] ` : ''}${count}d${sides}${modText} → [${rolls.join(', ')}]${modText} = ${total}${badge}`;

  const info = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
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
  return res.status(201).json({ log, result: { rolls, mod, total, secret: isSecret } });
});

// 线索板新增（支持分类 + 定向私密线索）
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

  if (!title || !detail) {
    return res.status(400).json({ error: '线索标题与内容不能为空' });
  }

  const info = db
    .prepare(
      'INSERT INTO trpg_clues (room_id, title, detail, category, target_user_id, author) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(roomId, title, detail, category, targetUserId, req.user.nickname);

  if (targetUserId) {
    db.prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name)
       VALUES (?, ?, 'SYSTEM // 密档分发', 'whisper', ?, 1, ?, '指定玩家')`
    ).run(roomId, req.user.id, `🔒 你收到了一份定向私密线索：【${title}】(${category})，请在线索板查看。`, targetUserId);
  } else {
    db.prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
       VALUES (?, ?, 'SYSTEM', 'system', ?, 0)`
    ).run(roomId, req.user.id, `🔎 新公开线索 [${category}]：【${title}】（由 ${req.user.nickname} 提交）`);
  }

  const clue = db.prepare('SELECT * FROM trpg_clues WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ clue });
});

router.delete('/rooms/:id/clues/:clueId', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const clueId = Number(req.params.clueId);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  const clue = db.prepare('SELECT * FROM trpg_clues WHERE id = ? AND room_id = ?').get(clueId, roomId);
  if (!room || !clue) return res.status(404).json({ error: '线索不存在' });
  if (!isRoomHost(room, req.user) && clue.author !== req.user.nickname) {
    return res.status(403).json({ error: '仅房主或线索提交者可删除' });
  }
  db.prepare('DELETE FROM trpg_clues WHERE id = ?').run(clueId);
  return res.json({ ok: true });
});

// ==================== 投票系统（凶手指认 / 抉择投票） ====================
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

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
     VALUES (?, ?, 'SYSTEM // 投票台', 'system', ?, 0)`
  ).run(roomId, req.user.id, `🗳️ ${req.user.nickname} 发起了投票：【${question}】（选项：${options.join(' / ')}）`);

  const polls = loadRoomPolls(db, roomId, req.user.id);
  const poll = polls.find((p) => p.id === Number(info.lastInsertRowid));
  return res.status(201).json({ poll });
});

router.post('/rooms/:id/polls/:pollId/vote', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const pollId = Number(req.params.pollId);
  const optionIndex = Number.parseInt(req.body?.option_index, 10);
  const db = getDb();

  const poll = db
    .prepare('SELECT * FROM trpg_polls WHERE id = ? AND room_id = ?')
    .get(pollId, roomId);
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

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret)
     VALUES (?, ?, 'SYSTEM // 投票公示', 'kp', ?, 0)`
  ).run(roomId, req.user.id, `🏁 投票【${hydrated.question}】已封盘！最终结果：${summaryText}`);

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

export default router;
