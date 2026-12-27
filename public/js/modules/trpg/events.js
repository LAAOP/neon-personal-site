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
} from '../../api.js';
import { triggerGlitchFlash } from '../fx.js';
import {
  st,
  BUILTIN_STATION_IMAGES,
  isSafeImagePath,
  openTrpgLightbox,
  stopCinemaAutoplay,
  prefersReducedMotionOrLowFx,
  getFilteredPresets,
  syncLeftTabsUI,
  copyInviteLink,
  buildBattleReportMarkdown,
  exportBattleReport,
} from './state.js';
import {
  renderAiTypingStatus,
  renderSceneStage,
  renderAiTopbarState,
  renderLobbyCards,
  renderPresetCards,
  appendLogs,
  renderAssetsGrid,
  renderStationImagePicker,
  renderRoomSide,
} from './render.js';
import {
  closeRoomStream,
  loadTrpgLobby,
  loadStationGalleryImages,
  syncRoomStateOnly,
  enterRoomById,
} from './api.js';

export function initTrpg(getUser, promptLogin, onGuestLoggedIn, onArchiveToWork = null) {
  if (st.initialized) return;
  st.initialized = true;

  // 大厅过滤
  $$('[data-lobby-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.activeLobbyFilter = btn.dataset.lobbyFilter;
      st.lobbyRoomsPage = 1;
      $$('[data-lobby-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderLobbyCards();
    });
  });

  // 联机战局搜索
  $('#trpgRoomsSearchInput')?.addEventListener('input', (e) => {
    st.lobbyRoomsSearch = String(e.target.value || '').trim();
    st.lobbyRoomsPage = 1;
    renderLobbyCards();
  });

  // 联机战局分页
  $('#trpgRoomsPagination')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-trpg-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.trpgPage);
    if (!Number.isInteger(next) || next < 1 || next === st.lobbyRoomsPage) return;
    st.lobbyRoomsPage = next;
    renderLobbyCards();
    $('.trpg-live-head')?.scrollIntoView({
      behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth',
      block: 'start',
    });
  });

  // 精选剧本库分类切换（全部 / 剧本杀 / TRPG跑团）
  $$('[data-preset-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.activePresetCat = btn.dataset.presetCat;
      st.activePresetIndex = 0;
      $$('[data-preset-cat]').forEach((b) => b.classList.toggle('active', b === btn));
      renderPresetCards(true);
    });
  });

  // 精选剧本一键开房共用函数
  const launchPresetByBtn = async (btn) => {
    if (!btn || btn.disabled) return;
    if (!getUser()) return promptLogin();

    const workId = Number(btn.dataset.launchPreset);
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ 装配战局中…';
    try {
      const { room, seeded } = await api(`/api/trpg/rooms/from-preset/${workId}`, {
        method: 'POST',
      });
      const extra =
        seeded && (seeded.npcs || seeded.clues)
          ? `（已装配大纲、${seeded.npcs} 名 NPC 与 ${seeded.clues} 条线索）`
          : '';
      showToast(`🎲 已开房《${room.title}》${extra}！`, 'ok');
      await enterRoomById(room.id, getUser);
    } catch (err) {
      showToast(`开房失败：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  };

  // Steam 影院主舞台交互（悬停暂停轮播、左右切剧、一键开房）
  const presetSection = $('#trpgPresetsSection');
  if (presetSection) {
    presetSection.addEventListener('pointerenter', () => {
      st.cinemaPaused = true;
    });
    presetSection.addEventListener('pointerleave', () => {
      st.cinemaPaused = false;
    });
  }

  $('#trpgCinemaShowcase')?.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-cinema-step]');
    if (stepBtn) {
      const list = getFilteredPresets();
      if (list.length > 1) {
        const delta = Number(stepBtn.dataset.cinemaStep) || 1;
        st.activePresetIndex = (st.activePresetIndex + delta + list.length) % list.length;
        renderPresetCards(true);
      }
      return;
    }
    const launchBtn = e.target.closest('[data-launch-preset]');
    if (launchBtn) {
      launchPresetByBtn(launchBtn);
    }
  });

  // 底部海报片单：点击或悬停切换剧目 + 快捷「⚡ 开房」
  $('#trpgPresetsGrid')?.addEventListener('click', (e) => {
    const launchBtn = e.target.closest('[data-launch-preset]');
    if (launchBtn) {
      e.stopPropagation();
      launchPresetByBtn(launchBtn);
      return;
    }
    const pick = e.target.closest('[data-cinema-pick]');
    if (pick) {
      const idx = Number(pick.dataset.cinemaPick);
      const list = getFilteredPresets();
      if (idx >= 0 && idx < list.length) {
        st.activePresetIndex = idx;
        renderPresetCards(true);
      }
    }
  });

  $('#trpgPresetsGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const pick = e.target.closest('[data-cinema-pick]');
    if (pick && !e.target.closest('button')) {
      e.preventDefault();
      const idx = Number(pick.dataset.cinemaPick);
      const list = getFilteredPresets();
      if (idx >= 0 && idx < list.length) {
        st.activePresetIndex = idx;
        renderPresetCards(true);
      }
    }
  });

  // 联机战局卡片点击（复制邀请 / 进入桌面）
  $('#trpgRoomsGrid')?.addEventListener('click', (e) => {
    const inv = e.target.closest('[data-copy-invite]');
    if (inv) {
      e.stopPropagation();
      copyInviteLink(Number(inv.dataset.copyInvite));
      return;
    }
    const btn = e.target.closest('[data-enter-room]');
    if (!btn) return;
    enterRoomById(Number(btn.dataset.enterRoom), getUser).catch((err) => showToast(err.message, 'err'));
  });

  // AI 编剧导演台：一键灵感脑洞填充
  $('#trpgDirectorSeeds')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-ai-seed-theme]');
    if (!chip) return;
    const inp = $('#lobbyAiThemeInput');
    if (inp) {
      inp.value = chip.dataset.aiSeedTheme || '';
      inp.focus();
    }
  });

  // AI 编剧导演台：一分钟定制原创剧本战局提交（保留原 /newroom 链路）
  $('#lobbyAiRoomForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!getUser()) return promptLogin();
    const theme = $('#lobbyAiThemeInput')?.value?.trim() || '雨夜失联档案';
    const submitBtn = $('#lobbyAiRoomSubmitBtn');
    const prevText = submitBtn?.textContent || '⚡ 一分钟速开 →';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ 正在编剧建房…';
    }
    try {
      const { sessions } = await api('/api/chat/sessions');
      const sid = sessions[0]?.id;
      const res = await api(`/api/chat/sessions/${sid}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: `/newroom ${theme}` }),
      });
      if (res.meta?.createdRoomId) {
        if ($('#lobbyAiThemeInput')) $('#lobbyAiThemeInput').value = '';
        showToast('🎭 AI 剧本房间已生成！', 'ok');
        await enterRoomById(res.meta.createdRoomId, getUser);
      }
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
      }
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
    if (st.currentRoomId) copyInviteLink(st.currentRoomId);
  });

  $('#exportReportBtn').addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    exportBattleReport();
  });

  $('#archiveReportToWorkBtn')?.addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!st.currentRoomData || !st.currentRoomData.isHost || getUser()?.role !== 'admin') return;
    const md = buildBattleReportMarkdown();
    if (onArchiveToWork) {
      onArchiveToWork({
        kind: 'script',
        title: `${st.currentRoomData.room.title}（复盘战报）`,
        summary: (st.currentRoomData.room.synopsis || '').slice(0, 200),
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
    if (!st.currentRoomData) return;
    const summary = `#剧本杀 ${st.currentRoomData.room.title} 战局记录（共 ${st.cachedLogs.length} 条推演日志）：\n${st.currentRoomData.room.synopsis || ''}`;
    await api('/api/sparks', {
      method: 'POST',
      body: JSON.stringify({ content: summary, color: 'magenta' }),
    });
    showToast('⚡ 已将战局摘要存入「灵感一闪」', 'ok');
  });

  // 高危删除房间：需输入房间名确认（评审 3.5 #14 & 3.6）
  $('#deleteRoomMenuBtn')?.addEventListener('click', async () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!st.currentRoomId || !st.currentRoomData) return;
    const expected = st.currentRoomData.room.title;
    const typed = prompt(`高危操作：将永久删除此房间及全部角色与日志。\n请输入完整房间名「${expected}」以确认删除：`);
    if (typed !== expected) {
      if (typed !== null) showToast('房间名不匹配，已取消删除', 'err');
      return;
    }
    await api(`/api/trpg/rooms/${st.currentRoomId}`, { method: 'DELETE' });
    showToast('房间已永久关闭', 'ok');
    await loadTrpgLobby();
  });

  // 左栏 [角色] / [投票] Tab
  $$('[data-trpg-left-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.activeLeftTab = btn.dataset.trpgLeftTab;
      syncLeftTabsUI();
    });
  });

  // 开场导言 / 场景视窗折叠与缩略图灯箱
  $('#toggleSynopsisBtn')?.addEventListener('click', () => {
    st.sceneCollapsed = !st.sceneCollapsed;
    if (st.currentRoomData?.room) {
      renderSceneStage(st.currentRoomData.room, false);
    }
  });

  $('#trpgSceneThumbBtn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn?.dataset?.openLb) {
      openTrpgLightbox(btn.dataset.openLb, btn.dataset.lbCaption || '当前场景画面');
    }
  });

  // 顶栏一键暂停 / 恢复 AI 自动接话
  $('#toggleAiAutoBtn')?.addEventListener('click', async () => {
    if (!getUser()) return promptLogin();
    if (!st.currentRoomId || !st.currentRoomData) return;
    try {
      const nextPaused = Number(st.currentRoomData.room?.ai_auto_paused) === 1 ? false : true;
      const res = await api(`/api/trpg/rooms/${st.currentRoomId}/ai/pause`, {
        method: 'PUT',
        body: JSON.stringify({ paused: nextPaused }),
      });
      st.currentRoomData.room.ai_auto_paused = res.ai_auto_paused;
      renderAiTopbarState(st.currentRoomData.room, st.currentRoomData.isHost);
      showToast(
        res.ai_auto_paused === 1
          ? '⏸ 已静音 AI 自动接话（仍可手动点击「召唤 KP」或 @点名）'
          : '🤖 已恢复 AI 自动接话',
        'ok'
      );
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 日志流底部 AI 推演停止按钮
  $('#trpgAiCancelBtn')?.addEventListener('click', async () => {
    if (!getUser() || !st.currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/ai/cancel`, { method: 'POST' });
      renderAiTypingStatus({ busy: false });
      showToast('⏹ 已中断当前 AI 推演', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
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
    if (!st.currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/act`, {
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
    if (st.myCharacter) {
      $('#chName').value = st.myCharacter.char_name;
      $('#chRole').value = st.myCharacter.char_role;
      $('#chHp').value = st.myCharacter.hp;
      $('#chHpMax').value = st.myCharacter.hp_max || 100;
      $('#chSan').value = st.myCharacter.san;
      $('#chSanMax').value = st.myCharacter.san_max || 80;
      $('#chSecret').value = st.myCharacter.secret_note || '';
      const sk = st.myCharacter.skills || {};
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
    if (!btn || !st.currentRoomId) return;
    const [field, valStr] = btn.dataset.statDelta.split(':');
    const delta = Number(valStr);
    const body = field === 'hp' ? { hpDelta: delta } : { sanDelta: delta };
    await api(`/api/trpg/rooms/${st.currentRoomId}/character/stats`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  });

  // 线索筛选、配图与软删除撤销
  $('#clueCatFilter').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clue-cat]');
    if (!btn) return;
    st.activeClueCat = btn.dataset.clueCat || '';
    $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b === btn));
    if (st.currentRoomData) renderRoomSide(st.currentRoomData, getUser());
  });

  $('#roomCluesList').addEventListener('click', async (e) => {
    const zoom = e.target.closest('[data-zoom-clue]');
    if (zoom) {
      openTrpgLightbox(zoom.dataset.zoomClue, zoom.dataset.lbCaption || '线索配图');
      return;
    }
    const delBtn = e.target.closest('[data-del-clue]');
    if (!delBtn) return;
    const cid = Number(delBtn.dataset.delClue);
    await api(`/api/trpg/rooms/${st.currentRoomId}/clues/${cid}`, { method: 'DELETE' });
    await syncRoomStateOnly(getUser);
    showUndoToast('线索', 'clue', cid, () => syncRoomStateOnly(getUser));
  });

  $('#clImageFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    st.pendingClueImgData = await readFileAsDataUrl(file);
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
      await api(`/api/trpg/rooms/${st.currentRoomId}/polls`, {
        method: 'POST',
        body: JSON.stringify({ question: $('#pollQuestion').value, options }),
      });
      $('#pollQuestion').value = '';
      $('#pollOptions').value = '';
      setNotice('#pollNotice', '');
      closeModal('pollModal');
      st.activeLeftTab = 'polls';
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
      await api(`/api/trpg/rooms/${st.currentRoomId}/polls/${voteBtn.dataset.votePoll}/vote`, {
        method: 'POST',
        body: JSON.stringify({ option_index: Number(voteBtn.dataset.voteOpt) }),
      });
      return;
    }
    const closeBtn = e.target.closest('[data-close-poll]');
    if (closeBtn && confirm('确定封盘并向全员公示投票结果吗？')) {
      await api(`/api/trpg/rooms/${st.currentRoomId}/polls/${closeBtn.dataset.closePoll}/close`, {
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
          ai_kp_enabled: $('#rmAiKpEnabled') ? $('#rmAiKpEnabled').checked : true,
          ai_kp_outline: $('#rmAiKpOutline')?.value || '',
        }),
      });
      $('#rmTitle').value = '';
      $('#rmSynopsis').value = '';
      if ($('#rmAiKpOutline')) $('#rmAiKpOutline').value = '';
      if ($('#rmAiKpEnabled')) $('#rmAiKpEnabled').checked = true;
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

      await api(`/api/trpg/rooms/${st.currentRoomId}/character`, {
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
    st.pendingClueImgData = '';
    if ($('#clImageFile')) $('#clImageFile').value = '';
    openModal('clueModal');
  });

  $('#clueForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/clues`, {
        method: 'POST',
        body: JSON.stringify({
          category: $('#clCategory').value,
          target_user_id: $('#clTargetUser').value || null,
          unlock_act: Number($('#clUnlockAct')?.value || 1),
          title: $('#clTitle').value,
          detail: $('#clDetail').value,
          imageData: st.pendingClueImgData,
        }),
      });
      $('#clTitle').value = '';
      $('#clDetail').value = '';
      st.pendingClueImgData = '';
      closeModal('clueModal');
      showToast('🔎 线索已归档', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#clueNotice', err.message, 'err');
    }
  });

  // 掷骰（含技能绑定自动检定 + 暗骰大失败 Glitch 闪切）
  const doRoll = async (expr, explicitSkill = '', explicitReason = '') => {
    if (!getUser()) return promptLogin();
    const skill = explicitSkill || $('#diceSkillSelect')?.value || '';
    const reason = explicitReason || $('#customDiceReason').value;
    try {
      const { log, result } = await api(`/api/trpg/rooms/${st.currentRoomId}/roll`, {
        method: 'POST',
        body: JSON.stringify({
          expr,
          skill,
          reason,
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

  // 日志内嵌交互卡片事件委托（新线索跳转高亮 / 大图预览 / 一键检定 / 房主采纳推进幕次）
  $('#trpgLogBox')?.addEventListener('click', (e) => {
    const clueBtn = e.target.closest('[data-focus-clue]');
    if (clueBtn) {
      const cid = Number(clueBtn.dataset.focusClue);
      if (cid > 0) {
        if (st.activeClueCat) {
          st.activeClueCat = '';
          $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b.dataset.clueCat === ''));
          if (st.currentRoomData) renderRoomSide(st.currentRoomData, getUser());
        }
        const card = $(`#roomCluesList .clue-item[data-clue-id="${cid}"]`);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
          card.classList.remove('clue-highlight-flash');
          void card.offsetWidth;
          card.classList.add('clue-highlight-flash');
          setTimeout(() => card.classList.remove('clue-highlight-flash'), 1900);
        } else {
          showToast('该线索暂未解锁或已被移除', 'err');
        }
      }
      return;
    }

    const lbBtn = e.target.closest('[data-open-lb]');
    if (lbBtn) {
      openTrpgLightbox(lbBtn.dataset.openLb, lbBtn.dataset.lbCaption || '场景与线索预览');
      return;
    }

    const rollBtn = e.target.closest('[data-meta-roll-skill]');
    if (rollBtn) {
      doRoll('1d100', rollBtn.dataset.metaRollSkill, rollBtn.dataset.metaRollReason || '');
      return;
    }

    const actBtn = e.target.closest('[data-meta-next-act]');
    if (actBtn) {
      const nextAct = Number(actBtn.dataset.metaNextAct);
      if (nextAct) {
        actBtn.disabled = true;
        setAct(nextAct);
      }
    }
  });

  // ==================== 随时召唤 AI KP 弹窗 ====================
  const openSummonKpModal = () => {
    if (!getUser()) return promptLogin();
    if (!st.currentRoomId || !st.currentRoomData) return;
    if (Number(st.currentRoomData.room?.ai_kp_enabled ?? 1) === 0) {
      showToast('本房间已关闭 AI KP（房主可在「⚙ KP 设定」中重新开启）', 'err');
      return;
    }
    st.selectedSummonIntent = '';
    st.selectedSummonPrivate = false;
    $$('#summonIntentChips [data-kp-intent]').forEach((b) => b.classList.remove('active'));
    $$('#summonVisibilitySeg [data-kp-private]').forEach((b) =>
      b.classList.toggle('active', b.dataset.kpPrivate === '0')
    );
    if ($('#summonKpPrompt')) $('#summonKpPrompt').value = '';
    setNotice('#summonKpNotice', '');
    openModal('summonKpModal');
    setTimeout(() => $('#summonKpPrompt')?.focus(), 50);
  };

  $('#summonKpBtn')?.addEventListener('click', openSummonKpModal);
  $('#paneSummonKpBtn')?.addEventListener('click', openSummonKpModal);

  $('#summonIntentChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-intent]');
    if (!btn) return;
    st.selectedSummonIntent = btn.dataset.kpIntent || '';
    $$('#summonIntentChips [data-kp-intent]').forEach((b) => b.classList.toggle('active', b === btn));
    const input = $('#summonKpPrompt');
    if (input) {
      input.value = btn.dataset.kpPrompt || '';
      input.focus();
    }
  });

  $('#summonVisibilitySeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-private]');
    if (!btn) return;
    st.selectedSummonPrivate = btn.dataset.kpPrivate === '1';
    $$('#summonVisibilitySeg [data-kp-private]').forEach((b) => b.classList.toggle('active', b === btn));
  });

  $('#summonKpPrompt')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('#summonKpForm')?.requestSubmit();
    }
  });

  $('#summonKpForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!getUser()) return promptLogin();
    if (!st.currentRoomId) return;
    const submitBtn = $('#summonKpSubmitBtn');
    const promptText = ($('#summonKpPrompt')?.value || '').trim();
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⚡ 正在唤醒 AI KP…';
    }
    setNotice('#summonKpNotice', '');
    try {
      closeModal('summonKpModal');
      renderAiTypingStatus({ busy: true, actorName: '🎭 AI KP', actorKind: 'ai_kp' });
      const res = await api(`/api/trpg/rooms/${st.currentRoomId}/ai/summon-kp`, {
        method: 'POST',
        body: JSON.stringify({
          prompt: promptText,
          isPrivate: st.selectedSummonPrivate,
          intent: st.selectedSummonIntent,
        }),
      });
      if (res?.log) appendLogs([res.log], false);
      await syncRoomStateOnly(getUser, { animateScene: Boolean(res?.actions?.scene) });
    } catch (err) {
      showToast(err.message || '召唤 AI KP 失败', 'err');
    } finally {
      renderAiTypingStatus({ busy: false });
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '⚡ 召唤 KP 推演';
      }
    }
  });

  // ==================== @ 点名自动补全菜单 ====================
  const closeMentionMenu = () => {
    st.mentionOpen = false;
    st.mentionItems = [];
    st.mentionIndex = 0;
    st.mentionAtStart = -1;
    const menu = $('#trpgMentionMenu');
    if (menu) menu.style.display = 'none';
  };

  const applyMentionSelection = (item) => {
    const input = $('#trpgMsgInput');
    if (!input || !item) return;
    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const start = st.mentionAtStart >= 0 ? st.mentionAtStart : val.lastIndexOf('@', caret);
    if (start < 0) return;
    const insertion = `@${item.insert} `;
    input.value = val.slice(0, start) + insertion + val.slice(caret);
    const nextPos = start + insertion.length;
    input.setSelectionRange(nextPos, nextPos);
    input.focus();
    closeMentionMenu();
  };

  const renderMentionMenu = () => {
    const menu = $('#trpgMentionMenu');
    if (!menu) return;
    if (!st.mentionItems.length) {
      closeMentionMenu();
      return;
    }
    st.mentionOpen = true;
    menu.style.display = 'flex';
    menu.innerHTML = st.mentionItems
      .map(
        (it, idx) => `
          <button type="button" class="slash-item ${idx === st.mentionIndex ? 'is-active' : ''}" data-mention-idx="${idx}" role="option" aria-selected="${idx === st.mentionIndex}">
            <span><strong>${escapeHtml(it.icon)} @${escapeHtml(it.insert)}</strong></span>
            <span class="gb-time">${escapeHtml(it.desc)}</span>
          </button>
        `
      )
      .join('');
  };

  const updateMentionSuggestions = () => {
    const input = $('#trpgMsgInput');
    if (!input || !st.currentRoomData) return closeMentionMenu();
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return closeMentionMenu();

    const query = (m[1] || '').toLowerCase();
    st.mentionAtStart = before.lastIndexOf('@');

    const candidates = [];
    if (Number(st.currentRoomData.room?.ai_kp_enabled ?? 1) === 1) {
      candidates.push({
        icon: '🎭',
        insert: 'KP',
        desc: '召唤 AI KP 主持人推进剧情',
        search: 'kp 主持人 ai 推进',
      });
    }
    for (const npc of st.currentRoomData.npcs || []) {
      if (Number(npc.enabled) === 0 || npc.trigger_mode === 'off') continue;
      candidates.push({
        icon: '🤖',
        insert: npc.name,
        desc: `${npc.role || 'NPC'} · ${npc.trigger_mode === 'auto' ? '自动接话' : '仅@点名'}`,
        search: `${npc.name} ${npc.role || ''} ${npc.keywords || ''}`.toLowerCase(),
      });
    }

    st.mentionItems = query
      ? candidates.filter((c) => c.insert.toLowerCase().includes(query) || c.search.includes(query))
      : candidates;
    st.mentionIndex = 0;
    renderMentionMenu();
  };

  $('#trpgMsgInput')?.addEventListener('input', updateMentionSuggestions);
  $('#trpgMsgInput')?.addEventListener('click', updateMentionSuggestions);
  $('#trpgMsgInput')?.addEventListener('keydown', (e) => {
    if (!st.mentionOpen || !st.mentionItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      st.mentionIndex = (st.mentionIndex + 1) % st.mentionItems.length;
      renderMentionMenu();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      st.mentionIndex = (st.mentionIndex - 1 + st.mentionItems.length) % st.mentionItems.length;
      renderMentionMenu();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      applyMentionSelection(st.mentionItems[st.mentionIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMentionMenu();
    }
  });

  $('#trpgMentionMenu')?.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-mention-idx]');
    if (!btn) return;
    e.preventDefault();
    applyMentionSelection(st.mentionItems[Number(btn.dataset.mentionIdx)]);
  });

  document.addEventListener('click', (e) => {
    if (st.mentionOpen && !e.target.closest('.trpg-msg-form-rel')) {
      closeMentionMenu();
    }
  });

  // ==================== AI NPC 管理（创建 / 编辑 / 一键生成 / 切换 / 删除） ====================
  const syncNpcModalControls = () => {
    $$('#npcColorSwatches [data-npc-color]').forEach((b) =>
      b.classList.toggle('active', b.dataset.npcColor.toLowerCase() === st.selectedNpcColor.toLowerCase())
    );
    $$('#npcModeSeg [data-npc-mode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.npcMode === st.selectedNpcMode)
    );
  };

  const openNpcEditor = (npc = null) => {
    if (!getUser()) return promptLogin();
    if (!st.currentRoomId) return;
    st.editingNpcId = npc ? npc.id : null;
    $('#npcModalHeading').textContent = npc ? `✎ 编辑 AI NPC · ${npc.name}` : '🤖 添加 AI NPC 角色';
    $('#npcSubmitBtn').textContent = npc ? '保存 NPC 修改' : '创建并加入桌面';
    $('#npcName').value = npc?.name || '';
    $('#npcRole').value = npc?.role || '';
    $('#npcCooldown').value = npc?.cooldown_sec ?? 15;
    $('#npcKeywords').value = npc?.keywords || '';
    $('#npcPersonality').value = npc?.personality || '';
    $('#npcPublicBio').value = npc?.public_bio || '';
    $('#npcSecretInfo').value = npc?.secret_info || '';
    st.selectedNpcColor = npc?.avatar_color || '#b26bff';
    st.selectedNpcMode = npc?.trigger_mode || 'mention';
    syncNpcModalControls();
    setNotice('#npcNotice', '');
    openModal('npcModal');
  };

  $('#openNpcModalBtn')?.addEventListener('click', () => openNpcEditor(null));

  $('#npcColorSwatches')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-npc-color]');
    if (!b) return;
    st.selectedNpcColor = b.dataset.npcColor;
    syncNpcModalControls();
  });

  $('#npcModeSeg')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-npc-mode]');
    if (!b) return;
    st.selectedNpcMode = b.dataset.npcMode;
    syncNpcModalControls();
  });

  $('#npcForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.currentRoomId) return;
    const payload = {
      name: $('#npcName').value.trim(),
      role: $('#npcRole').value.trim(),
      avatar_color: st.selectedNpcColor,
      cooldown_sec: Number($('#npcCooldown').value) || 15,
      trigger_mode: st.selectedNpcMode,
      keywords: $('#npcKeywords').value.trim(),
      personality: $('#npcPersonality').value.trim(),
      public_bio: $('#npcPublicBio').value.trim(),
      secret_info: $('#npcSecretInfo').value.trim(),
      enabled: st.selectedNpcMode === 'off' ? 0 : 1,
    };
    try {
      if (st.editingNpcId) {
        await api(`/api/trpg/rooms/${st.currentRoomId}/npcs/${st.editingNpcId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('✅ NPC 档案已更新', 'ok');
      } else {
        await api(`/api/trpg/rooms/${st.currentRoomId}/npcs`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('🤖 新 NPC 已入场', 'ok');
      }
      closeModal('npcModal');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#npcNotice', err.message, 'err');
    }
  });

  $('#generateNpcsBtn')?.addEventListener('click', async () => {
    if (!getUser()) return promptLogin();
    if (!st.currentRoomId) return;
    const btn = $('#generateNpcsBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '✨ 生成中…';
    }
    try {
      const res = await api(`/api/trpg/rooms/${st.currentRoomId}/npcs/generate`, { method: 'POST' });
      showToast(`✨ 已生成 ${res?.npcs?.length || 3} 位剧本 NPC！`, 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '✨ AI 生成';
      }
    }
  });

  $('#roomNpcsList')?.addEventListener('click', async (e) => {
    const mentionBtn = e.target.closest('[data-mention-npc]');
    if (mentionBtn) {
      const name = mentionBtn.dataset.mentionNpc;
      const input = $('#trpgMsgInput');
      if (input && name) {
        const prefix = `@${name} `;
        input.value = input.value.trim() ? `${prefix}${input.value}` : prefix;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit-npc]');
    if (editBtn) {
      const npc = (st.currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(editBtn.dataset.editNpc));
      if (npc) openNpcEditor(npc);
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-npc]');
    if (toggleBtn && st.currentRoomId) {
      const npc = (st.currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(toggleBtn.dataset.toggleNpc));
      if (!npc) return;
      const currentlyOff = Number(npc.enabled) === 0 || npc.trigger_mode === 'off';
      const nextPayload = currentlyOff
        ? { enabled: 1, trigger_mode: npc.trigger_mode === 'off' ? 'mention' : npc.trigger_mode }
        : { enabled: 0, trigger_mode: 'off' };
      try {
        await api(`/api/trpg/rooms/${st.currentRoomId}/npcs/${npc.id}`, {
          method: 'PUT',
          body: JSON.stringify(nextPayload),
        });
        showToast(currentlyOff ? `▶ ${npc.name} 已回到桌面` : `💤 ${npc.name} 已暂离`, 'ok');
        await syncRoomStateOnly(getUser);
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const delBtn = e.target.closest('[data-del-npc]');
    if (delBtn && st.currentRoomId) {
      const npc = (st.currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(delBtn.dataset.delNpc));
      if (!npc) return;
      if (!confirm(`确定移除 AI NPC「${npc.name}」吗？（其历史发言日志仍会保留）`)) return;
      try {
        await api(`/api/trpg/rooms/${st.currentRoomId}/npcs/${npc.id}`, { method: 'DELETE' });
        showToast(`🗑 已移除 NPC「${npc.name}」`, 'ok');
        await syncRoomStateOnly(getUser);
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // ==================== 房主专用：AI KP 设定与素材库弹窗 ====================
  const switchKpConfigTab = (tab) => {
    $$('#aiKpConfigTabs [data-kp-cfg-tab]').forEach((b) =>
      b.classList.toggle('active', b.dataset.kpCfgTab === tab)
    );
    const sPane = $('#kpCfgPane-settings');
    const aPane = $('#kpCfgPane-assets');
    if (sPane) sPane.style.display = tab === 'settings' ? 'block' : 'none';
    if (aPane) aPane.style.display = tab === 'assets' ? 'block' : 'none';
    if (tab === 'assets') {
      loadStationGalleryImages();
      renderAssetsGrid(st.currentRoomData?.assets || [], Boolean(st.currentRoomData?.isHost), getUser());
    }
  };

  const openAiKpConfigModal = (initialTab = 'settings') => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!st.currentRoomData?.isHost) {
      showToast('仅房主可修改 AI KP 设定与素材库', 'err');
      return;
    }
    const r = st.currentRoomData.room || {};
    if ($('#cfgAiKpEnabled')) $('#cfgAiKpEnabled').checked = Number(r.ai_kp_enabled ?? 1) === 1;
    if ($('#cfgAiKpAllowAct')) $('#cfgAiKpAllowAct').checked = Number(r.ai_kp_allow_act ?? 0) === 1;
    st.selectedCfgKpMode = r.ai_kp_mode === 'hybrid' ? 'hybrid' : 'manual';
    $$('#cfgAiKpModeSeg [data-cfg-kp-mode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.cfgKpMode === st.selectedCfgKpMode)
    );
    if ($('#cfgAiKpPersona')) $('#cfgAiKpPersona').value = r.ai_kp_persona || '';
    if ($('#cfgAiKpOutline')) $('#cfgAiKpOutline').value = r.ai_kp_outline || '';
    setNotice('#aiKpSettingsNotice', '');
    setNotice('#trpgAssetNotice', '');
    st.pendingAssetImgData = '';
    if ($('#assetFile')) $('#assetFile').value = '';
    switchKpConfigTab(initialTab);
    openModal('aiKpConfigModal');
  };

  $('#openAiKpConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));
  $('#roomMenuAiConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));
  $('#paneAiConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));

  $('#aiKpConfigTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-cfg-tab]');
    if (btn) switchKpConfigTab(btn.dataset.kpCfgTab);
  });

  $('#cfgAiKpModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cfg-kp-mode]');
    if (!btn) return;
    st.selectedCfgKpMode = btn.dataset.cfgKpMode;
    $$('#cfgAiKpModeSeg [data-cfg-kp-mode]').forEach((b) => b.classList.toggle('active', b === btn));
  });

  $('#cfgPersonaPresets')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-persona-preset]');
    if (!btn) return;
    if ($('#cfgAiKpPersona')) $('#cfgAiKpPersona').value = btn.dataset.personaPreset || '';
  });

  $('#aiKpSettingsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/ai/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          ai_kp_enabled: $('#cfgAiKpEnabled')?.checked,
          ai_kp_allow_act: $('#cfgAiKpAllowAct')?.checked,
          ai_kp_mode: st.selectedCfgKpMode,
          ai_kp_persona: $('#cfgAiKpPersona')?.value || '',
          ai_kp_outline: $('#cfgAiKpOutline')?.value || '',
        }),
      });
      setNotice('#aiKpSettingsNotice', '');
      showToast('✅ AI KP 设定已保存', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#aiKpSettingsNotice', err.message, 'err');
    }
  });

  $('#loadStationGalleryBtn')?.addEventListener('click', () => {
    loadStationGalleryImages();
    showToast('已刷新站内图片列表', 'ok');
  });

  $('#trpgStationImagePicker')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-station-idx]');
    if (!btn) return;
    const items = [...BUILTIN_STATION_IMAGES, ...stationGalleryItems];
    const picked = items[Number(btn.dataset.pickStationIdx)];
    if (!picked) return;
    st.pendingAssetImgData = '';
    if ($('#assetFile')) $('#assetFile').value = '';
    if ($('#assetRefUrl')) $('#assetRefUrl').value = picked.url;
    if ($('#assetTitle') && !$('#assetTitle').value.trim()) $('#assetTitle').value = picked.title;
    if ($('#assetDesc') && !$('#assetDesc').value.trim()) $('#assetDesc').value = picked.desc;
    $$('#trpgStationImagePicker .trpg-station-item').forEach((el) => el.classList.toggle('active', el === btn));
  });

  $('#assetFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      st.pendingAssetImgData = await readFileAsDataUrl(file);
      if ($('#assetRefUrl')) $('#assetRefUrl').value = '';
      showToast('📷 本地素材已就绪（已剥离 EXIF）', 'ok');
    } catch (err) {
      showToast(err.message || '图片读取失败', 'err');
    }
  });

  $('#trpgAssetForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/assets`, {
        method: 'POST',
        body: JSON.stringify({
          kind: $('#assetKind')?.value || 'scene',
          title: $('#assetTitle')?.value.trim() || '',
          description: $('#assetDesc')?.value.trim() || '',
          imageData: st.pendingAssetImgData,
          image_url: st.pendingAssetImgData ? '' : ($('#assetRefUrl')?.value || '').trim(),
        }),
      });
      st.pendingAssetImgData = '';
      if ($('#assetFile')) $('#assetFile').value = '';
      if ($('#assetRefUrl')) $('#assetRefUrl').value = '';
      if ($('#assetTitle')) $('#assetTitle').value = '';
      if ($('#assetDesc')) $('#assetDesc').value = '';
      setNotice('#trpgAssetNotice', '');
      showToast('🖼 已添加到房间素材库', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#trpgAssetNotice', err.message, 'err');
    }
  });

  $('#trpgAssetsGrid')?.addEventListener('click', async (e) => {
    const lbBtn = e.target.closest('[data-open-lb]');
    if (lbBtn) {
      openTrpgLightbox(lbBtn.dataset.openLb, lbBtn.dataset.lbCaption || '房间素材预览');
      return;
    }
    const delBtn = e.target.closest('[data-del-asset]');
    if (!delBtn || !st.currentRoomId) return;
    if (!confirm('确定从房间素材库移除这张图片吗？')) return;
    try {
      await api(`/api/trpg/rooms/${st.currentRoomId}/assets/${delBtn.dataset.delAsset}`, { method: 'DELETE' });
      showToast('🗑 素材已移除', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // IC | OOC | KP 分段按钮 & 密语紫框（评审 3.5 #15）
  $$('[data-msg-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.selectedMsgType = btn.dataset.msgMode;
      $$('[data-msg-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  $('#trpgWhisperTarget').addEventListener('change', (e) => {
    $('#trpgComposerWrap')?.classList.toggle('whisper-mode', e.target.value !== 'all');
  });

  $('#trpgMsgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    closeMentionMenu();
    if (!getUser()) return promptLogin();
    const content = $('#trpgMsgInput').value.trim();
    if (!content) return;
    try {
      const { log } = await api(`/api/trpg/rooms/${st.currentRoomId}/logs`, {
        method: 'POST',
        body: JSON.stringify({
          msg_type: st.selectedMsgType,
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

