import { $, $$, api, escapeHtml, renderInlineMd } from '../api.js';

let sessions = [];
let activeSessionId = null;
let initialized = false;

function renderSessions() {
  const el = $('#chatSessionList');
  el.innerHTML = sessions
    .map(
      (s) => `
      <div class="session-item ${s.id === activeSessionId ? 'active' : ''}" data-session-id="${s.id}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.title)}</span>
        <button class="btn btn-sm btn-danger" data-del-session="${s.id}" type="button" style="padding:2px 7px;">×</button>
      </div>
    `
    )
    .join('');
}

function renderMessages(messages) {
  const box = $('#chatMessages');
  if (!messages.length) {
    box.innerHTML = '<div class="chat-bubble assistant">⚡ 新神经会话已就绪，输入任何内容或点击下方快捷指令开始交互。</div>';
    return;
  }
  box.innerHTML = messages
    .map(
      (m) => `
      <div class="chat-bubble ${m.role === 'user' ? 'user' : 'assistant'}">
        <div style="font-family:var(--font-mono);font-size:0.7rem;color:var(--text-muted);margin-bottom:4px;">
          ${m.role === 'user' ? 'YOU' : 'NEURAL LINK'} · ${escapeHtml(m.created_at || '')}
        </div>
        <div>${renderInlineMd(m.content)}</div>
      </div>
    `
    )
    .join('');
  box.scrollTop = box.scrollHeight;
}

async function openSession(id) {
  activeSessionId = id;
  renderSessions();
  const { messages } = await api(`/api/chat/sessions/${id}/messages`);
  renderMessages(messages);
}

export async function loadChat(user) {
  const gate = $('#chatGate');
  const app = $('#chatApp');
  if (!user) {
    gate.style.display = 'block';
    app.style.display = 'none';
    return;
  }
  gate.style.display = 'none';
  app.style.display = 'grid';

  const res = await api('/api/chat/sessions');
  sessions = res.sessions;
  if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
    activeSessionId = sessions[0]?.id || null;
  }
  renderSessions();
  if (activeSessionId) {
    await openSession(activeSessionId);
  }
}

export function initChat(getUser) {
  if (initialized) return;
  initialized = true;

  $('#newChatSessionBtn').addEventListener('click', async () => {
    const { session } = await api('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '新神经链接' }),
    });
    activeSessionId = session.id;
    await loadChat(getUser());
  });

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

  $$('.quick-cmd').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $('#chatInput');
      input.value = btn.dataset.cmd;
      input.focus();
    });
  });

  const sendMessage = async () => {
    const input = $('#chatInput');
    const content = input.value.trim();
    if (!content || !activeSessionId) return;
    const sendBtn = $('#chatSendBtn');
    sendBtn.disabled = true;
    sendBtn.textContent = '传输中...';
    input.value = '';
    try {
      await api(`/api/chat/sessions/${activeSessionId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content }),
      });
      await loadChat(getUser());
    } catch (err) {
      alert(err.message);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = '发送';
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
