/* ==========================================================================
   NEON RETRO POD // 主编排模块（懒加载入口）
   - 支持单机本地插卡试玩 / 本地双人同屏 / WebRTC 房主推流异地双人联机
   ========================================================================== */

import { $, api, assetUrl, showToast } from '../../api.js';
import {
  duckAmbientForMedia,
  pauseParticlesForModal,
  restoreAmbientAfterMedia,
  resumeParticlesAfterModal,
} from '../fx.js';
import { pauseHomeHudLoop, resumeHomeHudLoop } from '../home/index.js';
import {
  BUILTIN_DEMO_ROM_NAME,
  BUILTIN_DEMO_ROM_URL,
  DEFAULT_KEYMAP,
  RETRO_GUEST_NICK_KEY,
  STREAM_QUALITY_PRESETS,
  rst,
  saveKeymap,
} from './state.js';
import { JsNesAdapter } from './nes-engine.js';
import {
  FbNeoAdapter,
  loadCachedNeoGeoBios,
  saveCachedNeoGeoBios,
} from './neogeo-engine.js';
import { RetroLockstepSession } from './lockstep.js';
import { RetroInputController } from './input.js';
import { RetroRtcTransport } from './rtc-transport.js';
import {
  connectRetroStream,
  createRetroGuestSession,
  createRetroRoom,
  disconnectRetroStream,
  fetchRetroIceConfig,
  getRetroRoom,
  joinRetroRoom,
  leaveRetroRoomApi,
  sendRetroSignalApi,
  updateRetroRoomMeta,
} from './signaling.js';
import {
  bindRetroHallEvents,
  loadRetroCatalog,
  refreshNeoGeoBiosStatusUi,
  refreshRetroHallRooms,
  renderRetroCatalogList,
  renderRetroHallLicenseBar,
  renderRetroHallLiveRooms,
  switchHallPlatform,
} from './lobby.js';
import {
  copyRetroText,
  getRetroInviteUrl,
  renderRetroAll,
  renderRetroDiagnostics,
  renderRetroKeymap,
  renderRetroNetPill,
  renderRetroSaveSlots,
  renderRetroSidebarRoom,
  renderRetroStageOverlays,
  renderRetroTopbar,
  showRetroEmoteToast,
  showRetroNotice,
  switchRetroSideTab,
  syncRetroVirtualPad,
} from './ui.js';

const hostRtcBootingSeats = new Set();
let hostSharedStream = null;

function resetDiagnostics() {
  rst.diag = {
    iceState: 'idle',
    candidateType: '',
    rttMs: null,
    fps: 0,
    bitrateKbps: 0,
    audioMode: rst.engine?.audioMode || 'pending',
    hasTurn: false,
    gamepadName: rst.diag.gamepadName || '',
    lockstepFrame: 0,
    lockstepStalls: 0,
    lockstepResyncs: 0,
    connectedPeers: 0,
  };
}

function teardownLockstep() {
  if (rst.lockstep) {
    rst.lockstep.destroy();
    rst.lockstep = null;
  }
}

function refreshHostPeerAggregateState() {
  let connected = 0;
  let anyChecking = false;
  let anyFailed = false;
  for (const peer of rst.rtcPeers.values()) {
    const st = peer.pc?.iceConnectionState || 'new';
    if (st === 'connected' || st === 'completed') connected += 1;
    else if (st === 'checking' || st === 'new') anyChecking = true;
    else if (st === 'failed' || st === 'disconnected') anyFailed = true;
  }
  rst.diag.connectedPeers = connected;
  if (connected > 0) rst.diag.iceState = 'connected';
  else if (anyChecking) rst.diag.iceState = 'checking';
  else if (anyFailed) rst.diag.iceState = 'disconnected';
  else rst.diag.iceState = 'idle';
}

function teardownHostPeer(seatIdx) {
  hostRtcBootingSeats.delete(seatIdx);
  const peer = rst.rtcPeers.get(seatIdx);
  if (peer) {
    peer.destroy();
    rst.rtcPeers.delete(seatIdx);
  }
  rst.engine?.clearSeatInput?.(seatIdx);
  if (rst.rtcPeers.size === 0) {
    rst.rtc = null;
    hostSharedStream = null;
    teardownLockstep();
    rst.engine?.stopStreamingFlag();
  } else {
    rst.rtc = rst.rtcPeers.get(1) || rst.rtcPeers.values().next().value || null;
  }
  refreshHostPeerAggregateState();
}

function teardownRtc() {
  hostRtcBootingSeats.clear();
  hostSharedStream = null;
  teardownLockstep();
  for (const peer of rst.rtcPeers.values()) {
    peer.destroy();
  }
  rst.rtcPeers.clear();
  if (rst.rtc) {
    rst.rtc.destroy();
    rst.rtc = null;
  }
  rst.engine?.stopStreamingFlag();
  rst.engine?.clearGuestInput();
  const vid = $('#retroRemoteVideo');
  if (vid) {
    vid.pause();
    vid.srcObject = null;
  }
  const audioOverlay = $('#retroGuestAudioOverlay');
  if (audioOverlay) audioOverlay.style.display = 'none';
  resetDiagnostics();
}

function broadcastCtrlToPeers(msg) {
  if (rst.isHost) {
    let sent = false;
    for (const peer of rst.rtcPeers.values()) {
      if (peer.sendCtrl(msg)) sent = true;
    }
    return sent;
  }
  return Boolean(rst.rtc?.sendCtrl(msg));
}

function ensureHostEngine(platform = rst.platform) {
  const targetPlatform = platform === 'neogeo' ? 'neogeo' : 'nes';
  if (rst.engine && rst.engine.platform === targetPlatform) return rst.engine;
  if (rst.engine) {
    teardownLockstep();
    rst.engine.destroy();
    rst.engine = null;
  }
  const canvas = $('#retroNesCanvas');
  const preset = STREAM_QUALITY_PRESETS[rst.qualityId] || STREAM_QUALITY_PRESETS.standard;
  const commonOpts = {
    streamScale: preset.scale,
    muted: rst.muted,
    fourScore: rst.fourScore,
    onFpsUpdate: (fps) => {
      rst.diag.fps = fps;
      if (rst.mode !== 'online') renderRetroNetPill();
      renderRetroDiagnostics();
    },
    onAudioMode: (mode) => {
      rst.diag.audioMode = mode;
      renderRetroDiagnostics();
    },
    onVisibilityPause: (hidden) => {
      if (rst.mode === 'online' && rst.isHost && rst.syncMode === 'stream') {
        broadcastCtrlToPeers({
          type: 'rom_state',
          romName: rst.engine?.romMeta?.name || '',
          running: Boolean(rst.engine?.romLoaded),
          paused: hidden || rst.paused,
          swappedPorts: rst.swappedPorts,
          hostHidden: hidden,
        });
      }
    },
  };
  rst.engine = targetPlatform === 'neogeo'
    ? new FbNeoAdapter(canvas, commonOpts)
    : new JsNesAdapter(canvas, commonOpts);
  return rst.engine;
}

function ensureLockstepSession(role) {
  if (rst.syncMode !== 'lockstep' || rst.platform !== 'nes') return null;
  if (rst.lockstep && rst.lockstep.role === role) return rst.lockstep;
  teardownLockstep();
  const engine = ensureHostEngine('nes');
  const session = new RetroLockstepSession({
    role,
    engine,
    inputDelay: rst.inputDelay,
    getLocalMask: () => rst.inputCtrl?.getCurrentLocalMask() || { btn: 0, turbo: 0 },
    sendInputPacket: (pkt) => {
      rst.rtc?.sendRawInputPacket(pkt);
    },
    sendCtrl: (msg) => rst.rtc?.sendCtrl(msg) || false,
    onStats: (st) => {
      rst.diag.lockstepFrame = st.frame;
      rst.diag.lockstepStalls = st.stallFrames;
      rst.diag.lockstepResyncs = st.resyncCount;
      renderRetroDiagnostics();
    },
    onResyncNotice: (text) => {
      showToast(text, 'ok');
    },
  });
  rst.lockstep = session;
  return session;
}

function ensureInputController() {
  if (rst.inputCtrl) return rst.inputCtrl;
  rst.inputCtrl = new RetroInputController({
    onLocalInput: (btn, turbo) => {
      if (rst.syncMode === 'lockstep' && rst.mode === 'online') {
        // 帧同步模式下由 RetroLockstepSession 在每帧按缓冲延迟统一采样
        return;
      }
      if (rst.isHost) {
        rst.engine?.setHostInput(btn, turbo);
      } else if (rst.rtc) {
        rst.rtc.sendInputMask(btn, turbo);
      }
    },
    onLocalP2Input: (btn, turbo) => {
      if (rst.mode === 'solo' && rst.localCoop && rst.isHost) {
        rst.engine?.setGuestInput(btn, turbo);
      }
    },
    onGamepadStatus: (gpName) => {
      rst.diag.gamepadName = gpName;
      renderRetroKeymap();
      if (gpName) showToast(`🎮 已识别手柄：${gpName}`, 'ok');
    },
    onKeyRebindCapture: (code) => {
      const action = rst.rebindingAction;
      if (!action) return;
      if (code === 'Escape') {
        rst.rebindingAction = null;
        renderRetroKeymap();
        return;
      }
      // 从其他按键移除冲突，再写入主绑定
      for (const key of Object.keys(rst.keymap)) {
        rst.keymap[key] = (rst.keymap[key] || []).filter((c) => c !== code);
      }
      const prevSecond = rst.keymap[action]?.[1];
      rst.keymap[action] = prevSecond ? [code, prevSecond] : [code];
      saveKeymap(rst.keymap);
      rst.rebindingAction = null;
      renderRetroKeymap();
      showToast('✅ 键位已更新并保存到本地', 'ok');
    },
  });
  rst.inputCtrl.bindVirtualPad($('#retroVirtualPad'));
  return rst.inputCtrl;
}

function syncRomStateToPeer(targetPeer = null) {
  if (!rst.isHost) return;
  const payload = {
    type: 'rom_state',
    romName: rst.engine?.romMeta?.name || '',
    running: Boolean(rst.engine?.romLoaded),
    paused: rst.paused,
    swappedPorts: rst.swappedPorts,
  };
  if (targetPeer) {
    targetPeer.sendCtrl(payload);
  } else {
    broadcastCtrlToPeers(payload);
  }
}

async function startHostRtcForSeat(seatIdx) {
  if (!rst.open || rst.mode !== 'online' || !rst.isHost || !rst.roomCode) return;
  if (rst.rtcPeers.has(seatIdx) || hostRtcBootingSeats.has(seatIdx)) return;
  hostRtcBootingSeats.add(seatIdx);

  try {
    const engine = ensureHostEngine(rst.platform);
    const maxP = Number(rst.room?.maxPlayers || rst.maxPlayers || 2);
    const isLockstep = rst.platform === 'nes' && maxP <= 2 && rst.syncMode === 'lockstep';
    const iceCfg = await fetchRetroIceConfig();
    if (!isLockstep && !hostSharedStream) {
      hostSharedStream = await engine.getCaptureStream();
    }
    const mediaStream = isLockstep ? null : hostSharedStream;
    if (!rst.open || rst.mode !== 'online' || !rst.isHost) {
      return;
    }

    rst.diag.hasTurn = Boolean(iceCfg?.hasTurn);
    const preset = STREAM_QUALITY_PRESETS[rst.qualityId] || STREAM_QUALITY_PRESETS.standard;
    // 4P 星型推流单路适度收敛码率以保障 3 路并发流畅不爆上行
    const perPeerBitrate = maxP >= 4 ? Math.min(preset.maxBitrate, 900_000) : preset.maxBitrate;
    if (!isLockstep) engine.setStreamScale(preset.scale);

    const lockstepSession = isLockstep ? ensureLockstepSession('host') : null;

    const rtc = new RetroRtcTransport({
      role: 'host',
      syncMode: isLockstep ? 'lockstep' : 'stream',
      iceServers: iceCfg?.iceServers || [],
      maxBitrate: perPeerBitrate,
      sendSignal: async (kind, payload) => {
        if (!rst.roomCode) return;
        await sendRetroSignalApi(rst.roomCode, { toSeat: seatIdx, kind, payload });
      },
      onRemoteInput: (btnMask, turboMask) => {
        rst.engine?.setSeatInput?.(seatIdx, btnMask, turboMask);
      },
      onLockstepPacket: (pkt) => {
        rst.lockstep?.handleRemoteInputPacket(pkt);
      },
      onCtrlMessage: async (msg) => {
        if (msg.type === '__ctrl_ready') {
          syncRomStateToPeer(rtc);
          if (rst.lockstep && rst.engine?.romLoaded) {
            rst.lockstep.start();
          }
          return;
        }
        if (rst.lockstep && (await rst.lockstep.handleCtrlMessage(msg))) {
          return;
        }
        if (msg.type === 'emote' && msg.text) {
          const sender = rst.room?.seats?.find((s) => s.seat === seatIdx);
          const who = sender?.nickname || `${seatIdx + 1}P`;
          const cleanText = String(msg.text).slice(0, 32);
          showRetroEmoteToast(who, cleanText);
          // 4P 房间中将某位客机的快捷气泡同步转发给其余在线客机
          for (const [otherSeat, otherPeer] of rst.rtcPeers.entries()) {
            if (otherSeat !== seatIdx) {
              otherPeer.sendCtrl({ type: 'emote', sender: who, text: cleanText });
            }
          }
        }
      },
      onStateChange: () => {
        refreshHostPeerAggregateState();
        renderRetroNetPill();
        renderRetroDiagnostics();
        renderRetroSidebarRoom();
      },
      onStats: (stats) => {
        refreshHostPeerAggregateState();
        if (stats.candidateType) rst.diag.candidateType = stats.candidateType;
        if (stats.rttMs != null) rst.diag.rttMs = stats.rttMs;
        if (stats.fps && !isLockstep) rst.diag.fps = stats.fps;
        if (stats.bitrateKbps) rst.diag.bitrateKbps = stats.bitrateKbps;
        renderRetroNetPill();
        renderRetroDiagnostics();
      },
    });

    rst.rtcPeers.set(seatIdx, rtc);
    rst.rtc = rst.rtcPeers.get(1) || rtc;
    if (lockstepSession && rst.engine?.romLoaded) {
      lockstepSession.start();
    }
    await rtc.startAsHost(mediaStream);
    refreshHostPeerAggregateState();
    renderRetroAll();
  } catch (err) {
    showRetroNotice(`与 ${seatIdx + 1}P 建立 WebRTC 通道失败：${err.message || err}`, true);
    teardownHostPeer(seatIdx);
  } finally {
    hostRtcBootingSeats.delete(seatIdx);
  }
}

async function ensureGuestRtc() {
  if (rst.rtc) return rst.rtc;
  const iceCfg = await fetchRetroIceConfig();
  rst.diag.hasTurn = Boolean(iceCfg?.hasTurn);
  const isLockstep = rst.platform === 'nes' && rst.syncMode === 'lockstep';
  if (isLockstep) {
    ensureLockstepSession('guest');
  }

  const rtc = new RetroRtcTransport({
    role: 'guest',
    syncMode: isLockstep ? 'lockstep' : 'stream',
    iceServers: iceCfg?.iceServers || [],
    getLocalMask: () => rst.inputCtrl?.getCurrentLocalMask() || { btn: 0, turbo: 0 },
    sendSignal: async (kind, payload) => {
      if (!rst.roomCode) return;
      await sendRetroSignalApi(rst.roomCode, { toSeat: 0, kind, payload });
    },
    onLockstepPacket: (pkt) => {
      rst.lockstep?.handleRemoteInputPacket(pkt);
    },
    onRemoteStream: (stream) => {
      if (isLockstep) return;
      const vid = $('#retroRemoteVideo');
      const audioOverlay = $('#retroGuestAudioOverlay');
      if (!vid) return;
      vid.srcObject = stream;
      vid.muted = rst.muted;
      vid.play().then(
        () => {
          if (audioOverlay) audioOverlay.style.display = 'none';
          renderRetroStageOverlays();
        },
        () => {
          vid.muted = true;
          vid.play().catch(() => {});
          if (audioOverlay) audioOverlay.style.display = 'flex';
          renderRetroStageOverlays();
        }
      );
      vid.onloadeddata = () => renderRetroStageOverlays();
    },
    onCtrlMessage: async (msg) => {
      if (msg.type === '__ctrl_ready') {
        if (isLockstep && rst.engine?.romLoaded) {
          rst.lockstep?.start();
          rst.rtc?.sendCtrl({ type: 'ls_ready' });
        }
        return;
      }
      if (rst.lockstep && (await rst.lockstep.handleCtrlMessage(msg))) {
        return;
      }
      if (msg.type === 'rom_state') {
        rst.remoteRomName = msg.romName || '';
        rst.swappedPorts = Boolean(msg.swappedPorts);
        if (msg.hostHidden) {
          showRetroNotice('房主暂时切换到了其他标签页，画面已暂停等待恢复…', false);
        } else {
          showRetroNotice('', false);
        }
        renderRetroTopbar();
        renderRetroSidebarRoom();
        return;
      }
      if (msg.type === 'emote' && msg.text) {
        const p1 = rst.room?.seats?.find((s) => s.seat === 0);
        showRetroEmoteToast(msg.sender || p1?.nickname || '房主', String(msg.text).slice(0, 32));
      }
    },
    onStateChange: (state) => {
      rst.diag.iceState = state;
      renderRetroNetPill();
      renderRetroStageOverlays();
      renderRetroDiagnostics();
      renderRetroSidebarRoom();
    },
    onStats: (stats) => {
      rst.diag.iceState = stats.iceState || rst.diag.iceState;
      rst.diag.candidateType = stats.candidateType || rst.diag.candidateType;
      if (stats.rttMs != null) rst.diag.rttMs = stats.rttMs;
      if (stats.fps && !isLockstep) rst.diag.fps = stats.fps;
      if (stats.bitrateKbps) rst.diag.bitrateKbps = stats.bitrateKbps;
      renderRetroNetPill();
      renderRetroDiagnostics();
    },
  });

  rst.rtc = rtc;
  return rtc;
}

function attachRetroRoomStream(code) {
  connectRetroStream(code, {
    onOpen: (wasDisconnected) => {
      renderRetroStageOverlays();
      if (wasDisconnected) {
        showToast('✅ 复古联机房信令已自动重连', 'ok');
      }
    },
    onDisconnect: () => {
      renderRetroStageOverlays();
    },
    onRoomState: async (evt) => {
      if (!evt?.room) return;
      rst.room = evt.room;
      rst.maxPlayers = Number(evt.room.maxPlayers || rst.maxPlayers || 2);
      rst.fourScore = Boolean(evt.room.fourScore);
      rst.mySeat = Number(evt.room.mySeat ?? -1);
      rst.isHost = rst.mySeat === 0;

      if (rst.isHost) {
        for (let seatIdx = 1; seatIdx < rst.maxPlayers; seatIdx += 1) {
          const seatObj = evt.room.seats.find((s) => s.seat === seatIdx);
          const seatOnline = Boolean(seatObj && seatObj.online);
          if (seatOnline && !rst.rtcPeers.has(seatIdx) && !hostRtcBootingSeats.has(seatIdx)) {
            showToast(`🎮 ${seatObj.nickname} 已入座 ${seatIdx + 1}P，正在建立 60fps 联机信道…`, 'ok');
            startHostRtcForSeat(seatIdx);
          } else if (!seatObj && rst.rtcPeers.has(seatIdx)) {
            teardownHostPeer(seatIdx);
            showToast(`👋 ${seatIdx + 1}P 玩家已离开，空位已释放`, 'ok');
          }
        }
      }
      renderRetroAll();
    },
    onSignal: async (sig) => {
      if (!sig || !sig.kind) return;
      try {
        if (rst.isHost) {
          const peer = rst.rtcPeers.get(Number(sig.fromSeat));
          if (!peer) return;
          await peer.handleSignal(sig.kind, sig.payload);
        } else {
          const rtc = await ensureGuestRtc();
          await rtc.handleSignal(sig.kind, sig.payload);
        }
      } catch (err) {
        console.warn('[RetroSignal] handle error:', err);
      }
    },
    onRoomClosed: (evt) => {
      teardownRtc();
      const reason = evt?.reason === 'host_left' ? '房主已关闭复古联机房' : '复古联机房已结束';
      showToast(`🚪 ${reason}`, 'ok');
      closeRetroPod(true);
    },
  });
}

async function loadRomBytesAsHost(bytes, fileName, catalogItem = null) {
  const isLockstepGuest = !rst.isHost && rst.mode === 'online' && rst.syncMode === 'lockstep';
  if (!rst.isHost && !isLockstepGuest) {
    showToast('仅房主主机可插拔卡带', 'err');
    return;
  }
  try {
    const engine = ensureHostEngine(rst.platform);
    const meta = await engine.loadRom(bytes, fileName);
    if (isLockstepGuest && rst.room?.romMeta?.hashShort && meta.hashShort !== rst.room.romMeta.hashShort) {
      showToast('⚠ 检测到本地 ROM 哈希与房主不一致，将通过房主快照尝试对齐', 'ok');
    }
    rst.activeCatalogItem = catalogItem || null;
    rst.paused = false;
    showRetroNotice('', false);
    showToast(`📼 已插入卡带：${meta.name} (${meta.mapper})`, 'ok');

    if (rst.isHost && rst.mode === 'online' && rst.roomCode) {
      updateRetroRoomMeta(rst.roomCode, {
        romMeta: meta,
        catalogId: catalogItem?.id || '',
      }).catch(() => {});
      syncRomStateToPeer();
      if (rst.syncMode === 'lockstep' && rst.lockstep) {
        rst.lockstep.start();
        rst.lockstep.sendFullSnapshotSync('rom_change').catch(() => {});
      }
    } else if (isLockstepGuest) {
      const ls = ensureLockstepSession('guest');
      ls?.start();
      rst.rtc?.sendCtrl({ type: 'ls_ready' });
    }
    renderRetroAll();
  } catch (err) {
    showRetroNotice(err.message || '加载卡带失败', true);
    showToast(err.message || '加载卡带失败', 'err');
  }
}

async function handleDroppedOrPickedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  // 若处于 Neo Geo 机种或拖入了 .zip，自动识别 neogeo.zip BIOS 与街机游戏包
  const hasZip = files.some((f) => /\.zip$/i.test(f.name));
  if (rst.platform === 'neogeo' || (hasZip && !files.some((f) => /\.nes$/i.test(f.name)))) {
    if (rst.platform !== 'neogeo' && rst.mode !== 'online') {
      rst.platform = 'neogeo';
      rst.syncMode = 'stream';
    }
    let biosFile = null;
    let gameFile = null;
    for (const f of files) {
      if (/^neogeo\.zip$/i.test(f.name)) biosFile = f;
      else if (/\.zip$/i.test(f.name)) gameFile = f;
    }
    if (biosFile) {
      try {
        const biosBuf = new Uint8Array(await biosFile.arrayBuffer());
        await saveCachedNeoGeoBios(biosBuf, biosFile.name);
        rst.neogeoBiosReady = true;
        rst.neogeoBiosName = biosFile.name;
        refreshNeoGeoBiosStatusUi().catch(() => {});
        showToast('✅ 已本地缓存 neogeo.zip BIOS（绝不上传服务器）', 'ok');
        renderRetroAll();
      } catch (err) {
        showRetroNotice(err.message || '导入 neogeo.zip 失败', true);
        return;
      }
    }
    if (gameFile) {
      if (gameFile.size > 160 * 1024 * 1024) {
        showToast('ROM 压缩包超过 160 MB 限制', 'err');
        return;
      }
      const buf = new Uint8Array(await gameFile.arrayBuffer());
      await loadRomBytesAsHost(buf, gameFile.name, null);
    }
    return;
  }

  await loadRomFileObject(files[0]);
}

async function loadRomFileObject(file) {
  if (!file) return;
  if (/\.zip$/i.test(file.name)) {
    await handleDroppedOrPickedFiles([file]);
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    showToast('卡带文件过大（NES 卡带通常在 24KB–2MB 之间）', 'err');
    return;
  }
  const buf = await file.arrayBuffer();
  await loadRomBytesAsHost(new Uint8Array(buf), file.name, null);
}

async function loadCatalogCartridge(item) {
  if (!item?.romUrl) return;
  try {
    const res = await fetch(assetUrl(item.romUrl, window.location.origin), {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(`卡带加载失败 (${res.status})`);
    const buf = await res.arrayBuffer();
    await loadRomBytesAsHost(new Uint8Array(buf), item.title, item);
  } catch (err) {
    showRetroNotice(err.message || '加载开源卡带失败', true);
    showToast(err.message || '加载开源卡带失败', 'err');
  }
}

async function loadBuiltinDemoRom() {
  const builtin = rst.catalogItems.find((x) => x.id === 'neon-pong-2p');
  if (builtin) {
    await loadCatalogCartridge(builtin);
    return;
  }
  try {
    const res = await fetch(assetUrl(BUILTIN_DEMO_ROM_URL, window.location.origin), {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(`内置测试卡带加载失败 (${res.status})`);
    const buf = await res.arrayBuffer();
    await loadRomBytesAsHost(new Uint8Array(buf), BUILTIN_DEMO_ROM_NAME, null);
  } catch (err) {
    showRetroNotice(err.message || '加载内置测试卡带失败', true);
  }
}

async function upgradeOrCreateOnlineRoom(isPrivate = false) {
  let user = rst.getUserFn();
  if (!user) {
    const nickInput = $('#retroHostGuestNickInput');
    let nick = String(nickInput?.value || '').trim().slice(0, 20);
    if (!nick) {
      try {
        nick = String(localStorage.getItem(RETRO_GUEST_NICK_KEY) || '').trim().slice(0, 20);
      } catch {
        // ignore
      }
    }
    if (!nick) {
      // 未登录且未填写昵称：展开侧栏定位到免注册临时昵称输入框，零跳转门槛
      rst.infoCollapsed = false;
      $('#retroPodBody')?.classList.remove('info-collapsed');
      $('#retroSideToggleBtn')?.setAttribute('aria-pressed', 'true');
      switchRetroSideTab('room');
      renderRetroSidebarRoom();
      if (nickInput) {
        nickInput.focus();
      }
      showToast('⚡ 请在右侧填写一个临时昵称即可免注册开房，或先登录正式账号', 'ok');
      return;
    }
    try {
      try {
        localStorage.setItem(RETRO_GUEST_NICK_KEY, nick);
      } catch {
        // ignore
      }
      const authRes = await createRetroGuestSession(nick);
      if (authRes?.user) {
        user = authRes.user;
        rst.depsRef.onGuestAuth?.(authRes.user);
      }
    } catch (err) {
      showToast(err.message || '临时访客开房认证失败', 'err');
      return;
    }
  }

  try {
    const romMeta = rst.engine?.romMeta || null;
    const effectiveMaxPlayers = rst.platform === 'neogeo' ? 2 : (Number(rst.maxPlayers) >= 4 ? 4 : 2);
    const effectiveFourScore = rst.platform === 'nes' && (effectiveMaxPlayers >= 4 || Boolean(rst.fourScore));
    const effectiveSync = (rst.platform === 'neogeo' || effectiveMaxPlayers >= 4) ? 'stream' : rst.syncMode;
    const res = await createRetroRoom({
      platform: rst.platform,
      maxPlayers: effectiveMaxPlayers,
      fourScore: effectiveFourScore,
      syncMode: effectiveSync,
      inputDelay: rst.inputDelay,
      catalogId: rst.platform === 'nes' ? (rst.activeCatalogItem?.id || '') : '',
      isPrivate,
      romMeta,
    });
    rst.mode = 'online';
    rst.localCoop = false;
    rst.roomCode = res.room.code;
    rst.room = res.room;
    rst.platform = res.room.platform || rst.platform;
    rst.maxPlayers = Number(res.room.maxPlayers || effectiveMaxPlayers);
    rst.fourScore = Boolean(res.room.fourScore);
    rst.engine?.setFourScore?.(rst.fourScore);
    rst.syncMode = res.room.syncMode || effectiveSync;
    rst.inputDelay = Number(res.room.inputDelay || rst.inputDelay);
    rst.mySeat = 0;
    rst.isHost = true;
    rst.swappedPorts = false;

    const nextUrl = `${window.location.pathname}#retro/room/${res.room.code}`;
    history.replaceState(null, '', nextUrl);

    attachRetroRoomStream(res.room.code);
    renderRetroAll();
    rst.depsRef.onRoomsChanged?.();

    const inviteUrl = getRetroInviteUrl(res.room.code);
    const modeHint = rst.maxPlayers >= 4 ? '🔥 4P Four Score' : rst.syncMode === 'lockstep' ? '⚡ 帧同步' : '📺 像素推流';
    copyRetroText(inviteUrl, `🌐 复古联机房 ${res.room.code} (${modeHint}) 已创建，邀请链接已复制！`);
  } catch (err) {
    showToast(err.message || '创建复古联机房失败', 'err');
  }
}

function enterPodShell() {
  if (!rst.open) {
    rst.open = true;
    pauseParticlesForModal();
    pauseHomeHudLoop();
    duckAmbientForMedia();
    document.body.classList.add('arcade-player-open');
  }
  const overlay = $('#retroPodOverlay');
  if (overlay) overlay.style.display = 'flex';
  ensureInputController();
}

export async function openRetroPod(options = {}) {
  enterPodShell();
  disconnectRetroStream();
  teardownRtc();

  const targetPlatform = options.platform === 'neogeo' ? 'neogeo' : 'nes';
  const targetMaxP = targetPlatform === 'neogeo' ? 2 : (Number(options.maxPlayers) >= 4 || options.fourScore ? 4 : 2);
  rst.platform = targetPlatform;
  rst.maxPlayers = targetMaxP;
  rst.fourScore = targetPlatform === 'nes' && (targetMaxP >= 4 || Boolean(options.fourScore));
  rst.syncMode = (targetPlatform === 'neogeo' || targetMaxP >= 4)
    ? 'stream'
    : (options.syncMode === 'lockstep' ? 'lockstep' : rst.syncMode || 'stream');
  rst.mode = 'solo';
  rst.roomCode = '';
  rst.room = null;
  rst.mySeat = 0;
  rst.isHost = true;
  rst.swappedPorts = false;
  rst.remoteRomName = '';
  rst.activeCatalogItem = null;
  rst.paused = false;
  showRetroNotice('', false);

  if (targetPlatform === 'neogeo') {
    const cachedBios = await loadCachedNeoGeoBios();
    rst.neogeoBiosReady = Boolean(cachedBios);
    rst.neogeoBiosName = cachedBios?.name || '';
  }

  const eng = ensureHostEngine(targetPlatform);
  eng?.setFourScore?.(rst.fourScore);
  switchRetroSideTab('room');
  renderRetroAll();

  if (options.catalogItem && targetPlatform === 'nes') {
    await loadCatalogCartridge(options.catalogItem);
  } else if (options.romFile) {
    await loadRomFileObject(options.romFile);
  } else if (options.autoDemo && targetPlatform === 'nes') {
    await loadBuiltinDemoRom();
  }
  if (options.autoCreateRoom) {
    await upgradeOrCreateOnlineRoom(Boolean(options.isPrivate));
  }
}

export async function openRetroRoom(roomCode) {
  const code = String(roomCode || '').trim().toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(code)) {
    showToast('无效的 6 位复古房间码', 'err');
    return;
  }

  let data;
  try {
    data = await getRetroRoom(code);
  } catch (err) {
    showToast(err.message || '复古联机房不存在或已关闭', 'err');
    return;
  }

  // 已登录用户若尚未入座，尝试自动入座 P2
  if (rst.getUserFn() && data.room?.mySeat < 0) {
    try {
      data = await joinRetroRoom(code);
    } catch (err) {
      showToast(err.message || '无法入座该房间', 'err');
      return;
    }
  }

  enterPodShell();
  disconnectRetroStream();
  teardownRtc();

  rst.mode = 'online';
  rst.localCoop = false;
  rst.roomCode = code;
  rst.room = data.room;
  rst.platform = data.room?.platform === 'neogeo' ? 'neogeo' : 'nes';
  rst.maxPlayers = Number(data.room?.maxPlayers || 2);
  rst.fourScore = Boolean(data.room?.fourScore);
  rst.syncMode = (rst.platform === 'neogeo' || rst.maxPlayers >= 4)
    ? 'stream'
    : (data.room?.syncMode === 'lockstep' ? 'lockstep' : 'stream');
  rst.inputDelay = Number(data.room?.inputDelay || 3);
  rst.mySeat = Number(data.room?.mySeat ?? -1);
  rst.isHost = rst.mySeat === 0;
  rst.swappedPorts = false;
  rst.remoteRomName = data.room?.romMeta?.name || '';
  rst.activeCatalogItem = null;
  showRetroNotice('', false);

  // 清除 URL ?retroRoom= 避免刷新反复触发
  const qs = new URLSearchParams(window.location.search);
  qs.delete('retroRoom');
  const qsStr = qs.toString();
  history.replaceState(null, '', `${window.location.pathname}${qsStr ? `?${qsStr}` : ''}#retro/room/${code}`);

  if (rst.isHost) {
    ensureHostEngine(rst.platform);
  } else if (rst.syncMode === 'lockstep' && rst.platform === 'nes') {
    // 帧同步模式下 2P 本地也跑 JsNesAdapter，并自动按 catalogId 拉取同款开源卡带！
    ensureHostEngine('nes');
    if (data.room?.catalogId) {
      try {
        await loadRetroCatalog();
        const matched = rst.catalogItems.find((x) => x.id === data.room.catalogId);
        if (matched) {
          await loadCatalogCartridge(matched);
        }
      } catch {
        // fallback to manual drop prompt
      }
    }
  } else {
    // 推流客机销毁本地模拟器释放资源
    if (rst.engine) {
      rst.engine.destroy();
      rst.engine = null;
    }
  }

  switchRetroSideTab('room');
  renderRetroAll();

  // 已入座立即建立 SSE 与信令通道
  if (rst.mySeat >= 0) {
    attachRetroRoomStream(code);
  } else {
    const nickInput = $('#retroGuestNickInput');
    if (nickInput) {
      try {
        nickInput.value = localStorage.getItem(RETRO_GUEST_NICK_KEY) || '';
      } catch {
        // ignore
      }
      setTimeout(() => nickInput.focus(), 60);
    }
  }
}

export async function closeRetroPod(skipLeaveApi = false) {
  if (!rst.open) return;

  const codeToLeave = rst.mode === 'online' ? rst.roomCode : '';
  disconnectRetroStream();
  teardownRtc();

  if (codeToLeave && !skipLeaveApi && rst.getUserFn() && rst.mySeat >= 0) {
    leaveRetroRoomApi(codeToLeave).catch(() => {});
  }

  if (rst.engine) {
    rst.engine.destroy();
    rst.engine = null;
  }
  if (rst.inputCtrl) {
    rst.inputCtrl.destroy();
    rst.inputCtrl = null;
  }

  rst.open = false;
  rst.mode = 'solo';
  rst.roomCode = '';
  rst.room = null;
  rst.mySeat = 0;
  rst.isHost = true;
  rst.rebindingAction = null;

  const overlay = $('#retroPodOverlay');
  if (overlay) overlay.style.display = 'none';

  document.body.classList.remove('arcade-player-open');
  resumeParticlesAfterModal();
  resumeHomeHudLoop();
  restoreAmbientAfterMedia();

  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }

  if (window.location.hash.startsWith('#retro/room/') || window.location.hash.startsWith('#arcade/retro')) {
    history.replaceState(null, '', `${window.location.pathname}#retro`);
  }
  rst.depsRef.onRoomsChanged?.();
}

export { refreshRetroHallRooms };

export async function loadRetroHall(_user, options = {}) {
  bindRetroHallEvents({
    onOpenPod: (opts) => openRetroPod(opts),
    onOpenRoom: (code) => openRetroRoom(code),
  });

  try {
    await Promise.all([loadRetroCatalog(), refreshRetroHallRooms(), refreshNeoGeoBiosStatusUi()]);
    switchHallPlatform(rst.hallPlatform === 'neogeo' ? 'neogeo' : 'nes');
    renderRetroHallLicenseBar();
    renderRetroCatalogList();
    renderRetroHallLiveRooms();

    if (options.deepLinkRoomCode) {
      await openRetroRoom(options.deepLinkRoomCode);
    } else if (options.deepLinkCartId) {
      const target = rst.catalogItems.find((x) => x.id === options.deepLinkCartId);
      if (target) {
        rst.previewCartId = target.id;
        renderRetroCatalogList();
        await openRetroPod({ catalogItem: target });
      }
    }
  } catch (err) {
    showToast(err.message || '加载复古卡带馆失败', 'err');
  }
}

export function initRetroPod(getUser, deps = {}) {
  if (rst.initialized) return;
  rst.initialized = true;
  rst.getUserFn = getUser;
  rst.depsRef = deps;

  $('#retroBackBtn')?.addEventListener('click', () => closeRetroPod(false));
  $('#retroLeaveRoomBtn')?.addEventListener('click', () => closeRetroPod(false));

  $('#retroRoomCodePill')?.addEventListener('click', () => {
    if (rst.roomCode) copyRetroText(rst.roomCode, `🔑 房间码 ${rst.roomCode} 已复制`);
  });

  $('#retroInviteBtn')?.addEventListener('click', () => {
    if (rst.roomCode) copyRetroText(getRetroInviteUrl(rst.roomCode), '🔗 复古联机房邀请链接已复制，发给群友点开即可直连！');
  });
  $('#retroSideInviteBtn')?.addEventListener('click', () => {
    if (rst.roomCode) copyRetroText(getRetroInviteUrl(rst.roomCode), '🔗 邀请链接已复制');
  });

  $('#retroCreateRoomTopBtn')?.addEventListener('click', () => {
    const priv = Boolean($('#retroCreatePrivateCheck')?.checked);
    upgradeOrCreateOnlineRoom(priv);
  });
  $('#retroStartRoomBtn')?.addEventListener('click', () => {
    const priv = Boolean($('#retroCreatePrivateCheck')?.checked);
    upgradeOrCreateOnlineRoom(priv);
  });

  $('#retroLocalCoopToggle')?.addEventListener('change', (e) => {
    rst.localCoop = Boolean(e.target.checked);
    if (!rst.localCoop) rst.engine?.clearGuestInput();
    renderRetroTopbar();
    showToast(rst.localCoop ? '👥 已开启本地同屏双人：P1 用 WASD+JK，P2 用方向键+小键盘 1/2' : '已切回单人操控模式', 'ok');
  });

  $('#retroSwapPortsBtn')?.addEventListener('click', () => {
    if (!rst.isHost || !rst.engine) return;
    rst.swappedPorts = !rst.swappedPorts;
    rst.engine.setSwappedPorts(rst.swappedPorts);
    syncRomStateToPeer();
    renderRetroTopbar();
    renderRetroSidebarRoom();
    showToast(rst.swappedPorts ? '⇄ 已互换端口：现在由远程 2P 操控主机 1P 位！' : '⇄ 已恢复默认端口：房主操控 1P，远程操控 2P', 'ok');
  });

  // 选卡 / 拖卡 / 内置测试卡带
  const romInput = $('#retroRomFileInput');
  const openRomPicker = () => romInput?.click();
  $('#retroPickRomBtn')?.addEventListener('click', openRomPicker);
  $('#retroLoadRomTopBtn')?.addEventListener('click', openRomPicker);
  $('#retroLoadDemoBtn')?.addEventListener('click', () => loadBuiltinDemoRom());

  romInput?.addEventListener('change', async (e) => {
    const files = e.target.files;
    if (files?.length) await handleDroppedOrPickedFiles(files);
    e.target.value = '';
  });

  const stageShell = $('#retroStageShell');
  if (stageShell) {
    stageShell.addEventListener('dragover', (e) => {
      const canDrop = rst.isHost || (rst.mode === 'online' && rst.syncMode === 'lockstep');
      if (!canDrop) return;
      e.preventDefault();
      stageShell.classList.add('is-dragover');
    });
    stageShell.addEventListener('dragleave', () => {
      stageShell.classList.remove('is-dragover');
    });
    stageShell.addEventListener('drop', async (e) => {
      stageShell.classList.remove('is-dragover');
      const canDrop = rst.isHost || (rst.mode === 'online' && rst.syncMode === 'lockstep');
      if (!canDrop) return;
      e.preventDefault();
      if (e.dataTransfer?.files?.length) {
        await handleDroppedOrPickedFiles(e.dataTransfer.files);
      }
    });
  }

  // 房间人数规格（2P / 4P Four Score）与同步模式选择
  $('#retroMaxPlayersSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-max-players]');
    if (!btn || rst.platform === 'neogeo') return;
    const nextMax = Number(btn.dataset.maxPlayers) >= 4 ? 4 : 2;
    rst.maxPlayers = nextMax;
    rst.fourScore = nextMax >= 4;
    if (nextMax >= 4) rst.syncMode = 'stream';
    rst.engine?.setFourScore?.(rst.fourScore);
    if (rst.engine?.romLoaded && rst.mode === 'solo') {
      rst.engine.reset();
      showToast(rst.fourScore ? '🔥 已切换为 4P Four Score 模式并复位卡带以激活四手柄' : '👥 已切回 2P 双人模式', 'ok');
    }
    renderRetroAll();
  });

  $('#retroSyncModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sync-mode]');
    if (!btn || rst.platform === 'neogeo' || Number(rst.maxPlayers) >= 4) return;
    rst.syncMode = btn.dataset.syncMode === 'lockstep' ? 'lockstep' : 'stream';
    renderRetroSidebarRoom();
  });

  $('#retroDelaySeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-input-delay]');
    if (!btn) return;
    rst.inputDelay = Number(btn.dataset.inputDelay) || 3;
    rst.lockstep?.setInputDelay(rst.inputDelay);
    renderRetroSidebarRoom();
  });

  $('#retroResetBtn')?.addEventListener('click', () => {
    if (!rst.isHost || !rst.engine?.romLoaded) return;
    rst.engine.reset();
    showToast('↻ 已复位卡带', 'ok');
  });

  $('#retroPauseBtn')?.addEventListener('click', () => {
    if (!rst.isHost || !rst.engine?.romLoaded) return;
    rst.paused = !rst.paused;
    rst.engine.setPaused(rst.paused);
    syncRomStateToPeer();
    renderRetroTopbar();
  });

  $('#retroMuteBtn')?.addEventListener('click', () => {
    rst.muted = !rst.muted;
    if (rst.isHost) {
      rst.engine?.setMuted(rst.muted);
    } else {
      const vid = $('#retroRemoteVideo');
      if (vid) vid.muted = rst.muted;
    }
    renderRetroTopbar();
  });

  $('#retroGuestAudioBtn')?.addEventListener('click', () => {
    const vid = $('#retroRemoteVideo');
    const overlay = $('#retroGuestAudioOverlay');
    if (vid) {
      vid.muted = false;
      rst.muted = false;
      vid.play().catch(() => {});
    }
    if (overlay) overlay.style.display = 'none';
    renderRetroTopbar();
  });

  $('#retroFsBtn')?.addEventListener('click', () => {
    const frame = $('#retroCabinetFrame');
    if (!frame) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      frame.requestFullscreen?.().catch(() => {});
    }
  });

  $('#retroSideToggleBtn')?.addEventListener('click', () => {
    rst.infoCollapsed = !rst.infoCollapsed;
    $('#retroPodBody')?.classList.toggle('info-collapsed', rst.infoCollapsed);
    $('#retroSideToggleBtn')?.setAttribute('aria-pressed', String(!rst.infoCollapsed));
  });

  $('#retroVpadToggleBtn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.manualShow === '1') {
      btn.dataset.manualShow = '0';
      rst.gamepadHidden = true;
    } else {
      btn.dataset.manualShow = '1';
      rst.gamepadHidden = false;
    }
    syncRetroVirtualPad();
  });

  $('#retroNoticeCloseBtn')?.addEventListener('click', () => showRetroNotice('', false));

  // 右侧 Tab 切换
  $('#retroSideTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-retro-tab]');
    if (btn) switchRetroSideTab(btn.dataset.retroTab);
  });

  // 推流画质切换
  $('#retroQualitySeg')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-retro-quality]');
    if (!btn) return;
    const id = btn.dataset.retroQuality;
    const preset = STREAM_QUALITY_PRESETS[id];
    if (!preset) return;
    rst.qualityId = id;
    rst.engine?.setStreamScale(preset.scale);
    const maxP = Number(rst.room?.maxPlayers || rst.maxPlayers || 2);
    const perPeerBitrate = maxP >= 4 ? Math.min(preset.maxBitrate, 900_000) : preset.maxBitrate;
    for (const peer of rst.rtcPeers.values()) {
      await peer.setMaxBitrate(perPeerBitrate);
    }
    renderRetroSidebarRoom();
    showToast(`📺 推流画质已切换为：${preset.label}`, 'ok');
  });

  // 快捷互动气泡
  $('#retroEmoteBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-retro-emote]');
    if (!btn) return;
    const text = btn.dataset.retroEmote;
    if (broadcastCtrlToPeers({ type: 'emote', text })) {
      showRetroEmoteToast('我', text);
    }
  });

  // 手动 ICE Restart
  $('#retroIceRestartBtn')?.addEventListener('click', async () => {
    if (!rst.isHost) return;
    if (rst.rtcPeers.size > 0) {
      showToast('↻ 正在重建全部 WebRTC P2P 信道…', 'ok');
      for (const peer of rst.rtcPeers.values()) {
        await peer.triggerIceRestart();
      }
    }
    const maxP = Number(rst.room?.maxPlayers || 2);
    for (let seatIdx = 1; seatIdx < maxP; seatIdx += 1) {
      const s = rst.room?.seats?.find((item) => item.seat === seatIdx && item.online);
      if (s && !rst.rtcPeers.has(seatIdx)) {
        await startHostRtcForSeat(seatIdx);
      }
    }
  });

  // 即时存档 / 读档
  $('#retroSaveSlotsList')?.addEventListener('click', (e) => {
    const saveBtn = e.target.closest('[data-retro-save-slot]');
    if (saveBtn) {
      const idx = Number(saveBtn.dataset.retroSaveSlot);
      if (!rst.engine?.romLoaded) return;
      try {
        rst.saveSlots[idx] = rst.engine.saveState();
        renderRetroSaveSlots();
        showToast(`💾 已保存到槽位 ${idx + 1}`, 'ok');
      } catch (err) {
        showToast(`存档失败：${err.message}`, 'err');
      }
      return;
    }
    const loadBtn = e.target.closest('[data-retro-load-slot]');
    if (loadBtn) {
      const idx = Number(loadBtn.dataset.retroLoadSlot);
      const slot = rst.saveSlots[idx];
      if (!slot || !rst.engine?.romLoaded) return;
      try {
        rst.engine.loadState(slot);
        showToast(`▶ 已读取槽位 ${idx + 1} 存档`, 'ok');
      } catch (err) {
        showToast(err.message || '读档失败', 'err');
      }
    }
  });

  // 自定义改键 & 恢复默认
  $('#retroKeymapList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rebind-action]');
    if (!btn) return;
    const action = btn.dataset.rebindAction;
    rst.rebindingAction = rst.rebindingAction === action ? null : action;
    renderRetroKeymap();
  });

  $('#retroResetKeymapBtn')?.addEventListener('click', () => {
    const next = {};
    for (const [k, v] of Object.entries(DEFAULT_KEYMAP)) next[k] = [...v];
    rst.keymap = next;
    rst.rebindingAction = null;
    saveKeymap(rst.keymap);
    renderRetroKeymap();
    showToast('⌨ 已恢复默认红白机键位', 'ok');
  });

  // 免注册游客一键入座 2P
  $('#retroGuestJoinForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!rst.roomCode) return;
    const nick = String($('#retroGuestNickInput')?.value || '').trim().slice(0, 20);
    if (!nick) return;
    const btn = $('#retroGuestJoinBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '入座中…';
    }
    try {
      try {
        localStorage.setItem(RETRO_GUEST_NICK_KEY, nick);
      } catch {
        // ignore
      }
      const authRes = await createRetroGuestSession(nick);
      if (authRes?.user) {
        rst.depsRef.onGuestAuth?.(authRes.user);
      }
      const joinRes = await joinRetroRoom(rst.roomCode);
      rst.room = joinRes.room;
      rst.mySeat = Number(joinRes.room?.mySeat ?? 1);
      rst.isHost = rst.mySeat === 0;
      if (!rst.isHost && rst.syncMode === 'lockstep' && rst.platform === 'nes') {
        ensureHostEngine('nes');
        if (joinRes.room?.catalogId) {
          await loadRetroCatalog().catch(() => {});
          const matched = rst.catalogItems.find((x) => x.id === joinRes.room.catalogId);
          if (matched) await loadCatalogCartridge(matched);
        }
      }
      attachRetroRoomStream(rst.roomCode);
      renderRetroAll();
      showToast(`🎮 欢迎 ${nick} 入座 ${rst.mySeat + 1}P，正在建立联机信道！`, 'ok');
    } catch (err) {
      showToast(err.message || '游客入座失败', 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '一键入座';
      }
    }
  });

  // 页面卸载前尽量通知离房，防止短暂僵尸房
  window.addEventListener('beforeunload', () => {
    if (rst.open && rst.mode === 'online' && rst.roomCode && rst.mySeat >= 0) {
      try {
        navigator.sendBeacon?.(`/api/arcade/retro/rooms/${encodeURIComponent(rst.roomCode)}/leave`, '{}');
      } catch {
        // ignore
      }
    }
  });
}
