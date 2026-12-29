import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  setNotice,
  showToast,
  showUndoToast,
} from '../../api.js';
import {
  GUEST_NICK_KEY,
  PAGE_SIZE_STORAGE_KEY,
  VALID_PAGE_SIZES,
  st,
  isCoarseTouchDevice,
  prefersReducedMotionOrLowFx,
  stopFeaturedAutoplay,
  focusGameIframe,
  releaseAllVpadKeys,
  copyTextWithFallback,
  getRoomInviteUrl,
  getOnlineCapableGames,
} from './state.js';
import {
  startFeaturedAutoplay,
  renderFeaturedStage,
  renderSortTabs,
  renderPlayersModeBar,
  renderGenreBar,
  renderHotTagsBar,
  renderActiveFiltersBar,
  renderHoverPreview,
  updatePreviewSelection,
  renderGamesGrid,
  syncFocusWarnBanner,
  resetAllFilters,
  syncVirtualGamepadVisibility,
  switchSidebarTab,
  renderGameOverTop5,
  renderCreateRoomDynamicPlayers,
  openJoinCodeModal,
  renderMpLobbyOverlay,
} from './render.js';
import {
  refreshLiveRooms,
  loadArcade,
  refreshPlayerLeaderboard,
  leaveArcadeRoom,
  closeArcadePlayer,
  mountGameIframe,
  openArcadeGame,
  openCreateRoomModal,
  connectRoomStream,
  openArcadeRoom,
} from './api.js';

export function initArcade(getUser, deps = {}) {
  if (st.initialized) return;
  st.initialized = true;
  st.getUserFn = getUser;
  st.depsRef = deps;

  // 番茄钟专注期摸鱼提醒关闭按钮（仅提醒不阻止）
  $('#arcadeFocusWarnCloseBtn')?.addEventListener('click', () => {
    st.focusWarnDismissed = true;
    const banner = $('#arcadeFocusWarnBanner');
    if (banner) banner.style.display = 'none';
  });

  // 精选推荐大横幅交互（左右切换、缩略图点击/悬停、悬停暂停轮播、快捷开玩与筛选）
  const featuredStage = $('#arcadeFeaturedStage');
  featuredStage?.addEventListener('pointerenter', () => {
    st.featuredPaused = true;
    stopFeaturedAutoplay();
  });
  featuredStage?.addEventListener('pointerleave', () => {
    st.featuredPaused = false;
    startFeaturedAutoplay();
  });
  featuredStage?.addEventListener('focusin', () => {
    st.featuredPaused = true;
    stopFeaturedAutoplay();
  });
  featuredStage?.addEventListener('focusout', (e) => {
    if (!featuredStage.contains(e.relatedTarget)) {
      st.featuredPaused = false;
      startFeaturedAutoplay();
    }
  });
  featuredStage?.addEventListener('pointerover', (e) => {
    const thumb = e.target.closest('[data-hero-thumb-idx]');
    if (!thumb || isCoarseTouchDevice()) return;
    const nextIdx = Number.parseInt(thumb.dataset.heroThumbIdx, 10);
    if (Number.isInteger(nextIdx) && nextIdx !== st.featuredIndex && nextIdx >= 0 && nextIdx < st.featuredGamesCache.length) {
      st.featuredIndex = nextIdx;
      renderFeaturedStage(false);
    }
  });
  featuredStage?.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-hero-step]');
    if (stepBtn && st.featuredGamesCache.length > 1) {
      const delta = Number.parseInt(stepBtn.dataset.heroStep, 10) || 1;
      st.featuredIndex = (st.featuredIndex + delta + st.featuredGamesCache.length) % st.featuredGamesCache.length;
      renderFeaturedStage(false);
      return;
    }
    const thumb = e.target.closest('[data-hero-thumb-idx]');
    if (thumb) {
      const nextIdx = Number.parseInt(thumb.dataset.heroThumbIdx, 10);
      if (Number.isInteger(nextIdx) && nextIdx >= 0 && nextIdx < st.featuredGamesCache.length) {
        st.featuredIndex = nextIdx;
        renderFeaturedStage(false);
      }
      return;
    }
    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      st.activeTag = tagBtn.dataset.filterTag || '';
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }
    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      st.activeCreator = creatorBtn.dataset.filterCreator || '';
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }
    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }
    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
      return;
    }
  });

  // 排序分栏 Tab
  $('#arcadeSortTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-sort]');
    if (!btn) return;
    st.activeSort = btn.dataset.arcadeSort || 'popular';
    st.currentPage = 1;
    renderSortTabs();
    loadArcade(st.getUserFn()).catch(() => {});
  });

  // 分类筛选 & 更多分类展开
  $('#arcadeGenreBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-more-genres]')) {
      st.showAllGenres = !st.showAllGenres;
      renderGenreBar();
      return;
    }
    const btn = e.target.closest('[data-arcade-genre]');
    if (!btn) return;
    st.activeGenre = btn.dataset.arcadeGenre || '';
    st.currentPage = 1;
    loadArcade(st.getUserFn()).catch(() => {});
  });

  // 热门细分标签筛选 & 展开
  $('#arcadeHotTagsBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-more-tags]')) {
      st.showAllHotTags = !st.showAllHotTags;
      renderHotTagsBar();
      return;
    }
    const btn = e.target.closest('[data-hot-tag]');
    if (!btn) return;
    const nextTag = btn.dataset.hotTag || '';
    st.activeTag = st.activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
    st.currentPage = 1;
    loadArcade(st.getUserFn()).catch(() => {});
  });

  // 人数模式快捷芯片
  $('#arcadePlayersModeBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-players]');
    if (!btn) return;
    st.activePlayersMode = btn.dataset.arcadePlayers || 'all';
    st.currentPage = 1;
    renderPlayersModeBar();
    loadArcade(st.getUserFn()).catch(() => {});
  });

  // 激活筛选胶囊（一键清除 #tag / 创建者 / 全部）
  $('#arcadeActiveFiltersBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-filter]');
    if (!btn) return;
    const kind = btn.dataset.clearFilter;
    if (kind === 'tag') st.activeTag = '';
    else if (kind === 'creator') st.activeCreator = '';
    else resetAllFilters();
    st.currentPage = 1;
    loadArcade(st.getUserFn()).catch(() => {});
  });

  // 搜索（300ms 防抖）
  $('#arcadeSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(st.searchTimer);
    st.searchTimer = setTimeout(() => {
      st.searchQuery = String(e.target.value || '').trim();
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
    }, 300);
  });

  // 分页条交互（页码切换 + 每页数量切换）
  $('#arcadePaginationBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-arcade-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.arcadePage);
    const totalPages = Math.max(1, Math.ceil(st.filteredGamesCache.length / st.pageSize));
    if (!Number.isInteger(next) || next < 1 || next > totalPages || next === st.currentPage) return;
    st.currentPage = next;
    st.expandedRowSlug = '';
    renderGamesGrid();
    $('#arcadeSortTabs')?.scrollIntoView({ behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth', block: 'start' });
  });

  $('#arcadePaginationBar')?.addEventListener('change', (e) => {
    if (e.target.id !== 'arcadePageSizeSelect') return;
    const nextSize = Number(e.target.value);
    if (!VALID_PAGE_SIZES.includes(nextSize)) return;
    st.pageSize = nextSize;
    st.currentPage = 1;
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(st.pageSize));
    } catch {
      // ignore
    }
    renderGamesGrid();
  });

  // 右侧实时悬停预览面板交互（标签/创建者筛选 + 开玩/联机）
  $('#arcadeHoverPreview')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      const nextTag = tagBtn.dataset.filterTag || '';
      st.activeTag = st.activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }
    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      const nextCreator = creatorBtn.dataset.filterCreator || '';
      st.activeCreator = st.activeCreator.toLowerCase() === nextCreator.toLowerCase() ? '' : nextCreator;
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }
    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }
    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
    }
  });

  // 站长接入新游戏入口（阶段 4 挂载具体抽屉）
  const triggerAdminCreate = () => {
    if (st.adminDrawerHandler) {
      st.adminDrawerHandler({ mode: 'create' });
    } else {
      showToast('站长发布台尚未初始化', 'ok');
    }
  };
  $('#arcadeAddGameBtn')?.addEventListener('click', triggerAdminCreate);

  // 大厅联机入口：房间码加入、开设联机房、刷新活跃房、点击加入活跃房、复古联机舱入口
  $('#arcadeJoinCodeBtn')?.addEventListener('click', openJoinCodeModal);
  $('#arcadeCreateRoomBtn')?.addEventListener('click', () => openCreateRoomModal(''));
  $('#arcadeRefreshRoomsBtn')?.addEventListener('click', () => refreshLiveRooms());
  $('#arcadeRefreshRetroRoomsBtn')?.addEventListener('click', () => refreshLiveRooms());
  $('#arcadeLiveRoomsStrip')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-join-live-room]');
    if (btn) openArcadeRoom(btn.dataset.joinLiveRoom);
  });
  $('#arcadeRetroPodBtn')?.addEventListener('click', () => st.depsRef.onOpenRetroPod?.({}));
  $('#arcadeRetroSoloBtn')?.addEventListener('click', () => st.depsRef.onOpenRetroPod?.({}));
  $('#arcadeRetroDemoBtn')?.addEventListener('click', () => st.depsRef.onOpenRetroPod?.({ autoDemo: true }));
  $('#arcadeRetroCreateBtn')?.addEventListener('click', () => st.depsRef.onOpenRetroPod?.({ autoCreateRoom: true }));
  $('#arcadeRetroRoomsStrip')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-join-retro-room]');
    if (btn) st.depsRef.onOpenRetroRoom?.(btn.dataset.joinRetroRoom);
  });

  // 开设联机房弹窗交互
  $('#crGameSelect')?.addEventListener('change', (e) => {
    const chosen = getOnlineCapableGames().find((g) => g.slug === e.target.value);
    renderCreateRoomDynamicPlayers(chosen || null);
  });

  $('#crPlayersSection')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cr-players]');
    if (!chip) return;
    st.createRoomSelectedPlayers = Number.parseInt(chip.dataset.crPlayers, 10) || 2;
    $$('#crPlayerChips [data-cr-players]').forEach((b) => b.classList.toggle('active', b === chip));
  });

  $('#crRoundsSection')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cr-rounds]');
    if (!chip) return;
    st.createRoomTargetRounds = Number.parseInt(chip.dataset.crRounds, 10) || 0;
    $$('#crRoundChips [data-cr-rounds]').forEach((b) => b.classList.toggle('active', b === chip));
  });

  $('#arcadeCreateRoomForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const slug = $('#crGameSelect')?.value || '';
    if (!slug) return;
    const btn = $('#crSubmitBtn');
    if (btn) btn.disabled = true;
    setNotice('#crNotice', '正在开设联机房间…');
    try {
      const res = await api('/api/arcade/rooms', {
        method: 'POST',
        body: JSON.stringify({
          slug,
          maxPlayers: st.createRoomSelectedPlayers,
          targetRounds: st.createRoomTargetRounds,
          shuffleSeats: Boolean($('#crShuffleSeats')?.checked),
          isPrivate: Boolean($('#crIsPrivate')?.checked),
          allowBotFill: Boolean($('#crAllowBotFill')?.checked),
        }),
      });
      closeModal('arcadeCreateRoomModal');
      setNotice('#crNotice', '');
      await openArcadeRoom(res.room.code);
      showToast(`🌐 房间 ${res.room.code} 已就绪，复制链接邀请好友吧！`, 'ok');
    } catch (err) {
      setNotice('#crNotice', err.message || '开房失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // 房间码加入弹窗提交
  $('#jcRoomCodeInput')?.addEventListener('input', (e) => {
    e.target.value = String(e.target.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('#arcadeJoinCodeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String($('#jcRoomCodeInput')?.value || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) {
      setNotice('#jcNotice', '请输入 6 位大写房间码（不含 0/O/1/I）', 'err');
      return;
    }
    setNotice('#jcNotice', '正在连接房间…');
    closeModal('arcadeJoinCodeModal');
    await openArcadeRoom(code);
  });

  // 联机游戏舱控制条、游客一键入座、等待大厅与结算面板事件
  $('#arcadeMpCodePill')?.addEventListener('click', () => {
    if (st.activeRoomCode) copyTextWithFallback(st.activeRoomCode, `📋 已复制房间码：${st.activeRoomCode}`);
  });
  $('#arcadeMpInviteBtn')?.addEventListener('click', () => {
    if (st.activeRoomCode) copyTextWithFallback(getRoomInviteUrl(st.activeRoomCode), '🔗 已复制邀请链接，发给朋友即可免注册入座！');
  });
  $('#arcadeMpLobbyInviteBtn')?.addEventListener('click', () => {
    if (st.activeRoomCode) copyTextWithFallback(getRoomInviteUrl(st.activeRoomCode), '🔗 已复制邀请链接，发给朋友即可免注册入座！');
  });
  $('#arcadeMpInviteUserForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.activeRoomCode) return;
    const inp = $('#arcadeMpInviteUsername');
    const btn = $('#arcadeMpInviteUserBtn');
    const username = String(inp?.value || '').trim().toLowerCase();
    if (!username) return;
    if (btn) btn.disabled = true;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/invite`, {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      if (inp) inp.value = '';
      showToast(`📩 已向 ${res.invited?.nickname || username} 发送联机房间邀请！`, 'ok');
    } catch (err) {
      showToast(err.message || '邀请失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('#arcadeMpLeaveBtn')?.addEventListener('click', () => closeArcadePlayer(false));
  $('#arcadeMpFinishLeaveBtn')?.addEventListener('click', () => leaveArcadeRoom(true));

  $('#arcadeMpGuestBar')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.activeRoomCode) return;
    const nick = String($('#arcadeMpGuestNick')?.value || '').trim().slice(0, 20);
    if (!nick) return;
    try {
      localStorage.setItem(GUEST_NICK_KEY, nick);
    } catch {
      // ignore
    }
    const btn = $('#arcadeMpGuestJoinBtn');
    if (btn) btn.disabled = true;
    try {
      const authRes = await api('/api/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ nickname: nick }),
      });
      if (authRes.user) {
        st.depsRef.onGuestAuth?.(authRes.user);
      }
      const joinRes = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/join`, {
        method: 'POST',
        body: '{}',
      });
      st.activeRoomState = { room: joinRes.room, snapshot: joinRes.snapshot };
      renderMpLobbyOverlay();
      st.activeBridge?.sendSettings();
      st.activeBridge?.pushRoomState(st.activeRoomState);
      connectRoomStream(st.activeRoomCode);
      showToast(`⚡ ${nick} 已入座 Seat ${(joinRes.room?.mySeat ?? 0) + 1}`, 'ok');
    } catch (err) {
      showToast(err.message || '游客入座失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('#arcadeMpReadyBtn')?.addEventListener('click', async () => {
    if (!st.activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/ready`, {
        method: 'POST',
        body: '{}',
      });
      st.activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '切换准备状态失败', 'err');
    }
  });

  $('#arcadeMpAddBotBtn')?.addEventListener('click', async () => {
    if (!st.activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/bots`, {
        method: 'POST',
        body: JSON.stringify({ action: 'add' }),
      });
      st.activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '添加 Bot 失败', 'err');
    }
  });

  $('#arcadeMpRemoveBotBtn')?.addEventListener('click', async () => {
    if (!st.activeRoomCode) return;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/bots`, {
        method: 'POST',
        body: JSON.stringify({ action: 'remove' }),
      });
      st.activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '移除 Bot 失败', 'err');
    }
  });

  $('#arcadeMpStartBtn')?.addEventListener('click', async () => {
    if (!st.activeRoomCode) return;
    const btn = $('#arcadeMpStartBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/start`, {
        method: 'POST',
        body: '{}',
      });
      st.activeRoomState = { room: res.room, snapshot: res.snapshot };
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '开局失败', 'err');
      renderMpLobbyOverlay();
    }
  });

  const triggerMpRematch = async (resetSeries = false) => {
    if (!st.activeRoomCode) return;
    const finBtn = $('#arcadeMpRematchBtn');
    const topBtn = $('#arcadeMpQuickRematchBtn');
    if (finBtn) finBtn.disabled = true;
    if (topBtn) topBtn.disabled = true;
    try {
      const res = await api(`/api/arcade/rooms/${encodeURIComponent(st.activeRoomCode)}/rematch`, {
        method: 'POST',
        body: JSON.stringify(resetSeries ? { resetSeries: true } : {}),
      });
      st.activeRoomState = { room: res.room, snapshot: res.snapshot };
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      renderMpLobbyOverlay();
    } catch (err) {
      showToast(err.message || '发起下一局失败', 'err');
    } finally {
      if (finBtn) finBtn.disabled = false;
      if (topBtn) topBtn.disabled = false;
    }
  };

  $('#arcadeMpRematchBtn')?.addEventListener('click', () => {
    const resetSeries = $('#arcadeMpRematchBtn')?.dataset.resetSeries === '1';
    triggerMpRematch(resetSeries);
  });

  $('#arcadeMpQuickRematchBtn')?.addEventListener('click', () => {
    const room = st.activeRoomState?.room;
    if (!room || !room.isHost) return;
    if (room.status === 'playing') {
      if (!confirm('当前对局尚未结束，确定直接开启下一局？')) return;
    }
    const resetSeries = Boolean(room.seriesFinished || (room.targetRounds > 0 && room.roundNo >= room.targetRounds && room.status === 'finished'));
    triggerMpRematch(resetSeries);
  });

  // 继续游玩条点击启动
  $('#arcadeContinueStrip')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-launch-game]');
    if (card) openArcadeGame(card.dataset.launchGame);
  });

  // 左侧条目化列表：悬停 / 键盘聚焦实时联动右侧预览面板
  $('#arcadeGamesGrid')?.addEventListener('pointerover', (e) => {
    const row = e.target.closest('.arcade-row[data-game-slug]');
    if (row) updatePreviewSelection(row.dataset.gameSlug);
  });
  $('#arcadeGamesGrid')?.addEventListener('focusin', (e) => {
    const row = e.target.closest('.arcade-row[data-game-slug]');
    if (row) updatePreviewSelection(row.dataset.gameSlug);
  });

  // 机台列表事件委托（标签/创建者筛选、启动游戏、空态按钮、站长管理菜单、窄屏展开）
  $('#arcadeGamesGrid')?.addEventListener('click', async (e) => {
    if (e.target.closest('#arcadeEmptyAddBtn')) {
      triggerAdminCreate();
      return;
    }
    if (e.target.closest('#arcadeResetFilterBtn')) {
      resetAllFilters();
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }

    const tagBtn = e.target.closest('[data-filter-tag]');
    if (tagBtn) {
      e.stopPropagation();
      const nextTag = tagBtn.dataset.filterTag || '';
      st.activeTag = st.activeTag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }

    const creatorBtn = e.target.closest('[data-filter-creator]');
    if (creatorBtn) {
      e.stopPropagation();
      const nextCreator = creatorBtn.dataset.filterCreator || '';
      st.activeCreator = st.activeCreator.toLowerCase() === nextCreator.toLowerCase() ? '' : nextCreator;
      st.currentPage = 1;
      loadArcade(st.getUserFn()).catch(() => {});
      return;
    }

    const menuBtn = e.target.closest('[data-arcade-menu-btn]');
    if (menuBtn) {
      e.stopPropagation();
      const targetId = `arcadeMenu-${menuBtn.dataset.arcadeMenuBtn}`;
      $$('.arcade-card-dropdown.open').forEach((d) => {
        if (d.id !== targetId) d.classList.remove('open');
      });
      document.getElementById(targetId)?.classList.toggle('open');
      return;
    }

    const editBtn = e.target.closest('[data-arcade-edit]');
    if (editBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      if (st.adminDrawerHandler) st.adminDrawerHandler({ mode: 'edit', slug: editBtn.dataset.arcadeEdit });
      else showToast('机台编辑抽屉尚未初始化', 'ok');
      return;
    }

    const toggleBtn = e.target.closest('[data-arcade-toggle-status]');
    if (toggleBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      const slug = toggleBtn.dataset.arcadeToggleStatus;
      const nextStatus = toggleBtn.dataset.nextStatus;
      try {
        await api(`/api/arcade/games/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          body: JSON.stringify({ status: nextStatus }),
        });
        showToast(nextStatus === 'published' ? '🚀 机台已发布上线' : '👁 机台已设为隐藏', 'ok');
        await loadArcade(st.getUserFn());
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const delBtn = e.target.closest('[data-arcade-delete]');
    if (delBtn) {
      e.stopPropagation();
      $$('.arcade-card-dropdown.open').forEach((d) => d.classList.remove('open'));
      const slug = delBtn.dataset.arcadeDelete;
      try {
        const res = await api(`/api/arcade/games/${encodeURIComponent(slug)}`, { method: 'DELETE' });
        await loadArcade(st.getUserFn());
        showUndoToast('游戏机台', res.undoKind || 'game', res.undoId, () => loadArcade(st.getUserFn()));
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const soloBtn = e.target.closest('[data-launch-solo]');
    if (soloBtn) {
      e.stopPropagation();
      openArcadeGame(soloBtn.dataset.launchSolo);
      return;
    }

    const onlineBtn = e.target.closest('[data-launch-online]');
    if (onlineBtn) {
      e.stopPropagation();
      openCreateRoomModal(onlineBtn.dataset.launchOnline);
      return;
    }

    if (e.target.closest('[data-stop-launch]')) return;

    const card = e.target.closest('[data-launch-game]');
    if (card) {
      // 中窄屏（≤1139px）点击条目空白区切换展开简介与操作提示；点击封面图仍直接启动
      if (window.innerWidth <= 1139 && !e.target.closest('.arcade-row-thumb')) {
        const slug = card.dataset.gameSlug;
        st.expandedRowSlug = st.expandedRowSlug === slug ? '' : slug;
        $$('#arcadeGamesGrid .arcade-row').forEach((r) => {
          r.classList.toggle('is-expanded', r.dataset.gameSlug === st.expandedRowSlug);
        });
        return;
      }
      if (card.dataset.mpMode === 'online') {
        openCreateRoomModal(card.dataset.launchGame);
      } else {
        openArcadeGame(card.dataset.launchGame);
      }
    }
  });

  $('#arcadeGamesGrid')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('[data-launch-game]');
      if (card && !e.target.closest('button')) {
        e.preventDefault();
        if (card.dataset.mpMode === 'online') {
          openCreateRoomModal(card.dataset.launchGame);
        } else {
          openArcadeGame(card.dataset.launchGame);
        }
      }
    }
  });

  // 今日挑战卡片点击立即挑战
  $('#arcadeDailyCard')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-launch-daily]');
    if (btn) {
      openArcadeGame(btn.dataset.launchDaily, { daily: true });
    }
  });

  // 游戏舱顶部切换「今日挑战 / 常规模式」
  $('#arcadeDailyToggleBtn')?.addEventListener('click', async () => {
    if (!st.activeGame || st.isRoomMode) return;
    const nextDaily = !st.activeDailyContext?.available;
    await openArcadeGame(st.activeGame.slug, { daily: nextDaily });
    showToast(
      nextDaily ? '⚡ 已切换至今日挑战同种子模式，祝刷新周赛纪录！' : '🕹 已切回常规自由模式',
      'ok'
    );
  });

  // 游戏舱顶部工具条
  $('#arcadeBackBtn')?.addEventListener('click', () => closeArcadePlayer(false));
  $('#arcadeBootBackBtn')?.addEventListener('click', () => closeArcadePlayer(true));
  $('#arcadeBootReloadBtn')?.addEventListener('click', () => {
    if (!st.activeGame || !st.activeDetail) return;
    const url = st.activeDetail.playUrl || st.activeDetail.versions?.[0]?.previewUrl;
    if (url) mountGameIframe(url, st.activeGame);
  });

  $('#arcadePauseBtn')?.addEventListener('click', () => {
    if (!st.activeBridge || st.isGameOver) return;
    st.isGamePaused = !st.isGamePaused;
    if (st.isGamePaused) {
      st.activeBridge.pause();
      $('#arcadePauseBtn').textContent = '▶ 继续';
    } else {
      st.activeBridge.resume();
      $('#arcadePauseBtn').textContent = '⏸ 暂停';
      focusGameIframe();
    }
  });

  $('#arcadeRestartBtn')?.addEventListener('click', async () => {
    if (!st.activeBridge) return;
    st.isGamePaused = false;
    st.isGameOver = false;
    $('#arcadePauseBtn').textContent = '⏸ 暂停';
    $('#arcadeGameOverOverlay').style.display = 'none';
    await st.activeBridge.restart();
    focusGameIframe();
  });

  $('#arcadeMuteBtn')?.addEventListener('click', () => {
    st.isGameMuted = !st.isGameMuted;
    $('#arcadeMuteBtn').textContent = st.isGameMuted ? '🔇 已静音' : '🔊 声音';
    st.activeBridge?.sendSettings({ muted: st.isGameMuted });
    focusGameIframe();
  });

  $('#arcadeGamepadToggleBtn')?.addEventListener('click', () => {
    st.gamepadHiddenByUser = !st.gamepadHiddenByUser;
    syncVirtualGamepadVisibility();
  });

  $('#arcadeFsBtn')?.addEventListener('click', async () => {
    const shell = $('#arcadeStageShell');
    if (!shell) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await shell.requestFullscreen();
      }
    } catch {
      showToast('当前浏览器不支持全屏切换', 'err');
    }
    focusGameIframe();
  });

  $('#arcadeInfoToggleBtn')?.addEventListener('click', () => {
    st.infoCollapsed = !st.infoCollapsed;
    $('#arcadePlayerBody')?.classList.toggle('info-collapsed', st.infoCollapsed);
    $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!st.infoCollapsed));
  });

  $('#arcadeErrorCloseBtn')?.addEventListener('click', () => {
    $('#arcadeErrorBar').style.display = 'none';
  });

  $('#arcadeRotateDismissBtn')?.addEventListener('click', () => {
    st.rotateHintDismissed = true;
    $('#arcadeRotateHint').style.display = 'none';
  });

  // 点击舞台非按钮区域重新聚焦 iframe
  $('#arcadeStageShell')?.addEventListener('click', (e) => {
    if (!e.target.closest('button, input, form, .arcade-gameover-card')) {
      focusGameIframe();
    }
  });

  // 右侧排行榜 全部/本周 切换
  $('#arcadeLbRangeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lb-range]');
    if (btn) refreshPlayerLeaderboard(btn.dataset.lbRange);
  });

  // 右侧侧栏「信息排行 / 成就」标签切换与未登录跳转
  $('#arcadeSideTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side-tab]');
    if (btn) switchSidebarTab(btn.dataset.sideTab);
  });
  $('#arcadeAchLoginBtn')?.addEventListener('click', () => {
    st.depsRef.openAuthLoginModal?.();
  });

  // 结算面板交互（访客交分、再来一局、复制战绩、返回大厅）
  $('#arcadeGoGuestForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!st.activeGame || !st.lastGameOverInfo) return;
    const nick = String($('#arcadeGoGuestNick')?.value || '').trim().slice(0, 16);
    if (!nick) return;
    try {
      localStorage.setItem(GUEST_NICK_KEY, nick);
    } catch {
      // ignore
    }
    const btn = $('#arcadeGoSubmitScoreBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '提交中…';
    }
    try {
      const res = await api(`/api/arcade/games/${encodeURIComponent(st.activeGame.slug)}/scores`, {
        method: 'POST',
        body: JSON.stringify({
          nickname: nick,
          score: st.lastGameOverInfo.score,
          mode: st.lastGameOverInfo.mode,
          duration_ms: st.lastGameOverInfo.durationMs,
        }),
      });
      st.lastSubmittedRank = res.rank;
      $('#arcadeGoRankLine').textContent = `🏆 已上榜！当前排名 #${res.rank}`;
      if (res.isNewBest) $('#arcadeGoNewRecord').style.display = 'block';
      $('#arcadeGoGuestForm').style.display = 'none';
      const scores = await refreshPlayerLeaderboard('all');
      renderGameOverTop5(scores, st.activeGame);
      showToast(`🏆 成绩已提交，当前排名 #${res.rank}`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🏆 提交上榜';
      }
    }
  });

  $('#arcadeGoRetryBtn')?.addEventListener('click', async () => {
    if (!st.activeBridge) return;
    st.isGameOver = false;
    st.isGamePaused = false;
    $('#arcadePauseBtn').textContent = '⏸ 暂停';
    $('#arcadeGameOverOverlay').style.display = 'none';
    await st.activeBridge.restart();
    focusGameIframe();
  });

  $('#arcadeGoCopyBtn')?.addEventListener('click', () => {
    if (!st.activeGame || !st.lastGameOverInfo) return;
    const rankPart = st.lastSubmittedRank ? `，排名 #${st.lastSubmittedRank}` : '';
    const shortUrl = `${window.location.origin}/g/${encodeURIComponent(st.activeGame.slug)}`;
    const text = `我在 NEON ARCADE《${st.activeGame.title}》拿到 ${st.lastGameOverInfo.score} ${st.activeGame.score_label || '分'}${rankPart} — 来挑战：${shortUrl}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(
        () => showToast('📋 已复制战绩与分享短链到剪贴板', 'ok'),
        () => prompt('复制战绩：', text)
      );
    } else {
      prompt('复制战绩：', text);
    }
  });

  $('#arcadeGoBackBtn')?.addEventListener('click', () => closeArcadePlayer(true));

  // 虚拟手柄多点触控 Pointer Events（支持同时按方向键 + A/B 键）
  const vpad = $('#arcadeVirtualGamepad');
  if (vpad) {
    vpad.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('[data-vkey]');
      if (!btn || !st.activeBridge) return;
      e.preventDefault();
      const key = btn.dataset.vkey;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      st.activeVpadPointers.set(e.pointerId, key);
      btn.classList.add('is-pressed');
      st.activeBridge.pressVirtualKey(key, true);
    });

    const releasePointer = (e) => {
      const key = st.activeVpadPointers.get(e.pointerId);
      if (!key) return;
      st.activeVpadPointers.delete(e.pointerId);
      const btn = e.target.closest?.('[data-vkey]');
      if (btn) btn.classList.remove('is-pressed');
      // 仅当没有其他手指按住同一键时才发 keyup
      const stillHeld = Array.from(st.activeVpadPointers.values()).includes(key);
      if (!stillHeld) {
        st.activeBridge?.pressVirtualKey(key, false);
      }
    };
    vpad.addEventListener('pointerup', releasePointer);
    vpad.addEventListener('pointercancel', releasePointer);
    vpad.addEventListener('lostpointercapture', releasePointer);
  }
}

