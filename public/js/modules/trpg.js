import { $, $$, api, closeModal, escapeHtml, openModal, setNotice } from '../api.js';

let currentRoomId = null;
let lastLogId = 0;
let pollTimer = null;
let myCharacter = null;
let initialized = false;

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export async function loadTrpgLobby() {
  stopPolling();
  currentRoomId = null;
  $('#trpgLobby').style.display = 'block';
  $('#trpgRoomView').style.display = 'none';

  const { rooms } = await api('/api/trpg/rooms');
  const grid = $('#trpgRoomsGrid');
  if (!rooms.length) {
    grid.innerHTML = '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">大厅暂无房间，点击右上角创建一个剧本杀或跑团房间吧！</p></div>';
    return;
  }

  grid.innerHTML = rooms
    .map(
      (r) => `
      <article class="cyber-card" style="display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="chip chip-magenta">${escapeHtml(r.room_type)}</span>
          <span class="gb-time">角色 ${r.player_count}/${r.max_players} · 日志 ${r.log_count}</span>
        </div>
        <h3 style="margin:0;font-size:1.15rem;color:#fff;">${escapeHtml(r.title)}</h3>
        <p style="margin:0;color:var(--text-muted);font-size:0.89rem;flex:1;">${escapeHtml(r.synopsis || '暂无剧情简介')}</p>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
          <span class="gb-time">房主：${escapeHtml(r.creator_name)}</span>
          <button class="btn btn-sm btn-primary" data-enter-room="${r.id}" type="button">进入桌面 →</button>
        </div>
      </article>
    `
    )
    .join('');
}

function appendLogs(logs, reset = false) {
  const box = $('#trpgLogBox');
  if (reset) {
    box.innerHTML = '';
    lastLogId = 0;
  }
  if (!logs.length) return;

  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const html = logs
    .map((l) => {
      if (l.id > lastLogId) lastLogId = l.id;
      return `
        <div class="trpg-log-item type-${escapeHtml(l.msg_type)}">
          <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:3px;">
            <strong style="color:var(--cyan);font-size:0.86rem;">${escapeHtml(l.speaker)}</strong>
            <span class="gb-time">${escapeHtml(l.created_at)}</span>
          </div>
          <div style="white-space:pre-wrap;word-break:break-word;font-size:0.92rem;">${escapeHtml(l.content)}</div>
        </div>
      `;
    })
    .join('');

  box.insertAdjacentHTML('beforeend', html);
  if (reset || atBottom) {
    box.scrollTop = box.scrollHeight;
  }
}

function renderRoomSide(characters, clues, user) {
  myCharacter = user ? characters.find((c) => c.user_id === user.id) || null : null;

  const charsEl = $('#roomCharsList');
  if (!characters.length) {
    charsEl.innerHTML = '<p style="margin:0;color:var(--text-muted);font-size:0.86rem;">暂无角色入场，点击右上角创建你的角色卡。</p>';
  } else {
    charsEl.innerHTML = characters
      .map(
        (c) => `
        <div class="char-item">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>${escapeHtml(c.char_name)}</strong>
            <span class="chip">${escapeHtml(c.char_role)}</span>
          </div>
          <div class="gb-time" style="margin-top:4px;">
            玩家：${escapeHtml(c.player_nickname)} · HP <span style="color:var(--green);">${c.hp}</span> · SAN <span style="color:var(--yellow);">${c.san}</span>
          </div>
          ${c.secret_note ? `<div style="margin-top:6px;padding:6px 8px;background:rgba(255,0,127,0.12);border-left:2px solid var(--magenta);font-size:0.8rem;">🔒 我的底牌：${escapeHtml(c.secret_note)}</div>` : ''}
        </div>
      `
      )
      .join('');
  }

  const cluesEl = $('#roomCluesList');
  if (!clues.length) {
    cluesEl.innerHTML = '<p style="margin:0;color:var(--text-muted);font-size:0.86rem;">尚无公开线索。</p>';
  } else {
    cluesEl.innerHTML = clues
      .map(
        (cl) => `
        <div class="clue-item">
          <strong style="color:var(--yellow);font-size:0.9rem;">${escapeHtml(cl.title)}</strong>
          <p style="margin:4px 0 4px;font-size:0.85rem;color:#e8f2ff;white-space:pre-wrap;">${escapeHtml(cl.detail)}</p>
          <span class="gb-time">提交者：${escapeHtml(cl.author)} · ${escapeHtml(cl.created_at)}</span>
        </div>
      `
      )
      .join('');
  }
}

async function enterRoom(roomId, getUser) {
  stopPolling();
  currentRoomId = roomId;
  $('#trpgLobby').style.display = 'none';
  $('#trpgRoomView').style.display = 'block';

  const user = getUser();
  const data = await api(`/api/trpg/rooms/${roomId}`);
  $('#roomTypeBadge').textContent = data.room.room_type;
  $('#roomTitleHeading').textContent = data.room.title;
  $('#roomSynopsisText').textContent = data.room.synopsis || '';

  const canDel = user && (user.role === 'admin' || user.id === data.room.creator_id);
  $('#deleteRoomBtn').style.display = canDel ? 'inline-flex' : 'none';

  renderRoomSide(data.characters, data.clues, user);
  appendLogs(data.logs, true);

  // 3 秒增量同步日志与角色/线索
  pollTimer = setInterval(async () => {
    if (!currentRoomId || !$('#view-trpg').classList.contains('active')) return;
    try {
      const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
      renderRoomSide(fresh.characters, fresh.clues, getUser());
      appendLogs(fresh.logs, false);
    } catch {
      // 静默忽略偶发网络抖动
    }
  }, 3000);
}

export function initTrpg(getUser, promptLogin) {
  if (initialized) return;
  initialized = true;

  $('#trpgRoomsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-enter-room]');
    if (!btn) return;
    enterRoom(Number(btn.dataset.enterRoom), getUser).catch((err) => alert(err.message));
  });

  $('#backToLobbyBtn').addEventListener('click', () => {
    loadTrpgLobby();
  });

  $('#openCreateRoomBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('createRoomModal');
  });

  $('#createRoomForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#createRoomNotice', '正在搭建战局...');
    try {
      const { room } = await api('/api/trpg/rooms', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#rmTitle').value,
          room_type: $('#rmType').value,
          max_players: Number($('#rmMax').value) || 6,
          synopsis: $('#rmSynopsis').value,
        }),
      });
      $('#rmTitle').value = '';
      $('#rmSynopsis').value = '';
      setNotice('#createRoomNotice', '');
      closeModal('createRoomModal');
      await enterRoom(room.id, getUser);
    } catch (err) {
      setNotice('#createRoomNotice', err.message, 'err');
    }
  });

  $('#deleteRoomBtn').addEventListener('click', async () => {
    if (!currentRoomId || !confirm('确定关闭并永久删除此剧本房间吗？')) return;
    await api(`/api/trpg/rooms/${currentRoomId}`, { method: 'DELETE' });
    await loadTrpgLobby();
  });

  $('#openCharModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    if (myCharacter) {
      $('#chName').value = myCharacter.char_name;
      $('#chRole').value = myCharacter.char_role;
      $('#chHp').value = myCharacter.hp;
      $('#chSan').value = myCharacter.san;
      $('#chSecret').value = myCharacter.secret_note || '';
    } else {
      $('#chName').value = getUser().nickname;
      $('#chRole').value = '调查员';
      $('#chHp').value = 100;
      $('#chSan').value = 80;
      $('#chSecret').value = '';
    }
    openModal('charModal');
  });

  $('#charForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/character`, {
        method: 'POST',
        body: JSON.stringify({
          char_name: $('#chName').value,
          char_role: $('#chRole').value,
          hp: Number($('#chHp').value),
          san: Number($('#chSan').value),
          secret_note: $('#chSecret').value,
        }),
      });
      closeModal('charModal');
      const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
      renderRoomSide(fresh.characters, fresh.clues, getUser());
      appendLogs(fresh.logs, false);
    } catch (err) {
      setNotice('#charNotice', err.message, 'err');
    }
  });

  $('#openClueModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('clueModal');
  });

  $('#clueForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/clues`, {
        method: 'POST',
        body: JSON.stringify({
          title: $('#clTitle').value,
          detail: $('#clDetail').value,
        }),
      });
      $('#clTitle').value = '';
      $('#clDetail').value = '';
      closeModal('clueModal');
      const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
      renderRoomSide(fresh.characters, fresh.clues, getUser());
      appendLogs(fresh.logs, false);
    } catch (err) {
      setNotice('#clueNotice', err.message, 'err');
    }
  });

  const doRoll = async (expr) => {
    if (!getUser()) return promptLogin();
    try {
      const { log } = await api(`/api/trpg/rooms/${currentRoomId}/roll`, {
        method: 'POST',
        body: JSON.stringify({
          expr,
          reason: $('#customDiceReason').value,
        }),
      });
      appendLogs([log], false);
      setNotice('#trpgNotice', '');
    } catch (err) {
      setNotice('#trpgNotice', err.message, 'err');
    }
  };

  $$('[data-dice]').forEach((btn) => {
    btn.addEventListener('click', () => doRoll(btn.dataset.dice));
  });

  $('#rollCustomBtn').addEventListener('click', () => {
    doRoll($('#customDiceExpr').value.trim() || '1d100');
  });

  $('#trpgMsgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!getUser()) return promptLogin();
    const content = $('#trpgMsgInput').value.trim();
    if (!content) return;
    try {
      const { log } = await api(`/api/trpg/rooms/${currentRoomId}/logs`, {
        method: 'POST',
        body: JSON.stringify({
          msg_type: $('#trpgMsgType').value,
          content,
        }),
      });
      $('#trpgMsgInput').value = '';
      appendLogs([log], false);
      setNotice('#trpgNotice', '');
    } catch (err) {
      setNotice('#trpgNotice', err.message, 'err');
    }
  });
}
