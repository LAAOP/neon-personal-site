/* ==========================================================================
   NEON RETRO POD // UI 渲染与诊断面板
   ========================================================================== */

import { $, $$, escapeHtml, showToast } from '../../api.js';
import {
  NES_ACTION_LIST,
  RETRO_EMOTES,
  STREAM_QUALITY_PRESETS,
  formatKeyCodeLabel,
  rst,
} from './state.js';

let emoteTimer = null;

export function getRetroInviteUrl(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return `${window.location.origin}/#retro`;
  return `${window.location.origin}/?retroRoom=${encodeURIComponent(clean)}#retro/room/${encodeURIComponent(clean)}`;
}

export function copyRetroText(text, successMsg = '📋 已复制到剪贴板') {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(
      () => showToast(successMsg, 'ok'),
      () => prompt('请手动复制：', text)
    );
  } else {
    prompt('请手动复制：', text);
  }
}

export function showRetroNotice(msg, isError = false) {
  const bar = $('#retroNoticeBar');
  const txt = $('#retroNoticeText');
  if (!bar || !txt) return;
  if (!msg) {
    bar.style.display = 'none';
    return;
  }
  txt.textContent = msg;
  bar.classList.toggle('is-error', Boolean(isError));
  bar.style.display = 'flex';
}

export function showRetroEmoteToast(sender, text) {
  const el = $('#retroEmoteToast');
  if (!el) return;
  el.innerHTML = `<span class="retro-emote-who">${escapeHtml(sender)}</span> ${escapeHtml(text)}`;
  el.style.display = 'inline-flex';
  el.classList.remove('is-pop');
  void el.offsetWidth;
  el.classList.add('is-pop');
  if (emoteTimer) clearTimeout(emoteTimer);
  emoteTimer = setTimeout(() => {
    el.style.display = 'none';
  }, 2600);
}

export function isRetroTouchDevice() {
  return Boolean(window.matchMedia?.('(hover: none) and (pointer: coarse)').matches);
}

export function syncRetroVirtualPad() {
  const vpad = $('#retroVirtualPad');
  const toggleBtn = $('#retroVpadToggleBtn');
  const isTouch = isRetroTouchDevice();
  if (toggleBtn) {
    toggleBtn.style.display = 'inline-flex';
    toggleBtn.setAttribute('aria-pressed', String(!rst.gamepadHidden && (isTouch || toggleBtn.dataset.manualShow === '1')));
  }
  if (!vpad) return;
  const shouldShow = (isTouch || toggleBtn?.dataset.manualShow === '1') && !rst.gamepadHidden;
  vpad.style.display = shouldShow ? 'flex' : 'none';
}

export function renderRetroTopbar() {
  const isOnline = rst.mode === 'online' && Boolean(rst.roomCode);
  const isHost = rst.isHost;
  const isNeoGeo = rst.platform === 'neogeo';
  const isLockstep = isOnline && rst.syncMode === 'lockstep';
  const romName = isHost || isLockstep
    ? rst.engine?.romMeta?.name
    : (rst.remoteRomName || rst.room?.romMeta?.name);

  const platBadge = $('#retroPlatformBadge');
  if (platBadge) {
    platBadge.textContent = isNeoGeo ? 'ARCADE · NEO GEO' : 'RETRO · FC';
    platBadge.className = isNeoGeo ? 'badge badge-highlight' : 'badge badge-primary';
  }

  const syncBadge = $('#retroSyncModeBadge');
  if (syncBadge) {
    const is4p = Number(rst.room?.maxPlayers || rst.maxPlayers || 2) >= 4;
    syncBadge.style.display = isOnline || (rst.platform === 'nes' && rst.fourScore) ? 'inline-flex' : 'none';
    if (is4p || (!isOnline && rst.fourScore)) {
      syncBadge.textContent = '🔥 4P Four Score';
      syncBadge.className = 'badge badge-success';
    } else {
      syncBadge.textContent = isLockstep ? `⚡ 帧同步 (${rst.inputDelay}f)` : '📺 像素推流';
      syncBadge.className = isLockstep ? 'badge badge-success' : 'badge badge-highlight';
    }
  }

  const titleEl = $('#retroTitle');
  if (titleEl) {
    titleEl.textContent = romName || (isNeoGeo ? 'NEON ARCADE // Neo Geo 街机舱' : 'NEON RETRO POD // 红白机联机舱');
  }

  const roleEl = $('#retroRoleBadge');
  if (roleEl) {
    if (!isOnline) {
      roleEl.textContent = rst.fourScore ? '单机 · 4P 模式' : rst.localCoop ? '本地双人' : '单机插卡';
      roleEl.className = 'badge badge-primary';
    } else if (isHost) {
      roleEl.textContent = rst.swappedPorts ? 'P1 房主 (操控2P)' : 'P1 房主主机';
      roleEl.className = 'badge badge-primary';
    } else {
      const pNum = Math.max(2, Number(rst.mySeat || 1) + 1);
      roleEl.textContent = rst.mySeat === 1 && rst.swappedPorts ? 'P2 远程 (操控1P)' : `P${pNum} 远程玩家`;
      roleEl.className = 'badge badge-highlight';
    }
  }

  const codePill = $('#retroRoomCodePill');
  if (codePill) {
    codePill.style.display = isOnline ? 'inline-flex' : 'none';
    if (isOnline) codePill.textContent = `RETRO: ${rst.roomCode}`;
  }

  const setVis = (sel, show) => {
    const el = $(sel);
    if (el) el.style.display = show ? 'inline-flex' : 'none';
  };

  setVis('#retroCreateRoomTopBtn', !isOnline);
  setVis('#retroInviteBtn', isOnline);
  setVis('#retroSwapPortsBtn', isOnline && isHost && !isLockstep);
  setVis('#retroLoadRomTopBtn', isHost || (isLockstep && !rst.engine?.romLoaded));
  setVis('#retroResetBtn', isHost && Boolean(rst.engine?.romLoaded));
  setVis('#retroPauseBtn', isHost && Boolean(rst.engine?.romLoaded));

  // 虚拟手柄按机种切换按键标签（NES: SELECT/TB/TA vs Neo Geo: COIN/D/C）
  const vSel = $('#retroVbtnSelect');
  const vTb = $('#retroVbtnTurboB');
  const vTa = $('#retroVbtnTurboA');
  if (vSel) vSel.textContent = isNeoGeo ? 'COIN' : 'SELECT';
  if (vTb) vTb.textContent = isNeoGeo ? 'D' : 'TB';
  if (vTa) vTa.textContent = isNeoGeo ? 'C' : 'TA';

  const pauseBtn = $('#retroPauseBtn');
  if (pauseBtn) {
    pauseBtn.textContent = rst.paused ? '▶ 继续' : '⏸ 暂停';
  }
  const muteBtn = $('#retroMuteBtn');
  if (muteBtn) {
    muteBtn.textContent = rst.muted ? '🔇 静音' : '🔊 声音';
  }
  const swapBtn = $('#retroSwapPortsBtn');
  if (swapBtn) {
    swapBtn.classList.toggle('is-active', rst.swappedPorts);
    swapBtn.textContent = rst.swappedPorts ? '⇄ 已互换(2P主控)' : '⇄ 互换 1P/2P';
  }

  renderRetroNetPill();
}

export function renderRetroNetPill() {
  const pill = $('#retroNetPill');
  if (!pill) return;
  if (rst.mode !== 'online') {
    const fps = rst.diag.fps || 0;
    pill.textContent = fps > 0 ? `⚪ 本地 ${fps} FPS` : '⚪ 本地待机';
    pill.dataset.state = 'local';
    return;
  }

  const st = rst.diag.iceState;
  const rtt = rst.diag.rttMs;
  const cType = rst.diag.candidateType;
  const routeLabel =
    cType === 'relay'
      ? 'TURN中继'
      : cType === 'srflx' || cType === 'prflx'
        ? 'P2P打洞'
        : cType === 'host'
          ? '局域网直连'
          : 'P2P';

  if (st === 'connected' || st === 'completed') {
    const is4pHost = rst.isHost && Number(rst.room?.maxPlayers || 2) >= 4;
    const peerInfo = is4pHost ? ` · ${rst.diag.connectedPeers || 1}客机` : '';
    pill.textContent = `🟢 ${rtt != null ? `${rtt}ms` : '已连'} · ${routeLabel}${peerInfo}`;
    pill.dataset.state = rtt != null && rtt > 140 ? 'warn' : 'ok';
  } else if (st === 'checking' || st === 'connecting' || st === 'reconnecting') {
    pill.textContent = '🟡 正在建立 P2P 信道…';
    pill.dataset.state = 'warn';
  } else if (st === 'disconnected' || st === 'failed') {
    pill.textContent = '🔴 链路中断，重连中…';
    pill.dataset.state = 'err';
  } else {
    const maxP = Number(rst.room?.maxPlayers || 2);
    const hasGuest = Boolean(rst.room?.seats?.some((s) => s.seat >= 1));
    pill.textContent = hasGuest ? '🟡 等待协商…' : maxP >= 4 ? '🔵 等待 2–4P 加入' : '🔵 等待 2P 加入';
    pill.dataset.state = 'wait';
  }
}

export function renderRetroStageOverlays() {
  const canvas = $('#retroNesCanvas');
  const video = $('#retroRemoteVideo');
  const dropOverlay = $('#retroDropOverlay');
  const waitPeerOverlay = $('#retroWaitPeerOverlay');
  const waitPeerText = $('#retroWaitPeerText');
  const guestBar = $('#retroGuestJoinBar');
  const reconnectBar = $('#retroReconnectBar');

  const isOnline = rst.mode === 'online' && Boolean(rst.roomCode);
  const isHost = rst.isHost;
  const isNeoGeo = rst.platform === 'neogeo';
  const isLockstep = isOnline && rst.syncMode === 'lockstep';
  const useLocalCanvas = isHost || isLockstep;

  if (canvas) canvas.style.display = useLocalCanvas ? 'block' : 'none';
  if (video) video.style.display = !useLocalCanvas ? 'block' : 'none';

  // 卡槽引导遮罩（适配 FC、Neo Geo 与帧同步客机加载同款自定义卡带）
  if (dropOverlay) {
    const needRom = useLocalCanvas && !rst.engine?.romLoaded;
    const needGuestAuth = isOnline && !isHost && rst.mySeat < 0 && !rst.getUserFn();
    dropOverlay.style.display = needRom && !needGuestAuth ? 'flex' : 'none';

    const kicker = $('#retroDropKicker');
    const heading = $('#retroDropHeading');
    const desc = $('#retroDropDesc');
    const biosPill = $('#retroPodBiosPill');
    const pickBtn = $('#retroPickRomBtn');
    const demoBtn = $('#retroLoadDemoBtn');
    const note = $('#retroDropPrivacyNote');

    if (isNeoGeo) {
      if (kicker) kicker.textContent = 'NEO GEO MVS SLOT // FBNEO 单线程 WASM 街机插槽';
      if (heading) heading.innerHTML = '拖入 <code>neogeo.zip</code> + 游戏 <code>.zip</code>（如 <code>mslug.zip</code>）';
      if (desc) {
        desc.innerHTML = '支持《合金弹头 1/2/X/3》《拳皇 97/98》《侍魂》等 FBNeo Neo Geo 标准压缩包。<code>neogeo.zip</code> 导入一次即本地缓存，2P 群友免下 ROM 点链直连！';
      }
      if (biosPill) {
        biosPill.style.display = 'block';
        biosPill.textContent = rst.neogeoBiosReady
          ? `✅ BIOS 已就绪：${rst.neogeoBiosName || 'neogeo.zip'}（本地缓存）`
          : '⚠ 尚未检测到本地 neogeo.zip BIOS，可与游戏包一并选择/拖入';
        biosPill.classList.toggle('is-ready', rst.neogeoBiosReady);
      }
      if (pickBtn) pickBtn.textContent = '📂 选择本地 neogeo.zip / 游戏 .zip';
      if (demoBtn) demoBtn.style.display = 'none';
      if (note) note.textContent = '🔒 隐私与合规声明：BIOS 与街机 ROM 仅驻留你的浏览器本地，绝不上传服务器。';
    } else if (isLockstep && !isHost) {
      if (kicker) kicker.textContent = 'LOCKSTEP SYNC // 帧同步同款卡带核验';
      const targetName = rst.room?.romMeta?.name || '房主本地卡带';
      const targetHash = rst.room?.romMeta?.hashShort || '';
      if (heading) heading.textContent = `请加载与房主一致的卡带：${targetName}`;
      if (desc) {
        desc.textContent = targetHash
          ? `当前为 ⚡ 帧同步模式（仅 ~4 KB/s 无损画质），请拖入同款 .nes 文件（哈希前缀 ${targetHash}）以自动同步开局。`
          : '正在等待房主插入卡带或自动拉取同款开源卡带…';
      }
      if (biosPill) biosPill.style.display = 'none';
      if (pickBtn) pickBtn.textContent = '📂 拖入同款 .nes 卡带';
      if (demoBtn) demoBtn.style.display = 'none';
    } else {
      if (kicker) kicker.textContent = 'CARTRIDGE SLOT // 红白机卡带插槽';
      if (heading) heading.innerHTML = '拖入本地 <code>.nes</code> 卡带即可开玩';
      if (desc) {
        desc.innerHTML = '支持 <strong>📺 60fps 像素推流</strong>（2P 免下卡）与 <strong>⚡ 帧同步</strong>（原生无损画质、仅 ~4 KB/s）双联机模式。';
      }
      if (biosPill) biosPill.style.display = 'none';
      if (pickBtn) pickBtn.textContent = '📂 选择本地 .nes 文件';
      if (demoBtn) demoBtn.style.display = 'inline-flex';
      if (note) note.textContent = '🔒 隐私与合规声明：卡带文件仅在你的浏览器内存中运行，绝不上传至服务器。支持 21 种主流 NES Mapper。';
    }
  }

  // 客机未收到视频流时显示等待提示（帧同步模式无视频流，不展示视频等待遮罩）
  if (waitPeerOverlay) {
    const hasVideo = Boolean(video?.srcObject && video.readyState >= 2);
    const needGuestAuth = isOnline && !isHost && rst.mySeat < 0 && !rst.getUserFn();
    waitPeerOverlay.style.display = !useLocalCanvas && !hasVideo && !needGuestAuth ? 'flex' : 'none';
    if (waitPeerText) {
      if (rst.diag.iceState === 'failed') {
        waitPeerText.textContent = 'P2P 穿透失败（可能处于严格对称 NAT），请尝试重连或配置 TURN 中继';
      } else {
        waitPeerText.textContent = '正在与房主建立 WebRTC 60fps 像素画面信道…';
      }
    }
  }

  // 未登录用户进入联机房时展示免注册一键入座条
  if (guestBar) {
    const showGuestBar = isOnline && !rst.getUserFn() && rst.mySeat < 0;
    guestBar.style.display = showGuestBar ? 'flex' : 'none';
  }

  if (reconnectBar) {
    reconnectBar.style.display = isOnline && rst.sseDisconnected ? 'flex' : 'none';
  }
}

export function renderRetroSidebarRoom() {
  const soloCard = $('#retroSoloRoomCard');
  const onlineCard = $('#retroOnlineRoomCard');
  const emoteCard = $('#retroEmoteCard');
  const qualityCard = $('#retroQualityCard');
  const seatsList = $('#retroSeatsList');
  const romInfoLine = $('#retroRomInfoLine');
  const isOnline = rst.mode === 'online' && Boolean(rst.roomCode);

  if (soloCard) soloCard.style.display = isOnline ? 'none' : 'block';
  if (onlineCard) onlineCard.style.display = isOnline ? 'block' : 'none';
  if (qualityCard) qualityCard.style.display = rst.isHost && rst.syncMode === 'stream' ? 'block' : 'none';

  const maxPWrap = $('#retroMaxPlayersWrap');
  const syncWrap = $('#retroSyncModePickerWrap');
  const delayWrap = $('#retroInputDelayWrap');
  if (maxPWrap) {
    maxPWrap.style.display = rst.platform === 'nes' ? 'block' : 'none';
  }
  $$('#retroMaxPlayersSeg [data-max-players]').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.maxPlayers) === Number(rst.maxPlayers || 2))
  );
  if (syncWrap) {
    syncWrap.style.display = rst.platform === 'nes' && Number(rst.maxPlayers || 2) <= 2 ? 'block' : 'none';
  }
  if (delayWrap) {
    delayWrap.style.display = rst.platform === 'nes' && Number(rst.maxPlayers || 2) <= 2 && rst.syncMode === 'lockstep' ? 'block' : 'none';
  }
  $$('#retroSyncModeSeg [data-sync-mode]').forEach((b) =>
    b.classList.toggle('active', b.dataset.syncMode === rst.syncMode)
  );
  $$('#retroDelaySeg [data-input-delay]').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.inputDelay) === Number(rst.inputDelay))
  );

  const localCoopToggle = $('#retroLocalCoopToggle');
  if (localCoopToggle) localCoopToggle.checked = Boolean(rst.localCoop);

  const hostGuestWrap = $('#retroHostGuestNickWrap');
  if (hostGuestWrap) {
    hostGuestWrap.style.display = !isOnline && !rst.getUserFn() ? 'block' : 'none';
  }

  if (isOnline && seatsList && rst.room) {
    const maxP = Number(rst.room.maxPlayers || 2);
    const seatsTitle = $('#retroSeatsHeadTitle');
    if (seatsTitle) {
      seatsTitle.textContent = maxP >= 4
        ? `🎮 联机座位 (${rst.room.occupied || 1}/4P · Four Score)`
        : `🎮 联机座位 (${rst.room.occupied || 1}/2P)`;
    }
    const seatLabels = ['房主主机', '远程 2P', '远程 3P', '远程 4P'];
    const seatColors = ['#00F3FF', '#FF2A6D', '#FCEE0A', '#39FF14'];
    const renderSeat = (idx) => {
      const s = rst.room.seats.find((item) => item.seat === idx);
      const label = seatLabels[idx] || `玩家 ${idx + 1}P`;
      if (!s) {
        return `
          <div class="retro-seat-item is-empty">
            <span class="retro-seat-tag">${label}</span>
            <span class="retro-seat-name">等待 ${idx + 1}P 加入…</span>
            <span class="retro-seat-dot is-off">空位</span>
          </div>
        `;
      }
      const isMe = rst.mySeat === idx;
      let portTag = `操控 ${idx + 1}P`;
      if (idx === 0) portTag = rst.swappedPorts ? '操控 2P' : '操控 1P';
      else if (idx === 1) portTag = rst.swappedPorts ? '操控 1P' : '操控 2P';
      return `
        <div class="retro-seat-item ${isMe ? 'is-me' : ''}">
          <span class="retro-seat-avatar" style="background:${escapeHtml(s.avatarColor || seatColors[idx] || '#00F3FF')}"></span>
          <div class="retro-seat-main">
            <strong>${escapeHtml(s.nickname)}${isMe ? ' (你)' : ''}</strong>
            <span class="retro-seat-sub">${label} · ${portTag}</span>
          </div>
          <span class="retro-seat-dot ${s.online ? 'is-on' : 'is-off'}">${s.online ? '在线' : '离线'}</span>
        </div>
      `;
    };
    const rows = [];
    for (let i = 0; i < maxP; i += 1) rows.push(renderSeat(i));
    seatsList.innerHTML = rows.join('');
  }

  if (romInfoLine) {
    const meta = rst.isHost ? rst.engine?.romMeta : rst.room?.romMeta;
    if (meta?.name) {
      romInfoLine.innerHTML = `卡带：<strong>${escapeHtml(meta.name)}</strong> <span class="badge">${escapeHtml(meta.mapper || 'NES')}</span>`;
    } else {
      romInfoLine.textContent = rst.isHost ? '尚未插卡：请拖入本地 .nes 或试玩内置卡带' : '等待房主插入 .nes 卡带…';
    }
  }

  if (emoteCard) {
    const rtcConnected = isOnline && (rst.diag.iceState === 'connected' || rst.diag.iceState === 'completed');
    emoteCard.style.display = rtcConnected ? 'block' : 'none';
    const bar = $('#retroEmoteBar');
    if (bar && !bar.dataset.rendered) {
      bar.dataset.rendered = '1';
      bar.innerHTML = RETRO_EMOTES.map(
        (em) => `<button class="btn btn-sm btn-ghost retro-emote-btn" type="button" data-retro-emote="${escapeHtml(em.label)}">${escapeHtml(em.label)}</button>`
      ).join('');
    }
  }

  // 画质切换高亮
  $$('#retroQualitySeg [data-retro-quality]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.retroQuality === rst.qualityId);
  });

  // 开源卡带溯源卡片（卡带架作品加载时展示作者、协议与原项目仓库）
  const attrCard = $('#retroPodAttrCard');
  const attrLic = $('#retroPodAttrLicense');
  const attrBody = $('#retroPodAttrBody');
  const cat = rst.activeCatalogItem;
  if (attrCard && attrBody) {
    if (cat) {
      attrCard.style.display = 'block';
      if (attrLic) attrLic.textContent = cat.license || 'Open Source';
      attrBody.innerHTML = `
        <div class="retro-diag-row"><span>作者</span><strong>${escapeHtml(cat.author)}</strong></div>
        <div class="retro-diag-row"><span>来源</span><strong>${escapeHtml(cat.sourceName)}</strong></div>
        <div class="retro-diag-row"><span>芯片</span><strong>${escapeHtml(cat.mapper)}</strong></div>
        <a class="btn btn-sm btn-ghost retro-repo-link" href="${escapeHtml(cat.repoUrl)}" target="_blank" rel="noopener noreferrer" style="margin-top:6px;">🔗 查看原项目仓库 ↗</a>
      `;
    } else {
      attrCard.style.display = 'none';
      attrBody.innerHTML = '';
    }
  }

  renderRetroDiagnostics();
}

export function renderRetroDiagnostics() {
  const box = $('#retroDiagBox');
  const restartBtn = $('#retroIceRestartBtn');
  if (!box) return;

  const d = rst.diag;
  const audioLabel =
    d.audioMode === 'worklet'
      ? 'AudioWorklet (低延迟)'
      : d.audioMode === 'script-fallback'
        ? 'HTTP 兼容音频引擎'
        : d.audioMode === 'unavailable'
          ? '不可用'
          : '待解锁';

  const candLabel =
    d.candidateType === 'host'
      ? '局域网直连 (host)'
      : d.candidateType === 'srflx'
        ? 'STUN 打洞直连 (srflx)'
        : d.candidateType === 'prflx'
          ? '对等穿透 (prflx)'
          : d.candidateType === 'relay'
            ? 'TURN 服务器中继 (relay)'
            : rst.mode === 'online'
              ? '协商中…'
              : '未启用';

  const qualityCfg = STREAM_QUALITY_PRESETS[rst.qualityId] || STREAM_QUALITY_PRESETS.standard;
  const isLockstep = rst.mode === 'online' && rst.syncMode === 'lockstep';
  const is4p = Number(rst.room?.maxPlayers || rst.maxPlayers || 2) >= 4 || Boolean(rst.fourScore);
  const modeLabel =
    rst.platform === 'neogeo'
      ? 'Neo Geo · 像素推流'
      : is4p
        ? 'FC · 🔥 4P Four Score 星型推流'
        : isLockstep
          ? `FC · ⚡ 帧同步 (${rst.inputDelay}f 缓冲)`
          : 'FC · 📺 像素推流';

  const peerRows = is4p && rst.mode === 'online' && rst.isHost
    ? `<div class="retro-diag-row"><span>已连客机</span><strong>${d.connectedPeers || 0} / 3 路并发</strong></div>`
    : '';

  const lockstepRows = isLockstep
    ? `
      <div class="retro-diag-row"><span>同步帧号</span><strong>#${d.lockstepFrame || 0} (纠偏 ${d.lockstepResyncs || 0} 次)</strong></div>
    `
    : '';

  box.innerHTML = `
    <div class="retro-diag-row"><span>引擎模式</span><strong>${escapeHtml(modeLabel)}</strong></div>
    <div class="retro-diag-row"><span>信道状态</span><strong>${escapeHtml(d.iceState || 'idle')}</strong></div>
    ${peerRows}
    <div class="retro-diag-row"><span>传输路径</span><strong>${escapeHtml(candLabel)}</strong></div>
    <div class="retro-diag-row"><span>实时延迟</span><strong>${d.rttMs != null ? `${d.rttMs} ms` : '—'}</strong></div>
    <div class="retro-diag-row"><span>画面帧率</span><strong>${d.fps ? `${d.fps} FPS` : '—'}</strong></div>
    <div class="retro-diag-row"><span>实时带宽</span><strong>${d.bitrateKbps ? `${d.bitrateKbps} kbps` : isLockstep ? '~4 kbps (按键流)' : qualityCfg.label}</strong></div>
    ${lockstepRows}
    <div class="retro-diag-row"><span>音频引擎</span><strong>${escapeHtml(audioLabel)}</strong></div>
    <div class="retro-diag-row"><span>中继兜底</span><strong>${d.hasTurn ? '已配置 TURN' : '仅 STUN 穿透'}</strong></div>
  `;

  if (restartBtn) {
    restartBtn.style.display = rst.mode === 'online' && rst.isHost ? 'inline-flex' : 'none';
  }
}

export function renderRetroSaveSlots() {
  const card = $('#retroSaveSlotsCard');
  const list = $('#retroSaveSlotsList');
  if (!card || !list) return;

  if (!rst.isHost) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'block';

  const hasRom = Boolean(rst.engine?.romLoaded);
  list.innerHTML = rst.saveSlots
    .map((slot, idx) => {
      const timeTxt = slot
        ? new Date(slot.savedAt).toLocaleTimeString('zh-CN', { hour12: false })
        : '空槽位';
      const titleTxt = slot ? `${slot.romName.slice(0, 12)} · ${timeTxt}` : '空槽位';
      return `
        <div class="retro-slot-row">
          <div class="retro-slot-meta">
            <strong>槽位 ${idx + 1}</strong>
            <span class="gb-time">${escapeHtml(titleTxt)}</span>
          </div>
          <div class="retro-slot-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-retro-save-slot="${idx}" ${hasRom ? '' : 'disabled'}>💾 存</button>
            <button class="btn btn-sm btn-ghost-accent" type="button" data-retro-load-slot="${idx}" ${slot && hasRom ? '' : 'disabled'}>▶ 读</button>
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderRetroKeymap() {
  const list = $('#retroKeymapList');
  const gpEl = $('#retroGamepadStatus');
  if (gpEl) {
    gpEl.textContent = rst.diag.gamepadName
      ? `🎮 已接入物理手柄：${rst.diag.gamepadName}`
      : '🎮 接入 USB/蓝牙手柄后按任意键自动激活';
    gpEl.classList.toggle('is-active', Boolean(rst.diag.gamepadName));
  }
  if (!list) return;

  const isNeoGeo = rst.platform === 'neogeo';
  list.innerHTML = NES_ACTION_LIST.map((action) => {
    const codes = rst.keymap[action.id] || [];
    const isBinding = rst.rebindingAction === action.id;
    const keysText = isBinding
      ? '请按键盘任意键… (Esc 取消)'
      : codes.map(formatKeyCodeLabel).join(' / ') || '未绑定';
    const labelText = isNeoGeo ? (action.neogeoLabel || action.label) : action.label;
    return `
      <div class="retro-key-row">
        <span>${escapeHtml(labelText)}</span>
        <button class="btn btn-sm ${isBinding ? 'btn-primary' : 'btn-ghost'} retro-key-btn" type="button" data-rebind-action="${escapeHtml(action.id)}">${escapeHtml(keysText)}</button>
      </div>
    `;
  }).join('');
}

export function switchRetroSideTab(tab) {
  const target = tab === 'controls' ? 'controls' : 'room';
  $$('#retroSideTabs [data-retro-tab]').forEach((btn) => {
    const active = btn.dataset.retroTab === target;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  const roomPane = $('#retroPaneRoom');
  const ctrlPane = $('#retroPaneControls');
  if (roomPane) roomPane.style.display = target === 'room' ? 'block' : 'none';
  if (ctrlPane) ctrlPane.style.display = target === 'controls' ? 'block' : 'none';
}

export function renderRetroAll() {
  renderRetroTopbar();
  renderRetroStageOverlays();
  renderRetroSidebarRoom();
  renderRetroSaveSlots();
  renderRetroKeymap();
  syncRetroVirtualPad();
}
