import { $, $$, api, escapeHtml, showToast, showUndoToast, timeTagHtml } from '../api.js';

let sessions = [];
let personas = [];
let currentEngine = { mode: 'local', model: 'local-engine', label: 'LOCAL MODE' };
let activeSessionId = null;
let cachedMessages = [];
let streamAbortCtrl = null;
let initialized = false;
let externalSendHandler = null;
let getUserRef = () => null;
let onArchiveToWorkFn = null;

const PENDING_CHAT_KEY = 'neon_pending_chat_prompt';

export function queueChatSummonPrompt(promptText) {
  const q = String(promptText || '').trim();
  if (!q) return;
  sessionStorage.setItem(PENDING_CHAT_KEY, q);
}

const SLASH_COMMANDS = [
  { cmd: '/intel ', desc: '检索已发布情报卡并作为回答上下文（支持关键词）' },
  { cmd: '/todo ', desc: '快速添加日常待办（支持 #分类 !高 明天）' },
  { cmd: '/spark ', desc: '瞬间记录一条灵感一闪' },
  { cmd: '/review week', desc: '读取站内真实数据生成近 7 天周报' },
  { cmd: '/newroom ', desc: 'AI 生成剧本杀背景与线索并一键开房' },
  { cmd: '/roll 1d100', desc: '防作弊真随机掷骰检定' },
  { cmd: '/status', desc: '查看个人待办、灵感与跑团态势' },
  { cmd: '/help', desc: '列出全部可用快捷指令' },
];

function estimateSessionTokens(msgs) {
  const chars = (msgs || []).reduce((acc, m) => acc + String(m.content || '').length, 0);
  return Math.round(chars * 0.75);
}

function renderEngineBadge() {
  const el = $('#chatEngineBadge');
  if (!el) return;
  const estTokens = estimateSessionTokens(cachedMessages);
  const tokSuffix = estTokens > 0 ? ` · ~${estTokens} tok` : '';
  if (currentEngine.mode === 'cloud') {
    el.className = 'badge badge-success';
    el.textContent = `● CLOUD · ${currentEngine.model}${tokSuffix}`;
    el.title = `已连接云端模型 ${currentEngine.model}（已接入个人站实时数据上下文）`;
  } else {
    el.className = 'badge badge-highlight';
    el.textContent = `● LOCAL MODE${tokSuffix}`;
    el.title = '零密钥本地高速模式（站长可在控制台接入云端大模型）';
  }
}

function renderChatMarkdown(text) {
  const escaped = escapeHtml(text);
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inList = false;
  let inCode = false;
  let codeLang = '';
  let codeBuf = [];

  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (inList) { out.push('</ul>'); inList = false; }
      if (!inCode) {
        inCode = true;
        codeLang = line.slice(3).trim() || 'code';
        codeBuf = [];
      } else {
        const rawCode = codeBuf.join('\n');
        out.push(
          `<div class="code-block-wrap"><div class="code-block-head"><span>${codeLang}</span><button type="button" class="quick-cmd" data-copy-code="1">复制代码</button></div><pre><code>${rawCode}</code></pre></div>`
        );
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ') || /^\s+-\s/.test(line)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`);
    } else if (line.startsWith('&gt; ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<blockquote>${inline(line.slice(5))}</blockquote>`);
    } else if (line.trim() === '') {
      if (inList) { out.push('</ul>'); inList = false; }
    } else {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  if (inCode) {
    out.push(`<div class="code-block-wrap"><pre><code>${codeBuf.join('\n')}</code></pre></div>`);
  }
  return out.join('\n');
}

function getPersona(id) {
  return personas.find((p) => p.id === id) || personas[0] || { id: 'cyber', icon: '🤖', name: '赛博管家 NEON', samples: [] };
}

function renderSessions() {
  const q = ($('#chatSessionSearch')?.value || '').trim().toLowerCase();
  const filtered = q ? sessions.filter((s) => s.title.toLowerCase().includes(q)) : sessions;
  const el = $('#chatSessionList');
  el.innerHTML = filtered
    .map(
      (s) => `
      <div class="session-item ${s.id === activeSessionId ? 'active' : ''}" data-session-id="${s.id}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          ${getPersona(s.persona).icon} ${escapeHtml(s.title)}
        </span>
        <button class="session-del-btn" data-del-session="${s.id}" type="button" title="删除会话">×</button>
      </div>
    `
    )
    .join('');
}

function renderPersonaBar() {
  const sess = sessions.find((s) => s.id === activeSessionId);
  const currentPersona = sess?.persona || 'cyber';
  const hasCustomPrompt = Boolean(sess?.system_prompt?.trim());
  $('#chatSystemPromptInput').value = sess?.system_prompt || '';

  const promptBtn = $('#chatPromptToggleBtn');
  if (promptBtn) {
    promptBtn.innerHTML = hasCustomPrompt
      ? '⚙ 提示词 <i class="prompt-active-dot"></i>'
      : '⚙ 提示词';
  }

  $('#chatPersonaBar').innerHTML = personas
    .map(
      (p) => `
      <button class="btn btn-sm btn-ghost ${p.id === currentPersona ? 'active' : ''}" data-pick-persona="${p.id}" type="button" title="${escapeHtml(p.desc)}">
        ${p.icon} ${escapeHtml(p.name)}
      </button>
    `
    )
    .join('');
}

function renderMessages(messages, extraRoomId = null) {
  cachedMessages = messages || [];
  renderEngineBadge();
  const box = $('#chatMessages');
  const quickStrip = $('#chatQuickCmdStrip');
  if (quickStrip) {
    quickStrip.style.display = cachedMessages.length > 2 ? 'none' : 'flex';
  }

  // 空状态展示当前人设的 3 个可点击示例问题（评审 3.4 #10）
  if (!cachedMessages.length) {
    const sess = sessions.find((s) => s.id === activeSessionId);
    const p = getPersona(sess?.persona);
    const sampleBtns = (p.samples || [])
      .map(
        (q) =>
          `<button type="button" class="sample-prompt-btn" data-sample-q="${escapeHtml(q)}"><span>${escapeHtml(q)}</span><span>→</span></button>`
      )
      .join('');
    box.innerHTML = `
      <div class="chat-empty-guide">
        <div style="font-size:1.7rem;margin-bottom:6px;">${p.icon}</div>
        <h3 style="margin:0 0 6px;color:var(--fg-1);">${escapeHtml(p.name)}</h3>
        <p style="margin:0 0 16px;color:var(--fg-2);font-size:0.88rem;">${escapeHtml(p.desc || '')}（已自动接入你的待办、灵感与跑团数据）</p>
        <div class="sample-prompts-grid">${sampleBtns}</div>
      </div>
    `;
    return;
  }

  box.innerHTML = cachedMessages
    .map((m, idx) => {
      const isLastAssistant = m.role === 'assistant' && idx === cachedMessages.length - 1;
      const roomJump =
        isLastAssistant && extraRoomId
          ? `<button class="btn btn-sm btn-primary" data-jump-trpg-room="${extraRoomId}" type="button">🎭 立即进入房间 #${extraRoomId} →</button>`
          : '';
      const isFallback = String(m.engine_label || '').startsWith('FALLBACK');
      const engineTag =
        m.role === 'assistant' && m.engine_label
          ? `<span class="badge ${isFallback ? 'badge-danger' : m.engine_label.startsWith('CLOUD') ? 'badge-success' : ''}" style="margin-left:6px;">${escapeHtml(m.engine_label)}</span>`
          : '';

      const isAdmin = getUserRef?.()?.role === 'admin';
      const toScriptWorkBtn =
        m.role === 'assistant' && isAdmin
          ? `<button class="icon-act-btn" data-msg-to-work="${idx}" type="button" title="将此回复存为剧本作品">📜 存为剧本作品</button>`
          : '';

      const actionBtns =
        m.role === 'user'
          ? `<button class="icon-act-btn" data-edit-resend="${idx}" type="button" title="编辑并重新发送">✎ 编辑重发</button>
             <button class="icon-act-btn" data-copy-msg="${idx}" type="button" title="复制">📋</button>`
          : `<button class="icon-act-btn" data-copy-msg="${idx}" type="button" title="复制回复">📋 复制</button>
             ${isLastAssistant ? `<button class="icon-act-btn" data-regen-msg="${idx}" type="button" title="重新生成">🔄 重生</button>` : ''}
             <button class="icon-act-btn" data-msg-to-spark="${m.id}" type="button" title="存入灵感一闪">➜ 存灵感</button>
             ${toScriptWorkBtn}
             ${roomJump}`;

      return `
        <div class="chat-bubble ${m.role === 'user' ? 'user' : 'assistant'}">
          <div style="font-family:var(--font-mono);font-size:0.72rem;color:var(--fg-3);margin-bottom:5px;display:flex;align-items:center;flex-wrap:wrap;">
            <span>${m.role === 'user' ? 'YOU' : 'NEURAL LINK'} · </span>${timeTagHtml(m.created_at)}${engineTag}
          </div>
          <div class="chat-md">${renderChatMarkdown(m.content)}</div>
          <div class="chat-msg-actions">${actionBtns}</div>
        </div>
      `;
    })
    .join('');
  box.scrollTop = box.scrollHeight;
}

async function openSession(id) {
  activeSessionId = id;
  renderSessions();
  renderPersonaBar();
  const { messages } = await api(`/api/chat/sessions/${id}/messages`);
  renderMessages(messages);
}

export async function loadChat(user) {
  const gate = $('#chatGate');
  const app = $('#chatApp');
  const tools = $('#chatHeaderTools');
  const pendingFromUrl = new URLSearchParams(window.location.search).get('chatPrompt');
  if (pendingFromUrl) {
    sessionStorage.setItem(PENDING_CHAT_KEY, pendingFromUrl);
  }
  const pendingPrompt = sessionStorage.getItem(PENDING_CHAT_KEY) || '';

  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    if (tools) tools.style.display = 'none';
    let hintEl = gate.querySelector('.summon-carry-hint');
    if (pendingPrompt) {
      if (!hintEl) {
        hintEl = document.createElement('div');
        hintEl.className = 'badge badge-primary summon-carry-hint';
        hintEl.style.marginBottom = '14px';
        gate.prepend(hintEl);
      }
      hintEl.textContent = `⚡ 已携带召唤指令：「${pendingPrompt.slice(0, 60)}」— 登录后自动接入`;
    } else if (hintEl) {
      hintEl.remove();
    }
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'grid';
  if (tools) tools.style.display = 'flex';

  const res = await api('/api/chat/sessions');
  sessions = res.sessions || [];
  if (res.personas?.length) personas = res.personas;
  if (res.engine) currentEngine = res.engine;
  if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
    activeSessionId = sessions[0]?.id || null;
  }
  renderSessions();
  renderPersonaBar();
  if (activeSessionId) {
    await openSession(activeSessionId);
  } else {
    renderEngineBadge();
  }

  if (pendingPrompt) {
    sessionStorage.removeItem(PENDING_CHAT_KEY);
    const inp = $('#chatInput');
    if (inp) {
      inp.value = pendingPrompt;
      inp.focus();
    }
    if (externalSendHandler && activeSessionId && !streamAbortCtrl) {
      externalSendHandler(pendingPrompt, false);
    }
  }
}

export function initChat(getUser, onJumpTrpg, onArchiveToWork = null) {
  getUserRef = getUser;
  onArchiveToWorkFn = onArchiveToWork;
  if (initialized) return;
  initialized = true;

  $('#newChatSessionBtn').addEventListener('click', async () => {
    const chosenPersona = $('#newChatPersonaSelect')?.value || 'cyber';
    const p = getPersona(chosenPersona);
    const { session } = await api('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '新神经链接', persona: p.id }),
    });
    activeSessionId = session.id;
    await loadChat(getUser());
  });

  $('#chatSessionSearch').addEventListener('input', renderSessions);

  $('#chatSessionList').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-session]');
    if (delBtn) {
      e.stopPropagation();
      const id = Number(delBtn.dataset.delSession);
      await api(`/api/chat/sessions/${id}`, { method: 'DELETE' });
      if (activeSessionId === id) activeSessionId = null;
      await loadChat(getUser());
      showUndoToast('会话', 'chat_session', id, () => loadChat(getUser()));
      return;
    }
    const row = e.target.closest('[data-session-id]');
    if (row) {
      await openSession(Number(row.dataset.sessionId));
    }
  });

  // 会话内切人设提示“从下一条消息起生效”（评审 3.4 #10）
  $('#chatPersonaBar').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pick-persona]');
    if (!btn || !activeSessionId) return;
    try {
      const p = getPersona(btn.dataset.pickPersona);
      await api(`/api/chat/sessions/${activeSessionId}`, {
        method: 'PUT',
        body: JSON.stringify({ persona: p.id }),
      });
      await loadChat(getUser());
      showToast(`${p.icon} 已切换为「${p.name}」（从下一条消息起生效）`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#chatRenameBtn').addEventListener('click', async () => {
    const cur = sessions.find((s) => s.id === activeSessionId);
    if (!cur) return;
    const nextTitle = prompt('输入新的会话名称：', cur.title);
    if (!nextTitle?.trim()) return;
    await api(`/api/chat/sessions/${cur.id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: nextTitle.trim() }),
    });
    await loadChat(getUser());
  });

  $('#chatPromptToggleBtn').addEventListener('click', () => {
    const d = $('#chatPromptDrawer');
    d.style.display = d.style.display === 'none' ? 'flex' : 'none';
  });

  $('#chatSavePromptBtn').addEventListener('click', async () => {
    if (!activeSessionId) return;
    await api(`/api/chat/sessions/${activeSessionId}`, {
      method: 'PUT',
      body: JSON.stringify({ system_prompt: $('#chatSystemPromptInput').value }),
    });
    $('#chatPromptDrawer').style.display = 'none';
    showToast('✅ 会话专属提示词已生效', 'ok');
    await loadChat(getUser());
  });

  // 更多菜单（收起高危「清空对话」，评审 3.4 #10）
  $('#chatMoreMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('#chatMoreDropdown')?.classList.toggle('open');
  });

  $('#chatClearMsgsBtn').addEventListener('click', async () => {
    $('#chatMoreDropdown')?.classList.remove('open');
    if (!activeSessionId || !confirm('确定清空当前会话的消息记录吗？')) return;
    await api(`/api/chat/sessions/${activeSessionId}/messages`, { method: 'DELETE' });
    showToast('已清空当前会话消息', 'ok');
    await openSession(activeSessionId);
  });

  $('#chatExportMdBtn').addEventListener('click', () => {
    $('#chatMoreDropdown')?.classList.remove('open');
    if (!cachedMessages.length) {
      showToast('当前会话还没有可导出的消息', 'err');
      return;
    }
    const sess = sessions.find((s) => s.id === activeSessionId);
    const md = [
      `# ${sess?.title || 'NEURAL LINK 对话记录'}`,
      '',
      ...cachedMessages.map(
        (m) => `### ${m.role === 'user' ? 'YOU' : 'NEURAL LINK'} (${m.created_at || ''})\n\n${m.content}\n`
      ),
    ].join('\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `neural-chat-${activeSessionId || 'export'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // 斜杠 `/` 自动补全浮层（评审 3.4 #10）
  const inputEl = $('#chatInput');
  const slashMenu = $('#slashSuggestMenu');
  const updateSlashMenu = () => {
    if (!slashMenu) return;
    const val = inputEl.value;
    if (!val.startsWith('/') || val.includes('\n')) {
      slashMenu.style.display = 'none';
      return;
    }
    const q = val.toLowerCase();
    const matches = SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(q) || q === '/');
    if (!matches.length) {
      slashMenu.style.display = 'none';
      return;
    }
    slashMenu.style.display = 'flex';
    slashMenu.innerHTML = matches
      .map(
        (m) => `
        <button type="button" class="slash-item" data-fill-slash="${escapeHtml(m.cmd)}">
          <code>${escapeHtml(m.cmd.trim())}</code>
          <span>${escapeHtml(m.desc)}</span>
        </button>
      `
      )
      .join('');
  };
  inputEl.addEventListener('input', updateSlashMenu);

  slashMenu?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fill-slash]');
    if (!btn) return;
    inputEl.value = btn.dataset.fillSlash;
    slashMenu.style.display = 'none';
    inputEl.focus();
  });

  // SSE 发送与重新生成核心逻辑
  const sendMessage = async (overrideText = null, isRegen = false) => {
    const content = (overrideText !== null ? overrideText : inputEl.value).trim();
    if (!content || !activeSessionId) return;

    if (slashMenu) slashMenu.style.display = 'none';
    const sendBtn = $('#chatSendBtn');
    const stopBtn = $('#chatStopBtn');
    sendBtn.disabled = true;
    sendBtn.textContent = '接收中';
    stopBtn.style.display = 'inline-flex';
    if (overrideText === null) inputEl.value = '';

    const box = $('#chatMessages');
    if (cachedMessages.length === 0) box.innerHTML = '';

    if (!isRegen) {
      box.insertAdjacentHTML(
        'beforeend',
        `<div class="chat-bubble user"><div style="font-family:var(--font-mono);font-size:0.72rem;color:var(--fg-3);margin-bottom:5px;">YOU · 刚刚</div><div class="chat-md">${renderChatMarkdown(content)}</div></div>`
      );
    }

    const streamBubble = document.createElement('div');
    streamBubble.className = 'chat-bubble assistant';
    const streamLabel = currentEngine.mode === 'cloud' ? `CLOUD · ${currentEngine.model}` : 'LOCAL';
    streamBubble.innerHTML = `<div style="font-family:var(--font-mono);font-size:0.72rem;color:var(--fg-3);margin-bottom:5px;">NEURAL LINK · STREAMING [${escapeHtml(streamLabel)}]</div><div class="chat-md"><span class="streaming-cursor"></span></div>`;
    box.appendChild(streamBubble);
    const mdContainer = streamBubble.querySelector('.chat-md');
    box.scrollTop = box.scrollHeight;

    let accText = '';
    let createdRoomId = null;
    streamAbortCtrl = new AbortController();

    try {
      const resp = await fetch(`/api/chat/sessions/${activeSessionId}/stream`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, regenerate: isRegen }),
        signal: streamAbortCtrl.signal,
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`流式传输失败 (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let eventType = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payload = JSON.parse(line.slice(5).trim());
            if (eventType === 'delta' && payload.delta) {
              accText += payload.delta;
              mdContainer.innerHTML = `${renderChatMarkdown(accText)}<span class="streaming-cursor"></span>`;
              box.scrollTop = box.scrollHeight;
            } else if (eventType === 'done' && payload.meta?.createdRoomId) {
              createdRoomId = payload.meta.createdRoomId;
            }
          }
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        mdContainer.innerHTML = `<span style="color:var(--c-danger);">${escapeHtml(err.message)}</span>`;
      }
    } finally {
      streamAbortCtrl = null;
      sendBtn.disabled = false;
      sendBtn.textContent = '发送';
      stopBtn.style.display = 'none';
      const res = await api('/api/chat/sessions');
      sessions = res.sessions || sessions;
      if (res.engine) currentEngine = res.engine;
      renderSessions();
      const { messages } = await api(`/api/chat/sessions/${activeSessionId}/messages`);
      renderMessages(messages, createdRoomId);
      inputEl.focus();
    }
  };
  externalSendHandler = sendMessage;

  // 消息内交互：示例提问、复制、重新生成、编辑重发、存为灵感、跳转房间
  $('#chatMessages').addEventListener('click', async (e) => {
    const sampleBtn = e.target.closest('[data-sample-q]');
    if (sampleBtn) {
      sendMessage(sampleBtn.dataset.sampleQ, false);
      return;
    }

    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.code-block-wrap')?.querySelector('code')?.textContent || '';
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(code);
        showToast('📋 代码已复制', 'ok');
      }
      return;
    }

    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      const msg = cachedMessages[Number(copyMsgBtn.dataset.copyMsg)];
      if (msg && navigator.clipboard) {
        await navigator.clipboard.writeText(msg.content);
        showToast('📋 消息已复制', 'ok');
      }
      return;
    }

    const editResendBtn = e.target.closest('[data-edit-resend]');
    if (editResendBtn) {
      const msg = cachedMessages[Number(editResendBtn.dataset.editResend)];
      if (msg) {
        inputEl.value = msg.content;
        inputEl.focus();
      }
      return;
    }

    const regenBtn = e.target.closest('[data-regen-msg]');
    if (regenBtn) {
      const lastUser = [...cachedMessages].reverse().find((m) => m.role === 'user');
      if (lastUser) {
        sendMessage(lastUser.content, true);
      }
      return;
    }

    const toWorkBtn = e.target.closest('[data-msg-to-work]');
    if (toWorkBtn) {
      if (getUser()?.role !== 'admin') return;
      const msg = cachedMessages[Number(toWorkBtn.dataset.msgToWork)];
      if (msg && onArchiveToWorkFn) {
        const modelName =
          currentEngine?.mode === 'cloud' && currentEngine.model
            ? currentEngine.model
            : String(msg.engine_label || '').replace(/^CLOUD\s*·\s*/i, '').trim() || 'NEURAL LINK';
        const firstHeading = /^\s*#+\s+(.+)$/m.exec(msg.content || '');
        const fallbackTitle = (firstHeading ? firstHeading[1] : String(msg.content || '').replace(/\s+/g, ' ').trim()).slice(0, 36);
        onArchiveToWorkFn({
          kind: 'script',
          title: fallbackTitle || 'AI 对话剧本草稿',
          body_md: msg.content,
          ai_tool: modelName,
          step: 3,
        });
      }
      return;
    }

    const toSparkBtn = e.target.closest('[data-msg-to-spark]');
    if (toSparkBtn) {
      await api(`/api/chat/messages/${toSparkBtn.dataset.msgToSpark}/to-spark`, { method: 'POST' });
      showToast('⚡ 已摘录存入「灵感一闪」', 'ok');
      return;
    }

    const jumpBtn = e.target.closest('[data-jump-trpg-room]');
    if (jumpBtn && onJumpTrpg) {
      onJumpTrpg(Number(jumpBtn.dataset.jumpTrpgRoom));
    }
  });

  $$('#chatQuickCmdStrip .quick-cmd').forEach((btn) => {
    btn.addEventListener('click', () => {
      inputEl.value = btn.dataset.cmd;
      inputEl.focus();
    });
  });

  $('#chatStopBtn').addEventListener('click', () => {
    streamAbortCtrl?.abort();
  });

  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage();
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
}
