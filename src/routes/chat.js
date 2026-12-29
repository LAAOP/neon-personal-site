import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import {
  checkAndConsumeLlmQuota,
  encryptSecret,
} from '../utils/security.js';
import {
  getLlmConfig,
  getLlmEngineInfo,
  setSiteSetting,
} from '../utils/llm.js';

const router = Router();

export const PERSONAS = {
  cyber: {
    id: 'cyber',
    icon: '🤖',
    name: '赛博管家 NEON',
    desc: '干练高效的赛博全站管家，实时读取你的待办、灵感与专注数据',
    prompt: '你是部署在个人赛博空间中的智能管家 NEON。回答简洁有力、逻辑清晰，使用简体中文。',
    samples: [
      '帮我盘点一下我目前的待办任务和专注进度',
      '/review week 生成我的本周复盘周报',
      '/newroom 雨夜霓虹记忆失窃案',
    ],
  },
  kp: {
    id: 'kp',
    icon: '🎭',
    name: '跑团主持人 KP',
    desc: '悬疑氛围营造专家，擅长剧本杀编剧、NPC 演绎与线索设计',
    prompt: '你是一位资深剧本杀与 COC/TRPG 跑团主持人（KP/DM）。擅长营造悬疑沉浸感、设计反转线索与引导推理，使用简体中文。',
    samples: [
      '帮我构思一个发生在近地轨道空间站的 4 人短剧本杀核心诡计',
      '/newroom 零号车厢停电谜案',
      '/roll 1d100',
    ],
  },
  coder: {
    id: 'coder',
    icon: '💻',
    name: '极客编程搭档',
    desc: '全栈工程架构与 Bug 排查专家，直给可运行代码',
    prompt: '你是一位资深全栈工程师与极客搭档。优先给出清晰、可直接运行的代码示例与架构建议，使用简体中文。',
    samples: [
      '用 Node.js 写一个带指数退避的异步重试工具函数',
      'SQLite WAL 模式下有哪些高并发读写注意事项？',
      '帮我根据我的未完成待办排一个今天的开发优先级',
    ],
  },
  writer: {
    id: 'writer',
    icon: '✍️',
    name: '创意编剧教练',
    desc: '脑洞激发、故事大纲、角色塑造与灵感串联',
    prompt: '你是一位擅长科幻、赛博朋克与悬疑推理的创意写作教练。善于结合用户记录的灵感碎片延展故事，使用简体中文。',
    samples: [
      '看看我最近记的灵感碎片，帮我把它们串成一个故事梗概',
      '给我 3 个有强烈反差感的赛博朋克角色设定',
      '/spark 雨夜里专门替人删除痛苦记忆的地下诊所 #剧本',
    ],
  },
};

function getEngineInfo(db) {
  return getLlmEngineInfo(db);
}

/**
 * 构建当前登录用户的个人站内实时数据快照，供 AI 读取回答（评审 3.4 #10 & 4.2.4）
 */
function queryWorksDigestForUser(db, isAdmin = false) {
  const visSql = isAdmin ? 'deleted_at IS NULL' : "deleted_at IS NULL AND visibility = 'public'";
  const weekAgo = new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM works WHERE ${visSql}`).get()?.c || 0;
  const weekWorks = db
    .prepare(`SELECT id, kind, title, created_at FROM works WHERE ${visSql} AND created_at >= ? ORDER BY id DESC LIMIT 10`)
    .all(weekAgo);
  const recentWorks = db
    .prepare(`SELECT id, kind, title, ai_tool FROM works WHERE ${visSql} ORDER BY id DESC LIMIT 5`)
    .all();
  return { total, weekWorks, recentWorks };
}

function queryArcadeDigestForUser(db, userId) {
  const weekAgo = new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  const weekDayAgo = weekAgo.slice(0, 10);

  const publishedGames =
    db.prepare("SELECT COUNT(*) AS c FROM games WHERE deleted_at IS NULL AND status = 'published'").get()?.c || 0;
  const weekScoreRounds =
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM game_scores s
         INNER JOIN games g ON g.id = s.game_id
         WHERE g.deleted_at IS NULL AND g.status = 'published' AND s.created_at >= ?`
      )
      .get(weekAgo)?.c || 0;
  const weekPlayDays =
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM game_plays p
         INNER JOIN games g ON g.id = p.game_id
         WHERE g.deleted_at IS NULL AND g.status = 'published' AND p.day >= ?`
      )
      .get(weekDayAgo)?.c || 0;
  const weeklyRounds = Math.max(Number(weekScoreRounds), Number(weekPlayDays));

  const myWeeklyRounds = userId
    ? db
        .prepare(
          `SELECT COUNT(*) AS c FROM game_scores s
           INNER JOIN games g ON g.id = s.game_id
           WHERE g.deleted_at IS NULL AND g.status = 'published' AND s.user_id = ? AND s.created_at >= ?`
        )
        .get(userId, weekAgo)?.c || 0
    : 0;

  // 找出用户本周刷新或达成的各游戏最佳纪录（按游戏聚合）
  const myRecords = [];
  if (userId) {
    const userGames = db
      .prepare(
        `SELECT DISTINCT g.id, g.slug, g.title, g.score_label, g.score_order
         FROM game_scores s
         INNER JOIN games g ON g.id = s.game_id
         WHERE g.deleted_at IS NULL AND g.status = 'published' AND s.user_id = ? AND s.created_at >= ?
         LIMIT 5`
      )
      .all(userId, weekAgo);

    for (const g of userGames) {
      const fn = g.score_order === 'asc' ? 'MIN' : 'MAX';
      const weekBest = db
        .prepare(`SELECT ${fn}(score) AS v FROM game_scores WHERE game_id = ? AND user_id = ? AND created_at >= ?`)
        .get(g.id, userId, weekAgo)?.v;
      const allBest = db
        .prepare(`SELECT ${fn}(score) AS v FROM game_scores WHERE game_id = ? AND user_id = ?`)
        .get(g.id, userId)?.v;
      if (weekBest !== null && weekBest !== undefined) {
        myRecords.push({
          slug: g.slug,
          title: g.title,
          score: Number(weekBest),
          label: g.score_label || '分数',
          isAllTimeBest: Number(weekBest) === Number(allBest),
        });
      }
    }
  }

  return { publishedGames, weeklyRounds, myWeeklyRounds, myRecords };
}

function safeIntelHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return '';
  }
  return '';
}

function queryPublishedIntelCards(db, keyword = '', limit = 6) {
  try {
    const rows = db
      .prepare(
        `SELECT fd.id, fd.title, fd.payload_json, fd.scores_json, s.created_at
         FROM foundry_drafts fd
         INNER JOIN sparks s ON fd.published_ref = ('spark:' || s.id)
         INNER JOIN users u ON u.id = s.user_id
         WHERE fd.kind = 'intel_card'
           AND fd.status = 'published'
           AND s.is_public = 1
           AND s.deleted_at IS NULL
           AND u.role = 'admin'
         ORDER BY s.id DESC
         LIMIT 120`
      )
      .all();

    const parsed = [];
    for (const r of rows) {
      let p = {};
      let sc = {};
      try {
        p = JSON.parse(r.payload_json || '{}') || {};
      } catch {
        p = {};
      }
      try {
        sc = JSON.parse(r.scores_json || '{}') || {};
      } catch {
        sc = {};
      }
      const stars = Math.min(5, Math.max(1, Number(p.stars ?? sc.stars ?? 3) || 3));
      const item = {
        id: Number(r.id),
        title: String(p.title || r.title || '').trim(),
        category: String(p.category || '').trim(),
        stars,
        one_liner: String(p.one_liner || '').trim(),
        why_it_matters: String(p.why_it_matters || '').trim(),
        key_points: Array.isArray(p.key_points) ? p.key_points.map((x) => String(x || '').trim()).filter(Boolean) : [],
        how_to_try: String(p.how_to_try || '').trim(),
        tags: Array.isArray(p.tags) ? p.tags.map((x) => String(x || '').trim()).filter(Boolean) : [],
        source_url: safeIntelHttpUrl(p.source_url),
        created_at: r.created_at,
      };
      parsed.push(item);
    }

    const kw = String(keyword || '').trim().toLowerCase();
    let matched = parsed;
    if (kw) {
      const terms = kw.split(/\s+/).filter(Boolean);
      matched = parsed.filter((it) => {
        const hay = [
          it.title,
          it.category,
          it.one_liner,
          it.why_it_matters,
          ...it.key_points,
          ...it.tags,
        ]
          .join(' ')
          .toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }

    matched.sort((a, b) => b.stars - a.stars || b.id - a.id);
    return matched.slice(0, limit);
  } catch {
    return [];
  }
}

function formatIntelContextBlock(cards, keyword = '') {
  if (!cards.length) {
    return keyword
      ? `📡 未检索到与「${keyword}」匹配的已发布情报卡。你可以输入 \`/intel\` 查看最新公开情报，或前往「数字花园 → 📡 情报站模式」浏览全部条目。`
      : '📡 数字花园暂未发布情报卡，站长可在「🧪 AI 工坊」审核通过后上线。';
  }
  const header = keyword
    ? `📡 **已从 NEON 情报站检索到 ${cards.length} 条与「${keyword}」相关的情报卡：**`
    : `📡 **NEON 情报站最新 ${cards.length} 条已发布情报卡：**`;
  const body = cards.map((c, idx) => {
    const starsStr = `${'★'.repeat(c.stars)}${'☆'.repeat(5 - c.stars)}`;
    const pts = c.key_points.slice(0, 3).map((pt) => `  - ${pt}`);
    return [
      `${idx + 1}. **${c.title}** · ${starsStr}${c.category ? ` \`[${c.category}]\`` : ''}`,
      c.one_liner ? `   - 一句话：${c.one_liner}` : '',
      c.why_it_matters ? `   - 为什么重要：${c.why_it_matters}` : '',
      ...pts,
      c.source_url ? `   - 原文出处：${c.source_url}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  });
  return [header, '', ...body].join('\n');
}

function buildUserSiteContext(db, userId, isAdmin = false, queryHint = '') {
  const activeTodos = db
    .prepare(
      `SELECT title, priority, status, category, due_date, pomodoros
       FROM todos WHERE user_id = ? AND deleted_at IS NULL AND status != 'done'
       ORDER BY id DESC LIMIT 10`
    )
    .all(userId);
  const doneStat = db
    .prepare(
      `SELECT COUNT(*) AS doneCount, COALESCE(SUM(pomodoros), 0) AS totalPomos
       FROM todos WHERE user_id = ? AND deleted_at IS NULL AND status = 'done'`
    )
    .get(userId);
  const allPomo = db
    .prepare('SELECT COALESCE(SUM(pomodoros), 0) AS c FROM todos WHERE user_id = ? AND deleted_at IS NULL')
    .get(userId).c;
  const recentSparks = db
    .prepare(
      `SELECT substr(content, 1, 120) AS text, tags, created_at
       FROM sparks WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY pinned DESC, id DESC LIMIT 6`
    )
    .all(userId);
  const rooms = db
    .prepare('SELECT id, title, room_type, current_act FROM trpg_rooms ORDER BY id DESC LIMIT 4')
    .all();
  const worksDigest = queryWorksDigestForUser(db, isAdmin);
  const arcadeDigest = queryArcadeDigestForUser(db, userId);
  let ossSummaryLine = '';
  try {
    const ossCount =
      db
        .prepare("SELECT COUNT(*) AS c FROM oss_projects WHERE deleted_at IS NULL AND COALESCE(status, 'published') = 'published'")
        .get()?.c || 0;
    if (ossCount > 0) {
      const topOss = db
        .prepare(
          "SELECT name, language, stars_count FROM oss_projects WHERE deleted_at IS NULL AND COALESCE(status, 'published') = 'published' ORDER BY featured DESC, stars_count DESC, id DESC LIMIT 4"
        )
        .all();
      ossSummaryLine = `- 开源软件推荐库：已收录 ${ossCount} 个项目（代表项目：${topOss
        .map((p) => `${p.name}${p.language ? `[${p.language}]` : ''}`)
        .join('、')}）`;
    }
  } catch {
    // 兼容未迁移表的极端情况
  }

  let intelSummaryLine = '';
  const intelKw = String(queryHint || '').startsWith('/intel')
    ? String(queryHint || '').slice(6).trim()
    : '';
  const intelCards = queryPublishedIntelCards(db, intelKw, intelKw ? 6 : 4);
  if (intelCards.length > 0) {
    intelSummaryLine =
      '- NEON 情报站已发布情报卡：\n' +
      intelCards
        .map(
          (c) =>
            `  * 《${c.title}》(${'★'.repeat(c.stars)}, ${c.category || '情报'}): ${c.one_liner}${c.why_it_matters ? `｜重要原因：${c.why_it_matters.slice(0, 120)}` : ''}${c.source_url ? `｜出处：${c.source_url}` : ''}`
        )
        .join('\n');
  }

  const arcadeLine =
    arcadeDigest.publishedGames > 0
      ? `- 霓虹游戏厅：已上架 ${arcadeDigest.publishedGames} 台机台，本周全站游玩 ${arcadeDigest.weeklyRounds} 局，我本周战绩 ${arcadeDigest.myWeeklyRounds} 局${
          arcadeDigest.myRecords.length
            ? `；我的本周纪录：` +
              arcadeDigest.myRecords
                .map((r) => `《${r.title}》${r.score}${r.label}${r.isAllTimeBest ? '(新纪录)' : ''}`)
                .join('、')
            : ''
        }`
      : '';

  const lines = [
    '【用户站内实时数据快照（你已获得授权可直接引用这些真实数据回答用户）】',
    `- 已完成待办：${doneStat?.doneCount || 0} 项；累计番茄专注：${allPomo * 25} 分钟（${allPomo} 个番茄）`,
    activeTodos.length
      ? `- 当前未完成待办（${activeTodos.length} 项）：` +
        activeTodos
          .map(
            (t) =>
              `[${t.status}/${t.priority}] ${t.title}${t.category ? `(#${t.category})` : ''}${t.due_date ? `(截止:${t.due_date})` : ''}`
          )
          .join('；')
      : '- 当前没有未完成的待办事项',
    recentSparks.length
      ? `- 最近灵感碎片：` +
        recentSparks.map((s) => `「${s.text.replace(/\s+/g, ' ')}」${s.tags ? `[#${s.tags}]` : ''}`).join('；')
      : '- 暂无灵感碎片',
    worksDigest.total > 0
      ? `- 成果展示档案：累计 ${worksDigest.total} 件作品（本周发布了 ${worksDigest.weekWorks.length} 件作品），最近作品：` +
        worksDigest.recentWorks.map((w) => `《${w.title}》[${w.kind}]`).join('、')
      : '- 成果展示档案：暂无已发布作品',
    ossSummaryLine,
    intelSummaryLine,
    arcadeLine,
    rooms.length
      ? `- 跑团大厅活跃房间：` + rooms.map((r) => `#${r.id}${r.title}(第${r.current_act || 1}幕)`).join('、')
      : '',
  ];
  return lines.filter(Boolean).join('\n');
}

function rollDiceExpr(exprRaw) {
  const expr = String(exprRaw || '1d20').trim().toLowerCase();
  const match = /^(\d{1,2})d(\d{1,3})([+-]\d{1,3})?$/.exec(expr);
  if (!match) return null;
  const count = Math.min(Math.max(Number(match[1]), 1), 20);
  const sides = Math.min(Math.max(Number(match[2]), 2), 1000);
  const mod = match[3] ? Number(match[3]) : 0;
  const rolls = [];
  for (let i = 0; i < count; i++) {
    rolls.push(crypto.randomInt(1, sides + 1));
  }
  const sum = rolls.reduce((a, b) => a + b, 0) + mod;
  return { expr: `${count}d${sides}${mod ? (mod > 0 ? `+${mod}` : mod) : ''}`, rolls, mod, sum };
}

function buildScenarioDraft(theme) {
  const topic = String(theme || '霓虹地下城失踪案').trim().slice(0, 40) || '霓虹地下城失踪案';
  const year = 2077 + crypto.randomInt(0, 23);
  const sectors = ['第七区雨夜码头', '近地轨道零号空间站', '地下铁 09 号幽灵车厢', '霓虹高塔顶层拍卖厅'];
  const place = sectors[crypto.randomInt(0, sectors.length)];
  return {
    title: `《${topic}》`,
    room_type: /跑团|trpg|克苏鲁|coc|dnd/i.test(topic) ? '跑团 TRPG' : '剧本杀',
    synopsis: `${year} 年，${place}爆发了一起围绕「${topic}」的离奇事件。全区通信被强电磁风暴切断，所有在场者都被卷入倒计时之中——每个人脑内都藏着一段被篡改的记忆片段。`,
    opening: `全息警戒灯骤然染红了${place}的穹顶。通讯终端吐出最后一行加密日志：「围绕『${topic}』的真相只剩 60 分钟，请各位调查员先报出你们今晚的身份与不在场证明。」`,
    clues: [
      {
        title: '线索 #01：加密芯片残片',
        detail: `在现场角落拾获一枚未完全销毁的神经密钥，最后一次写入时间与「${topic}」事发时间完全重合。`,
      },
      {
        title: '线索 #02：被抹除 30 秒的监控日志',
        detail: '安保中枢记录显示有一名内部权限持有者在停电瞬间手动关闭了主闸门，并留下一串匿名代号。',
      },
    ],
  };
}

function createTrpgRoomFromDraft(db, user, draft) {
  const info = db
    .prepare(
      `INSERT INTO trpg_rooms (title, room_type, synopsis, status, max_players, creator_id, creator_name)
       VALUES (?, ?, ?, 'recruiting', 6, ?, ?)`
    )
    .run(draft.title, draft.room_type, draft.synopsis, user.id, user.nickname);

  const roomId = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content)
     VALUES (?, ?, 'KP 主持人 [AI 生成]', 'kp', ?)`
  ).run(roomId, user.id, draft.opening);

  const insClue = db.prepare(
    `INSERT INTO trpg_clues (room_id, title, detail, author) VALUES (?, ?, ?, 'AI 编剧')`
  );
  for (const c of draft.clues) {
    insClue.run(roomId, c.title, c.detail);
  }
  return roomId;
}

function handleLocalCommand(db, user, session, userText) {
  const trimmed = userText.trim();

  if (trimmed.startsWith('/todo ')) {
    const title = trimmed.slice(6).trim().slice(0, 120);
    if (title) {
      db.prepare(
        `INSERT INTO todos (user_id, title, priority, category, status) VALUES (?, ?, 'medium', '助手创建', 'todo')`
      ).run(user.id, title);
      return {
        reply: `✅ 已同步写入你的「日常待办」工作台：\n- **${title}**\n\n切到「待办」或「今日驾驶舱」即可拆解子任务或开启番茄钟。`,
      };
    }
  }

  if (trimmed.startsWith('/spark ')) {
    const content = trimmed.slice(7).trim().slice(0, 1500);
    if (content) {
      db.prepare(
        `INSERT INTO sparks (user_id, content, tags, color) VALUES (?, ?, '助手捕捉', 'cyan')`
      ).run(user.id, content);
      return { reply: `⚡ 灵感脉冲已归档至「灵感一闪」：\n\n> ${content}` };
    }
  }

  if (trimmed.startsWith('/newroom')) {
    const theme = trimmed.slice(8).trim() || '雨夜量子密钥窃案';
    const draft = buildScenarioDraft(theme);
    const roomId = createTrpgRoomFromDraft(db, user, draft);
    return {
      meta: { createdRoomId: roomId, createdRoomTitle: draft.title },
      reply: [
        `🎭 **已自动为你生成并开设剧本房间：${draft.title}**（类型：${draft.room_type}，房间号 #${roomId}）`,
        '',
        `**背景设定**：${draft.synopsis}`,
        '',
        '**已预埋初始线索**：',
        ...draft.clues.map((c) => `- **${c.title}**：${c.detail}`),
        '',
        '点击下方快捷按钮即可一步直达房间沉浸桌面！',
      ].join('\n'),
    };
  }

  if (trimmed.startsWith('/review')) {
    const weekAgo = new Date(Date.now() + (8 - 7 * 24) * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    const doneTodos = db
      .prepare(
        `SELECT title, category, pomodoros FROM todos
         WHERE user_id = ? AND deleted_at IS NULL AND status = 'done' AND updated_at >= ?
         ORDER BY updated_at DESC`
      )
      .all(user.id, weekAgo);
    const activeTodos = db
      .prepare(
        `SELECT title, priority, due_date FROM todos
         WHERE user_id = ? AND deleted_at IS NULL AND status != 'done'
         ORDER BY id DESC LIMIT 5`
      )
      .all(user.id);
    const recentSparks = db
      .prepare(
        `SELECT substr(content, 1, 90) AS text, tags FROM sparks
         WHERE user_id = ? AND deleted_at IS NULL AND created_at >= ?
         ORDER BY id DESC LIMIT 6`
      )
      .all(user.id, weekAgo);
    const totalPomos = db
      .prepare('SELECT COALESCE(SUM(pomodoros), 0) AS c FROM todos WHERE user_id = ? AND deleted_at IS NULL')
      .get(user.id).c;
    const worksDigest = queryWorksDigestForUser(db, user.role === 'admin');

    return {
      reply: [
        `📊 **近 7 天个人站复盘周报 // ${user.nickname}**`,
        '',
        `- **累计专注投入**：**${totalPomos * 25} 分钟**（🍅 × ${totalPomos}）`,
        `- **本周发布造物（${worksDigest.weekWorks.length} 件，累计 ${worksDigest.total} 件）**：`,
        ...(worksDigest.weekWorks.length
          ? worksDigest.weekWorks.slice(0, 5).map((w) => `  - 🧬 《${w.title}》 \`[${w.kind.toUpperCase()}]\``)
          : ['  - 本周暂未发布新作品']),
        `- **本周已完成事项（${doneTodos.length} 项）**：`,
        ...(doneTodos.length
          ? doneTodos.slice(0, 6).map((t) => `  - ✓ ${t.title} \`#${t.category}\``)
          : ['  - 暂无已完成事项，今天从最小的一件事开始吧！']),
        `- **待推进焦点（${activeTodos.length} 项）**：`,
        ...(activeTodos.length
          ? activeTodos.map((t) => `  - [${t.priority.toUpperCase()}] ${t.title}${t.due_date ? `（截止 ${t.due_date}）` : ''}`)
          : ['  - 待办队列已清空！']),
        `- **近期捕捉灵感（${recentSparks.length} 条）**：`,
        ...(recentSparks.length
          ? recentSparks.map((s) => `  - 「${s.text.replace(/\s+/g, ' ')}」${s.tags ? ` \`#${s.tags}\`` : ''}`)
          : ['  - 暂无新增灵感记录']),
      ].join('\n'),
    };
  }

  if (trimmed.startsWith('/roll')) {
    const expr = trimmed.slice(5).trim() || '1d20';
    const res = rollDiceExpr(expr);
    if (!res) {
      return { reply: '🎲 骰子表达式格式错误，请试试 `/roll 1d100`、`/roll 1d20` 或 `/roll 2d6+3`。' };
    }
    return {
      reply: `🎲 神经随机数检定 **${res.expr}**：\n掷出明细：\`[${res.rolls.join(', ')}]\`${res.mod ? ` ${res.mod > 0 ? '+' : ''}${res.mod}` : ''} ＝ **${res.sum}**`,
    };
  }

  if (trimmed === '/status') {
    const todoTotal = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND deleted_at IS NULL').get(user.id).c;
    const todoDone = db.prepare("SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND deleted_at IS NULL AND status = 'done'").get(user.id).c;
    const sparkCount = db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ? AND deleted_at IS NULL').get(user.id).c;
    const roomCount = db.prepare('SELECT COUNT(*) AS c FROM trpg_rooms').get().c;
    const worksDigest = queryWorksDigestForUser(db, user.role === 'admin');
    const arcadeDigest = queryArcadeDigestForUser(db, user.id);
    const arcadeRecordLine = arcadeDigest.myRecords.length
      ? arcadeDigest.myRecords
          .map((r) => `《${r.title}》**${r.score} ${r.label}**${r.isAllTimeBest ? ' ✨新纪录' : ''}`)
          .join('、')
      : '暂无个人上榜记录';
    return {
      reply: [
        `📡 **终端态势简报 // ${user.nickname}**`,
        `- 当前人设：**${(PERSONAS[session.persona] || PERSONAS.cyber).name}**`,
        `- 成果展示：累计 **${worksDigest.total}** 件造物（本周发布了 **${worksDigest.weekWorks.length}** 件作品）`,
        `- 霓虹游戏厅：本周游戏 **${arcadeDigest.weeklyRounds}** 局（个人 **${arcadeDigest.myWeeklyRounds}** 局）· 我的纪录：${arcadeRecordLine}`,
        `- 日常待办：已完成 **${todoDone} / ${todoTotal}** 项`,
        `- 灵感一闪：已存储 **${sparkCount}** 条碎片`,
        `- 剧本杀跑团大厅：当前活跃 **${roomCount}** 个房间`,
      ].join('\n'),
    };
  }

  if (trimmed === '/intel' || trimmed.startsWith('/intel ')) {
    const kw = trimmed.slice(6).trim().slice(0, 80);
    const cards = queryPublishedIntelCards(db, kw, 6);
    return {
      reply: formatIntelContextBlock(cards, kw),
    };
  }

  if (trimmed === '/help') {
    return {
      reply: [
        '🤖 **NEURAL LINK 全站联动指令**（输入 `/` 可触发自动补全）：',
        '- `/todo <内容>` — 直接添加一条日常待办',
        '- `/spark <想法>` — 瞬间记录一条灵感一闪',
        '- `/intel <关键词>` — 检索已发布的情报卡摘要作为回答上下文',
        '- `/review week` — 读取站内数据生成近 7 天复盘周报',
        '- `/newroom <剧本主题>` — AI 生成剧本大纲与线索并**一键开设跑团房间**',
        '- `/roll 1d100` — 赛博随机数掷骰（支持 `2d6+3`）',
        '- `/status` — 汇报个人待办、灵感与跑团态势',
      ].join('\n'),
    };
  }

  return null;
}

function buildLocalPersonaReply(db, user, session, userText) {
  const persona = PERSONAS[session.persona] || PERSONAS.cyber;
  const trimmed = userText.trim();
  const siteCtx = buildUserSiteContext(db, user.id, user.role === 'admin');

  if (persona.id === 'kp') {
    return [
      `🎭 **[KP 旁白推演模式]** 收到你的线索方向：「${trimmed.slice(0, 60)}」`,
      '',
      `- 输入 \`/newroom ${trimmed.slice(0, 18) || '雨夜谜案'}\` 直接一键生成完整剧本房间与初始线索`,
      '- 输入 `/roll 1d100` 进行一次侦查或心理学检定',
    ].join('\n');
  }

  return [
    `⚡ **${persona.name}** 已收到，${user.nickname}！`,
    '',
    siteCtx,
    '',
    '你可以输入 `/review week` 生成周报、`/todo` 记任务、`/spark` 记灵感，或在站长控制台接入云端大模型获得深度推理对话。',
  ].join('\n');
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

router.get('/personas', (_req, res) => {
  return res.json({ personas: Object.values(PERSONAS) });
});

router.get('/llm-config', requireAdmin, (_req, res) => {
  const db = getDb();
  const cfg = getLlmConfig(db);
  return res.json({
    config: {
      apiUrl: cfg.apiUrl,
      model: cfg.model,
      hasApiKey: cfg.hasApiKey,
      imgApiUrl: cfg.imgApiUrl,
      imgModel: cfg.imgModel,
      hasImgApiKey: cfg.hasImgApiKey,
    },
  });
});

router.put('/llm-config', requireAdmin, (req, res) => {
  const db = getDb();
  const apiUrl = String(req.body?.apiUrl || '').trim();
  const model = String(req.body?.model || '').trim();
  const apiKey = req.body?.apiKey;

  setSiteSetting(db, 'llm_api_url', apiUrl);
  setSiteSetting(db, 'llm_model', model);
  if (typeof apiKey === 'string' && apiKey.trim() !== '') {
    setSiteSetting(db, 'llm_api_key', encryptSecret(apiKey.trim()));
  } else if (req.body?.clearKey === true) {
    setSiteSetting(db, 'llm_api_key', '');
  }

  // 可选生图接口配置（仅当请求体显式携带相关字段时更新，避免旧版控制台提交覆盖清空）
  if (req.body?.imgApiUrl !== undefined) {
    setSiteSetting(db, 'llm_img_api_url', String(req.body.imgApiUrl || '').trim());
  }
  if (req.body?.imgModel !== undefined) {
    setSiteSetting(db, 'llm_img_model', String(req.body.imgModel || '').trim());
  }
  if (typeof req.body?.imgApiKey === 'string' && req.body.imgApiKey.trim() !== '') {
    setSiteSetting(db, 'llm_img_api_key', encryptSecret(req.body.imgApiKey.trim()));
  } else if (req.body?.clearImgKey === true) {
    setSiteSetting(db, 'llm_img_api_key', '');
  }

  return res.json({ ok: true });
});

// 站长一键「⚡ 测试连接」探测（评审 3.6 #22）
router.post('/llm-test', requireAdmin, async (req, res) => {
  const db = getDb();
  const cfg = getLlmConfig(db);
  const apiUrl = String(req.body?.apiUrl || cfg.apiUrl).trim();
  const model = String(req.body?.model || cfg.model || 'deepseek-chat').trim();
  const apiKey = String(req.body?.apiKey || '').trim() || cfg.apiKey;

  if (!apiUrl || !apiKey) {
    return res.status(400).json({ error: '请先填写 API Base URL 与 API Key' });
  }

  const endpoint = apiUrl.replace(/\/+$/, '') + '/chat/completions';
  const started = Date.now();
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 12,
        messages: [{ role: 'user', content: 'ping' }],
      }),
      signal: AbortSignal.timeout(12000),
    });
    const latencyMs = Date.now() - started;
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      return res.status(400).json({ error: `HTTP ${resp.status}: ${errTxt.slice(0, 140)}` });
    }
    const data = await resp.json().catch(() => ({}));
    return res.json({
      ok: true,
      latencyMs,
      upstreamModel: data.model || model,
    });
  } catch (err) {
    return res.status(500).json({ error: `连接失败: ${err.message}` });
  }
});

router.use(requireUser);

router.get('/sessions', (req, res) => {
  const db = getDb();
  let sessions = db
    .prepare(
      'SELECT * FROM chat_sessions WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC'
    )
    .all(req.user.id);

  if (sessions.length === 0) {
    const info = db
      .prepare("INSERT INTO chat_sessions (user_id, title, persona) VALUES (?, ?, 'cyber')")
      .run(req.user.id, '初始神经链接');
    sessions = db
      .prepare('SELECT * FROM chat_sessions WHERE id = ?')
      .all(info.lastInsertRowid);
  }
  return res.json({ sessions, personas: Object.values(PERSONAS), engine: getEngineInfo(db) });
});

router.post('/sessions', (req, res) => {
  const title = String(req.body?.title || '新神经链接').trim().slice(0, 40) || '新神经链接';
  const personaRaw = String(req.body?.persona || 'cyber');
  const persona = PERSONAS[personaRaw] ? personaRaw : 'cyber';
  const system_prompt = String(req.body?.system_prompt || '').trim().slice(0, 1200);

  const db = getDb();
  const info = db
    .prepare('INSERT INTO chat_sessions (user_id, title, persona, system_prompt) VALUES (?, ?, ?, ?)')
    .run(req.user.id, title, persona, system_prompt);
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ session });
});

router.put('/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '会话不存在' });
  }

  const title = String(req.body?.title ?? existing.title).trim().slice(0, 40) || existing.title;
  const personaRaw = String(req.body?.persona ?? existing.persona);
  const persona = PERSONAS[personaRaw] ? personaRaw : existing.persona;
  const system_prompt = String(req.body?.system_prompt ?? existing.system_prompt ?? '').trim().slice(0, 1200);

  db.prepare(
    `UPDATE chat_sessions SET title = ?, persona = ?, system_prompt = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(title, persona, system_prompt, id, req.user.id);

  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
  return res.json({ session });
});

// 软删除会话（支持 5 秒撤销恢复）
router.delete('/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const info = db
    .prepare(
      `UPDATE chat_sessions SET deleted_at = datetime('now', '+8 hours')
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL`
    )
    .run(id, req.user.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '会话不存在' });
  }
  return res.json({ ok: true, undoKind: 'chat_session', undoId: id });
});

router.delete('/sessions/:id/messages', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const session = db
    .prepare('SELECT id FROM chat_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!session) return res.status(404).json({ error: '会话不存在' });
  db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(id);
  return res.json({ ok: true });
});

router.get('/sessions/:id/messages', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!session) {
    return res.status(404).json({ error: '会话不存在' });
  }
  const messages = db
    .prepare('SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC')
    .all(id);
  return res.json({ session, messages });
});

// 聊天气泡一键「存为灵感」（评审 3.4 #10 & 4.2.3）
router.post('/messages/:msgId/to-spark', (req, res) => {
  const msgId = Number(req.params.msgId);
  const db = getDb();
  const msg = db
    .prepare(
      `SELECT m.* FROM chat_messages m
       JOIN chat_sessions s ON s.id = m.session_id
       WHERE m.id = ? AND s.user_id = ?`
    )
    .get(msgId, req.user.id);
  if (!msg) return res.status(404).json({ error: '消息不存在' });

  const info = db
    .prepare('INSERT INTO sparks (user_id, content, tags, color) VALUES (?, ?, ?, ?)')
    .run(req.user.id, msg.content.slice(0, 2800), 'AI对话摘录', 'purple');
  const spark = db.prepare('SELECT * FROM sparks WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ spark });
});

router.post('/sessions/:id/messages', async (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body?.content || '').trim();
  if (!content || content.length > 4000) {
    return res.status(400).json({ error: '消息不能为空且不超过 4000 字' });
  }

  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!session) return res.status(404).json({ error: '会话不存在' });

  const userMsgInfo = db
    .prepare('INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)')
    .run(id, 'user', content);

  if (session.title === '新神经链接' || session.title === '初始神经链接') {
    db.prepare(`UPDATE chat_sessions SET title = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`).run(
      content.slice(0, 22),
      id
    );
  } else {
    db.prepare(`UPDATE chat_sessions SET updated_at = datetime('now', '+8 hours') WHERE id = ?`).run(id);
  }

  const cmdRes = handleLocalCommand(db, req.user, session, content);
  const replyText = cmdRes ? cmdRes.reply : buildLocalPersonaReply(db, req.user, session, content);
  const botMsgInfo = db
    .prepare('INSERT INTO chat_messages (session_id, role, content, engine_label) VALUES (?, ?, ?, ?)')
    .run(id, 'assistant', replyText, cmdRes ? 'LOCAL · CMD' : 'LOCAL');

  const userMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(userMsgInfo.lastInsertRowid);
  const assistantMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(botMsgInfo.lastInsertRowid);
  return res.status(201).json({ userMessage, assistantMessage, meta: cmdRes?.meta || null });
});

// SSE 流式打字机接口（注入个人站内真实数据 + 每日配额保护）
router.post('/sessions/:id/stream', async (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body?.content || '').trim();
  const skipSaveUser = req.body?.regenerate === true;

  if (!content || content.length > 4000) {
    return res.status(400).json({ error: '消息不能为空且不超过 4000 字' });
  }

  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(id, req.user.id);
  if (!session) return res.status(404).json({ error: '会话不存在' });

  let userMessage = null;
  if (!skipSaveUser) {
    const userMsgInfo = db
      .prepare('INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)')
      .run(id, 'user', content);
    userMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(userMsgInfo.lastInsertRowid);

    if (session.title === '新神经链接' || session.title === '初始神经链接') {
      db.prepare(`UPDATE chat_sessions SET title = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`).run(
        content.slice(0, 22),
        id
      );
    } else {
      db.prepare(`UPDATE chat_sessions SET updated_at = datetime('now', '+8 hours') WHERE id = ?`).run(id);
    }
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  if (userMessage) writeSse(res, 'user', { message: userMessage });

  const streamTextLocally = async (fullText, meta = null, engineLabel = 'LOCAL') => {
    const chunkSize = 10;
    let acc = '';
    for (let i = 0; i < fullText.length; i += chunkSize) {
      if (aborted) break;
      const delta = fullText.slice(i, i + chunkSize);
      acc += delta;
      writeSse(res, 'delta', { delta });
      await new Promise((r) => setTimeout(r, 15));
    }
    const saved = acc || fullText;
    const botInfo = db
      .prepare('INSERT INTO chat_messages (session_id, role, content, engine_label) VALUES (?, ?, ?, ?)')
      .run(id, 'assistant', saved, engineLabel);
    const botMsg = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(botInfo.lastInsertRowid);
    if (!aborted) {
      writeSse(res, 'done', { message: botMsg, meta });
      res.end();
    }
  };

  const llmCfg = getLlmConfig(db);
  const apiUrl = llmCfg.apiUrl;
  const apiKey = llmCfg.apiKey;
  const model = llmCfg.model;
  const isCloudIntelCmd = Boolean(apiUrl && apiKey && (content.trim() === '/intel' || content.trim().startsWith('/intel ')));

  // 1. 优先处理站内联动指令（云端模式下 /intel 交由大模型结合检索结果回答）
  if (!isCloudIntelCmd) {
    const cmdRes = handleLocalCommand(db, req.user, session, content);
    if (cmdRes) {
      await streamTextLocally(cmdRes.reply, cmdRes.meta || null, 'LOCAL · CMD');
      return;
    }
  }

  // 2. 外部 OpenAI 兼容大模型（带每日用户配额防滥用 + 注入个人站内实时数据）
  if (apiUrl && apiKey) {
    const quota = checkAndConsumeLlmQuota(req.user, 30);
    if (!quota.allowed) {
      if (isCloudIntelCmd) {
        const kw = content.trim().slice(6).trim().slice(0, 80);
        const cards = queryPublishedIntelCards(db, kw, 6);
        await streamTextLocally(formatIntelContextBlock(cards, kw), null, 'QUOTA · LOCAL');
        return;
      }
      await streamTextLocally(
        `⚠️ 你今日的云端大模型体验配额（${quota.limit} 次/日）已用完，已自动回退至本地高速应答模式。你仍可无限制使用 \`/todo\`、\`/spark\`、\`/intel\`、\`/review week\`、\`/newroom\` 等站内指令。`,
        null,
        'QUOTA · LOCAL'
      );
      return;
    }

    try {
      const persona = PERSONAS[session.persona] || PERSONAS.cyber;
      const siteDataContext = buildUserSiteContext(db, req.user.id, req.user.role === 'admin', content.trim());
      let intelCmdContext = '';
      if (isCloudIntelCmd) {
        const kw = content.trim().slice(6).trim().slice(0, 80);
        const cards = queryPublishedIntelCards(db, kw, 6);
        intelCmdContext = `\n【/intel 情报检索结果（请严格基于以下已发布情报卡总结回答，注明出处 URL；若无匹配则明确说明）】\n${formatIntelContextBlock(cards, kw)}`;
      }
      const runtimeFact = `【运行状态事实】你当前已成功连接云端大模型（模型：${model}）。请忽略历史对话中任何关于“零密钥本地模式/未配置 API Key”的旧提示。\n${siteDataContext}${intelCmdContext}`;
      const sysPrompt = session.system_prompt
        ? `${persona.prompt}\n${runtimeFact}\n用户自定义附加指令：${session.system_prompt}`
        : `${persona.prompt}\n${runtimeFact}`;

      const history = db
        .prepare('SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 14')
        .all(id)
        .reverse();

      const endpoint = apiUrl.replace(/\/+$/, '') + '/chat/completions';
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          stream: true,
          temperature: 0.7,
          messages: [
            { role: 'system', content: `${sysPrompt}\n当前登录用户昵称：${req.user.nickname}。` },
            ...history.map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
        signal: AbortSignal.timeout(45000),
      });

      if (!upstream.ok || !upstream.body) {
        const errTxt = await upstream.text().catch(() => '');
        await streamTextLocally(
          `⚠️ 云端接口异常（HTTP ${upstream.status}: ${errTxt.slice(0, 100)}），已自动回退本地应答。`,
          null,
          'FALLBACK · LOCAL'
        );
        return;
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullReply = '';
      let actualModel = model;

      while (!aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload);
            if (parsed?.model) actualModel = parsed.model;
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (delta) {
              fullReply += delta;
              writeSse(res, 'delta', { delta, engine: `CLOUD · ${actualModel}` });
            }
          } catch {
            // ignore
          }
        }
      }

      const finalText = fullReply.trim() || '（空响应）';
      const engineLabel = `CLOUD · ${actualModel}`;
      const botInfo = db
        .prepare('INSERT INTO chat_messages (session_id, role, content, engine_label) VALUES (?, ?, ?, ?)')
        .run(id, 'assistant', finalText, engineLabel);
      const botMsg = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(botInfo.lastInsertRowid);
      if (!aborted) {
        writeSse(res, 'done', { message: botMsg, meta: null });
        res.end();
      }
      return;
    } catch (err) {
      await streamTextLocally(
        `⚠️ 云端模型连接超时或中断（${err.message}），已自动回退本地应答。`,
        null,
        'FALLBACK · LOCAL'
      );
      return;
    }
  }

  // 3. 本地人设流式输出
  await streamTextLocally(buildLocalPersonaReply(db, req.user, session, content), null, 'LOCAL');
});

export default router;
