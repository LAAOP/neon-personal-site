import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();

router.get('/rooms', (_req, res) => {
  const db = getDb();
  const rooms = db
    .prepare(
      `SELECT r.*,
              (SELECT COUNT(*) FROM trpg_characters c WHERE c.room_id = r.id) AS player_count,
              (SELECT COUNT(*) FROM trpg_logs l WHERE l.room_id = r.id) AS log_count
       FROM trpg_rooms r
       ORDER BY r.id DESC`
    )
    .all();
  return res.json({ rooms });
});

router.post('/rooms', requireUser, (req, res) => {
  const title = String(req.body?.title || '').trim();
  const room_type = String(req.body?.room_type || '剧本杀').trim().slice(0, 20);
  const synopsis = String(req.body?.synopsis || '').trim().slice(0, 600);
  const max_players = Math.min(Math.max(Number.parseInt(req.body?.max_players || '6', 10) || 6, 2), 16);

  if (!title || title.length > 60) {
    return res.status(400).json({ error: '剧本/房间名称必填且不超过 60 字' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO trpg_rooms (title, room_type, synopsis, status, max_players, creator_id, creator_name)
       VALUES (?, ?, ?, 'recruiting', ?, ?, ?)`
    )
    .run(title, room_type, synopsis, max_players, req.user.id, req.user.nickname);

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content)
     VALUES (?, ?, ?, 'kp', ?)`
  ).run(
    info.lastInsertRowid,
    req.user.id,
    `${req.user.nickname} (房主/KP)`,
    `房间「${title}」已创建！欢迎各位玩家创建角色卡并加入推演。`
  );

  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ room });
});

router.get('/rooms/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(id);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }

  const characters = db
    .prepare(
      `SELECT c.id, c.room_id, c.user_id, c.char_name, c.char_role, c.hp, c.san,
              CASE WHEN c.user_id = ? THEN c.secret_note ELSE '' END AS secret_note,
              u.nickname AS player_nickname, u.avatar_color
       FROM trpg_characters c
       JOIN users u ON u.id = c.user_id
       WHERE c.room_id = ?
       ORDER BY c.id ASC`
    )
    .all(req.user?.id || -1, id);

  const afterId = Number.parseInt(req.query.after || '0', 10) || 0;
  const logs = afterId > 0
    ? db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 100').all(id, afterId)
    : db.prepare('SELECT * FROM trpg_logs WHERE room_id = ? ORDER BY id DESC LIMIT 80').all(id).reverse();

  const clues = db
    .prepare('SELECT * FROM trpg_clues WHERE room_id = ? ORDER BY id DESC')
    .all(id);

  return res.json({ room, characters, logs, clues });
});

router.post('/rooms/:id/character', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }

  const char_name = String(req.body?.char_name || '').trim().slice(0, 32);
  const char_role = String(req.body?.char_role || '调查员').trim().slice(0, 32);
  const hp = Math.min(Math.max(Number.parseInt(req.body?.hp ?? 100, 10) || 100, 0), 999);
  const san = Math.min(Math.max(Number.parseInt(req.body?.san ?? 80, 10) || 80, 0), 999);
  const secret_note = String(req.body?.secret_note || '').trim().slice(0, 400);

  if (!char_name) {
    return res.status(400).json({ error: '角色名称不能为空' });
  }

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
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content)
       VALUES (?, ?, 'SYSTEM', 'system', ?)`
    ).run(roomId, req.user.id, `玩家 ${req.user.nickname} 化身【${char_name} · ${char_role}】加入了战局。`);
  }

  const character = db
    .prepare('SELECT * FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);
  return res.json({ character });
});

router.post('/rooms/:id/logs', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }

  const content = String(req.body?.content || '').trim();
  const typeRaw = String(req.body?.msg_type || 'ic').toLowerCase();
  const msg_type = ['ic', 'ooc', 'kp'].includes(typeRaw) ? typeRaw : 'ic';

  if (!content || content.length > 1000) {
    return res.status(400).json({ error: '发言内容不能为空且不超过 1000 字' });
  }

  const char = db
    .prepare('SELECT char_name, char_role FROM trpg_characters WHERE room_id = ? AND user_id = ?')
    .get(roomId, req.user.id);

  let speaker = req.user.nickname;
  if (msg_type === 'ic' && char) {
    speaker = `${char.char_name} (${char.char_role})`;
  } else if (msg_type === 'kp') {
    speaker = `${req.user.nickname} [KP/DM]`;
  }

  const info = db
    .prepare(
      'INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content) VALUES (?, ?, ?, ?, ?)'
    )
    .run(roomId, req.user.id, speaker, msg_type, content);

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ log });
});

router.post('/rooms/:id/roll', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }

  const exprRaw = String(req.body?.expr || '1d100').trim().toLowerCase();
  const reason = String(req.body?.reason || '').trim().slice(0, 40);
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
  const speaker = char ? char.char_name : req.user.nickname;
  const modText = mod ? (mod > 0 ? `+${mod}` : `${mod}`) : '';
  const text = `🎲 ${reason ? `[${reason}] ` : ''}掷骰 ${count}d${sides}${modText} → [${rolls.join(', ')}]${modText} = ${total}${badge}`;

  const info = db
    .prepare(
      `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content)
       VALUES (?, ?, ?, 'roll', ?)`
    )
    .run(roomId, req.user.id, speaker, text);

  const log = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ log, result: { rolls, mod, total } });
});

router.post('/rooms/:id/clues', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT id FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }

  const title = String(req.body?.title || '').trim().slice(0, 60);
  const detail = String(req.body?.detail || '').trim().slice(0, 600);
  if (!title || !detail) {
    return res.status(400).json({ error: '线索标题与内容不能为空' });
  }

  const info = db
    .prepare('INSERT INTO trpg_clues (room_id, title, detail, author) VALUES (?, ?, ?, ?)')
    .run(roomId, title, detail, req.user.nickname);

  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content)
     VALUES (?, ?, 'SYSTEM', 'system', ?)`
  ).run(roomId, req.user.id, `🔎 新线索已公开：【${title}】（由 ${req.user.nickname} 提交）`);

  const clue = db.prepare('SELECT * FROM trpg_clues WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ clue });
});

router.delete('/rooms/:id', requireUser, (req, res) => {
  const roomId = Number(req.params.id);
  const db = getDb();
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(roomId);
  if (!room) {
    return res.status(404).json({ error: '房间不存在' });
  }
  if (room.creator_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: '仅房主或管理员可删除房间' });
  }
  db.prepare('DELETE FROM trpg_rooms WHERE id = ?').run(roomId);
  return res.json({ ok: true });
});

export default router;
