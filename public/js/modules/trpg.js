import { $, $$, api, closeModal, escapeHtml, openModal, setNotice, showToast } from '../api.js';

let currentRoomId = null;
let currentRoomData = null;
let lastLogId = 0;
let pollTimer = null;
let myCharacter = null;
let activeClueCat = '';
let cachedLogs = [];
let seenLogIds = new Set();
let initialized = false;

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleNextPoll(getUser) {
  stopPolling();
  pollTimer = setTimeout(async () => {
    if (!currentRoomId) return;
    const isVisible = $('#view-trpg')?.classList.contains('active') && !document.hidden;
    const modalOpen = Boolean(document.querySelector('.modal-backdrop.open'));
    if (isVisible && !modalOpen) {
      try {
        await refreshRoomDelta(getUser);
      } catch {
        // 静默忽略偶发网络抖动
      }
    }
    if (currentRoomId) scheduleNextPoll(getUser);
  }, 3500);
}

export async function loadTrpgLobby() {
  stopPolling();
  currentRoomId = null;
  currentRoomData = null;
  $('#trpgLobby').style.display = 'block';
  $('#trpgRoomView').style.display = 'none';

  const { rooms } = await api('/api/trpg/rooms');
  const grid = $('#trpgRoomsGrid');
  if (!rooms.length) {
    grid.innerHTML =
      '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">大厅暂无房间，点击右上角创建一个剧本杀或跑团房间吧！</p></div>';
    return;
  }

  grid.innerHTML = rooms
    .map(
      (r) => `
      <article class="cyber-card" style="display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;align-items:center;">
            <span class="chip chip-magenta">${escapeHtml(r.room_type)}</span>
            <span class="chip">第 ${r.current_act || 1} 幕</span>
          </div>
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

function renderActs(room, isHost) {
  const acts = room.acts || [];
  const cur = room.current_act || 1;
  const stepsEl = $('#roomActSteps');
  stepsEl.innerHTML = acts
    .map((label, idx) => {
      const num = idx + 1;
      const cls = num === cur ? 'current' : num < cur ? 'passed' : '';
      return `
        <button type="button" class="act-step ${cls} ${isHost ? 'clickable' : ''}" data-set-act="${num}" ${isHost ? '' : 'disabled'}>
          <div style="font-family:var(--font-mono);font-size:0.68rem;opacity:0.8;">ACT 0${num}</div>
          <div>${escapeHtml(label)}</div>
        </button>
      `;
    })
    .join('');

  const nextBtn = $('#nextActBtn');
  if (isHost && cur < acts.length) {
    nextBtn.style.display = 'inline-flex';
    nextBtn.dataset.nextAct = String(cur + 1);
  } else {
    nextBtn.style.display = 'none';
  }
}

function appendLogs(logs, reset = false) {
  const box = $('#trpgLogBox');
  if (reset) {
    box.innerHTML = '';
    cachedLogs = [];
    seenLogIds = new Set();
    lastLogId = 0;
  }
  const freshLogs = (logs || []).filter((l) => {
    if (seenLogIds.has(l.id)) return false;
    seenLogIds.add(l.id);
    return true;
  });
  if (!freshLogs.length) return;

  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 65;
  const html = freshLogs
    .map((l) => {
      if (l.id > lastLogId) lastLogId = l.id;
      cachedLogs.push(l);
      return `
        <div class="trpg-log-item type-${escapeHtml(l.msg_type)}">
          <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:3px;flex-wrap:wrap;">
            <strong style="color:${l.is_secret ? 'var(--purple)' : 'var(--cyan)'};font-size:0.86rem;">${escapeHtml(l.speaker)}</strong>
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

function syncWhisperTargets(characters, user) {
  const sel = $('#trpgWhisperTarget');
  const clueSel = $('#clTargetUser');
  const prevVal = sel.value;

  const others = (characters || []).filter((c) => !user || c.user_id !== user.id);
  sel.innerHTML = [
    '<option value="all">🌐 全员公开</option>',
    '<option value="kp">🔒 密语给房主/KP</option>',
    ...others.map(
      (c) => `<option value="${c.user_id}">🔒 密语给 ${escapeHtml(c.char_name)}</option>`
    ),
  ].join('');
  if (Array.from(sel.options).some((o) => o.value === prevVal)) {
    sel.value = prevVal;
  }

  if (clueSel) {
    clueSel.innerHTML = [
      '<option value="">🌐 全员公开</option>',
      ...(characters || []).map(
        (c) => `<option value="${c.user_id}">🔒 仅发给 ${escapeHtml(c.char_name)}</option>`
      ),
    ].join('');
  }
}

function renderRoomSide(data, user) {
  const { characters, clues, polls, isHost } = data;
  myCharacter = user ? characters.find((c) => c.user_id === user.id) || null : null;
  syncWhisperTargets(characters, user);

  // 1. 角色卡（含交互式 HP / SAN 快捷条）
  const charsEl = $('#roomCharsList');
  if (!characters.length) {
    charsEl.innerHTML =
      '<p style="margin:0;color:var(--text-muted);font-size:0.86rem;">暂无角色入场，点击右上角创建你的角色卡。</p>';
  } else {
    charsEl.innerHTML = characters
      .map((c) => {
        const isMine = user && c.user_id === user.id;
        const hpPct = Math.min(100, Math.max(0, c.hp));
        const sanPct = Math.min(100, Math.max(0, c.san));
        return `
          <div class="char-item">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong>${escapeHtml(c.char_name)}</strong>
              <span class="chip">${escapeHtml(c.char_role)}</span>
            </div>
            <div class="gb-time" style="margin-top:2px;">玩家：${escapeHtml(c.player_nickname)}</div>

            <div class="stat-bar-row">
              <span style="color:var(--green);width:54px;">HP ${c.hp}</span>
              <span class="stat-mini-bar"><i style="width:${hpPct}%;background:var(--green);"></i></span>
              ${isMine ? `<button class="quick-cmd" data-stat-delta="hp:-5" type="button">-5</button><button class="quick-cmd" data-stat-delta="hp:5" type="button">+5</button>` : ''}
            </div>
            <div class="stat-bar-row">
              <span style="color:${c.san <= 20 ? 'var(--danger)' : 'var(--yellow)'};width:54px;">SAN ${c.san}</span>
              <span class="stat-mini-bar"><i style="width:${sanPct}%;background:${c.san <= 20 ? 'var(--danger)' : 'var(--yellow)'};"></i></span>
              ${isMine ? `<button class="quick-cmd" data-stat-delta="san:-5" type="button">-5</button><button class="quick-cmd" data-stat-delta="san:5" type="button">+5</button>` : ''}
            </div>

            ${c.secret_note ? `<div style="margin-top:6px;padding:6px 8px;background:rgba(255,0,127,0.12);border-left:2px solid var(--magenta);font-size:0.8rem;">🔒 秘密底牌：${escapeHtml(c.secret_note)}</div>` : ''}
          </div>
        `;
      })
      .join('');
  }

  // 2. 投票台
  const pollsEl = $('#roomPollsList');
  if (!polls?.length) {
    pollsEl.innerHTML =
      '<p style="margin:0;color:var(--text-muted);font-size:0.84rem;">暂无投票，关键推理时刻可点右上角发起指认或抉择投票。</p>';
  } else {
    pollsEl.innerHTML = polls
      .map((p) => {
        const canClose = user && p.status === 'open' && isHost;
        const optsHtml = p.options
          .map((opt, idx) => {
            const cnt = p.counts[idx] || 0;
            const pct = p.totalVotes > 0 ? Math.round((cnt / p.totalVotes) * 100) : 0;
            return `
              <button type="button" class="poll-opt-btn ${p.myVote === idx ? 'voted' : ''}" data-vote-poll="${p.id}" data-vote-opt="${idx}" ${p.status !== 'open' ? 'disabled' : ''}>
                <div style="display:flex;justify-content:space-between;width:100%;">
                  <span>${p.myVote === idx ? '✓ ' : ''}${escapeHtml(opt)}</span>
                  <span class="gb-time">${cnt} 票 (${pct}%)</span>
                </div>
                <div class="poll-bar-track"><div class="poll-bar-fill" style="width:${pct}%"></div></div>
              </button>
            `;
          })
          .join('');

        return `
          <div class="poll-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="font-size:0.9rem;">${escapeHtml(p.question)}</strong>
              <span class="chip ${p.status === 'open' ? 'chip-green' : 'chip-danger'}">${p.status === 'open' ? '投票中' : '已封盘'}</span>
            </div>
            ${optsHtml}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
              <span class="gb-time">共 ${p.totalVotes} 票 · 发起：${escapeHtml(p.creator_name)}</span>
              ${canClose ? `<button class="btn btn-sm btn-yellow" data-close-poll="${p.id}" type="button">封盘公示</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  // 3. 线索板（含分类过滤与删除）
  const filteredClues = activeClueCat
    ? (clues || []).filter((cl) => (cl.category || '物证') === activeClueCat)
    : clues || [];
  const cluesEl = $('#roomCluesList');
  if (!filteredClues.length) {
    cluesEl.innerHTML = '<p style="margin:0;color:var(--text-muted);font-size:0.86rem;">当前分类下尚无线索。</p>';
  } else {
    cluesEl.innerHTML = filteredClues
      .map(
        (cl) => `
        <div class="clue-item">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <strong style="color:var(--yellow);font-size:0.9rem;">${escapeHtml(cl.title)}</strong>
            <div style="display:flex;gap:4px;align-items:center;">
              <span class="chip">${escapeHtml(cl.category || '物证')}</span>
              ${cl.target_user_id ? '<span class="chip chip-magenta">🔒 私密</span>' : ''}
              ${isHost || (user && cl.author === user.nickname) ? `<button class="btn btn-sm btn-danger" data-del-clue="${cl.id}" type="button" style="padding:1px 6px;">×</button>` : ''}
            </div>
          </div>
          <p style="margin:4px 0 4px;font-size:0.85rem;color:#e8f2ff;white-space:pre-wrap;">${escapeHtml(cl.detail)}</p>
          <span class="gb-time">提交者：${escapeHtml(cl.author)} · ${escapeHtml(cl.created_at)}</span>
        </div>
      `
      )
      .join('');
  }
}

async function refreshRoomDelta(getUser) {
  if (!currentRoomId) return;
  const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
  currentRoomData = fresh;
  renderActs(fresh.room, fresh.isHost);
  renderRoomSide(fresh, getUser());
  appendLogs(fresh.logs, false);
}

export async function enterRoomById(roomId, getUser) {
  stopPolling();
  currentRoomId = roomId;
  activeClueCat = '';
  $$('#clueCatFilter button').forEach((b) => b.classList.toggle('btn-primary', b.dataset.clueCat === ''));

  $('#trpgLobby').style.display = 'none';
  $('#trpgRoomView').style.display = 'block';

  const user = getUser();
  const data = await api(`/api/trpg/rooms/${roomId}`);
  currentRoomData = data;
  $('#roomTypeBadge').textContent = data.room.room_type;
  $('#roomTitleHeading').textContent = data.room.title;
  $('#roomSynopsisText').textContent = data.room.synopsis || '';
  $('#deleteRoomBtn').style.display = data.isHost ? 'inline-flex' : 'none';

  renderActs(data.room, data.isHost);
  renderRoomSide(data, user);
  appendLogs(data.logs, true);
  scheduleNextPoll(getUser);
}

const enterRoom = enterRoomById;

function exportBattleReport() {
  if (!currentRoomData) return;
  const { room, characters, clues, polls } = currentRoomData;
  const lines = [
    `# ${room.title} — 剧本杀 / 跑团复盘战报`,
    '',
    `- **玩法类型**：${room.room_type}`,
    `- **房主 / KP**：${room.creator_name}`,
    `- **当前幕次**：${room.acts?.[room.current_act - 1] || `第 ${room.current_act} 幕`}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
    '',
    '## 一、背景简介',
    room.synopsis || '（无）',
    '',
    '## 二、参演角色表',
    ...(characters.length
      ? characters.map((c) => `- **${c.char_name}**（${c.char_role} / 玩家：${c.player_nickname}）— HP: ${c.hp}, SAN: ${c.san}`)
      : ['- 暂无角色']),
    '',
    '## 三、线索证据清单',
    ...(clues.length
      ? clues.map((cl) => `- **[${cl.category || '物证'}] ${cl.title}**（${cl.author}）：${cl.detail}`)
      : ['- 暂无线索']),
    '',
    '## 四、投票结果记录',
    ...(polls?.length
      ? polls.map(
          (p) =>
            `- **${p.question}**（${p.status === 'open' ? '进行中' : '已封盘'}）：${p.options.map((o, i) => `${o} ${p.counts[i]}票`).join(' / ')}`
        )
      : ['- 暂无投票']),
    '',
    '## 五、完整推演日志',
    ...cachedLogs.map((l) => `- \`[${l.created_at}]\` **${l.speaker}**：${l.content}`),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `trpg-report-room-${room.id}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function initTrpg(getUser, promptLogin) {
  if (initialized) return;
  initialized = true;

  $('#trpgRoomsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-enter-room]');
    if (!btn) return;
    enterRoom(Number(btn.dataset.enterRoom), getUser).catch((err) => alert(err.message));
  });

  $('#backToLobbyBtn').addEventListener('click', () => loadTrpgLobby());
  $('#exportReportBtn').addEventListener('click', exportBattleReport);

  // 多幕推进
  const setAct = async (actNum) => {
    if (!currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/act`, {
        method: 'PUT',
        body: JSON.stringify({ act: actNum }),
      });
      await refreshRoomDelta(getUser);
    } catch (err) {
      setNotice('#trpgNotice', err.message, 'err');
    }
  };

  $('#roomActSteps').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-set-act]');
    if (!btn || btn.disabled) return;
    setAct(Number(btn.dataset.setAct));
  });

  $('#nextActBtn').addEventListener('click', (e) => {
    const next = Number(e.currentTarget.dataset.nextAct);
    if (next) setAct(next);
  });

  // 快捷增减 HP / SAN
  $('#roomCharsList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-stat-delta]');
    if (!btn || !currentRoomId) return;
    const [field, valStr] = btn.dataset.statDelta.split(':');
    const delta = Number(valStr);
    const body = field === 'hp' ? { hpDelta: delta } : { sanDelta: delta };
    await api(`/api/trpg/rooms/${currentRoomId}/character/stats`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    await refreshRoomDelta(getUser);
  });

  // 线索分类与删除
  $('#clueCatFilter').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clue-cat]');
    if (!btn) return;
    activeClueCat = btn.dataset.clueCat || '';
    $$('#clueCatFilter button').forEach((b) => b.classList.toggle('btn-primary', b === btn));
    if (currentRoomData) renderRoomSide(currentRoomData, getUser());
  });

  $('#roomCluesList').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-clue]');
    if (!delBtn || !confirm('确定删除这条线索吗？')) return;
    await api(`/api/trpg/rooms/${currentRoomId}/clues/${delBtn.dataset.delClue}`, { method: 'DELETE' });
    await refreshRoomDelta(getUser);
  });

  // 发起投票 / 投票 / 封盘
  $('#openPollModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('pollModal');
  });

  $('#pollForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const options = $('#pollOptions')
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api(`/api/trpg/rooms/${currentRoomId}/polls`, {
        method: 'POST',
        body: JSON.stringify({ question: $('#pollQuestion').value, options }),
      });
      $('#pollQuestion').value = '';
      $('#pollOptions').value = '';
      setNotice('#pollNotice', '');
      closeModal('pollModal');
      await refreshRoomDelta(getUser);
    } catch (err) {
      setNotice('#pollNotice', err.message, 'err');
    }
  });

  $('#roomPollsList').addEventListener('click', async (e) => {
    const voteBtn = e.target.closest('[data-vote-poll]');
    if (voteBtn) {
      if (!getUser()) return promptLogin();
      await api(`/api/trpg/rooms/${currentRoomId}/polls/${voteBtn.dataset.votePoll}/vote`, {
        method: 'POST',
        body: JSON.stringify({ option_index: Number(voteBtn.dataset.voteOpt) }),
      });
      await refreshRoomDelta(getUser);
      return;
    }
    const closeBtn = e.target.closest('[data-close-poll]');
    if (closeBtn && confirm('确定封盘并向全员公示投票结果吗？')) {
      await api(`/api/trpg/rooms/${currentRoomId}/polls/${closeBtn.dataset.closePoll}/close`, {
        method: 'POST',
      });
      await refreshRoomDelta(getUser);
    }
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
      await refreshRoomDelta(getUser);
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
          category: $('#clCategory').value,
          target_user_id: $('#clTargetUser').value || null,
          title: $('#clTitle').value,
          detail: $('#clDetail').value,
        }),
      });
      $('#clTitle').value = '';
      $('#clDetail').value = '';
      closeModal('clueModal');
      await refreshRoomDelta(getUser);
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
          secret: $('#secretRollCheck').checked,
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
          target: $('#trpgWhisperTarget').value,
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
