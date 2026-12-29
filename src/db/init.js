import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './index.js';
import { config } from '../config.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function initDatabase() {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS site_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      site_title TEXT NOT NULL,
      display_name TEXT NOT NULL,
      tagline TEXT NOT NULL,
      bio TEXT NOT NULL,
      location TEXT DEFAULT '',
      email TEXT DEFAULT '',
      github_url TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      nickname TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      bio TEXT NOT NULL DEFAULT '',
      avatar_color TEXT NOT NULL DEFAULT '#00f0ff',
      profile_public INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS hero_slides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      tag TEXT NOT NULL DEFAULT 'FEATURED',
      image_url TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS guestbook (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      nickname TEXT NOT NULL,
      email TEXT DEFAULT '',
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium',
      category TEXT NOT NULL DEFAULT '日常',
      due_date TEXT DEFAULT '',
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sparks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'cyan',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT '新神经链接',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trpg_rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      room_type TEXT NOT NULL DEFAULT '剧本杀',
      synopsis TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'recruiting',
      max_players INTEGER NOT NULL DEFAULT 6,
      creator_id INTEGER,
      creator_name TEXT NOT NULL DEFAULT 'SYSTEM',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS trpg_characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      char_name TEXT NOT NULL,
      char_role TEXT NOT NULL DEFAULT '调查员',
      hp INTEGER NOT NULL DEFAULT 100,
      san INTEGER NOT NULL DEFAULT 80,
      secret_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(room_id, user_id),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trpg_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      user_id INTEGER,
      speaker TEXT NOT NULL,
      msg_type TEXT NOT NULL DEFAULT 'ic',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trpg_clues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'KP',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS site_stats (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_todos_user ON todos(user_id, completed, id DESC);
    CREATE INDEX IF NOT EXISTS idx_sparks_user ON sparks(user_id, pinned DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_msg_session ON chat_messages(session_id, id ASC);
    CREATE INDEX IF NOT EXISTS idx_trpg_logs_room ON trpg_logs(room_id, id ASC);
    CREATE INDEX IF NOT EXISTS idx_guestbook_created ON guestbook(id DESC);
  `);

  // 兼容旧版 guestbook 表增加 user_id 列
  const gbCols = db.prepare('PRAGMA table_info(guestbook)').all().map((c) => c.name);
  if (!gbCols.includes('user_id')) {
    db.exec('ALTER TABLE guestbook ADD COLUMN user_id INTEGER;');
  }

  // Sprint 1: 兼容旧版 todos 表增量迁移（看板状态、子任务、番茄钟计数）
  const todoCols = db.prepare('PRAGMA table_info(todos)').all().map((c) => c.name);
  if (!todoCols.includes('status')) {
    db.exec("ALTER TABLE todos ADD COLUMN status TEXT NOT NULL DEFAULT 'todo';");
    db.exec("UPDATE todos SET status = 'done' WHERE completed = 1;");
  }
  if (!todoCols.includes('subtasks')) {
    db.exec("ALTER TABLE todos ADD COLUMN subtasks TEXT NOT NULL DEFAULT '[]';");
  }
  if (!todoCols.includes('pomodoros')) {
    db.exec('ALTER TABLE todos ADD COLUMN pomodoros INTEGER NOT NULL DEFAULT 0;');
  }

  // Sprint 1: 兼容旧版 sparks 表增量迁移（图片附件）
  const sparkCols = db.prepare('PRAGMA table_info(sparks)').all().map((c) => c.name);
  if (!sparkCols.includes('image_url')) {
    db.exec("ALTER TABLE sparks ADD COLUMN image_url TEXT NOT NULL DEFAULT '';");
  }

  // Sprint 2: site_profile 实时状态、hero_slides 拍摄元数据、guestbook 心情与点赞
  const profileCols = db.prepare('PRAGMA table_info(site_profile)').all().map((c) => c.name);
  if (!profileCols.includes('status_text')) {
    db.exec("ALTER TABLE site_profile ADD COLUMN status_emoji TEXT NOT NULL DEFAULT '⚡';");
    db.exec("ALTER TABLE site_profile ADD COLUMN status_text TEXT NOT NULL DEFAULT '正在构建赛博空间';");
    db.exec("ALTER TABLE site_profile ADD COLUMN status_color TEXT NOT NULL DEFAULT '#00ff9d';");
  }

  const slideCols = db.prepare('PRAGMA table_info(hero_slides)').all().map((c) => c.name);
  if (!slideCols.includes('location')) {
    db.exec("ALTER TABLE hero_slides ADD COLUMN location TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE hero_slides ADD COLUMN shot_date TEXT NOT NULL DEFAULT '';");
  }

  if (!gbCols.includes('mood')) {
    db.exec("ALTER TABLE guestbook ADD COLUMN mood TEXT NOT NULL DEFAULT '👋 路过';");
    db.exec('ALTER TABLE guestbook ADD COLUMN likes INTEGER NOT NULL DEFAULT 0;');
  }

  // Sprint 3: chat_sessions 增量支持角色人设与自定义 System Prompt
  const chatSessCols = db.prepare('PRAGMA table_info(chat_sessions)').all().map((c) => c.name);
  if (!chatSessCols.includes('persona')) {
    db.exec("ALTER TABLE chat_sessions ADD COLUMN persona TEXT NOT NULL DEFAULT 'cyber';");
    db.exec("ALTER TABLE chat_sessions ADD COLUMN system_prompt TEXT NOT NULL DEFAULT '';");
  }

  // chat_messages 增量记录回复来源引擎（CLOUD · <model> / LOCAL）
  const chatMsgCols = db.prepare('PRAGMA table_info(chat_messages)').all().map((c) => c.name);
  if (!chatMsgCols.includes('engine_label')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN engine_label TEXT NOT NULL DEFAULT '';");
  }

  // Sprint 4: 剧本杀跑团多幕进度、私聊密语/暗骰、线索分类/定向、投票台表
  const roomCols = db.prepare('PRAGMA table_info(trpg_rooms)').all().map((c) => c.name);
  if (!roomCols.includes('current_act')) {
    db.exec('ALTER TABLE trpg_rooms ADD COLUMN current_act INTEGER NOT NULL DEFAULT 1;');
    db.exec(
      `ALTER TABLE trpg_rooms ADD COLUMN acts_json TEXT NOT NULL DEFAULT '["第一幕：案发封锁","第二幕：搜证调查","第三幕：圆桌质证","最终幕：投票指认与复盘"]';`
    );
  }

  const logCols = db.prepare('PRAGMA table_info(trpg_logs)').all().map((c) => c.name);
  if (!logCols.includes('is_secret')) {
    db.exec('ALTER TABLE trpg_logs ADD COLUMN is_secret INTEGER NOT NULL DEFAULT 0;');
    db.exec('ALTER TABLE trpg_logs ADD COLUMN target_user_id INTEGER;');
    db.exec("ALTER TABLE trpg_logs ADD COLUMN target_name TEXT NOT NULL DEFAULT '';");
  }

  const clueCols = db.prepare('PRAGMA table_info(trpg_clues)').all().map((c) => c.name);
  if (!clueCols.includes('category')) {
    db.exec("ALTER TABLE trpg_clues ADD COLUMN category TEXT NOT NULL DEFAULT '物证';");
    db.exec('ALTER TABLE trpg_clues ADD COLUMN target_user_id INTEGER;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS trpg_polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      question TEXT NOT NULL,
      options_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      creator_id INTEGER,
      creator_name TEXT NOT NULL DEFAULT 'KP',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trpg_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      voter_name TEXT NOT NULL,
      option_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(poll_id, user_id),
      FOREIGN KEY (poll_id) REFERENCES trpg_polls(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS guestbook_likes (
      guestbook_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      PRIMARY KEY (guestbook_id, fingerprint),
      FOREIGN KEY (guestbook_id) REFERENCES guestbook(id) ON DELETE CASCADE
    );
  `);

  // Sprint 6-8: 安全令牌版本、软删除、双向链接、留言回复、跑团技能与按幕解锁线索
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
    db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userCols.includes('profile_public')) {
    db.exec('ALTER TABLE users ADD COLUMN profile_public INTEGER NOT NULL DEFAULT 1;');
  }

  const gbColsLatest = db.prepare('PRAGMA table_info(guestbook)').all().map((c) => c.name);
  if (!gbColsLatest.includes('reply_text')) {
    db.exec("ALTER TABLE guestbook ADD COLUMN reply_text TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE guestbook ADD COLUMN reply_at TEXT NOT NULL DEFAULT '';");
    db.exec('ALTER TABLE guestbook ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }

  const todoColsLatest = db.prepare('PRAGMA table_info(todos)').all().map((c) => c.name);
  if (!todoColsLatest.includes('source_spark_id')) {
    db.exec('ALTER TABLE todos ADD COLUMN source_spark_id INTEGER DEFAULT NULL;');
    db.exec('ALTER TABLE todos ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }

  const sparkColsLatest = db.prepare('PRAGMA table_info(sparks)').all().map((c) => c.name);
  if (!sparkColsLatest.includes('linked_todo_id')) {
    db.exec('ALTER TABLE sparks ADD COLUMN linked_todo_id INTEGER DEFAULT NULL;');
    db.exec('ALTER TABLE sparks ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }
  if (!sparkColsLatest.includes('is_public')) {
    db.exec('ALTER TABLE sparks ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_sparks_public ON sparks(is_public, deleted_at, id DESC);');

  // Sprint 20: 离线灵感队列幂等去重键 client_id（按用户维度部分唯一索引）
  if (!sparkColsLatest.includes('client_id')) {
    db.exec('ALTER TABLE sparks ADD COLUMN client_id TEXT DEFAULT NULL;');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_sparks_user_client_id ON sparks(user_id, client_id) WHERE client_id IS NOT NULL;'
  );

  const chatSessColsLatest = db.prepare('PRAGMA table_info(chat_sessions)').all().map((c) => c.name);
  if (!chatSessColsLatest.includes('deleted_at')) {
    db.exec('ALTER TABLE chat_sessions ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }

  const charCols = db.prepare('PRAGMA table_info(trpg_characters)').all().map((c) => c.name);
  if (!charCols.includes('hp_max')) {
    db.exec('ALTER TABLE trpg_characters ADD COLUMN hp_max INTEGER NOT NULL DEFAULT 100;');
    db.exec('ALTER TABLE trpg_characters ADD COLUMN san_max INTEGER NOT NULL DEFAULT 80;');
    db.exec(
      `ALTER TABLE trpg_characters ADD COLUMN skills_json TEXT NOT NULL DEFAULT '{"侦查":65,"聆听":55,"说服":60,"潜行":50,"黑客":60}';`
    );
  }

  const clueColsLatest = db.prepare('PRAGMA table_info(trpg_clues)').all().map((c) => c.name);
  if (!clueColsLatest.includes('unlock_act')) {
    db.exec('ALTER TABLE trpg_clues ADD COLUMN unlock_act INTEGER NOT NULL DEFAULT 1;');
    db.exec("ALTER TABLE trpg_clues ADD COLUMN image_url TEXT NOT NULL DEFAULT '';");
    db.exec('ALTER TABLE trpg_clues ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }

  // Sprint 10: 成果展示 (WORKS ARCHIVE) 数据表、索引与增量列校验
  db.exec(`
    CREATE TABLE IF NOT EXISTS works (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK(kind IN ('image','video','model','audio','script')),
      title TEXT NOT NULL,
      subtitle_en TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      body_md TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      ai_tool TEXT NOT NULL DEFAULT '',
      gen_meta TEXT NOT NULL DEFAULT '{}',
      is_ai_generated INTEGER NOT NULL DEFAULT 1,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      duration_sec REAL NOT NULL DEFAULT 0,
      waveform_json TEXT NOT NULL DEFAULT '',
      stats_json TEXT NOT NULL DEFAULT '{}',
      visibility TEXT NOT NULL CHECK(visibility IN ('public','unlisted','private')) DEFAULT 'public',
      featured INTEGER NOT NULL DEFAULT 0,
      allow_download INTEGER NOT NULL DEFAULT 0,
      license TEXT NOT NULL DEFAULT 'CC BY-NC 4.0',
      sort_order INTEGER NOT NULL DEFAULT 100,
      views INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      source_spark_id INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      deleted_at TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS work_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('main','gallery','preview','source','thumb','poster','extra')),
      storage_name TEXT NOT NULL,
      original_name TEXT NOT NULL DEFAULT '',
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS work_likes (
      work_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(work_id, fingerprint),
      FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS work_views (
      work_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      view_day TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(work_id, fingerprint, view_day),
      FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_works_kind_deleted_vis ON works(kind, deleted_at, visibility);
    CREATE INDEX IF NOT EXISTS idx_works_featured ON works(featured);
    CREATE INDEX IF NOT EXISTS idx_works_sort_cursor ON works(deleted_at, sort_order ASC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_work_assets_work ON work_assets(work_id, sort_order ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_work_assets_storage ON work_assets(storage_name);
  `);

  const workCols = db.prepare('PRAGMA table_info(works)').all().map((c) => c.name);
  const workIncrementalCols = [
    ['summary', "TEXT NOT NULL DEFAULT ''"],
    ['body_md', "TEXT NOT NULL DEFAULT ''"],
    ['cover_url', "TEXT NOT NULL DEFAULT ''"],
    ['tags', "TEXT NOT NULL DEFAULT '[]'"],
    ['ai_tool', "TEXT NOT NULL DEFAULT ''"],
    ['gen_meta', "TEXT NOT NULL DEFAULT '{}'"],
    ['is_ai_generated', 'INTEGER NOT NULL DEFAULT 1'],
    ['width', 'INTEGER NOT NULL DEFAULT 0'],
    ['height', 'INTEGER NOT NULL DEFAULT 0'],
    ['duration_sec', 'REAL NOT NULL DEFAULT 0'],
    ['waveform_json', "TEXT NOT NULL DEFAULT ''"],
    ['stats_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['visibility', "TEXT NOT NULL DEFAULT 'public'"],
    ['featured', 'INTEGER NOT NULL DEFAULT 0'],
    ['allow_download', 'INTEGER NOT NULL DEFAULT 0'],
    ['license', "TEXT NOT NULL DEFAULT 'CC BY-NC 4.0'"],
    ['sort_order', 'INTEGER NOT NULL DEFAULT 100'],
    ['views', 'INTEGER NOT NULL DEFAULT 0'],
    ['likes', 'INTEGER NOT NULL DEFAULT 0'],
    ['source_spark_id', 'INTEGER DEFAULT NULL'],
    ['updated_at', "TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))"],
    ['deleted_at', 'TEXT DEFAULT NULL'],
  ];
  for (const [col, def] of workIncrementalCols) {
    if (!workCols.includes(col)) {
      db.exec(`ALTER TABLE works ADD COLUMN ${col} ${def};`);
    }
  }

  const assetCols = db.prepare('PRAGMA table_info(work_assets)').all().map((c) => c.name);
  const assetIncrementalCols = [
    ['original_name', "TEXT NOT NULL DEFAULT ''"],
    ['mime', "TEXT NOT NULL DEFAULT 'application/octet-stream'"],
    ['size_bytes', 'INTEGER NOT NULL DEFAULT 0'],
    ['width', 'INTEGER NOT NULL DEFAULT 0'],
    ['height', 'INTEGER NOT NULL DEFAULT 0'],
    ['sort_order', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of assetIncrementalCols) {
    if (!assetCols.includes(col)) {
      db.exec(`ALTER TABLE work_assets ADD COLUMN ${col} ${def};`);
    }
  }

  // Sprint 11: 跑团 AI KP & 多 AI NPC 扮演系统（增量列迁移 + NPC/素材库表）
  const trpgRoomColsLatest = db.prepare('PRAGMA table_info(trpg_rooms)').all().map((c) => c.name);
  const trpgRoomAiCols = [
    ['ai_kp_enabled', 'INTEGER NOT NULL DEFAULT 1'],
    ['ai_kp_mode', "TEXT NOT NULL DEFAULT 'manual'"],
    ['ai_kp_persona', "TEXT NOT NULL DEFAULT ''"],
    ['ai_kp_outline', "TEXT NOT NULL DEFAULT ''"],
    ['ai_kp_allow_act', 'INTEGER NOT NULL DEFAULT 0'],
    ['ai_auto_paused', 'INTEGER NOT NULL DEFAULT 0'],
    ['current_scene_title', "TEXT NOT NULL DEFAULT ''"],
    ['current_scene_desc', "TEXT NOT NULL DEFAULT ''"],
    ['current_scene_image', "TEXT NOT NULL DEFAULT ''"],
    ['current_scene_mood', "TEXT NOT NULL DEFAULT 'rain'"],
  ];
  for (const [col, def] of trpgRoomAiCols) {
    if (!trpgRoomColsLatest.includes(col)) {
      db.exec(`ALTER TABLE trpg_rooms ADD COLUMN ${col} ${def};`);
    }
  }

  const trpgLogColsLatest = db.prepare('PRAGMA table_info(trpg_logs)').all().map((c) => c.name);
  const trpgLogAiCols = [
    ['actor_kind', "TEXT NOT NULL DEFAULT 'human'"],
    ['actor_npc_id', 'INTEGER DEFAULT NULL'],
    ['turn_id', "TEXT NOT NULL DEFAULT ''"],
    ['meta_json', "TEXT NOT NULL DEFAULT '{}'"],
  ];
  for (const [col, def] of trpgLogAiCols) {
    if (!trpgLogColsLatest.includes(col)) {
      db.exec(`ALTER TABLE trpg_logs ADD COLUMN ${col} ${def};`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS trpg_npcs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'NPC',
      avatar_color TEXT NOT NULL DEFAULT '#b26bff',
      avatar_url TEXT NOT NULL DEFAULT '',
      personality TEXT NOT NULL DEFAULT '',
      public_bio TEXT NOT NULL DEFAULT '',
      secret_info TEXT NOT NULL DEFAULT '',
      trigger_mode TEXT NOT NULL DEFAULT 'mention' CHECK(trigger_mode IN ('mention','auto','off')),
      keywords TEXT NOT NULL DEFAULT '',
      cooldown_sec INTEGER NOT NULL DEFAULT 15,
      last_spoke_at INTEGER NOT NULL DEFAULT 0,
      creator_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trpg_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'scene' CHECK(kind IN ('scene','clue','portrait')),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL,
      uploader_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES trpg_rooms(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_trpg_npcs_room_enabled ON trpg_npcs(room_id, enabled);
    CREATE INDEX IF NOT EXISTS idx_trpg_assets_room ON trpg_assets(room_id, kind, id DESC);
  `);

  // Sprint 12: 游戏厅 (NEON ARCADE) 数据表、索引与增量列校验
  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      subtitle_en TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      description_md TEXT NOT NULL DEFAULT '',
      genre TEXT NOT NULL DEFAULT 'arcade',
      tags TEXT NOT NULL DEFAULT '[]',
      controls_json TEXT NOT NULL DEFAULT '[]',
      aspect TEXT NOT NULL DEFAULT '16:9' CHECK(aspect IN ('16:9','4:3','1:1','9:16')),
      supports_touch INTEGER NOT NULL DEFAULT 1,
      players TEXT NOT NULL DEFAULT '1',
      multiplayer_mode TEXT NOT NULL DEFAULT 'solo' CHECK(multiplayer_mode IN ('solo','local','online','both')),
      min_players INTEGER NOT NULL DEFAULT 1,
      max_players INTEGER NOT NULL DEFAULT 1,
      recommended_players INTEGER NOT NULL DEFAULT 2,
      fixed_players INTEGER NOT NULL DEFAULT 0,
      allow_bot_fill INTEGER NOT NULL DEFAULT 0,
      score_label TEXT NOT NULL DEFAULT '分数',
      score_order TEXT NOT NULL DEFAULT 'desc' CHECK(score_order IN ('desc','asc')),
      score_max INTEGER NOT NULL DEFAULT 0,
      cover_url TEXT NOT NULL DEFAULT '',
      entry_file TEXT NOT NULL DEFAULT 'index.html',
      source TEXT NOT NULL DEFAULT 'uploaded' CHECK(source IN ('builtin','uploaded')),
      current_version INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','hidden')),
      featured INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 100,
      play_count INTEGER NOT NULL DEFAULT 0,
      ai_credit TEXT NOT NULL DEFAULT 'Gemini',
      admin_edited INTEGER NOT NULL DEFAULT 0,
      achievements_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      deleted_at TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS game_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      changelog TEXT NOT NULL DEFAULT '',
      gen_prompt TEXT NOT NULL DEFAULT '',
      preview_token TEXT NOT NULL DEFAULT '',
      lint_report TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(game_id, version),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS game_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      user_id INTEGER DEFAULT NULL,
      nickname TEXT NOT NULL,
      score INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'default',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS game_saves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      game_id INTEGER NOT NULL,
      slot TEXT NOT NULL DEFAULT 'default',
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(user_id, game_id, slot),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS game_plays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      day TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(game_id, fingerprint, day),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS game_achievements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      ach_id TEXT NOT NULL,
      title TEXT NOT NULL,
      desc TEXT NOT NULL DEFAULT '',
      unlocked_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(game_id, user_id, ach_id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_games_status_deleted ON games(status, deleted_at, sort_order);
    CREATE INDEX IF NOT EXISTS idx_games_genre ON games(genre, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_game_scores_rank ON game_scores(game_id, mode, score);
    CREATE INDEX IF NOT EXISTS idx_game_versions_token ON game_versions(preview_token);
    CREATE INDEX IF NOT EXISTS idx_game_achievements_user ON game_achievements(user_id, unlocked_at DESC);
    CREATE INDEX IF NOT EXISTS idx_game_achievements_game ON game_achievements(game_id, ach_id);

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      read_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_user_read_id
      ON notifications(user_id, read_at, id DESC);

    CREATE TABLE IF NOT EXISTS client_errors (
      fingerprint TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      stack TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'window',
      route TEXT NOT NULL DEFAULT '',
      ua_family TEXT NOT NULL DEFAULT 'Other',
      count INTEGER NOT NULL DEFAULT 1,
      resolved_at TEXT DEFAULT NULL,
      first_seen TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      last_seen TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE INDEX IF NOT EXISTS idx_client_errors_last_seen
      ON client_errors(last_seen DESC);
    CREATE INDEX IF NOT EXISTS idx_client_errors_resolved_count
      ON client_errors(resolved_at, count DESC);

    CREATE TABLE IF NOT EXISTS page_views_daily (
      day TEXT NOT NULL,
      route TEXT NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      uniques INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, route)
    );

    CREATE INDEX IF NOT EXISTS idx_page_views_daily_day
      ON page_views_daily(day DESC);
  `);

  // 增量迁移兜底检查（遵循 PRAGMA table_info 模式）
  const gameCols = db.prepare('PRAGMA table_info(games)').all().map((c) => c.name);
  if (!gameCols.includes('entry_file')) {
    db.exec("ALTER TABLE games ADD COLUMN entry_file TEXT NOT NULL DEFAULT 'index.html';");
  }
  if (!gameCols.includes('ai_credit')) {
    db.exec("ALTER TABLE games ADD COLUMN ai_credit TEXT NOT NULL DEFAULT 'Gemini';");
  }
  if (!gameCols.includes('deleted_at')) {
    db.exec('ALTER TABLE games ADD COLUMN deleted_at TEXT DEFAULT NULL;');
  }

  // Sprint 15: Steam 风格商店展示增量列（英文副标与站长手工编辑防覆盖标记）
  if (!gameCols.includes('subtitle_en')) {
    db.exec("ALTER TABLE games ADD COLUMN subtitle_en TEXT NOT NULL DEFAULT '';");
  }
  if (!gameCols.includes('admin_edited')) {
    db.exec('ALTER TABLE games ADD COLUMN admin_edited INTEGER NOT NULL DEFAULT 0;');
  }
  // Sprint 18 阶段 1: 游戏可解锁成就白名单增量列
  if (!gameCols.includes('achievements_json')) {
    db.exec("ALTER TABLE games ADD COLUMN achievements_json TEXT NOT NULL DEFAULT '[]';");
  }
  // Sprint 18 阶段 3: 游戏每日挑战支持标记增量列
  if (!gameCols.includes('supports_daily')) {
    db.exec('ALTER TABLE games ADD COLUMN supports_daily INTEGER NOT NULL DEFAULT 0;');
  }

  // Sprint 13: 游戏厅 2–6 人联机开房系统增量迁移与房间三表
  const gameMpCols = [
    ['multiplayer_mode', "TEXT NOT NULL DEFAULT 'solo'"],
    ['min_players', 'INTEGER NOT NULL DEFAULT 1'],
    ['max_players', 'INTEGER NOT NULL DEFAULT 1'],
    ['recommended_players', 'INTEGER NOT NULL DEFAULT 2'],
    ['fixed_players', 'INTEGER NOT NULL DEFAULT 0'],
    ['allow_bot_fill', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of gameMpCols) {
    if (!gameCols.includes(col)) {
      db.exec(`ALTER TABLE games ADD COLUMN ${col} ${def};`);
    }
  }

  // Sprint 16: 移除旧版 games.genre 8 项固定 CHECK 约束（兼容已上线老库热迁移，应用层由 VALID_GENRES 校验并支持持续扩展）
  const gamesDdl =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'games'").get()?.sql || '';
  if (/CHECK\s*\(\s*genre\s+IN\s*\(/i.test(gamesDdl)) {
    const targetCols = [
      'id',
      'slug',
      'title',
      'subtitle_en',
      'summary',
      'description_md',
      'genre',
      'tags',
      'controls_json',
      'aspect',
      'supports_touch',
      'players',
      'multiplayer_mode',
      'min_players',
      'max_players',
      'recommended_players',
      'fixed_players',
      'allow_bot_fill',
      'score_label',
      'score_order',
      'score_max',
      'cover_url',
      'entry_file',
      'source',
      'current_version',
      'status',
      'featured',
      'sort_order',
      'play_count',
      'ai_credit',
      'admin_edited',
      'achievements_json',
      'supports_daily',
      'created_at',
      'updated_at',
      'deleted_at',
    ];
    const existingColSet = new Set(db.prepare('PRAGMA table_info(games)').all().map((c) => c.name));
    const copyCols = targetCols.filter((c) => existingColSet.has(c)).join(', ');

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE games_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          subtitle_en TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          description_md TEXT NOT NULL DEFAULT '',
          genre TEXT NOT NULL DEFAULT 'arcade',
          tags TEXT NOT NULL DEFAULT '[]',
          controls_json TEXT NOT NULL DEFAULT '[]',
          aspect TEXT NOT NULL DEFAULT '16:9' CHECK(aspect IN ('16:9','4:3','1:1','9:16')),
          supports_touch INTEGER NOT NULL DEFAULT 1,
          players TEXT NOT NULL DEFAULT '1',
          multiplayer_mode TEXT NOT NULL DEFAULT 'solo' CHECK(multiplayer_mode IN ('solo','local','online','both')),
          min_players INTEGER NOT NULL DEFAULT 1,
          max_players INTEGER NOT NULL DEFAULT 1,
          recommended_players INTEGER NOT NULL DEFAULT 2,
          fixed_players INTEGER NOT NULL DEFAULT 0,
          allow_bot_fill INTEGER NOT NULL DEFAULT 0,
          score_label TEXT NOT NULL DEFAULT '分数',
          score_order TEXT NOT NULL DEFAULT 'desc' CHECK(score_order IN ('desc','asc')),
          score_max INTEGER NOT NULL DEFAULT 0,
          cover_url TEXT NOT NULL DEFAULT '',
          entry_file TEXT NOT NULL DEFAULT 'index.html',
          source TEXT NOT NULL DEFAULT 'uploaded' CHECK(source IN ('builtin','uploaded')),
          current_version INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','hidden')),
          featured INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 100,
          play_count INTEGER NOT NULL DEFAULT 0,
          ai_credit TEXT NOT NULL DEFAULT 'Gemini',
          admin_edited INTEGER NOT NULL DEFAULT 0,
          achievements_json TEXT NOT NULL DEFAULT '[]',
          supports_daily INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
          deleted_at TEXT DEFAULT NULL
        );
        INSERT INTO games_migrated (${copyCols}) SELECT ${copyCols} FROM games;
        DROP TABLE games;
        ALTER TABLE games_migrated RENAME TO games;
        CREATE INDEX IF NOT EXISTS idx_games_status_deleted ON games(status, deleted_at, sort_order);
        CREATE INDEX IF NOT EXISTS idx_games_genre ON games(genre, deleted_at);
        COMMIT;
      `);
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS arcade_rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      game_id INTEGER NOT NULL,
      game_slug TEXT NOT NULL,
      host_user_id INTEGER NOT NULL,
      min_players INTEGER NOT NULL DEFAULT 2,
      max_players INTEGER NOT NULL DEFAULT 4,
      fixed_players INTEGER NOT NULL DEFAULT 0,
      allow_bot_fill INTEGER NOT NULL DEFAULT 0,
      is_private INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','playing','finished')),
      round_no INTEGER NOT NULL DEFAULT 0,
      target_rounds INTEGER NOT NULL DEFAULT 0,
      shuffle_seats INTEGER NOT NULL DEFAULT 0,
      series_scores_json TEXT NOT NULL DEFAULT '{}',
      public_state_json TEXT NOT NULL DEFAULT '',
      private_states_json TEXT NOT NULL DEFAULT '{}',
      state_version INTEGER NOT NULL DEFAULT 0,
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS arcade_room_seats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      seat_index INTEGER NOT NULL,
      user_id INTEGER DEFAULT NULL,
      nickname TEXT NOT NULL,
      avatar_color TEXT NOT NULL DEFAULT '#00F3FF',
      is_bot INTEGER NOT NULL DEFAULT 0,
      ready INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(room_id, seat_index),
      FOREIGN KEY (room_id) REFERENCES arcade_rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS arcade_room_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      round_no INTEGER NOT NULL DEFAULT 1,
      from_seat INTEGER NOT NULL,
      target_seat INTEGER DEFAULT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      FOREIGN KEY (room_id) REFERENCES arcade_rooms(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_arcade_room_seats_user
      ON arcade_room_seats(room_id, user_id) WHERE user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_arcade_room_events_room_seq
      ON arcade_room_events(room_id, seq);
    CREATE INDEX IF NOT EXISTS idx_arcade_rooms_status_private
      ON arcade_rooms(status, is_private, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_arcade_rooms_slug
      ON arcade_rooms(game_slug, status);
  `);

  const arcadeRoomCols = db.prepare('PRAGMA table_info(arcade_rooms)').all().map((c) => c.name);
  const arcadeRoomIncrementalCols = [
    ['target_rounds', 'INTEGER NOT NULL DEFAULT 0'],
    ['shuffle_seats', 'INTEGER NOT NULL DEFAULT 0'],
    ['series_scores_json', "TEXT NOT NULL DEFAULT '{}'"],
  ];
  for (const [col, def] of arcadeRoomIncrementalCols) {
    if (!arcadeRoomCols.includes(col)) {
      db.exec(`ALTER TABLE arcade_rooms ADD COLUMN ${col} ${def};`);
    }
  }

  // Sprint 14: 开源软件推荐 (OPEN SOURCE RADAR) 数据表、索引与增量列校验
  db.exec(`
    CREATE TABLE IF NOT EXISTS oss_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      tagline TEXT NOT NULL DEFAULT '',
      description_md TEXT NOT NULL DEFAULT '',
      repo_url TEXT NOT NULL,
      homepage_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      gallery_json TEXT NOT NULL DEFAULT '[]',
      category TEXT NOT NULL DEFAULT '开发效率',
      tags TEXT NOT NULL DEFAULT '[]',
      language TEXT NOT NULL DEFAULT '',
      license TEXT NOT NULL DEFAULT '',
      stars_count INTEGER NOT NULL DEFAULT 0,
      featured INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 100,
      views INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      deleted_at TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS oss_likes (
      project_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(project_id, fingerprint),
      FOREIGN KEY (project_id) REFERENCES oss_projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS oss_views (
      project_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      day TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      UNIQUE(project_id, fingerprint, day),
      FOREIGN KEY (project_id) REFERENCES oss_projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_oss_projects_list
      ON oss_projects(deleted_at, featured DESC, sort_order ASC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_oss_projects_cat
      ON oss_projects(category, deleted_at);
  `);

  const ossCols = db.prepare('PRAGMA table_info(oss_projects)').all().map((c) => c.name);
  const ossIncrementalCols = [
    ['tagline', "TEXT NOT NULL DEFAULT ''"],
    ['description_md', "TEXT NOT NULL DEFAULT ''"],
    ['homepage_url', "TEXT NOT NULL DEFAULT ''"],
    ['cover_url', "TEXT NOT NULL DEFAULT ''"],
    ['gallery_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['category', "TEXT NOT NULL DEFAULT '开发效率'"],
    ['tags', "TEXT NOT NULL DEFAULT '[]'"],
    ['language', "TEXT NOT NULL DEFAULT ''"],
    ['license', "TEXT NOT NULL DEFAULT ''"],
    ['stars_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['featured', 'INTEGER NOT NULL DEFAULT 0'],
    ['sort_order', 'INTEGER NOT NULL DEFAULT 100'],
    ['views', 'INTEGER NOT NULL DEFAULT 0'],
    ['likes', 'INTEGER NOT NULL DEFAULT 0'],
    ['status', "TEXT NOT NULL DEFAULT 'published'"],
    ['updated_at', "TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))"],
    ['deleted_at', 'TEXT DEFAULT NULL'],
  ];
  for (const [col, def] of ossIncrementalCols) {
    if (!ossCols.includes(col)) {
      db.exec(`ALTER TABLE oss_projects ADD COLUMN ${col} ${def};`);
    }
  }

  // NEON FOUNDRY (F0): AI 工坊草稿箱表与索引
  db.exec(`
    CREATE TABLE IF NOT EXISTS foundry_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK(kind IN ('intel_card','oss_candidate','arena_report','game_pack','lab_game','lore_entry','trpg_script','ops_report','pet_lines')),
      target TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      original_payload_json TEXT NOT NULL DEFAULT '',
      source_json TEXT NOT NULL DEFAULT '{}',
      scores_json TEXT NOT NULL DEFAULT '{}',
      dedupe_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','published')),
      reject_reason TEXT NOT NULL DEFAULT '',
      published_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      reviewed_at TEXT DEFAULT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_foundry_drafts_dedupe
      ON foundry_drafts(dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_foundry_drafts_status_kind
      ON foundry_drafts(status, kind, id DESC);
    CREATE INDEX IF NOT EXISTS idx_foundry_drafts_pubref
      ON foundry_drafts(published_ref);
  `);

  // Sprint 14: 赛博聊天室 (CYBER LOUNGE) 消息、禁言与风控审计三表
  db.exec(`
    CREATE TABLE IF NOT EXISTS lounge_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL DEFAULT 'general',
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      nickname TEXT NOT NULL,
      avatar_color TEXT NOT NULL DEFAULT '#00F3FF',
      user_role TEXT NOT NULL DEFAULT 'user',
      content TEXT NOT NULL,
      links_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
      deleted_at TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS lounge_mutes (
      user_id INTEGER PRIMARY KEY,
      muted_until INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      muted_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE TABLE IF NOT EXISTS lounge_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      snippet TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
    );

    CREATE INDEX IF NOT EXISTS idx_lounge_messages_chan
      ON lounge_messages(channel, deleted_at, id DESC);
    CREATE INDEX IF NOT EXISTS idx_lounge_audit_created
      ON lounge_audit_logs(id DESC);
  `);

  const loungeMsgCols = db.prepare('PRAGMA table_info(lounge_messages)').all().map((c) => c.name);
  const loungeMsgIncrementalCols = [
    ['channel', "TEXT NOT NULL DEFAULT 'general'"],
    ['avatar_color', "TEXT NOT NULL DEFAULT '#00F3FF'"],
    ['user_role', "TEXT NOT NULL DEFAULT 'user'"],
    ['links_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['deleted_at', 'TEXT DEFAULT NULL'],
  ];
  for (const [col, def] of loungeMsgIncrementalCols) {
    if (!loungeMsgCols.includes(col)) {
      db.exec(`ALTER TABLE lounge_messages ADD COLUMN ${col} ${def};`);
    }
  }

  // 初始化站点统计
  db.prepare(
    `INSERT OR IGNORE INTO site_stats (key, value) VALUES ('total_visits', 0)`
  ).run();

  // 迁移或初始化管理员到 users 表
  const adminUserExists = db
    .prepare('SELECT id FROM users WHERE username = ?')
    .get(config.adminUser);
  if (!adminUserExists) {
    const legacyAdmin = db
      .prepare('SELECT username, password_hash FROM admins WHERE username = ?')
      .get(config.adminUser);
    const pwdHash = legacyAdmin
      ? legacyAdmin.password_hash
      : hashPassword(config.adminPassword);
    db.prepare(
      `INSERT INTO users (username, nickname, password_hash, role, bio, avatar_color)
       VALUES (?, ?, ?, 'admin', ?, '#00f0ff')`
    ).run(
      config.adminUser,
      '夜之城主理人',
      pwdHash,
      '赛博空间构建者 // 欢迎接入神经节点'
    );
  }

  // 更新或初始化个人资料
  const profileExists = db.prepare('SELECT id FROM site_profile WHERE id = 1').get();
  if (!profileExists) {
    db.prepare(`
      INSERT INTO site_profile (id, site_title, display_name, tagline, bio, location, email, github_url)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'NEON // 个人赛博空间',
      'CYBER_HOST',
      '在霓虹与数据洪流之间，记录日常、捕捉灵感与推演未知剧情',
      '欢迎接入我的个人赛博终端。这里集成精选视觉画廊、日常待办矩阵、神经聊天助手、灵感一闪碎片墙、剧本杀跑团大厅与访客留言板。',
      'Night Sector · CN',
      'hello@example.com',
      'https://github.com'
    );
  }

  // 初始化默认精选轮播照片
  const slideCount = db.prepare('SELECT COUNT(*) AS count FROM hero_slides').get().count;
  if (slideCount === 0) {
    const ins = db.prepare(`
      INSERT INTO hero_slides (title, subtitle, tag, image_url, sort_order)
      VALUES (?, ?, ?, ?, ?)
    `);
    ins.run(
      '雨夜天台 · 霓虹天际线',
      '高空俯瞰潮湿反光的未来都会，在赛博光影里开启今晚的灵感巡航。',
      'NIGHT CITY // 01',
      '/images/hero-1.jpg',
      1
    );
    ins.run(
      '赛博终端 · 深夜创作工位',
      '雨滴敲击玻璃窗，全息界面亮起——待办、代码与脑洞都在此刻上线。',
      'NEURAL DESK // 02',
      '/images/hero-2.jpg',
      2
    );
    ins.run(
      '霓虹深巷 · 赛博漫游切片',
      '穿梭在电光青与品红交织的街角，把现实世界与平行剧本连接在一起。',
      'STREET PULSE // 03',
      '/images/hero-3.jpg',
      3
    );
  }

  // 初始化默认剧本杀 / 跑团房间
  const roomCount = db.prepare('SELECT COUNT(*) AS count FROM trpg_rooms').get().count;
  if (roomCount === 0) {
    const adminRow = db.prepare("SELECT id, nickname FROM users WHERE role = 'admin' LIMIT 1").get();
    const r1 = db
      .prepare(`
        INSERT INTO trpg_rooms (title, room_type, synopsis, status, max_players, creator_id, creator_name)
        VALUES (?, ?, ?, 'playing', 6, ?, ?)
      `)
      .run(
        '《霓虹雨夜：第七区记忆失窃案》',
        '剧本杀',
        '2089 年暴雨夜，第七区顶层义体诊所的记忆核心离奇失窃。六名各怀秘密的访客被反锁在安全屋内，黎明前必须找出真正的篡改者。',
        adminRow?.id || null,
        adminRow?.nickname || 'SYSTEM'
      );

    db.prepare(
      `INSERT INTO trpg_logs (room_id, speaker, msg_type, content) VALUES (?, 'KP 主持人', 'kp', ?)`
    ).run(
      r1.lastInsertRowid,
      '暴雨拍打着防弹落地窗，全息警戒线瞬间降下。主控台屏幕闪烁出一行血红色警告：「记忆核心已被物理拔除，安全门将在 60 分钟后重启」。各位请先亮明你们今晚出现在诊所的身份。'
    );
    db.prepare(
      `INSERT INTO trpg_clues (room_id, title, detail, author) VALUES (?, ?, ?, 'KP 主持人')`
    ).run(
      r1.lastInsertRowid,
      '线索 #01：碎裂的神经芯片',
      '在吧台下方发现半枚烧焦的民用级神经接口芯片，残留时间戳显示为 22:17，正是停电前 3 分钟。'
    );
    db.prepare(
      `INSERT INTO trpg_clues (room_id, title, detail, author) VALUES (?, ?, ?, 'KP 主持人')`
    ).run(
      r1.lastInsertRowid,
      '线索 #02：异常门禁记录',
      '电梯日志显示 22:15 有人使用临时访客卡进入了顶层，但监控画面在同一秒被一段 5 秒循环录像覆盖。'
    );

    const r2 = db
      .prepare(`
        INSERT INTO trpg_rooms (title, room_type, synopsis, status, max_players, creator_id, creator_name)
        VALUES (?, ?, ?, 'recruiting', 5, ?, ?)
      `)
      .run(
        '《深渊频段：失联的轨道空间站》',
        '跑团 TRPG',
        '近地轨道科考站“赫尔墨斯-4”在接收一段未知低频信号后彻底失联。小队成员携带有限补给登舱调查，任何一次理智检定都可能改变结局。',
        adminRow?.id || null,
        adminRow?.nickname || 'SYSTEM'
      );

    db.prepare(
      `INSERT INTO trpg_logs (room_id, speaker, msg_type, content) VALUES (?, 'KP 主持人', 'kp', ?)`
    ).run(
      r2.lastInsertRowid,
      '对接气闸缓缓开启，失重舱内漂浮着淡蓝色冷却液微粒。远处的通讯终端里传来规律的“滴——滴——”声。请各位创建角色后，尝试投掷一次 1d100 进行侦查检定。'
    );
  }

  // 为站长初始化两条示例待办与灵感，登录后立马有内容
  const adminRow = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (adminRow) {
    const todoCount = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ?').get(adminRow.id).c;
    if (todoCount === 0) {
      db.prepare(
        `INSERT INTO todos (user_id, title, note, priority, category, due_date) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(adminRow.id, '上传我的第一组个人精选照片', '在个人主页顶部点击「管理轮播」上传本地图片', 'high', '建站', '今天');
      db.prepare(
        `INSERT INTO todos (user_id, title, note, priority, category, due_date) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(adminRow.id, '体验剧本杀跑团掷骰与线索推理', '前往「剧本杀跑团」板块加入房间并创建角色', 'medium', '娱乐', '本周');
    }

    const sparkCount = db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ?').get(adminRow.id).c;
    if (sparkCount === 0) {
      db.prepare(
        `INSERT INTO sparks (user_id, content, tags, color, pinned) VALUES (?, ?, ?, ?, 1)`
      ).run(adminRow.id, '把每一次突如其来的脑洞都丢进「灵感一闪」，有价值的点子一键转成日常待办执行！', '效率,脑洞', 'cyan');
      db.prepare(
        `INSERT INTO sparks (user_id, content, tags, color, pinned) VALUES (?, ?, ?, ?, 0)`
      ).run(adminRow.id, '下周末可以和朋友开一局赛博朋克主题的原创短剧本杀，背景就定在雨夜地下城。', '剧本杀,创意', 'magenta');
    }
  }

  // 初始化留言板
  const msgCount = db.prepare('SELECT COUNT(*) AS count FROM guestbook').get().count;
  if (msgCount === 0) {
    db.prepare(
      `INSERT INTO guestbook (nickname, email, message) VALUES (?, '', ?)`
    ).run(
      'CYBER_BOT',
      '欢迎接入赛博空间！顶部精选画廊支持切换与自定义上传，下方随时留下你的访客信号。'
    );
  }

  return db;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  initDatabase();
  console.log('Database initialized successfully:', config.dbPath);
}
