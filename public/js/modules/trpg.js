import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  readFileAsDataUrl,
  setNotice,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import { syncSceneWithActivity, triggerGlitchFlash } from './fx.js';

let currentRoomId = null;
let currentRoomData = null;
let lastLogId = 0;
let roomEventSource = null;
let myCharacter = null;
let activeClueCat = '';
let activeLeftTab = 'chars'; // 'chars' | 'polls'
let activeLobbyFilter = 'all'; // 'all' | 'mine' | 'recruiting'
let cachedRooms = [];
let cachedLogs = [];
let seenLogIds = new Set();
let onlineUserSet = new Set();
let pendingClueImgData = '';
let selectedMsgType = 'ic';
let initialized = false;

function closeRoomStream() {
  if (roomEventSource) {
    roomEventSource.close();
    roomEventSource = null;
  }
  const banner = $('#trpgStreamBanner');
  if (banner) banner.style.display = 'none';
}

function renderLobbyCards() {
  const grid = $('#trpgRoomsGrid');
  let list = cachedRooms;
  if (activeLobbyFilter === 'mine') {
    list = list.filter((r) => r.joined_by_me);
  } else if (activeLobbyFilter === 'recruiting') {
    list = list.filter((r) => r.player_count < r.max_players);
  }

  const aiQuickCard = `
    <article class="cyber-card ai-quick-room-card">
      <span class="badge badge-primary">🤖 AI 编剧速开</span>
      <h3 style="margin:6px 0 4px;font-size:1.1rem;color:var(--fg-1);">一分钟定制原创剧本战局</h3>
      <p style="margin:0 0 12px;color:var(--fg-2);font-size:0.88rem;flex:1;">输入任意一句话脑洞，自动生成世界观、KP 开场导言与 2 条初始调查线索。</p>
      <form id="lobbyAiRoomForm" style="display:flex;gap:8px;">
        <input id="lobbyAiThemeInput" type="text" maxlength="40" placeholder="如：停电的深海潜艇" style="padding:7px 10px;font-size:0.85rem;" />
        <button class="btn btn-sm btn-primary" type="submit">速开 →</button>
      </form>
    </article>
  `;

  if (!list.length) {
    grid.innerHTML =
      `<div class="cyber-card"><p style="margin:0;color:var(--fg-2);">当前筛选下暂无战局。</p></div>` + aiQuickCard;
    return;
  }

  const cardsHtml = list
    .map((r) => {
      const statusText = r.current_act > 1 ? '推演进行中' : '招募入座中';
      const statusCls = r.current_act > 1 ? 'badge-primary' : 'badge-success';
      const avatars = (r.players || [])
        .map(
          (p) =>
            `<span class="mini-avatar" style="background:${escapeHtml(p.avatar_color || '#00f0ff')};" title="${escapeHtml(p.char_name)}">${escapeHtml((p.char_name || 'P').slice(0, 1))}</span>`
        )
        .join('');

      return `
        <article class="cyber-card" style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;gap:6px;align-items:center;">
              <span class="badge ${statusCls}">${statusText}</span>
              <span class="badge">${escapeHtml(r.room_type)} · 第 ${r.current_act || 1} 幕</span>
            </div>
            <span class="gb-time">角色 ${r.player_count}/${r.max_players}${r.online_count ? ` · 🟢 ${r.online_count} 在线` : ''}</span>
          </div>
          <h3 style="margin:0;font-size:1.15rem;color:var(--fg-1);">${escapeHtml(r.title)}</h3>
          <p style="margin:0;color:var(--fg-2);font-size:0.88rem;flex:1;">${escapeHtml(r.synopsis || '暂无剧情简介')}</p>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <div class="avatar-stack">${avatars}</div>
              <span class="gb-time">KP: ${escapeHtml(r.creator_name)}</span>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-sm btn-ghost" data-copy-invite="${r.id}" type="button" title="复制邀请链接给朋友">🔗 邀请</button>
              <button class="btn btn-sm btn-primary" data-enter-room="${r.id}" type="button">${r.joined_by_me ? '回到桌面 →' : '入座 / 旁观 →'}</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  grid.innerHTML = cardsHtml + aiQuickCard;
}

export async function loadTrpgLobby() {
  closeRoomStream();
  currentRoomId = null;
  currentRoomData = null;
  $('#trpgLobby').style.display = 'block';
  $('#trpgRoomView').style.display = 'none';

  const { rooms } = await api('/api/trpg/rooms');
  cachedRooms = rooms || [];
  renderLobbyCards();
}

function renderActs(room, isHost) {
  const acts = room.acts || [];
  const cur = room.current_act || 1;
  $('#roomActSteps').innerHTML = acts
    .map((label, idx) => {
      const num = idx + 1;
      const cls = num === cur ? 'current' : num < cur ? 'passed' : '';
      return `
        <button type="button" class="act-pill ${cls} ${isHost ? 'clickable' : ''}" data-set-act="${num}" ${isHost ? '' : 'disabled'} title="${escapeHtml(label)}">
          <span>${num}. ${escapeHtml(label.replace(/^第.幕[:：]?/, ''))}</span>
        </button>
      `;
    })
    .join('');

  const prevBtn = $('#prevActBtn');
  const nextBtn = $('#nextActBtn');
  if (prevBtn) {
    prevBtn.style.display = isHost && cur > 1 ? 'inline-flex' : 'none';
    prevBtn.dataset.targetAct = String(cur - 1);
  }
  if (nextBtn) {
    nextBtn.style.display = isHost && cur < acts.length ? 'inline-flex' : 'none';
    nextBtn.dataset.targetAct = String(cur + 1);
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

  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 70;
  const html = freshLogs
    .map((l) => {
      if (l.id > lastLogId) lastLogId = l.id;
      cachedLogs.push(l);
      if (l.msg_type === 'act') {
        return `<div class="trpg-act-divider">${escapeHtml(l.content)}</div>`;
      }
      return `
        <div class="trpg-log-item type-${escapeHtml(l.msg_type)}">
          <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:2px;flex-wrap:wrap;">
            <strong style="color:${l.is_secret ? 'var(--c-private)' : 'var(--c-primary)'};font-size:0.84rem;">${escapeHtml(l.speaker)}</strong>
            ${timeTagHtml(l.created_at)}
          </div>
          <div style="white-space:pre-wrap;word-break:break-word;font-size:0.9rem;">${escapeHtml(l.content)}</div>
        </div>
      `;
    })
    .join('');

  box.insertAdjacentHTML('beforeend', html);
  if (reset || atBottom) {
    box.scrollTop = box.scrollHeight;
  }
}

function syncWhisperAndSkillOptions(characters, user) {
  const sel = $('#trpgWhisperTarget');
  const clueSel = $('#clTargetUser');
  const skillSel = $('#diceSkillSelect');
  const prevVal = sel.value;

  const others = (characters || []).filter((c) => !user || c.user_id !== user.id);
  sel.innerHTML = [
    '<option value="all">🌐 全员公开</option>',
    '<option value="kp">🔒 密语给 KP</option>',
    ...others.map((c) => `<option value="${c.user_id}">🔒 密语 → ${escapeHtml(c.char_name)}</option>`),
  ].join('');
  if (Array.from(sel.options).some((o) => o.value === prevVal)) {
    sel.value = prevVal;
  }
  $('#trpgComposerWrap')?.classList.toggle('whisper-mode', sel.value !== 'all');

  if (clueSel && !$('#clueModal')?.classList.contains('open')) {
    clueSel.innerHTML = [
      '<option value="">🌐 全员公开</option>',
      ...(characters || []).map((c) => `<option value="${c.user_id}">🔒 仅发给 ${escapeHtml(c.char_name)}</option>`),
    ].join('');
  }

  if (skillSel) {
    const skills = myCharacter?.skills || {};
    const prevSkill = skillSel.value;
    skillSel.innerHTML = [
      '<option value="">自由检定项</option>',
      ...Object.entries(skills).map(
        ([k, v]) => `<option value="${escapeHtml(k)}">🎯 ${escapeHtml(k)} (${v})</option>`
      ),
    ].join('');
    if (Array.from(skillSel.options).some((o) => o.value === prevSkill)) {
      skillSel.value = prevSkill;
    }
  }
}

function renderRoomSide(data, user) {
  const { characters, clues, polls, isHost, room } = data;
  onlineUserSet = new Set(data.onlineUserIds || []);
  myCharacter = user ? characters.find((c) => c.user_id === user.id) || null : null;
  syncWhisperAndSkillOptions(characters, user);

  // 更新左侧 Tab 角标（有进行中投票亮红点，无投票默认折叠在 Tab 内不占高度，评审 3.5 #14）
  const openPollsCount = (polls || []).filter((p) => p.status === 'open').length;
  $('#tabPollsBadge').textContent = openPollsCount > 0 ? `${openPollsCount}` : `${polls?.length || 0}`;
  $('#tabPollsBadge').classList.toggle('badge-accent', openPollsCount > 0);
  $('#tabCharsBadge').textContent = `${characters.length}/${room.max_players}`;

  // 1. 角色卡列表（空状态为大号入座 CTA，支持当前/上限比例血条、在线绿点、技能快捷掷骰）
  const charsEl = $('#roomCharsList');
  const joinCta = !myCharacter
    ? `<button class="btn btn-primary" id="inlineJoinCharBtn" type="button" style="width:100%;margin-bottom:10px;">🎭 创建我的角色入座</button>`
    : '';

  if (!characters.length) {
    charsEl.innerHTML =
      joinCta + '<div class="empty-hint">桌面虚位以待，创建你的第一张角色卡开始扮演吧。</div>';
  } else {
    charsEl.innerHTML =
      joinCta +
      characters
        .map((c) => {
          const isMine = user && c.user_id === user.id;
          const isOnline = onlineUserSet.has(c.user_id);
          const hpMax = Math.max(c.hp_max || 100, 1);
          const sanMax = Math.max(c.san_max || 80, 1);
          const hpPct = Math.min(100, Math.max(0, Math.round((c.hp / hpMax) * 100)));
          const sanPct = Math.min(100, Math.max(0, Math.round((c.san / sanMax) * 100)));
          const skillChips = isMine
            ? Object.entries(c.skills || {})
                .map(
                  ([k, v]) =>
                    `<button type="button" class="badge skill-roll-chip" data-quick-skill="${escapeHtml(k)}" title="点击掷 d100 检定 ${escapeHtml(k)}">${escapeHtml(k)} ${v}</button>`
                )
                .join('')
            : '';

          return `
            <div class="char-item">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <strong style="display:inline-flex;align-items:center;gap:6px;">
                  <i class="presence-dot ${isOnline ? 'online' : ''}" title="${isOnline ? '当前在线' : '离线'}"></i>
                  ${escapeHtml(c.char_name)}
                </strong>
                <span class="badge">${escapeHtml(c.char_role)}</span>
              </div>
              <div class="gb-time" style="margin-top:2px;">玩家：${escapeHtml(c.player_nickname)}${c.user_id === room.creator_id ? ' · KP' : ''}</div>

              <div class="stat-bar-row">
                <span style="color:var(--c-success);width:72px;">HP ${c.hp}/${hpMax}</span>
                <span class="stat-mini-bar"><i style="width:${hpPct}%;background:var(--c-success);"></i></span>
                ${isMine ? `<button class="icon-act-btn" data-stat-delta="hp:-5" type="button">-5</button><button class="icon-act-btn" data-stat-delta="hp:5" type="button">+5</button>` : ''}
              </div>
              <div class="stat-bar-row">
                <span style="color:${c.san <= 20 ? 'var(--c-danger)' : 'var(--c-highlight)'};width:72px;">SAN ${c.san}/${sanMax}</span>
                <span class="stat-mini-bar"><i style="width:${sanPct}%;background:${c.san <= 20 ? 'var(--c-danger)' : 'var(--c-highlight)'};"></i></span>
                ${isMine ? `<button class="icon-act-btn" data-stat-delta="san:-5" type="button">-5</button><button class="icon-act-btn" data-stat-delta="san:5" type="button">+5</button>` : ''}
              </div>

              ${skillChips ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">${skillChips}</div>` : ''}
              ${c.secret_note ? `<div class="secret-note-box">🔒 秘密底牌（仅本人与 KP 可见）：${escapeHtml(c.secret_note)}</div>` : ''}
            </div>
          `;
        })
        .join('');
  }

  // 2. 投票面板
  const pollsEl = $('#roomPollsList');
  if (!polls?.length) {
    pollsEl.innerHTML = '<div class="empty-hint">当前尚无投票议题，推理成熟时可点击上方「+ 发起投票」。</div>';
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
              <strong style="font-size:0.88rem;">${escapeHtml(p.question)}</strong>
              <span class="badge ${p.status === 'open' ? 'badge-success' : 'badge-danger'}">${p.status === 'open' ? '进行中' : '已封盘'}</span>
            </div>
            ${optsHtml}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
              <span class="gb-time">一人一票 · 共 ${p.totalVotes} 票</span>
              ${canClose ? `<button class="btn btn-sm btn-ghost-accent" data-close-poll="${p.id}" type="button">封盘公示</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  // 3. 右栏线索板（相对时间、悬停删除、按幕解锁标签、配图）
  const filteredClues = activeClueCat
    ? (clues || []).filter((cl) => (cl.category || '物证') === activeClueCat)
    : clues || [];
  const cluesEl = $('#roomCluesList');
  if (!filteredClues.length) {
    cluesEl.innerHTML = '<div class="empty-hint">当前分类暂无线索证据。</div>';
  } else {
    cluesEl.innerHTML = filteredClues
      .map((cl) => {
        const canDel = isHost || (user && cl.author === user.nickname);
        const lockedFuture = isHost && Number(cl.unlock_act || 1) > room.current_act;
        return `
          <div class="clue-item">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
              <strong style="color:var(--fg-1);font-size:0.88rem;">${escapeHtml(cl.title)}</strong>
              <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                <span class="badge">${escapeHtml(cl.category || '物证')}</span>
                ${cl.target_user_id ? '<span class="badge badge-private">🔒 密档</span>' : ''}
                ${lockedFuture ? `<span class="badge badge-highlight" title="玩家将在该幕解锁">⏳ 第${cl.unlock_act}幕公开</span>` : ''}
                ${canDel ? `<button class="clue-hover-del" data-del-clue="${cl.id}" type="button" title="删除线索">🗑</button>` : ''}
              </div>
            </div>
            <p style="margin:6px 0;font-size:0.84rem;color:var(--fg-2);white-space:pre-wrap;">${escapeHtml(cl.detail)}</p>
            ${cl.image_url ? `<img src="${escapeHtml(cl.image_url)}" alt="线索配图" class="clue-img" data-zoom-clue="${escapeHtml(cl.image_url)}" />` : ''}
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="gb-time">提交：${escapeHtml(cl.author)}</span>
              ${timeTagHtml(cl.created_at)}
            </div>
          </div>
        `;
      })
      .join('');
  }
}

async function syncRoomStateOnly(getUser) {
  if (!currentRoomId) return;
  const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
  currentRoomData = fresh;
  renderActs(fresh.room, fresh.isHost);
  renderRoomSide(fresh, getUser());
  appendLogs(fresh.logs, false);
}

function connectRoomSse(roomId, getUser) {
  closeRoomStream();
  const banner = $('#trpgStreamBanner');
  const es = new EventSource(`/api/trpg/rooms/${roomId}/stream?after=${lastLogId}`);
  roomEventSource = es;

  es.onopen = () => {
    if (banner) banner.style.display = 'none';
  };

  es.addEventListener('log', (ev) => {
    try {
      const { log } = JSON.parse(ev.data);
      if (log) appendLogs([log], false);
    } catch {
      // ignore
    }
  });

  es.addEventListener('sync', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (payload.reason === 'act' && payload.currentAct) {
        // 幕次音景联动（评审 4.3.1）
        const actScenes = ['rain', 'synth', 'orbit', 'lofi'];
        syncSceneWithActivity(actScenes[(payload.currentAct - 1) % actScenes.length]);
      }
      if (payload.reason === 'poll') {
        activeLeftTab = 'polls';
        syncLeftTabsUI();
      }
      syncRoomStateOnly(getUser).catch(() => {});
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    if (banner && currentRoomId === roomId) {
      banner.style.display = 'block';
    }
  };
}

function syncLeftTabsUI() {
  $$('[data-trpg-left-tab]').forEach((b) =>
    b.classList.toggle('active', b.dataset.trpgLeftTab === activeLeftTab)
  );
  $('#trpgLeftCharsPane').style.display = activeLeftTab === 'chars' ? 'block' : 'none';
  $('#trpgLeftPollsPane').style.display = activeLeftTab === 'polls' ? 'block' : 'none';
}

export async function enterRoomById(roomId, getUser) {
  closeRoomStream();
  currentRoomId = roomId;
  activeClueCat = '';
  activeLeftTab = 'chars';
  syncLeftTabsUI();
  $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b.dataset.clueCat === ''));

  $('#trpgLobby').style.display = 'none';
  $('#trpgRoomView').style.display = 'flex';

  const user = getUser();
  const data = await api(`/api/trpg/rooms/${roomId}`);
  currentRoomData = data;
  $('#roomTypeBadge').textContent = data.room.room_type;
  $('#roomTitleHeading').textContent = data.room.title;
  $('#roomSynopsisText').textContent = data.room.synopsis || '房主暂未填写开场导言。';
  $('#roomHostNameBadge').textContent = `KP: ${data.room.creator_name}`;
  $('#deleteRoomMenuBtn').style.display = data.isHost ? 'block' : 'none';
  const archiveWorkBtn = $('#archiveReportToWorkBtn');
  if (archiveWorkBtn) {
    archiveWorkBtn.style.display = data.isHost && user?.role === 'admin' ? 'block' : 'none';
  }

  renderActs(data.room, data.isHost);
  renderRoomSide(data, user);
  appendLogs(data.logs, true);
  connectRoomSse(roomId, getUser);

  // 未登录受邀朋友进入房间时，在输入栏提示一键游客昵称入座（评审 2.3 & 3.5）
  const guestBar = $('#trpgGuestQuickJoinBar');
  if (guestBar) {
    guestBar.style.display = user ? 'none' : 'flex';
  }
}

function copyInviteLink(roomId) {
  const url = `${window.location.origin}/?inviteRoom=${roomId}#trpg`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url);
    showToast('🔗 已复制房间邀请链接，发给朋友即可一键免注册入座！', 'ok');
  } else {
    prompt('复制房间邀请链接：', url);
  }
}

function buildBattleReportMarkdown() {
  if (!currentRoomData) return '';
  const { room, characters, clues, polls } = currentRoomData;
  const lines = [
    `# ${room.title} — 剧本杀 / 跑团复盘战报`,
    '',
    `- **玩法类型**：${room.room_type}`,
    `- **主持人 (KP)**：${room.creator_name}`,
    `- **当前幕次**：${room.acts?.[room.current_act - 1] || `第 ${room.current_act} 幕`}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
    '',
    '## 一、背景简介',
    room.synopsis || '（无）',
    '',
    '## 二、参演角色表',
    ...(characters.length
      ? characters.map((c) => `- **${c.char_name}**（${c.char_role} / 玩家：${c.player_nickname}）— HP: ${c.hp}/${c.hp_max}, SAN: ${c.san}/${c.san_max}`)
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
  return lines.join('\n');
}

function exportBattleReport() {
  if (!currentRoomData) return;
  const md = buildBattleReportMarkdown();
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `trpg-report-room-${currentRoomData.room.id}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function initTrpg(getUser, promptLogin, onGuestLoggedIn, onArchiveToWork = null) {
  if (initialized) return;
  initialized = true;

  // 大厅过滤
  $$('[data-lobby-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLobbyFilter = btn.dataset.lobbyFilter;
      $$('[data-lobby-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderLobbyCards();
    });
  });

  $('#trpgRoomsGrid').addEventListener('click', (e) => {
    const inv = e.target.closest('[data-copy-invite]');
    if (inv) {
      copyInviteLink(Number(inv.dataset.copyInvite));
      return;
    }
    const btn = e.target.closest('[data-enter-room]');
    if (!btn) return;
    enterRoomById(Number(btn.dataset.enterRoom), getUser).catch((err) => showToast(err.message, 'err'));
  });

  // 大厅内 AI 速开一局表单（评审 3.5 #12）
  $('#trpgRoomsGrid').addEventListener('submit', async (e) => {
    if (e.target.id !== 'lobbyAiRoomForm') return;
    e.preventDefault();
    if (!getUser()) return promptLogin();
    const theme = $('#lobbyAiThemeInput')?.value?.trim() || '雨夜失联档案';
    try {
      const { sessions } = await api('/api/chat/sessions');
      const sid = sessions[0]?.id;
      const res = await api(`/api/chat/sessions/${sid}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: `/newroom ${theme}` }),
      });
      if (res.meta?.createdRoomId) {
        showToast('🎭 AI 剧本房间已生成！', 'ok');
        await enterRoomById(res.meta.createdRoomId, getUser);
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#backToLobbyBtn').addEventListener('click', () => loadTrpgLobby());

  // 房间右上角 ⋯ 更多菜单（收起导出、邀请与安全删除房间，评审 3.5 #14）
  $('#roomMoreMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('#roomMoreDropdown')?.classList.toggle('open');
  });

  $('#copyRoomInviteBtn')?.addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (currentRoomId) copyInviteLink(currentRoomId);
  });

  $('#exportReportBtn').addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    exportBattleReport();
  });

  $('#archiveReportToWorkBtn')?.addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!currentRoomData || !currentRoomData.isHost || getUser()?.role !== 'admin') return;
    const md = buildBattleReportMarkdown();
    if (onArchiveToWork) {
      onArchiveToWork({
        kind: 'script',
        title: `${currentRoomData.room.title}（复盘战报）`,
        summary: (currentRoomData.room.synopsis || '').slice(0, 200),
        body_md: md,
        tags: ['跑团复盘'],
        ai_tool: 'TRPG 联机战局',
        step: 3,
      });
    }
  });

  $('#saveReportToSparkBtn')?.addEventListener('click', async () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!getUser()) return promptLogin();
    if (!currentRoomData) return;
    const summary = `#剧本杀 ${currentRoomData.room.title} 战局记录（共 ${cachedLogs.length} 条推演日志）：\n${currentRoomData.room.synopsis || ''}`;
    await api('/api/sparks', {
      method: 'POST',
      body: JSON.stringify({ content: summary, color: 'magenta' }),
    });
    showToast('⚡ 已将战局摘要存入「灵感一闪」', 'ok');
  });

  // 高危删除房间：需输入房间名确认（评审 3.5 #14 & 3.6）
  $('#deleteRoomMenuBtn')?.addEventListener('click', async () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!currentRoomId || !currentRoomData) return;
    const expected = currentRoomData.room.title;
    const typed = prompt(`高危操作：将永久删除此房间及全部角色与日志。\n请输入完整房间名「${expected}」以确认删除：`);
    if (typed !== expected) {
      if (typed !== null) showToast('房间名不匹配，已取消删除', 'err');
      return;
    }
    await api(`/api/trpg/rooms/${currentRoomId}`, { method: 'DELETE' });
    showToast('房间已永久关闭', 'ok');
    await loadTrpgLobby();
  });

  // 左栏 [角色] / [投票] Tab
  $$('[data-trpg-left-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLeftTab = btn.dataset.trpgLeftTab;
      syncLeftTabsUI();
    });
  });

  // 开场导言折叠
  $('#toggleSynopsisBtn')?.addEventListener('click', () => {
    const p = $('#roomSynopsisText');
    const hidden = p.style.display === 'none';
    p.style.display = hidden ? 'block' : 'none';
    $('#toggleSynopsisBtn').textContent = hidden ? '收起导言 ▲' : '展开导言 ▼';
  });

  // 游客免注册一键昵称入座（评审 2.3 & 3.5）
  $('#trpgGuestJoinForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nick = $('#trpgGuestNickInput').value.trim();
    if (!nick) return;
    try {
      const { user } = await api('/api/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ nickname: nick }),
      });
      if (onGuestLoggedIn) onGuestLoggedIn(user);
      $('#trpgGuestQuickJoinBar').style.display = 'none';
      showToast(`🎉 欢迎入座，${user.nickname}！现在可以创建角色或直接发言了`, 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 幕次推进与回退
  const setAct = async (actNum) => {
    if (!currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/act`, {
        method: 'PUT',
        body: JSON.stringify({ act: actNum }),
      });
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  $('#roomActSteps').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-set-act]');
    if (!btn || btn.disabled) return;
    setAct(Number(btn.dataset.setAct));
  });

  $('#prevActBtn')?.addEventListener('click', (e) => {
    const t = Number(e.currentTarget.dataset.targetAct);
    if (t) setAct(t);
  });

  $('#nextActBtn')?.addEventListener('click', (e) => {
    const t = Number(e.currentTarget.dataset.targetAct);
    if (t) setAct(t);
  });

  // 角色卡操作：入座、增减 HP/SAN、点击技能直接检定
  const openCharEditor = () => {
    if (!getUser()) return promptLogin();
    if (myCharacter) {
      $('#chName').value = myCharacter.char_name;
      $('#chRole').value = myCharacter.char_role;
      $('#chHp').value = myCharacter.hp;
      $('#chHpMax').value = myCharacter.hp_max || 100;
      $('#chSan').value = myCharacter.san;
      $('#chSanMax').value = myCharacter.san_max || 80;
      $('#chSecret').value = myCharacter.secret_note || '';
      const sk = myCharacter.skills || {};
      $('#chSkills').value = Object.entries(sk).map(([k, v]) => `${k}:${v}`).join(', ');
    } else {
      $('#chName').value = getUser().nickname;
      $('#chRole').value = '调查员';
      $('#chHp').value = 100;
      $('#chHpMax').value = 100;
      $('#chSan').value = 80;
      $('#chSanMax').value = 80;
      $('#chSecret').value = '';
      $('#chSkills').value = '侦查:65, 聆听:55, 说服:60, 潜行:50, 黑客:60';
    }
    openModal('charModal');
  };

  $('#openCharModalBtn').addEventListener('click', openCharEditor);

  $('#roomCharsList').addEventListener('click', async (e) => {
    if (e.target.closest('#inlineJoinCharBtn')) {
      openCharEditor();
      return;
    }
    const skillChip = e.target.closest('[data-quick-skill]');
    if (skillChip) {
      doRoll('1d100', skillChip.dataset.quickSkill);
      return;
    }
    const btn = e.target.closest('[data-stat-delta]');
    if (!btn || !currentRoomId) return;
    const [field, valStr] = btn.dataset.statDelta.split(':');
    const delta = Number(valStr);
    const body = field === 'hp' ? { hpDelta: delta } : { sanDelta: delta };
    await api(`/api/trpg/rooms/${currentRoomId}/character/stats`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  });

  // 线索筛选、配图与软删除撤销
  $('#clueCatFilter').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clue-cat]');
    if (!btn) return;
    activeClueCat = btn.dataset.clueCat || '';
    $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b === btn));
    if (currentRoomData) renderRoomSide(currentRoomData, getUser());
  });

  $('#roomCluesList').addEventListener('click', async (e) => {
    const zoom = e.target.closest('[data-zoom-clue]');
    if (zoom) {
      window.open(zoom.dataset.zoomClue, '_blank', 'noopener');
      return;
    }
    const delBtn = e.target.closest('[data-del-clue]');
    if (!delBtn) return;
    const cid = Number(delBtn.dataset.delClue);
    await api(`/api/trpg/rooms/${currentRoomId}/clues/${cid}`, { method: 'DELETE' });
    await syncRoomStateOnly(getUser);
    showUndoToast('线索', 'clue', cid, () => syncRoomStateOnly(getUser));
  });

  $('#clImageFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    pendingClueImgData = await readFileAsDataUrl(file);
    showToast('📷 线索配图已就绪（已剥离 EXIF）', 'ok');
  });

  // 投票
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
      activeLeftTab = 'polls';
      syncLeftTabsUI();
      await syncRoomStateOnly(getUser);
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
      return;
    }
    const closeBtn = e.target.closest('[data-close-poll]');
    if (closeBtn && confirm('确定封盘并向全员公示投票结果吗？')) {
      await api(`/api/trpg/rooms/${currentRoomId}/polls/${closeBtn.dataset.closePoll}/close`, {
        method: 'POST',
      });
    }
  });

  // 建房（人数步进器 + 自定义幕次）
  $('#openCreateRoomBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('createRoomModal');
  });

  $$('[data-rm-max-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = $('#rmMax');
      const next = Math.min(16, Math.max(2, (Number(inp.value) || 6) + Number(btn.dataset.rmMaxStep)));
      inp.value = String(next);
    });
  });

  $('#createRoomForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const actsRaw = ($('#rmActs')?.value || '')
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const { room } = await api('/api/trpg/rooms', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#rmTitle').value,
          room_type: $('#rmType').value,
          max_players: Number($('#rmMax').value) || 6,
          synopsis: $('#rmSynopsis').value,
          acts: actsRaw.length >= 2 ? actsRaw : undefined,
        }),
      });
      $('#rmTitle').value = '';
      $('#rmSynopsis').value = '';
      closeModal('createRoomModal');
      await enterRoomById(room.id, getUser);
    } catch (err) {
      setNotice('#createRoomNotice', err.message, 'err');
    }
  });

  // 保存角色卡
  $('#charForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const skillsObj = {};
      String($('#chSkills')?.value || '')
        .split(/[,，]/)
        .forEach((pair) => {
          const [k, v] = pair.split(/[:：]/);
          if (k?.trim()) skillsObj[k.trim()] = Number.parseInt(v, 10) || 50;
        });

      await api(`/api/trpg/rooms/${currentRoomId}/character`, {
        method: 'POST',
        body: JSON.stringify({
          char_name: $('#chName').value,
          char_role: $('#chRole').value,
          hp: Number($('#chHp').value),
          hp_max: Number($('#chHpMax').value),
          san: Number($('#chSan').value),
          san_max: Number($('#chSanMax').value),
          secret_note: $('#chSecret').value,
          skills: skillsObj,
        }),
      });
      closeModal('charModal');
      showToast('🎭 角色卡已保存', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#charNotice', err.message, 'err');
    }
  });

  // 发布线索
  $('#openClueModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    pendingClueImgData = '';
    if ($('#clImageFile')) $('#clImageFile').value = '';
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
          unlock_act: Number($('#clUnlockAct')?.value || 1),
          title: $('#clTitle').value,
          detail: $('#clDetail').value,
          imageData: pendingClueImgData,
        }),
      });
      $('#clTitle').value = '';
      $('#clDetail').value = '';
      pendingClueImgData = '';
      closeModal('clueModal');
      showToast('🔎 线索已归档', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#clueNotice', err.message, 'err');
    }
  });

  // 掷骰（含技能绑定自动检定 + 暗骰大失败 Glitch 闪切）
  const doRoll = async (expr, explicitSkill = '') => {
    if (!getUser()) return promptLogin();
    const skill = explicitSkill || $('#diceSkillSelect')?.value || '';
    try {
      const { log, result } = await api(`/api/trpg/rooms/${currentRoomId}/roll`, {
        method: 'POST',
        body: JSON.stringify({
          expr,
          skill,
          reason: $('#customDiceReason').value,
          secret: $('#secretRollCheck').checked,
        }),
      });
      appendLogs([log], false);
      if (result?.isFumble) {
        triggerGlitchFlash();
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  $$('[data-dice]').forEach((btn) => {
    btn.addEventListener('click', () => doRoll(btn.dataset.dice));
  });

  $('#rollCustomBtn').addEventListener('click', () => {
    doRoll($('#customDiceExpr').value.trim() || '1d100');
  });

  // IC | OOC | KP 分段按钮 & 密语紫框（评审 3.5 #15）
  $$('[data-msg-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMsgType = btn.dataset.msgMode;
      $$('[data-msg-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  $('#trpgWhisperTarget').addEventListener('change', (e) => {
    $('#trpgComposerWrap')?.classList.toggle('whisper-mode', e.target.value !== 'all');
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
          msg_type: selectedMsgType,
          target: $('#trpgWhisperTarget').value,
          content,
        }),
      });
      $('#trpgMsgInput').value = '';
      appendLogs([log], false);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}
