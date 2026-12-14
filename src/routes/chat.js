import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';

const router = Router();

export const PERSONAS = {
  cyber: {
    id: 'cyber',
    icon: '🤖',
    name: '赛博管家 NEON',
    desc: '干练高效的赛博全站管家，精通待办、灵感与跑团指令联动',
    prompt: '你是部署在赛博朋克个人网站中的智能管家 NEON。回答简洁有力、逻辑清晰，略带赛博科技质感，使用简体中文。',
  },
  kp: {
    id: 'kp',
    icon: '🎭',
    name: '跑团主持人 KP',
    desc: '悬疑氛围营造专家，擅长剧本杀编剧、NPC 演绎与线索设计',
    prompt: '你是一位经验丰富的剧本杀与 COC/TRPG 跑团主持人（KP/DM）。擅长营造悬疑沉浸感、描写环境细节、设计反转线索与引导玩家推理，使用简体中文。',
  },
  coder: {
    id: 'coder',
    icon: '💻',
    name: '极客编程搭档',
    desc: '全栈工程架构与 Bug 排查专家，直给可运行代码',
    prompt: '你是一位资深全栈工程师与极客搭档。优先给出清晰、可直接运行的代码示例与架构建议，避免冗长客套，使用简体中文。',
  },
  writer: {
    id: 'writer',
    icon: '✍️',
    name: '创意编剧教练',
    desc: '脑洞激发、故事大纲、角色塑造与赛博世界观构建',
    prompt: '你是一位擅长科幻、赛博朋克与悬疑推理的创意写作教练。帮助用户拓展灵感碎片、打磨人物弧光和剧情冲突，使用简体中文。',
  },
};

function getSetting(db, key) {
  return db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key)?.value || '';
}

function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value || ''));
}

function getEngineInfo(db) {
  const apiUrl = getSetting(db, 'llm_api_url');
  const apiKey = getSetting(db, 'llm_api_key');
  const model = getSetting(db, 'llm_model') || 'gpt-4o-mini';
  if (apiUrl && apiKey) {
    return { mode: 'cloud', model, label: `CLOUD · ${model}` };
  }
  return { mode: 'local', model: 'local-engine', label: 'LOCAL MODE' };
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
        reply: `✅ 已同步写入你的「日常待办」工作台：\n- **${title}**\n\n切到「日常待办」即可拆解子任务或绑定番茄专注钟。`,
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
        '点击下方快捷按钮即可直接跃迁到「剧本杀跑团」大厅开始推演！',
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
    const todoTotal = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ?').get(user.id).c;
    const todoDone = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND completed = 1').get(user.id).c;
    const sparkCount = db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ?').get(user.id).c;
    const roomCount = db.prepare('SELECT COUNT(*) AS c FROM trpg_rooms').get().c;
    return {
      reply: [
        `📡 **终端态势简报 // ${user.nickname}**`,
        `- 当前人设：**${(PERSONAS[session.persona] || PERSONAS.cyber).name}**`,
        `- 日常待办：已完成 **${todoDone} / ${todoTotal}** 项`,
        `- 灵感一闪：已存储 **${sparkCount}** 条碎片`,
        `- 剧本杀跑团大厅：当前活跃 **${roomCount}** 个房间`,
      ].join('\n'),
    };
  }

  if (trimmed === '/help') {
    return {
      reply: [
        '🤖 **NEURAL LINK 全站联动指令**：',
        '- `/todo <内容>` — 直接添加一条日常待办',
        '- `/spark <想法>` — 瞬间记录一条灵感一闪',
        '- `/newroom <剧本主题>` — AI 生成剧本大纲与线索并**一键开设跑团房间**',
        '- `/roll 1d100` — 赛博随机数掷骰（支持 `2d6+3`）',
        '- `/status` — 汇报个人待办、灵感与跑团态势',
      ].join('\n'),
    };
  }

  return null;
}

function buildLocalPersonaReply(user, session, userText) {
  const persona = PERSONAS[session.persona] || PERSONAS.cyber;
  const trimmed = userText.trim();

  if (persona.id === 'kp') {
    return [
      `🎭 **[KP 旁白推演模式]** 收到你的线索方向：「${trimmed.slice(0, 60)}」`,
      '',
      '雨幕压低了霓虹穹顶的光线。你可以用以下方式继续推进这场推演：',
      `- 输入 \`/newroom ${trimmed.slice(0, 18) || '雨夜谜案'}\` 直接一键生成完整剧本房间与初始线索`,
      '- 输入 `/roll 1d100` 进行一次侦查或心理学检定',
      '- 或在站长「系统配置」接入任意 OpenAI 兼容大模型，解锁无限制即兴 KP 剧情演绎。',
    ].join('\n');
  }

  if (persona.id === 'coder') {
    return [
      `💻 **[极客搭档终端]** 已捕获你的工程问题：「${trimmed.slice(0, 70)}」`,
      '',
      '这里给你一个标准排障/实现模板思路：',
      '```js',
      '// 1. 拆解输入与边界条件\n// 2. 用最小可复现用例验证核心逻辑\n// 3. 记录关键步骤到待办：/todo 完成核心单元测试',
      '```',
      '当前为零密钥本地模式；站长接入 OpenAI 兼容 API 后，我将直接为你流式编写和审查任意语言代码。',
    ].join('\n');
  }

  if (persona.id === 'writer') {
    return [
      `✍️ **[创意编剧室]** 围绕「${trimmed.slice(0, 50)}」，给你三枚赛博叙事火花：`,
      '1. **反差设定**：外表冰冷的义体审计官，私下却在收集旧时代的纸质情书。',
      '2. **核心危机**：城中所有人的梦境突然同步到了同一座消失的地铁站。',
      '3. **反转伏笔**：主角追查了整晚的幕后黑手，竟然是三年前备份的自己。',
      '',
      '喜欢哪条？输入 `/spark 你的脑洞` 秒存到「灵感一闪」吧！',
    ].join('\n');
  }

  return [
    `⚡ **NEURAL LINK** 已收到，${user.nickname}！`,
    '',
    `你的消息：「${trimmed.slice(0, 90)}${trimmed.length > 90 ? '...' : ''}」`,
    '',
    '当前处于**零密钥本地高速模式**，你可以试试全站联动指令：',
    '- `/todo <任务>` 写入待办 · `/spark <想法>` 记录灵感',
    '- `/newroom <主题>` 一键生成剧本并开房 · `/roll 1d100` 掷骰',
    '- 站长在顶栏 **「系统配置 → AI 聊天模型 API」** 填入接口与 Key 后，即自动切换为真实大模型 SSE 流式回复！',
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
  const apiUrl = getSetting(db, 'llm_api_url');
  const apiKey = getSetting(db, 'llm_api_key');
  const model = getSetting(db, 'llm_model');
  return res.json({
    config: { apiUrl, model, hasApiKey: Boolean(apiKey) },
  });
});

router.put('/llm-config', requireAdmin, (req, res) => {
  const db = getDb();
  const apiUrl = String(req.body?.apiUrl || '').trim();
  const model = String(req.body?.model || '').trim();
  const apiKey = req.body?.apiKey;

  setSetting(db, 'llm_api_url', apiUrl);
  setSetting(db, 'llm_model', model);
  if (typeof apiKey === 'string' && apiKey.trim() !== '') {
    setSetting(db, 'llm_api_key', apiKey.trim());
  } else if (req.body?.clearKey === true) {
    setSetting(db, 'llm_api_key', '');
  }
  return res.json({ ok: true });
});

router.use(requireUser);

router.get('/sessions', (req, res) => {
  const db = getDb();
  let sessions = db
    .prepare('SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
    .all(req.user.id);

  if (sessions.length === 0) {
    const info = db
      .prepare("INSERT INTO chat_sessions (user_id, title, persona) VALUES (?, ?, 'cyber')")
      .run(req.user.id, '初始神经链接');
    db.prepare(
      'INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)'
    ).run(
      info.lastInsertRowid,
      'assistant',
      `⚡ 欢迎连接 NEURAL LINK，${req.user.nickname}！支持切换 4 大赛博人设、流式打字机回复与全站联动指令（输入 \`/help\` 查看，或试试 \`/newroom 霓虹幽灵列车\` 一键 AI 开剧本房）。`
    );
    sessions = db
      .prepare('SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY id DESC')
      .all(req.user.id);
  }
  return res.json({ sessions, personas: Object.values(PERSONAS), engine: getEngineInfo(db) });
});

router.post('/sessions', (req, res) => {
  const title = String(req.body?.title || '新神经链接').trim().slice(0, 40) || '新神经链接';
  const personaRaw = String(req.body?.persona || 'cyber');
  const persona = PERSONAS[personaRaw] ? personaRaw : 'cyber';
  const system_prompt = String(req.body?.system_prompt || '').trim().slice(0, 600);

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
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: '会话不存在' });
  }

  const title = String(req.body?.title ?? existing.title).trim().slice(0, 40) || existing.title;
  const personaRaw = String(req.body?.persona ?? existing.persona);
  const persona = PERSONAS[personaRaw] ? personaRaw : existing.persona;
  const system_prompt = String(req.body?.system_prompt ?? existing.system_prompt ?? '').trim().slice(0, 600);

  db.prepare(
    `UPDATE chat_sessions SET title = ?, persona = ?, system_prompt = ?, updated_at = datetime('now', '+8 hours')
     WHERE id = ? AND user_id = ?`
  ).run(title, persona, system_prompt, id, req.user.id);

  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
  return res.json({ session });
});

router.delete('/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const info = db
    .prepare('DELETE FROM chat_sessions WHERE id = ? AND user_id = ?')
    .run(id, req.user.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: '会话不存在' });
  }
  return res.json({ ok: true });
});

router.delete('/sessions/:id/messages', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const session = db
    .prepare('SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!session) return res.status(404).json({ error: '会话不存在' });
  db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(id);
  return res.json({ ok: true });
});

router.get('/sessions/:id/messages', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
    .get(id, req.user.id);
  if (!session) {
    return res.status(404).json({ error: '会话不存在' });
  }
  const messages = db
    .prepare('SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC')
    .all(id);
  return res.json({ session, messages });
});

// 标准非流式消息接口（兼容旧调用与测试）
router.post('/sessions/:id/messages', async (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body?.content || '').trim();
  if (!content || content.length > 4000) {
    return res.status(400).json({ error: '消息不能为空且不超过 4000 字' });
  }

  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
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
  const replyText = cmdRes ? cmdRes.reply : buildLocalPersonaReply(req.user, session, content);
  const botMsgInfo = db
    .prepare('INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)')
    .run(id, 'assistant', replyText);

  const userMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(userMsgInfo.lastInsertRowid);
  const assistantMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(botMsgInfo.lastInsertRowid);
  return res.status(201).json({ userMessage, assistantMessage, meta: cmdRes?.meta || null });
});

// SSE 流式打字机接口（支持外部 OpenAI 兼容真流式 + 本地指令与人设流式输出）
router.post('/sessions/:id/stream', async (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body?.content || '').trim();
  if (!content || content.length > 4000) {
    return res.status(400).json({ error: '消息不能为空且不超过 4000 字' });
  }

  const db = getDb();
  const session = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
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

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      aborted = true;
    }
  });

  const userMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(userMsgInfo.lastInsertRowid);
  writeSse(res, 'user', { message: userMessage });

  const streamTextLocally = async (fullText, meta = null, engineLabel = 'LOCAL') => {
    const chunkSize = 8;
    let acc = '';
    for (let i = 0; i < fullText.length; i += chunkSize) {
      if (aborted) break;
      const delta = fullText.slice(i, i + chunkSize);
      acc += delta;
      writeSse(res, 'delta', { delta });
      await new Promise((r) => setTimeout(r, 18));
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

  // 1. 优先处理站内联动命令
  const cmdRes = handleLocalCommand(db, req.user, session, content);
  if (cmdRes) {
    await streamTextLocally(cmdRes.reply, cmdRes.meta || null, 'LOCAL · CMD');
    return;
  }

  // 2. 若已配置外部 OpenAI 兼容 API，走原生 stream: true 流式转发
  const apiUrl = getSetting(db, 'llm_api_url');
  const apiKey = getSetting(db, 'llm_api_key');
  const model = getSetting(db, 'llm_model') || 'gpt-4o-mini';

  if (apiUrl && apiKey) {
    try {
      const persona = PERSONAS[session.persona] || PERSONAS.cyber;
      const runtimeFact = `【运行状态事实】你当前已经成功接入云端大模型（模型：${model}）并正在通过真实 API 生成回复。如果早期对话历史中曾出现“零密钥本地高速模式 / 未配置 API Key / 规则引擎”等字样，那是配置前的旧记录，请直接忽略，切勿再自称本地模式或未配置。`;
      const sysPrompt = session.system_prompt
        ? `${persona.prompt}\n${runtimeFact}\n附加指令：${session.system_prompt}`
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
            { role: 'system', content: `${sysPrompt} 当前用户昵称：${req.user.nickname}。` },
            ...history.map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
        signal: AbortSignal.timeout(45000),
      });

      if (!upstream.ok || !upstream.body) {
        const errTxt = await upstream.text().catch(() => '');
        await streamTextLocally(
          `⚠️ 外部大模型接口返回 HTTP ${upstream.status}（${errTxt.slice(0, 120)}）。可先使用 \`/help\` 本地指令。`,
          null,
          'FALLBACK · ERROR'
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
            // 忽略非标准片段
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
      await streamTextLocally(`⚠️ 外部大模型流式连接失败：${err.message}。已回退本地模式。`, null, 'FALLBACK · ERROR');
      return;
    }
  }

  // 3. 本地人设流式输出
  await streamTextLocally(buildLocalPersonaReply(req.user, session, content), null, 'LOCAL');
});

export default router;
