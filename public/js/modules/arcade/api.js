import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  setNotice,
  showToast,
  timeTagHtml,
} from '../../api.js';
import {
  duckAmbientForMedia,
  pauseParticlesForModal,
  restoreAmbientAfterMedia,
  resumeParticlesAfterModal,
} from '../fx.js';
import { pauseHomeHudLoop, resumeHomeHudLoop } from '../home/index.js';
import { createGameBridge } from '../arcade-bridge.js';
import { reportArcadeError } from '../telemetry.js';
import {
  GUEST_NICK_KEY,
  GENRE_LABELS,
  ASPECT_CSS_MAP,
  st,
  recordRecentPlayed,
  getMultiplayerBadgeText,
  computeFeaturedTop5,
  stopFeaturedAutoplay,
  stopBootTimer,
  stopScoreAnim,
  focusGameIframe,
  releaseAllVpadKeys,
  getOnlineCapableGames,
} from './state.js';
import {
  renderFeaturedStage,
  renderSortTabs,
  renderPlayersModeBar,
  renderGenreBar,
  renderHotTagsBar,
  renderActiveFiltersBar,
  renderContinueStrip,
  renderLiveRoomsStrip,
  renderRetroRoomsStrip,
  renderGamesGrid,
  syncFocusWarnBanner,
  renderDailyChallengeCard,
  startBootLoader,
  finishBootLoader,
  showBootTimeout,
  updateRotateHint,
  syncVirtualGamepadVisibility,
  renderSidebarControls,
  renderSidebarLeaderboard,
  renderMyBestBox,
  syncDailyModeUi,
  switchSidebarTab,
  renderSidebarAchievements,
  showAchievementUnlockBanner,
  animateScoreValue,
  renderGameOverTop5,
  renderCreateRoomDynamicPlayers,
  renderMpSidebarSeats,
  renderMpLobbyOverlay,
  renderMpFinishOverlay,
} from './render.js';

export async function refreshLiveRooms() {
  const [roomsRes, retroRes] = await Promise.all([
    api('/api/arcade/rooms').catch(() => ({ rooms: [] })),
    api('/api/arcade/retro/rooms').catch(() => ({ rooms: [] })),
  ]);
  st.liveRoomsCache = roomsRes.rooms || [];
  st.retroRoomsCache = retroRes.rooms || [];
  renderLiveRoomsStrip();
  renderRetroRoomsStrip();
}

export async function loadArcade(_user, options = {}) {
  syncFocusWarnBanner();
  if (options.resetPage) st.currentPage = 1;
  const genreParam = st.activeGenre || '';

  const qs = new URLSearchParams();
  qs.set('sort', st.activeSort || 'popular');
  if (genreParam) qs.set('genre', genreParam);
  if (st.activePlayersMode && st.activePlayersMode !== 'all') qs.set('playersMode', st.activePlayersMode);
  if (st.activeTag) qs.set('tag', st.activeTag);
  if (st.activeCreator) qs.set('creator', st.activeCreator);
  if (st.searchQuery) qs.set('q', st.searchQuery);

  const needsSeparateFilterReq = Boolean(
    genreParam ||
      (st.activePlayersMode && st.activePlayersMode !== 'all') ||
      st.activeTag ||
      st.activeCreator ||
      st.searchQuery ||
      st.activeSort !== 'popular'
  );

  let loadingHintTimer = null;
  const statsEl = $('#arcadeStatsText');
  if (statsEl && !st.allGamesCache.length) {
    // 超过 300ms 未返回才展示加载文案，避免极速接口下文字闪现
    loadingHintTimer = setTimeout(() => {
      if (statsEl && !st.allGamesCache.length) {
        statsEl.textContent = '正在扫描机台信号…';
      }
    }, 300);
  }

  try {
    const reqs = [
      api('/api/arcade/games?sort=popular'),
      api('/api/arcade/rooms').catch(() => ({ rooms: [] })),
      api('/api/arcade/daily-challenge').catch(() => ({ challenge: null })),
      api('/api/arcade/retro/rooms').catch(() => ({ rooms: [] })),
    ];
    if (needsSeparateFilterReq) {
      reqs.push(api(`/api/arcade/games?${qs.toString()}`));
    }

    const [fullRes, roomsRes, dailyRes, retroRoomsRes, filtRes] = await Promise.all(reqs);
    clearTimeout(loadingHintTimer);
    st.allGamesCache = fullRes.games || [];
    st.liveRoomsCache = roomsRes.rooms || [];
    st.retroRoomsCache = retroRoomsRes?.rooms || [];
    st.dailyChallengeCache = dailyRes?.challenge || null;
    st.filteredGamesCache = needsSeparateFilterReq ? filtRes?.games || [] : st.allGamesCache;
    st.featuredGamesCache = computeFeaturedTop5(st.allGamesCache);

    renderDailyChallengeCard();
    renderFeaturedStage(true);
    renderContinueStrip();
    renderLiveRoomsStrip();
    renderRetroRoomsStrip();
    renderSortTabs();
    renderGenreBar();
    renderHotTagsBar();
    renderPlayersModeBar();
    renderActiveFiltersBar();
    renderGamesGrid();

    if (options.deepLinkRetroRoomCode) {
      st.depsRef.onOpenRetroRoom?.(options.deepLinkRetroRoomCode);
    } else if (options.deepLinkRetro) {
      st.depsRef.onOpenRetroPod?.({});
    } else if (options.deepLinkRoomCode) {
      await openArcadeRoom(options.deepLinkRoomCode);
    } else if (options.deepLinkSlug) {
      await openArcadeGame(options.deepLinkSlug);
    }
  } catch (err) {
    clearTimeout(loadingHintTimer);
    showToast(err.message || '加载游戏厅失败', 'err');
  }
}

export async function refreshPlayerLeaderboard(range = st.activeLbRange) {
  if (!st.activeGame) return;
  st.activeLbRange = range;
  $$('#arcadeLbRangeSeg [data-lb-range]').forEach((b) =>
    b.classList.toggle('active', b.dataset.lbRange === range)
  );
  try {
    const res = await api(
      `/api/arcade/games/${encodeURIComponent(st.activeGame.slug)}/scores?range=${encodeURIComponent(range)}`
    );
    renderSidebarLeaderboard(res.scores || [], st.activeGame);
    return res.scores || [];
  } catch {
    return [];
  }
}

export async function loadGameAchievements(slug) {
  const clean = String(slug || '').trim();
  if (!clean) {
    renderSidebarAchievements([]);
    return [];
  }
  try {
    const res = await api(`/api/arcade/games/${encodeURIComponent(clean)}/achievements`);
    if (st.activeGame && st.activeGame.slug === clean) {
      renderSidebarAchievements(res.achievements || []);
    }
    return res.achievements || [];
  } catch {
    if (st.activeGame && st.activeGame.slug === clean) {
      renderSidebarAchievements([]);
    }
    return [];
  }
}

export async function handleGameOverOverlay(info) {
  if (!st.playerOpen || !st.activeGame || st.isRoomMode) return;
  st.isGameOver = true;
  st.isGamePaused = false;
  const defaultMode = st.activeDailyContext?.available ? `daily:${st.activeDailyContext.date}` : 'default';
  st.lastGameOverInfo = {
    score: Math.max(0, Math.round(Number(info?.score) || 0)),
    mode: String(info?.mode || defaultMode).slice(0, 24),
    durationMs: Math.max(0, Math.round(Number(info?.durationMs ?? info?.duration_ms ?? 0))),
    summary: String(info?.summary || '').slice(0, 140),
  };
  st.lastSubmittedRank = null;

  const overlay = $('#arcadeGameOverOverlay');
  const newRecEl = $('#arcadeGoNewRecord');
  const labelEl = $('#arcadeGoScoreLabel');
  const sumEl = $('#arcadeGoSummary');
  const rankEl = $('#arcadeGoRankLine');
  const guestForm = $('#arcadeGoGuestForm');
  const guestNickInput = $('#arcadeGoGuestNick');

  if (labelEl) labelEl.textContent = st.activeGame.score_label || '分数';
  if (sumEl) sumEl.textContent = st.lastGameOverInfo.summary || '';
  if (newRecEl) newRecEl.style.display = 'none';
  if (rankEl) rankEl.textContent = '';
  if (overlay) overlay.style.display = 'flex';

  animateScoreValue(st.lastGameOverInfo.score);

  const user = st.getUserFn();
  const canAutoSubmit = Boolean(user && st.lastGameOverInfo.durationMs >= 3000);

  if (user) {
    if (guestForm) guestForm.style.display = 'none';
    if (canAutoSubmit) {
      try {
        const res = await api(`/api/arcade/games/${encodeURIComponent(st.activeGame.slug)}/scores`, {
          method: 'POST',
          body: JSON.stringify({
            score: st.lastGameOverInfo.score,
            mode: st.lastGameOverInfo.mode,
            duration_ms: st.lastGameOverInfo.durationMs,
          }),
        });
        st.lastSubmittedRank = res.rank;
        if (rankEl) rankEl.textContent = `🏆 当前排名 #${res.rank} · 个人最佳 ${res.personalBest}`;
        if (res.isNewBest && newRecEl) {
          newRecEl.style.display = 'block';
        }
        renderMyBestBox({ score: res.personalBest, rank: res.rank }, st.activeGame);
      } catch (err) {
        if (rankEl) rankEl.textContent = `成绩未入榜：${err.message}`;
      }
    } else if (rankEl) {
      rankEl.textContent = '对局时长不足 3 秒，本局未计入排行榜';
    }
  } else {
    if (guestForm && guestNickInput) {
      guestNickInput.value = localStorage.getItem(GUEST_NICK_KEY) || '';
      guestForm.style.display = st.lastGameOverInfo.durationMs >= 3000 ? 'flex' : 'none';
      const subBtn = $('#arcadeGoSubmitScoreBtn');
      if (subBtn) {
        subBtn.disabled = false;
        subBtn.textContent = '🏆 提交上榜';
      }
    }
    if (rankEl && st.lastGameOverInfo.durationMs < 3000) {
      rankEl.textContent = '对局时长不足 3 秒，本局未计入排行榜';
    }
  }

  const targetLb = st.activeDailyContext?.available ? 'daily' : 'all';
  const topScores = await refreshPlayerLeaderboard(targetLb);
  renderGameOverTop5(topScores, st.activeGame);
}

export function teardownRoomConnection() {
  if (st.activeRoomSse) {
    try {
      st.activeRoomSse.close();
    } catch {
      // ignore
    }
    st.activeRoomSse = null;
  }
  st.isRoomMode = false;
  st.activeRoomCode = '';
  st.activeRoomState = null;
  st.roomHadDisconnect = false;
  st.activeMpFinishResult = null;

  const hideIds = [
    '#arcadeMpCodePill',
    '#arcadeMpRoundPill',
    '#arcadeMpQuickRematchBtn',
    '#arcadeMpInviteBtn',
    '#arcadeMpLeaveBtn',
    '#arcadeMpGuestBar',
    '#arcadeMpReconnectBar',
    '#arcadeMpLobbyOverlay',
    '#arcadeMpFinishOverlay',
    '#arcadeMpSeatsSideCard',
  ];
  for (const sel of hideIds) {
    const el = $(sel);
    if (el) el.style.display = 'none';
  }
  if ($('#arcadePauseBtn')) $('#arcadePauseBtn').style.display = 'inline-flex';
  if ($('#arcadeRestartBtn')) $('#arcadeRestartBtn').style.display = 'inline-flex';
  if ($('#arcadeBackBtn')) $('#arcadeBackBtn').style.display = 'inline-flex';
}

export function teardownPlayer() {
  teardownRoomConnection();
  stopBootTimer();
  stopScoreAnim();
  releaseAllVpadKeys();

  if (st.boundPlayerKeydown) {
    document.removeEventListener('keydown', st.boundPlayerKeydown);
    st.boundPlayerKeydown = null;
  }
  if (st.boundPlayerResize) {
    window.removeEventListener('resize', st.boundPlayerResize);
    st.boundPlayerResize = null;
  }

  if (st.activeBridge) {
    st.activeBridge.destroy();
    st.activeBridge = null;
  }
  if (st.activeIframe) {
    st.activeIframe.remove();
    st.activeIframe = null;
  }

  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }

  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'none';
  const goOverlay = $('#arcadeGameOverOverlay');
  if (goOverlay) goOverlay.style.display = 'none';
  const errBar = $('#arcadeErrorBar');
  if (errBar) errBar.style.display = 'none';
  const achStack = $('#arcadeAchBannerStack');
  if (achStack) achStack.innerHTML = '';

  document.body.classList.remove('arcade-player-open');

  if (st.playerOpen) {
    st.playerOpen = false;
    resumeParticlesAfterModal();
    resumeHomeHudLoop();
    restoreAmbientAfterMedia();
  }

  st.activeGame = null;
  st.activeDetail = null;
  st.activeDailyContext = null;
  syncDailyModeUi();
  st.isGamePaused = false;
  st.isGameOver = false;
  st.isGameReady = false;
  st.lastGameOverInfo = null;
  st.lastSubmittedRank = null;
}

export async function leaveArcadeRoom(notifyServer = true) {
  const code = st.activeRoomCode;
  if (notifyServer && code && st.getUserFn()) {
    try {
      await api(`/api/arcade/rooms/${encodeURIComponent(code)}/leave`, { method: 'POST', body: '{}' });
    } catch {
      // 忽略离房网络异常，仍继续本地清理
    }
  }
  teardownPlayer();
  if (window.location.hash.startsWith('#arcade/')) {
    history.replaceState(null, '', `${window.location.pathname}#arcade`);
  }
  loadArcade(st.getUserFn()).catch(() => {});
}

export function closeArcadePlayer(force = false) {
  if (!st.playerOpen) return;
  if (st.isRoomMode) {
    if (!force && st.activeRoomState?.room?.status === 'playing') {
      if (!confirm('对局正在进行中，确定离开联机房间？你可以凭房间码随时重连。')) {
        return;
      }
    }
    leaveArcadeRoom(true);
    return;
  }
  if (!force && st.isGameReady && !st.isGameOver) {
    if (!confirm('确定离开当前机台？未保存的对局进度可能丢失。')) {
      return;
    }
  }

  teardownPlayer();

  // 退出游戏舱恢复 hash 为 #arcade
  if (window.location.hash.startsWith('#arcade/')) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}#arcade`);
  }
  loadArcade(st.getUserFn()).catch(() => {});
}

export function mountGameIframe(playUrl, game, roomController = null) {
  const mount = $('#arcadeIframeMount');
  if (!mount) return;

  if (st.activeBridge) {
    st.activeBridge.destroy();
    st.activeBridge = null;
  }
  if (st.activeIframe) {
    st.activeIframe.remove();
    st.activeIframe = null;
  }

  st.isGameReady = false;
  st.isGamePaused = false;
  st.isGameOver = false;
  const pauseBtn = $('#arcadePauseBtn');
  if (pauseBtn) pauseBtn.textContent = '⏸ 暂停';
  const goOverlay = $('#arcadeGameOverOverlay');
  if (goOverlay) goOverlay.style.display = 'none';
  const errBar = $('#arcadeErrorBar');
  if (errBar) errBar.style.display = 'none';
  const achStack = $('#arcadeAchBannerStack');
  if (achStack) achStack.innerHTML = '';

  startBootLoader();

  const iframe = document.createElement('iframe');
  iframe.className = 'arcade-game-iframe';
  iframe.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
  iframe.setAttribute('allow', 'gamepad; fullscreen');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', game.title || game.slug);
  iframe.setAttribute('tabindex', '0');
  mount.innerHTML = '';
  mount.appendChild(iframe);
  st.activeIframe = iframe;

  st.activeBridge = createGameBridge(iframe, {
    slug: game.slug,
    version: String(game.current_version || ''),
    getUser: st.getUserFn,
    getMuted: () => st.isGameMuted,
    getVolume: () => 0.75,
    getGuestNickname: () => localStorage.getItem(GUEST_NICK_KEY) || '赛博访客',
    getDaily: () => st.activeDailyContext,
    roomController,
    onReady: () => {
      st.isGameReady = true;
      finishBootLoader();
      if (!st.isRoomMode || st.activeRoomState?.room?.status === 'playing') {
        focusGameIframe();
      }
    },
    onGameOver: (info) => {
      handleGameOverOverlay(info);
    },
    onAchievement: (evt) => {
      if (!evt) return;
      if (evt.guestHint) {
        showToast('🏆 达成成就！登录后成就将被永久记录', 'ok');
        return;
      }
      if (evt.unlocked && !evt.already && evt.achievement) {
        showAchievementUnlockBanner(evt.achievement);
        if (st.activeGame?.slug) loadGameAchievements(st.activeGame.slug);
      }
    },
    onError: (err) => {
      reportArcadeError({
        slug: err?.slug || game.slug,
        version: err?.version || String(game.current_version || ''),
        message: err?.message || '未知脚本异常',
        stack: err?.stack || '',
        filename: err?.filename || '',
        lineno: err?.lineno || 0,
        colno: err?.colno || 0,
      });
      const bar = $('#arcadeErrorBar');
      const txt = $('#arcadeErrorText');
      if (bar && txt) {
        txt.textContent = `⚠ 运行错误：${err?.message || '未知脚本异常'}`;
        bar.style.display = 'flex';
      }
    },
    onTimeout: () => {
      showBootTimeout();
    },
    loadTimeoutMs: 10000,
  });

  iframe.src = playUrl;
}

export async function openArcadeGame(slug, options = {}) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug) return;

  let detail;
  try {
    detail = await api(`/api/arcade/games/${encodeURIComponent(cleanSlug)}`);
  } catch (err) {
    showToast(err.message || '无法启动该机台', 'err');
    return;
  }

  const game = detail.game;
  const playUrl =
    options.previewUrl ||
    detail.playUrl ||
    (detail.versions?.[0]?.previewUrl || '');
  if (!playUrl) {
    showToast('该机台尚未上传可运行的代码版本', 'err');
    return;
  }

  // 若已处于打开状态，先彻底清理旧桥接（不重复暂停粒子）
  if (st.playerOpen) {
    teardownRoomConnection();
    stopBootTimer();
    stopScoreAnim();
    releaseAllVpadKeys();
    st.activeBridge?.destroy();
    st.activeBridge = null;
    st.activeIframe?.remove();
    st.activeIframe = null;
  } else {
    st.playerOpen = true;
    stopFeaturedAutoplay();
    pauseParticlesForModal();
    pauseHomeHudLoop();
    duckAmbientForMedia();
    document.body.classList.add('arcade-player-open');
  }

  st.activeGame = game;
  st.activeDetail = detail;
  st.activeDailyContext = null;
  if (options.daily && game.supports_daily) {
    try {
      const dailyInfo = await api(`/api/arcade/games/${encodeURIComponent(game.slug)}/daily`);
      if (dailyInfo?.date && dailyInfo?.seed) {
        st.activeDailyContext = {
          available: true,
          date: dailyInfo.date,
          seed: dailyInfo.seed,
          week: dailyInfo.week || '',
        };
      }
    } catch {
      st.activeDailyContext = null;
    }
  }
  st.rotateHintDismissed = false;
  st.gamepadHiddenByUser = false;
  st.activeLbRange = st.activeDailyContext?.available ? 'daily' : 'all';
  syncDailyModeUi();

  // 更新深链 #arcade/<slug>
  const targetHash = `#arcade/${game.slug}`;
  if (window.location.hash !== targetHash) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
  }

  // 填充游戏舱顶栏与右侧信息栏
  $('#arcadePlayerTitle').textContent = game.title;
  $('#arcadePlayerBadge').textContent = (GENRE_LABELS[game.genre] || game.genre).toUpperCase();
  $('#arcadeSideVersion').textContent = `v${game.current_version || detail.versions?.[0]?.version || 1}`;
  $('#arcadeSideUpdated').innerHTML = timeTagHtml(game.updated_at || game.created_at);
  $('#arcadeSideDesc').textContent = game.summary || game.description_md || '暂无补充说明。';

  renderSidebarControls(detail.controls || game.controls || []);
  renderMyBestBox(detail.myBest, game);
  renderSidebarLeaderboard(detail.leaderboard || [], game);
  switchSidebarTab('info');
  renderSidebarAchievements([]);
  loadGameAchievements(game.slug);
  $$('#arcadeLbRangeSeg [data-lb-range]').forEach((b) =>
    b.classList.toggle('active', b.dataset.lbRange === st.activeLbRange)
  );
  if (st.activeLbRange === 'daily') {
    refreshPlayerLeaderboard('daily');
  }

  // 设置画布纵横比
  const frame = $('#arcadeCabinetFrame');
  if (frame) {
    frame.style.setProperty('--arcade-aspect', ASPECT_CSS_MAP[game.aspect] || '16 / 9');
    frame.dataset.aspect = game.aspect || '16:9';
  }

  // 显示游戏舱与同步触控/横屏提示
  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'flex';
  $('#arcadePlayerBody')?.classList.toggle('info-collapsed', st.infoCollapsed);
  $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!st.infoCollapsed));
  $('#arcadeMuteBtn').textContent = st.isGameMuted ? '🔇 已静音' : '🔊 声音';
  syncVirtualGamepadVisibility();
  updateRotateHint();

  // 绑定仅游戏舱打开期间存活的监听（退出时必定解绑）
  if (!st.boundPlayerKeydown) {
    st.boundPlayerKeydown = (e) => {
      if (!st.playerOpen) return;
      if (e.key === 'Escape') {
        // 如果结算面板打开，Esc 直接退出
        if (st.isGameOver) {
          e.preventDefault();
          closeArcadePlayer(true);
          return;
        }
        e.preventDefault();
        if (!st.isGamePaused) {
          st.isGamePaused = true;
          st.activeBridge?.pause();
          const btn = $('#arcadePauseBtn');
          if (btn) btn.textContent = '▶ 继续';
          showToast('⏸ 游戏已暂停 — 再按一次 Esc 返回大厅', 'ok');
        } else {
          closeArcadePlayer(false);
        }
      }
    };
    document.addEventListener('keydown', st.boundPlayerKeydown);
  }

  if (!st.boundPlayerResize) {
    st.boundPlayerResize = () => {
      if (!st.playerOpen) return;
      updateRotateHint();
      syncVirtualGamepadVisibility();
    };
    window.addEventListener('resize', st.boundPlayerResize);
  }

  // 挂载 iframe 并建立通信桥
  mountGameIframe(playUrl, game);

  // 记录本地「继续游玩」与服务端游玩计数
  recordRecentPlayed(game.slug);
  api(`/api/arcade/games/${encodeURIComponent(game.slug)}/play`, { method: 'POST' }).catch(() => {});
}

export async function openCreateRoomModal(preselectSlug = '') {
  if (!st.getUserFn()) {
    showToast('请先登录或注册后再开设联机房（受邀加入朋友房间可免注册）', 'err');
    st.depsRef.openAuthLoginModal?.();
    return;
  }
  if (!st.allGamesCache.length) {
    try {
      const res = await api('/api/arcade/games');
      st.allGamesCache = res.games || [];
    } catch {
      // ignore
    }
  }
  const games = getOnlineCapableGames();
  if (!games.length) {
    showToast('当前游戏厅暂无支持在线联机的游戏', 'err');
    return;
  }

  const sel = $('#crGameSelect');
  if (sel) {
    sel.innerHTML = games
      .map((g) => `<option value="${escapeHtml(g.slug)}">${escapeHtml(g.title)}（${escapeHtml(getMultiplayerBadgeText(g))}）</option>`)
      .join('');
    if (preselectSlug && games.some((g) => g.slug === preselectSlug)) {
      sel.value = preselectSlug;
    }
    const chosen = games.find((g) => g.slug === sel.value) || games[0];
    renderCreateRoomDynamicPlayers(chosen);
  }
  if ($('#crIsPrivate')) $('#crIsPrivate').checked = false;
  if ($('#crShuffleSeats')) $('#crShuffleSeats').checked = true;
  st.createRoomTargetRounds = 0;
  $$('#crRoundChips [data-cr-rounds]').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.crRounds) === 0);
  });
  setNotice('#crNotice', '');
  openModal('arcadeCreateRoomModal');
}

export function buildRoomController(code) {
  return {
    roomCode: code,
    getRoomInfo: () => st.activeRoomState,
    async broadcast(type, data) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/event`, {
        method: 'POST',
        body: JSON.stringify({ type, data, targetSeat: null }),
      });
    },
    async sendTo(targetSeat, type, data) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/event`, {
        method: 'POST',
        body: JSON.stringify({ type, data, targetSeat }),
      });
    },
    async saveSnapshot({ publicState, privateStates, hostState }) {
      const body = hostState !== undefined ? { publicState, privateStates, hostState } : { publicState, privateStates };
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/snapshot`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
    async finishMatch({ winnerSeats, scores, summary }) {
      return api(`/api/arcade/rooms/${encodeURIComponent(code)}/finish`, {
        method: 'POST',
        body: JSON.stringify({ winnerSeats, scores, summary }),
      });
    },
  };
}

export function connectRoomStream(code) {
  if (st.activeRoomSse) {
    try {
      st.activeRoomSse.close();
    } catch {
      // ignore
    }
    st.activeRoomSse = null;
  }

  const sse = new EventSource(`/api/arcade/rooms/${encodeURIComponent(code)}/stream`);
  st.activeRoomSse = sse;

  sse.onopen = async () => {
    const bar = $('#arcadeMpReconnectBar');
    if (bar) bar.style.display = 'none';
    if (st.roomHadDisconnect && st.isRoomMode && st.activeRoomCode === code) {
      st.roomHadDisconnect = false;
      try {
        const fresh = await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
        st.activeRoomState = fresh;
        renderMpLobbyOverlay();
        st.activeBridge?.pushRoomState(fresh);
        showToast('✅ 联机通道已重连，已恢复最新对局状态', 'ok');
      } catch {
        // ignore
      }
    }
  };

  sse.onerror = () => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    st.roomHadDisconnect = true;
    const bar = $('#arcadeMpReconnectBar');
    if (bar) bar.style.display = 'flex';
  };

  sse.addEventListener('room_state', (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    try {
      const payload = JSON.parse(e.data);
      st.activeRoomState = { room: payload.room, snapshot: payload.snapshot };
      renderMpLobbyOverlay();
      if (payload.room?.status === 'playing') {
        const finOv = $('#arcadeMpFinishOverlay');
        if (finOv) finOv.style.display = 'none';
      }
      st.activeBridge?.pushRoomState(st.activeRoomState);
    } catch {
      // ignore malformed
    }
  });

  sse.addEventListener('game_start', async (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    try {
      const parsed = JSON.parse(e.data || '{}');
      const fresh = parsed?.room
        ? { room: parsed.room, snapshot: parsed.snapshot }
        : await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
      st.activeRoomState = fresh;
      renderMpLobbyOverlay();
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      st.activeBridge?.pushRoomStart(fresh);
      focusGameIframe();
      const roundLabel = fresh.room?.targetRounds > 0 ? `第 1/${fresh.room.targetRounds} 局` : '第 1 局';
      const shuffleTip = fresh.room?.shuffleSeats ? ' · 已随机分配座位与先手' : '';
      showToast(`🚀 ${roundLabel}开始${shuffleTip}`, 'ok');
    } catch {
      // ignore
    }
  });

  sse.addEventListener('game_event', (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    try {
      const ev = JSON.parse(e.data);
      st.activeBridge?.pushRoomEvent(ev);
    } catch {
      // ignore
    }
  });

  sse.addEventListener('game_rematch', async (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    try {
      const parsed = JSON.parse(e.data || '{}');
      const fresh = parsed?.room
        ? { room: parsed.room, snapshot: parsed.snapshot }
        : await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
      st.activeRoomState = fresh;
      renderMpLobbyOverlay();
      const finOv = $('#arcadeMpFinishOverlay');
      if (finOv) finOv.style.display = 'none';
      st.activeBridge?.pushRoomRematch(fresh);
      focusGameIframe();
      const rNo = fresh.room?.roundNo || 1;
      const tRounds = Number(fresh.room?.targetRounds || 0);
      const rText = tRounds > 0 ? `第 ${rNo}/${tRounds} 局` : `第 ${rNo} 局`;
      const shuffleTip = fresh.room?.shuffleSeats ? ' · 已重新随机座位与先手' : '';
      showToast(parsed?.seriesReset ? `🔄 新系列赛已开启（${rText}）${shuffleTip}` : `⚡ ${rText}已开启${shuffleTip}`, 'ok');
    } catch {
      // ignore
    }
  });

  sse.addEventListener('match_finished', (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    try {
      const result = JSON.parse(e.data);
      if (st.activeRoomState?.room) {
        st.activeRoomState.room.status = 'finished';
        if (Array.isArray(result.seriesScores)) st.activeRoomState.room.seriesScores = result.seriesScores;
        if (typeof result.seriesFinished === 'boolean') st.activeRoomState.room.seriesFinished = result.seriesFinished;
        if (Array.isArray(result.seriesChampions)) st.activeRoomState.room.seriesChampions = result.seriesChampions;
      }
      renderMpFinishOverlay(result);
      const room = st.activeRoomState?.room;
      const bySeat = new Map((room?.seats || []).map((s) => [s.seatIndex, s]));
      const winnerNames = (Array.isArray(result.winnerSeats) ? result.winnerSeats : []).map(
        (s) => bySeat.get(Number(s))?.nickname || `Seat ${Number(s) + 1}`
      );
      if (result.seriesFinished && Array.isArray(result.seriesChampions) && result.seriesChampions.length) {
        const champs = result.seriesChampions.map((c) => c.nickname).join(' / ');
        showToast(`🏆 系列赛收官！总冠军：${champs}`, 'ok');
      } else {
        const rNo = Number(result.roundNo || room?.roundNo || 1);
        const tR = Number(result.targetRounds || room?.targetRounds || 0);
        const progress = tR > 0 ? `第 ${rNo}/${tR} 局` : `第 ${rNo} 局`;
        const winTip = winnerNames.length ? `胜者：${winnerNames.join(' / ')}` : '平局收官';
        const nextTip = room?.isHost ? ' · 点击「快速开始下一局」继续' : ' · 等待房主开启下一局';
        showToast(`🏁 ${progress}结束（${winTip}）${nextTip}`, 'ok');
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener('room_closed', (e) => {
    if (!st.isRoomMode || st.activeRoomCode !== code) return;
    let reason = 'closed';
    try {
      reason = JSON.parse(e.data)?.reason || 'closed';
    } catch {
      // ignore
    }
    st.activeBridge?.pushRoomClosed(reason);
    showToast('房间已关闭，即将返回游戏厅大厅', 'err');
    teardownPlayer();
    if (window.location.hash.startsWith('#arcade/')) {
      history.replaceState(null, '', `${window.location.pathname}#arcade`);
    }
    loadArcade(st.getUserFn()).catch(() => {});
  });
}

export async function openArcadeRoom(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(code)) {
    showToast('无效的 6 位房间码', 'err');
    return;
  }

  let payload;
  try {
    payload = await api(`/api/arcade/rooms/${encodeURIComponent(code)}`);
  } catch (err) {
    // 兼容在“房间码加入”弹窗中输入复古联机房 6 位房间码：自动探测复古房间并跳转
    try {
      const retroCheck = await api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}`);
      if (retroCheck?.room?.code && st.depsRef.onOpenRetroRoom) {
        st.depsRef.onOpenRetroRoom(retroCheck.room.code);
        return;
      }
    } catch {
      // ignore fallback miss
    }
    showToast(err.message || '房间不存在或已关闭', 'err');
    return;
  }

  // 已登录用户进入等待中的房间时自动幂等入座
  if (st.getUserFn() && payload.room?.mySeat < 0 && payload.room?.status === 'waiting') {
    try {
      payload = await api(`/api/arcade/rooms/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        body: '{}',
      });
    } catch (err) {
      showToast(err.message || '座位已满，将以旁观者身份进入', 'ok');
    }
  }

  const room = payload.room;
  const game = room?.game;
  if (!game || !game.playUrl) {
    showToast('该房间对应的游戏版本不可用', 'err');
    return;
  }

  let detail = null;
  try {
    detail = await api(`/api/arcade/games/${encodeURIComponent(game.slug)}`);
  } catch {
    detail = { game, controls: [], leaderboard: [], myBest: null, playUrl: game.playUrl };
  }

  if (st.playerOpen) {
    teardownRoomConnection();
    stopBootTimer();
    stopScoreAnim();
    releaseAllVpadKeys();
    st.activeBridge?.destroy();
    st.activeBridge = null;
    st.activeIframe?.remove();
    st.activeIframe = null;
  } else {
    st.playerOpen = true;
    stopFeaturedAutoplay();
    pauseParticlesForModal();
    pauseHomeHudLoop();
    duckAmbientForMedia();
    document.body.classList.add('arcade-player-open');
  }

  st.isRoomMode = true;
  st.activeRoomCode = code;
  st.activeRoomState = { room: payload.room, snapshot: payload.snapshot };
  st.activeGame = detail.game || game;
  st.activeDetail = detail;
  st.rotateHintDismissed = false;
  st.gamepadHiddenByUser = false;
  st.activeLbRange = 'all';

  // 更新地址为 #arcade/room/<CODE>（清除 ?arcadeRoom= 查询串防止刷新反复弹窗）
  const cleanSearch = new URLSearchParams(window.location.search);
  cleanSearch.delete('arcadeRoom');
  const qsStr = cleanSearch.toString();
  const nextUrl = `${window.location.pathname}${qsStr ? `?${qsStr}` : ''}#arcade/room/${code}`;
  history.replaceState(null, '', nextUrl);

  // 填充游戏舱顶栏与右侧栏
  $('#arcadePlayerTitle').textContent = st.activeGame.title;
  $('#arcadePlayerBadge').textContent = 'ONLINE';
  if ($('#arcadeMpCodePill')) {
    $('#arcadeMpCodePill').textContent = `ROOM: ${code}`;
    $('#arcadeMpCodePill').style.display = 'inline-flex';
  }
  if ($('#arcadeMpInviteBtn')) $('#arcadeMpInviteBtn').style.display = 'inline-flex';
  if ($('#arcadeMpLeaveBtn')) $('#arcadeMpLeaveBtn').style.display = 'inline-flex';
  if ($('#arcadePauseBtn')) $('#arcadePauseBtn').style.display = 'none';
  if ($('#arcadeRestartBtn')) $('#arcadeRestartBtn').style.display = 'none';
  if ($('#arcadeBackBtn')) $('#arcadeBackBtn').style.display = 'none';

  $('#arcadeSideVersion').textContent = `v${st.activeGame.current_version || 1}`;
  $('#arcadeSideUpdated').innerHTML = timeTagHtml(st.activeGame.updated_at || st.activeGame.created_at);
  $('#arcadeSideDesc').textContent = st.activeGame.summary || st.activeGame.description_md || '暂无补充说明。';

  renderSidebarControls(detail.controls || st.activeGame.controls || []);
  renderMyBestBox(detail.myBest, st.activeGame);
  renderSidebarLeaderboard(detail.leaderboard || [], st.activeGame);
  switchSidebarTab('info');
  renderSidebarAchievements([]);
  loadGameAchievements(st.activeGame.slug);

  const frame = $('#arcadeCabinetFrame');
  if (frame) {
    frame.style.setProperty('--arcade-aspect', ASPECT_CSS_MAP[st.activeGame.aspect] || '16 / 9');
    frame.dataset.aspect = st.activeGame.aspect || '16:9';
  }

  const playerEl = $('#arcadePlayer');
  if (playerEl) playerEl.style.display = 'flex';
  $('#arcadePlayerBody')?.classList.toggle('info-collapsed', st.infoCollapsed);
  $('#arcadeInfoToggleBtn')?.setAttribute('aria-pressed', String(!st.infoCollapsed));
  $('#arcadeMuteBtn').textContent = st.isGameMuted ? '🔇 已静音' : '🔊 声音';
  syncVirtualGamepadVisibility();
  updateRotateHint();

  if (!st.boundPlayerKeydown) {
    st.boundPlayerKeydown = (e) => {
      if (!st.playerOpen) return;
      if (e.key === 'Escape' && !st.isRoomMode) {
        if (st.isGameOver) {
          e.preventDefault();
          closeArcadePlayer(true);
          return;
        }
        e.preventDefault();
        if (!st.isGamePaused) {
          st.isGamePaused = true;
          st.activeBridge?.pause();
          const btn = $('#arcadePauseBtn');
          if (btn) btn.textContent = '▶ 继续';
          showToast('⏸ 游戏已暂停 — 再按一次 Esc 返回大厅', 'ok');
        } else {
          closeArcadePlayer(false);
        }
      }
    };
    document.addEventListener('keydown', st.boundPlayerKeydown);
  }

  if (!st.boundPlayerResize) {
    st.boundPlayerResize = () => {
      if (!st.playerOpen) return;
      updateRotateHint();
      syncVirtualGamepadVisibility();
    };
    window.addEventListener('resize', st.boundPlayerResize);
  }

  const controller = buildRoomController(code);
  mountGameIframe(game.playUrl, st.activeGame, controller);
  renderMpLobbyOverlay();
  connectRoomStream(code);
}
