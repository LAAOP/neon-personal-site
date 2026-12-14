import { $, $$, api, escapeHtml, showToast } from '../api.js';

let sessions = [];
let personas = [];
let currentEngine = { mode: 'local', model: 'local-engine', label: 'LOCAL MODE' };
let activeSessionId = null;
let cachedMessages = [];
let streamAbortCtrl = null;
let initialized = false;

function renderEngineBadge() {
  const el = $('#chatEngineBadge');
  if (!el) return;
  if (currentEngine.mode === 'cloud') {
    el.className = 'chip chip-green';
    el.textContent = `🟢 CLOUD · ${currentEngine.model}`;
    el.title = `当前已接入云端大模型：${currentEngine.model}`;
  } else {
    el.className = 'chip chip-yellow';
    el.textContent = '🟡 LOCAL MODE';
    el.title = '当前为零密钥本地模式（站长可在系统配置中接入云端大模型）';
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
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(line.slice(2))}</li>`);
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

function getPersonaIcon(id) {
  return personas.find((p) => p.id === id)?.icon || '🤖';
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
          ${getPersonaIcon(s.persona)} ${escapeHtml(s.title)}
        </span>
        <button class="btn btn-sm btn-danger" data-del-session="${s.id}" type="button" style="padding:2px 7px;">×</button>
      </div>
    `
    )
    .join('');
}

function renderPersonaBar() {
  const sess = sessions.find((s) => s.id === activeSessionId);
  const currentPersona = sess?.persona || 'cyber';
  $('#chatSystemPromptInput').value = sess?.system_prompt || '';

  $('#chatPersonaBar').innerHTML = personas
    .map(
      (p) => `
      <button class="btn btn-sm ${p.id === currentPersona ? 'btn-magenta' : ''}" data-pick-persona="${p.id}" type="button" title="${escapeHtml(p.desc)}">
        ${p.icon} ${escapeHtml(p.name)}
      </button>
    `
    )
    .join('');
}

function renderMessages(messages, extraRoomId = null) {
  cachedMessages = messages;
  const box = $('#chatMessages');
  if (!messages.length) {
    box.innerHTML =
      '<div class="chat-bubble assistant">⚡ 新神经会话已就绪。可在顶部切换人设，或直接输入问题 / 点击下方快捷指令！</div>';
    return;
  }
  box.innerHTML = messages
    .map((m, idx) => {
      const isLastAssistant = m.role === 'assistant' && idx === messages.length - 1;
      const roomJump =
        isLastAssistant && extraRoomId
          ? `<button class="btn btn-sm btn-magenta" data-jump-trpg-room="${extraRoomId}" type="button">🎭 立即进入房间 #${extraRoomId} →</button>`
          : '';
      const engineTag =
        m.role === 'assistant' && m.engine_label
          ? `<span class="chip ${m.engine_label.startsWith('CLOUD') ? 'chip-green' : 'chip-yellow'}" style="padding:0 5px;font-size:0.65rem;margin-left:6px;">${escapeHtml(m.engine_label)}</span>`
          : '';
      return `
        <div class="chat-bubble ${m.role === 'user' ? 'user' : 'assistant'}">
          <div style="font-family:var(--font-mono);font-size:0.7rem;color:var(--text-muted);margin-bottom:5px;display:flex;align-items:center;flex-wrap:wrap;">
            <span>${m.role === 'user' ? 'YOU' : 'NEURAL LINK'} · ${escapeHtml(m.created_at || '')}</span>${engineTag}
          </div>
          <div class="chat-md">${renderChatMarkdown(m.content)}</div>
          <div class="chat-msg-actions">
            <button class="quick-cmd" data-copy-msg="${idx}" type="button">📋 复制</button>
            ${roomJump}
          </div>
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
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    if (tools) tools.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'grid';
  if (tools) tools.style.display = 'flex';

  const res = await api('/api/chat/sessions');
  sessions = res.sessions || [];
  if (res.personas?.length) personas = res.personas;
  if (res.engine) {
    currentEngine = res.engine;
    renderEngineBadge();
  }
  if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
    activeSessionId = sessions[0]?.id || null;
  }
  renderSessions();
  renderPersonaBar();
  if (activeSessionId) {
    await openSession(activeSessionId);
  }
}

export function initChat(getUser, onJumpTrpg) {
  if (initialized) return;
  initialized = true;

  $('#newChatSessionBtn').addEventListener('click', async () => {
    const cur = sessions.find((s) => s.id === activeSessionId);
    const { session } = await api('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '新神经链接', persona: cur?.persona || 'cyber' }),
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
      return;
    }
    const row = e.target.closest('[data-session-id]');
    if (row) {
      await openSession(Number(row.dataset.sessionId));
    }
  });

  // 人设切换
  $('#chatPersonaBar').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pick-persona]');
    if (!btn || !activeSessionId) return;
    try {
      await api(`/api/chat/sessions/${activeSessionId}`, {
        method: 'PUT',
        body: JSON.stringify({ persona: btn.dataset.pickPersona }),
      });
      await loadChat(getUser());
      showToast('已切换 AI 角色人设', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 重命名会话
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

  // 提示词抽屉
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
    await loadChat(getUser());
  });

  // 清空对话
  $('#chatClearMsgsBtn').addEventListener('click', async () => {
    if (!activeSessionId || !confirm('确定清空当前会话的历史消息吗？')) return;
    await api(`/api/chat/sessions/${activeSessionId}/messages`, { method: 'DELETE' });
    await openSession(activeSessionId);
  });

  // 导出 Markdown
  $('#chatExportMdBtn').addEventListener('click', () => {
    if (!cachedMessages.length) return;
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

  // 消息内按钮：复制代码、复制消息、跳转剧本杀房间
  $('#chatMessages').addEventListener('click', async (e) => {
    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.code-block-wrap')?.querySelector('code')?.textContent || '';
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(code);
        copyCodeBtn.textContent = '✓ 已复制';
        setTimeout(() => { copyCodeBtn.textContent = '复制代码'; }, 1200);
      }
      return;
    }
    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      const msg = cachedMessages[Number(copyMsgBtn.dataset.copyMsg)];
      if (msg && navigator.clipboard) {
        await navigator.clipboard.writeText(msg.content);
        copyMsgBtn.textContent = '✓ 已复制';
        setTimeout(() => { copyMsgBtn.textContent = '📋 复制'; }, 1200);
      }
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-trpg-room]');
    if (jumpBtn && onJumpTrpg) {
      onJumpTrpg(Number(jumpBtn.dataset.jumpTrpgRoom));
    }
  });

  $$('.quick-cmd').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $('#chatInput');
      input.value = btn.dataset.cmd;
      input.focus();
    });
  });

  $('#chatStopBtn').addEventListener('click', () => {
    streamAbortCtrl?.abort();
  });

  // SSE 流式发送消息
  const sendMessage = async () => {
    const input = $('#chatInput');
    const content = input.value.trim();
    if (!content || !activeSessionId) return;

    const sendBtn = $('#chatSendBtn');
    const stopBtn = $('#chatStopBtn');
    sendBtn.disabled = true;
    sendBtn.textContent = '接收中';
    stopBtn.style.display = 'inline-flex';
    input.value = '';

    const box = $('#chatMessages');
    if (cachedMessages.length === 0) box.innerHTML = '';

    box.insertAdjacentHTML(
      'beforeend',
      `<div class="chat-bubble user"><div style="font-family:var(--font-mono);font-size:0.7rem;color:var(--text-muted);margin-bottom:5px;">YOU</div><div class="chat-md">${renderChatMarkdown(content)}</div></div>`
    );

    const streamBubble = document.createElement('div');
    streamBubble.className = 'chat-bubble assistant';
    const streamLabel = currentEngine.mode === 'cloud' ? `CLOUD · ${currentEngine.model}` : 'LOCAL';
    streamBubble.innerHTML =
      `<div style="font-family:var(--font-mono);font-size:0.7rem;color:var(--text-muted);margin-bottom:5px;">NEURAL LINK · STREAMING [${escapeHtml(streamLabel)}]</div><div class="chat-md"><span class="streaming-cursor"></span></div>`;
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
        body: JSON.stringify({ content }),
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
        mdContainer.innerHTML = `<span style="color:var(--danger);">${escapeHtml(err.message)}</span>`;
      }
    } finally {
      streamAbortCtrl = null;
      sendBtn.disabled = false;
      sendBtn.textContent = '发送';
      stopBtn.style.display = 'none';
      const res = await api('/api/chat/sessions');
      sessions = res.sessions || sessions;
      renderSessions();
      const { messages } = await api(`/api/chat/sessions/${activeSessionId}/messages`);
      renderMessages(messages, createdRoomId);
      input.focus();
    }
  };

  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage();
  });

  $('#chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
}
