import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';

const router = Router();

function getSetting(db, key) {
  return db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key)?.value || '';
}

function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value || ''));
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

async function generateReply(db, user, sessionId, userText) {
  const trimmed = userText.trim();

  // 内置快捷指令（即使配置了 LLM 也能秒执行站内操作）
  if (trimmed.startsWith('/todo ')) {
    const title = trimmed.slice(6).trim().slice(0, 120);
    if (title) {
      db.prepare(
        `INSERT INTO todos (user_id, title, priority, category) VALUES (?, ?, 'medium', '助手创建')`
      ).run(user.id, title);
      return `✅ 已同步写入你的「日常待办」矩阵：\n> **${title}**\n\n随时可以切到「日常待办」板块勾选进度。`;
    }
  }

  if (trimmed.startsWith('/spark ')) {
    const content = trimmed.slice(7).trim().slice(0, 1000);
    if (content) {
      db.prepare(
        `INSERT INTO sparks (user_id, content, tags, color) VALUES (?, ?, '助手捕捉', 'cyan')`
      ).run(user.id, content);
      return `⚡ 灵感脉冲已归档至「灵感一闪」：\n> ${content}`;
    }
  }

  if (trimmed.startsWith('/roll')) {
    const expr = trimmed.slice(5).trim() || '1d20';
    const res = rollDiceExpr(expr);
    if (!res) {
      return '🎲 骰子表达式格式错误，请试试 `/roll 1d100`、`/roll 1d20` 或 `/roll 2d6+3`。';
    }
    return `🎲 神经随机数检定 **${res.expr}**：\n掷出明细：[${res.rolls.join(', ')}]${res.mod ? ` ${res.mod > 0 ? '+' : ''}${res.mod}` : ''} ＝ **${res.sum}**`;
  }

  if (trimmed === '/status') {
    const todoTotal = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ?').get(user.id).c;
    const todoDone = db.prepare('SELECT COUNT(*) AS c FROM todos WHERE user_id = ? AND completed = 1').get(user.id).c;
    const sparkCount = db.prepare('SELECT COUNT(*) AS c FROM sparks WHERE user_id = ?').get(user.id).c;
    const roomCount = db.prepare('SELECT COUNT(*) AS c FROM trpg_rooms').get().c;
    return [
      `📡 **终端态势简报 // ${user.nickname}**`,
      `- 日常待办：已完成 **${todoDone} / ${todoTotal}** 项`,
      `- 灵感一闪：已存储 **${sparkCount}** 条碎片`,
      `- 剧本杀跑团大厅：当前活跃 **${roomCount}** 个房间`,
    ].join('\n');
  }

  if (trimmed === '/help') {
    return [
      '🤖 **NEURAL LINK 可用快捷指令**：',
      '- `/todo <内容>` — 直接添加一条日常待办',
      '- `/spark <想法>` — 瞬间记录一条灵感一闪',
      '- `/roll 1d100` — 赛博随机数掷骰（支持 `2d6+3` 等）',
      '- `/status` — 查看你的待办、灵感与跑团概况',
      '- 直接输入任意自然语言即可对话（站长在管理设置中填入 OpenAI 兼容 API Key 后可无缝接入大模型）。',
    ].join('\n');
  }

  // 若站长配置了外部 OpenAI 兼容 API，则调用真实大模型
  const apiUrl = getSetting(db, 'llm_api_url');
  const apiKey = getSetting(db, 'llm_api_key');
  const model = getSetting(db, 'llm_model') || 'gpt-4o-mini';

  if (apiUrl && apiKey) {
    try {
      const history = db
        .prepare(
          'SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 12'
        )
        .all(sessionId)
        .reverse();

      const endpoint = apiUrl.replace(/\/+$/, '') + '/chat/completions';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: `你是部署在个人赛博朋克网站中的 AI 助手 NEURAL LINK。语气干练、友好且带一点赛博科技感，使用简体中文回答用户 ${user.nickname} 的问题。`,
            },
            ...history.map((m) => ({ role: m.role, content: m.content })),
          ],
          temperature: 0.7,
        }),
        signal: AbortSignal.timeout(25000),
      });

      if (resp.ok) {
        const data = await resp.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      } else {
        const errBody = await resp.text().catch(() => '');
        return `⚠️ 外部大模型接口返回 HTTP ${resp.status}（${errBody.slice(0, 120)}）。你可以先使用本地指令（输入 \`/help\` 查看）。`;
      }
    } catch (err) {
      return `⚠️ 连接外部大模型超时或失败：${err.message}。已回退至本地终端模式（输入 \`/help\` 查看快捷指令）。`;
    }
  }

  // 本地赛博智能兜底对话
  const lower = trimmed.toLowerCase();
  if (/你好|hello|hi|在吗|嗨/.test(lower)) {
    return `⚡ 信号已接通，**${user.nickname}**！我是 NEURAL LINK 赛博终端助手。\n\n你可以直接让我帮你：\n- 输入 \`/todo 今晚健身30分钟\` 快速建待办\n- 输入 \`/spark 一个酷炫的剧情设定\` 记录灵感\n- 输入 \`/roll 1d100\` 跑团检定\n- 输入 \`/status\` 查看个人数据面板\n\n如果站长在「系统配置」里填入任意 OpenAI 兼容 API Key，我还能直接进化为全功能大模型！`;
  }
  if (/剧本|跑团|线索|角色|故事/.test(trimmed)) {
    return `🎭 说到剧本杀与跑团，给你一个赛博悬疑灵感：\n**场景**：雨夜磁悬浮列车 04 号车厢突然信号中断。\n**冲突**：车厢内 5 名乘客的义体日志同时被写入了同一段倒计时。\n\n你可以直接去「剧本杀跑团」板块开一个新房间，或者输入 \`/spark\` 把这段设定先存下来！`;
  }
  if (/待办|计划|效率|安排/.test(trimmed)) {
    return `📋 建议把今天的任务拆成不超过 3 件「高优先级」核心事项！你可以直接在这里输入 \`/todo 任务名称\`，我会立刻帮你同步写入「日常待办」数据库。`;
  }
  return `🛰️ 已收到你的信号：「${trimmed.slice(0, 80)}${trimmed.length > 80 ? '...' : ''}」\n\n当前运行在**本地零密钥模式**（支持 \`/todo\`、\`/spark\`、\`/roll\`、\`/status\`、\`/help\` 等全站联动指令）。如需开启外部大模型自由问答，站长可在顶栏「系统配置」中填入 OpenAI 兼容接口地址与 API Key。`;
}

router.get('/llm-config', requireAdmin, (_req, res) => {
  const db = getDb();
  const apiUrl = getSetting(db, 'llm_api_url');
  const apiKey = getSetting(db, 'llm_api_key');
  const model = getSetting(db, 'llm_model');
  return res.json({
    config: {
      apiUrl,
      model,
      hasApiKey: Boolean(apiKey),
    },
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
      .prepare('INSERT INTO chat_sessions (user_id, title) VALUES (?, ?)')
      .run(req.user.id, '初始神经链接');
    db.prepare(
      'INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)'
    ).run(
      info.lastInsertRowid,
      'assistant',
      `⚡ 欢迎连接 NEURAL LINK，${req.user.nickname}！输入 \`/help\` 可查看待办、灵感、掷骰等快捷指令。`
    );
    sessions = db
      .prepare('SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY id DESC')
      .all(req.user.id);
  }
  return res.json({ sessions });
});

router.post('/sessions', (req, res) => {
  const title = String(req.body?.title || '新神经链接').trim().slice(0, 40) || '新神经链接';
  const db = getDb();
  const info = db
    .prepare('INSERT INTO chat_sessions (user_id, title) VALUES (?, ?)')
    .run(req.user.id, title);
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ session });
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
  if (!session) {
    return res.status(404).json({ error: '会话不存在' });
  }

  const userMsgInfo = db
    .prepare('INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)')
    .run(id, 'user', content);

  // 自动更新默认会话标题
  if (session.title === '新神经链接' || session.title === '初始神经链接') {
    db.prepare(
      `UPDATE chat_sessions SET title = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`
    ).run(content.slice(0, 22), id);
  } else {
    db.prepare(
      `UPDATE chat_sessions SET updated_at = datetime('now', '+8 hours') WHERE id = ?`
    ).run(id);
  }

  const replyText = await generateReply(db, req.user, id, content);
  const botMsgInfo = db
    .prepare('INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)')
    .run(id, 'assistant', replyText);

  const userMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(userMsgInfo.lastInsertRowid);
  const assistantMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(botMsgInfo.lastInsertRowid);
  return res.status(201).json({ userMessage, assistantMessage });
});

export default router;
