/* ==========================================================================
   NEON RETRO POD // EmulatorAdapter (JsNesAdapter)
   - 抽象标准接口，Phase 1 实现纯 JS NES 核心，Phase 2 可无缝挂载 FBNeo WASM
   - 60Hz 固定步长累加器（兼容 120Hz/144Hz 高刷屏，防加速）
   - 2x/3x 最近邻离屏推流画布（解决 256x240 WebRTC 编码发糊）
   - AudioWorklet 优先 + ScriptProcessorNode 自动降级（兼容纯 HTTP 与 HTTPS）
   ========================================================================== */

import { assetUrl } from '../../api.js';
import { NES, Controller } from '../../../vendor/jsnes/jsnes.esm.min.js';
import {
  BTN_A,
  BTN_B,
  BTN_SELECT,
  BTN_START,
  BTN_UP,
  BTN_DOWN,
  BTN_LEFT,
  BTN_RIGHT,
  TURBO_A,
  TURBO_B,
} from './state.js';

const SCREEN_W = 256;
const SCREEN_H = 240;
const TARGET_FPS = 60;
const FRAME_MS = 1000 / TARGET_FPS;

const SUPPORTED_MAPPERS = new Set([
  0, 1, 2, 3, 4, 5, 7, 9, 11, 34, 38, 66, 71, 79, 94, 118, 119, 140, 180, 240, 241,
]);

const MAPPER_NAMES = {
  0: 'NROM',
  1: 'MMC1',
  2: 'UxROM',
  3: 'CNROM',
  4: 'MMC3',
  5: 'MMC5',
  7: 'AxROM',
  9: 'MMC2',
  11: 'ColorDreams',
  34: 'BNROM',
  66: 'GxROM',
  71: 'Camerica',
  118: 'TxSROM',
  119: 'TQROM',
};

const MASK_TO_JSNES = [
  [BTN_A, Controller.BUTTON_A],
  [BTN_B, Controller.BUTTON_B],
  [BTN_SELECT, Controller.BUTTON_SELECT],
  [BTN_START, Controller.BUTTON_START],
  [BTN_UP, Controller.BUTTON_UP],
  [BTN_DOWN, Controller.BUTTON_DOWN],
  [BTN_LEFT, Controller.BUTTON_LEFT],
  [BTN_RIGHT, Controller.BUTTON_RIGHT],
];

const TURBO_TO_JSNES = [
  [TURBO_A, Controller.BUTTON_TURBO_A],
  [TURBO_B, Controller.BUTTON_TURBO_B],
];

export function parseInesHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) {
    throw new Error('文件过小，不是有效的 .nes 卡带文件');
  }
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw new Error('文件头不是标准 iNES 格式（缺少 NES\\x1A 魔数），请拖入标准 .nes ROM');
  }
  const isNes2 = (bytes[7] & 0x0c) === 0x08;
  let mapper = (bytes[6] >> 4) | (bytes[7] & 0xf0);
  if (isNes2) {
    mapper |= (bytes[8] & 0x0f) << 8;
  }
  const prgKb = bytes[4] * 16;
  const chrKb = bytes[5] * 8;
  return {
    mapper,
    mapperName: MAPPER_NAMES[mapper] || `Mapper #${mapper}`,
    supported: SUPPORTED_MAPPERS.has(mapper),
    prgKb,
    chrKb,
    isNes2,
  };
}

export async function computeShortRomHash(bytes) {
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < 6; i += 1) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    }
  } catch {
    // 非安全上下文（纯 HTTP）降级到 FNV-1a 64-bit 哈希
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] ^ (i & 0xff);
    h2 = Math.imul(h2, 0x27d4eb2d);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(4, '0').slice(0, 4)}`;
}

export class JsNesAdapter {
  constructor(canvasEl, options = {}) {
    this.canvas = canvasEl;
    this.canvas.width = SCREEN_W;
    this.canvas.height = SCREEN_H;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.imageData = this.ctx.createImageData(SCREEN_W, SCREEN_H);
    this.buf32 = new Uint32Array(this.imageData.data.buffer);
    this.buf32.fill(0xff000000);

    // 推流专用放大画布（2x 512x480 或 3x 768x720 最近邻放大）
    this.streamScale = options.streamScale || 2;
    this.streamCanvas = document.createElement('canvas');
    this.streamCanvas.width = SCREEN_W * this.streamScale;
    this.streamCanvas.height = SCREEN_H * this.streamScale;
    this.streamCtx = this.streamCanvas.getContext('2d', { alpha: false });
    this.streamCtx.imageSmoothingEnabled = false;

    this.onFpsUpdate = options.onFpsUpdate || (() => {});
    this.onAudioMode = options.onAudioMode || (() => {});
    this.onVisibilityPause = options.onVisibilityPause || (() => {});

    this.nes = null;
    this.platform = 'nes';
    this.fourScoreEnabled = Boolean(options.fourScore);
    this.romLoaded = false;
    this.romMeta = null;
    this.running = false;
    this.externalClock = false;
    this.paused = false;
    this.muted = Boolean(options.muted);
    this.streamingActive = false;
    this.swappedPorts = false;

    this.rafId = 0;
    this.standbyTimer = null;
    this.lastTickMs = 0;
    this.accumMs = 0;
    this.fpsFrames = 0;
    this.fpsLastCheck = performance.now();
    this.standbyPhase = 0;

    // 端口按键状态缓存（1P..4P，支持标准 2P 与 NES Four Score 4P 扩展）
    this.portMasks = {
      1: { btn: 0, turbo: 0 },
      2: { btn: 0, turbo: 0 },
      3: { btn: 0, turbo: 0 },
      4: { btn: 0, turbo: 0 },
    };
    this.seatMasks = [
      { btn: 0, turbo: 0 },
      { btn: 0, turbo: 0 },
      { btn: 0, turbo: 0 },
      { btn: 0, turbo: 0 },
    ];
    this.logicalMasks = {
      host: this.seatMasks[0],
      guest: this.seatMasks[1],
    };

    // 音频状态
    this.audioCtx = null;
    this.localGain = null;
    this.streamDest = null;
    this.workletNode = null;
    this.scriptNode = null;
    this.audioMode = 'pending';
    this.audioSampleRate = 44100;

    // Worklet 批处理队列（每 256 采样发送一次，降低 postMessage 频率）
    this.workletBatchSize = 256;
    this.workletL = new Float32Array(this.workletBatchSize);
    this.workletR = new Float32Array(this.workletBatchSize);
    this.workletPos = 0;

    // ScriptProcessor 降级环形缓冲区
    this.ringCap = 8192;
    this.ringMask = this.ringCap - 1;
    this.ringL = new Float32Array(this.ringCap);
    this.ringR = new Float32Array(this.ringCap);
    this.ringRead = 0;
    this.ringWrite = 0;
    this.ringLastL = 0;
    this.ringLastR = 0;

    this._boundVisibility = () => {
      if (!this.romLoaded || !this.running) return;
      if (document.hidden && this.streamingActive && !this.paused) {
        this.onVisibilityPause(true);
      } else if (!document.hidden && this.streamingActive) {
        this.lastTickMs = performance.now();
        this.accumMs = 0;
        this.onVisibilityPause(false);
      }
    };
    document.addEventListener('visibilitychange', this._boundVisibility);

    this._drawStandbyFrame();
  }

  async ensureAudio() {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      this.audioMode = 'unavailable';
      this.onAudioMode('unavailable');
      return;
    }

    const ctx = new AudioCtx();
    this.audioCtx = ctx;
    this.audioSampleRate = ctx.sampleRate || 44100;

    this.localGain = ctx.createGain();
    this.localGain.gain.value = this.muted ? 0 : 0.72;
    this.localGain.connect(ctx.destination);

    this.streamDest = ctx.createMediaStreamDestination();

    // 优先使用 AudioWorklet（HTTPS / localhost），纯 HTTP 自动降级 ScriptProcessorNode
    let usedWorklet = false;
    if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function') {
      try {
        const workletUrl = assetUrl('/js/modules/retro/nes-audio-worklet.js', window.location.origin);
        await ctx.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(ctx, 'nes-ring-audio', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        node.connect(this.localGain);
        node.connect(this.streamDest);
        this.workletNode = node;
        this.audioMode = 'worklet';
        usedWorklet = true;
      } catch {
        usedWorklet = false;
      }
    }

    if (!usedWorklet && typeof ctx.createScriptProcessor === 'function') {
      const node = ctx.createScriptProcessor(1024, 0, 2);
      node.onaudioprocess = (e) => {
        const outL = e.outputBuffer.getChannelData(0);
        const outR = e.outputBuffer.getChannelData(1);
        for (let i = 0; i < outL.length; i += 1) {
          if (this.ringRead !== this.ringWrite) {
            const l = this.ringL[this.ringRead];
            const r = this.ringR[this.ringRead];
            this.ringRead = (this.ringRead + 1) & this.ringMask;
            this.ringLastL = l;
            this.ringLastR = r;
            outL[i] = l;
            outR[i] = r;
          } else {
            this.ringLastL *= 0.92;
            this.ringLastR *= 0.92;
            outL[i] = this.ringLastL;
            outR[i] = this.ringLastR;
          }
        }
      };
      node.connect(this.localGain);
      node.connect(this.streamDest);
      this.scriptNode = node;
      this.audioMode = 'script-fallback';
    }

    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    this.onAudioMode(this.audioMode);
  }

  _pushAudioSample(left, right) {
    if (!this.audioCtx) return;
    if (this.workletNode) {
      this.workletL[this.workletPos] = left;
      this.workletR[this.workletPos] = right;
      this.workletPos += 1;
      if (this.workletPos >= this.workletBatchSize) {
        const sendL = this.workletL;
        const sendR = this.workletR;
        this.workletL = new Float32Array(this.workletBatchSize);
        this.workletR = new Float32Array(this.workletBatchSize);
        this.workletPos = 0;
        this.workletNode.port.postMessage(
          { type: 'samples', left: sendL, right: sendR },
          [sendL.buffer, sendR.buffer]
        );
      }
      return;
    }

    if (this.scriptNode) {
      const nextW = (this.ringWrite + 1) & this.ringMask;
      if (nextW === this.ringRead) {
        this.ringRead = (this.ringRead + 1) & this.ringMask;
      }
      this.ringL[this.ringWrite] = left;
      this.ringR[this.ringWrite] = right;
      this.ringWrite = nextW;
    }
  }

  _resetAudioBuffers() {
    this.workletPos = 0;
    this.ringRead = 0;
    this.ringWrite = 0;
    this.ringLastL = 0;
    this.ringLastR = 0;
    this.workletNode?.port.postMessage({ type: 'reset' });
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.localGain && this.audioCtx) {
      this.localGain.gain.setValueAtTime(this.muted ? 0 : 0.72, this.audioCtx.currentTime);
    }
  }

  setStreamScale(scale) {
    const clean = scale === 3 ? 3 : 2;
    if (clean === this.streamScale) return;
    this.streamScale = clean;
    this.streamCanvas.width = SCREEN_W * clean;
    this.streamCanvas.height = SCREEN_H * clean;
    this.streamCtx.imageSmoothingEnabled = false;
    this._blitToStreamCanvas();
  }

  async getCaptureStream() {
    await this.ensureAudio();
    this.streamingActive = true;
    this._blitToStreamCanvas();

    const videoStream = this.streamCanvas.captureStream(TARGET_FPS);
    const tracks = [...videoStream.getVideoTracks()];
    if (this.streamDest) {
      const audioTracks = this.streamDest.stream.getAudioTracks();
      if (audioTracks.length) tracks.push(audioTracks[0]);
    }

    // 尚未插卡时用低频待机动画持续刷新推流画布，让 P2 立刻看到连接成功画面
    if (!this.romLoaded) {
      this._startStandbyLoop();
    }
    return new MediaStream(tracks);
  }

  stopStreamingFlag() {
    this.streamingActive = false;
    this._stopStandbyLoop();
  }

  _startStandbyLoop() {
    if (this.standbyTimer || this.romLoaded) return;
    this.standbyTimer = setInterval(() => {
      if (this.romLoaded) {
        this._stopStandbyLoop();
        return;
      }
      this.standbyPhase = (this.standbyPhase + 1) % 60;
      this._drawStandbyFrame();
    }, 100);
  }

  _stopStandbyLoop() {
    if (this.standbyTimer) {
      clearInterval(this.standbyTimer);
      this.standbyTimer = null;
    }
  }

  _drawStandbyFrame() {
    const ctx = this.ctx;
    ctx.fillStyle = '#060812';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    // 像素网格底纹
    ctx.strokeStyle = 'rgba(0, 243, 255, 0.14)';
    ctx.lineWidth = 1;
    for (let x = 0; x < SCREEN_W; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, SCREEN_H);
      ctx.stroke();
    }
    for (let y = 0; y < SCREEN_H; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(SCREEN_W, y + 0.5);
      ctx.stroke();
    }

    // 扫描光带
    const scanY = (this.standbyPhase * 4) % SCREEN_H;
    ctx.fillStyle = 'rgba(0, 243, 255, 0.10)';
    ctx.fillRect(0, scanY, SCREEN_W, 12);

    ctx.strokeStyle = '#00f3ff';
    ctx.strokeRect(18.5, 62.5, SCREEN_W - 37, 114);

    ctx.fillStyle = '#00f3ff';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('NEON RETRO POD // FC', SCREEN_W / 2, 102);

    ctx.fillStyle = '#fcee0a';
    ctx.font = '11px monospace';
    ctx.fillText('INSERT .NES CARTRIDGE', SCREEN_W / 2, 128);

    ctx.fillStyle = this.standbyPhase % 16 < 8 ? '#ff2a6d' : '#7dd3fc';
    ctx.font = '10px monospace';
    ctx.fillText('WAITING FOR HOST SIGNAL...', SCREEN_W / 2, 152);

    this._blitToStreamCanvas();
  }

  _blitToStreamCanvas() {
    if (!this.streamCtx) return;
    this.streamCtx.imageSmoothingEnabled = false;
    this.streamCtx.drawImage(
      this.canvas,
      0,
      0,
      SCREEN_W,
      SCREEN_H,
      0,
      0,
      this.streamCanvas.width,
      this.streamCanvas.height
    );
  }

  async loadRom(arrayBufferOrUint8, displayName = '未命名卡带') {
    const bytes = arrayBufferOrUint8 instanceof Uint8Array
      ? arrayBufferOrUint8
      : new Uint8Array(arrayBufferOrUint8);
    const info = parseInesHeader(bytes);
    if (!info.supported) {
      throw new Error(
        `当前 ROM 使用了暂不支持的 ${info.mapperName}（纯 JS NES 核心支持 21 种主流 Mapper，如 NROM/MMC1/UxROM/CNROM/MMC3/MMC5）。建议更换标准日版或美版 .nes ROM。`
      );
    }

    await this.ensureAudio();
    this._stopStandbyLoop();
    this._resetAudioBuffers();

    const hashShort = await computeShortRomHash(bytes);
    const cleanName = String(displayName || '未命名卡带')
      .replace(/\.nes$/i, '')
      .trim()
      .slice(0, 64) || '未命名卡带';

    this.nes = new NES({
      sampleRate: this.audioSampleRate,
      emulateSound: true,
      onFrame: (frameBuffer) => {
        const b32 = this.buf32;
        for (let i = 0; i < SCREEN_W * SCREEN_H; i += 1) {
          b32[i] = 0xff000000 | frameBuffer[i];
        }
        this.ctx.putImageData(this.imageData, 0, 0);
        if (this.streamingActive) {
          this._blitToStreamCanvas();
        }
      },
      onAudioSample: (l, r) => {
        this._pushAudioSample(l, r);
      },
    });

    this.nes.loadROM(bytes);
    this._installFourScoreSupport();
    this.portMasks = {
      1: { btn: 0, turbo: 0 },
      2: { btn: 0, turbo: 0 },
      3: { btn: 0, turbo: 0 },
      4: { btn: 0, turbo: 0 },
    };
    this._syncLogicalInputsToPorts();

    this.romLoaded = true;
    this.paused = false;
    this.romMeta = {
      name: cleanName,
      mapper: info.mapperName,
      hashShort,
      prgKb: info.prgKb,
      chrKb: info.chrKb,
    };

    this.start();
    return this.romMeta;
  }

  start() {
    if (!this.romLoaded || this.running) return;
    this.running = true;
    this.paused = false;
    this.lastTickMs = performance.now();
    this.accumMs = 0;
    this.fpsFrames = 0;
    this.fpsLastCheck = performance.now();

    const loop = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(loop);

      if (this.paused || this.externalClock || !this.nes) {
        this.lastTickMs = now;
        this.accumMs = 0;
        return;
      }

      const dt = Math.min(Math.max(now - this.lastTickMs, 0), 100);
      this.lastTickMs = now;
      this.accumMs += dt;

      let steps = 0;
      while (this.accumMs >= FRAME_MS && steps < 2) {
        try {
          this.nes.frame();
        } catch (err) {
          console.error('[RetroEngine] frame error:', err);
          this.paused = true;
          break;
        }
        this.accumMs -= FRAME_MS;
        steps += 1;
        this.fpsFrames += 1;
      }
      if (this.accumMs > FRAME_MS * 2) {
        this.accumMs = 0;
      }

      if (now - this.fpsLastCheck >= 1000) {
        const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastCheck));
        this.fpsFrames = 0;
        this.fpsLastCheck = now;
        this.onFpsUpdate(fps);
      }
    };

    this.rafId = requestAnimationFrame(loop);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      this._resetAudioBuffers();
    } else {
      this.lastTickMs = performance.now();
      this.accumMs = 0;
    }
  }

  _installFourScoreSupport() {
    if (!this.nes || !this.nes.mmap) return;
    if (!this.nes.controllers[3]) this.nes.controllers[3] = new Controller();
    if (!this.nes.controllers[4]) this.nes.controllers[4] = new Controller();
    const mmap = this.nes.mmap;
    if (mmap._neonFourScoreHooked) return;
    const origJoy1 = mmap.joy1Read.bind(mmap);
    const origJoy2 = mmap.joy2Read.bind(mmap);
    const adapter = this;

    // 标准 NES Four Score 24-bit 移位协议：
    // $4016: 0..7=1P, 8..15=3P, 16..23=0x10 (MSB优先)
    // $4017: 0..7=2P, 8..15=4P, 16..23=0x20 (MSB优先)
    mmap.joy1Read = function () {
      if (!adapter.fourScoreEnabled) return origJoy1();
      this._syncJoypadOutput();
      if (this.joypadOutputBit0) return this.nes.controllers[1].state[0];
      const idx = this.joy1StrobeState;
      let val = 1;
      if (idx < 8) val = this.nes.controllers[1].state[idx];
      else if (idx < 16) val = this.nes.controllers[3].state[idx - 8];
      else if (idx < 24) val = (0x10 >> (23 - idx)) & 1;
      if (this.joy1StrobeState < 24) this.joy1StrobeState += 1;
      return val;
    };

    mmap.joy2Read = function () {
      if (!adapter.fourScoreEnabled) return origJoy2();
      this._syncJoypadOutput();
      if (this.joypadOutputBit0) return this.nes.controllers[2].state[0];
      const idx = this.joy2StrobeState;
      let val = 1;
      if (idx < 8) val = this.nes.controllers[2].state[idx];
      else if (idx < 16) val = this.nes.controllers[4].state[idx - 8];
      else if (idx < 24) val = (0x20 >> (23 - idx)) & 1;
      if (this.joy2StrobeState < 24) this.joy2StrobeState += 1;
      return val;
    };

    mmap._neonFourScoreHooked = true;
  }

  setFourScore(enabled) {
    this.fourScoreEnabled = Boolean(enabled);
    if (this.nes) {
      this._installFourScoreSupport();
    }
  }

  reset() {
    if (!this.nes || !this.romLoaded) return;
    this._resetAudioBuffers();
    this.nes.reset();
    this._installFourScoreSupport();
    this.portMasks = {
      1: { btn: 0, turbo: 0 },
      2: { btn: 0, turbo: 0 },
      3: { btn: 0, turbo: 0 },
      4: { btn: 0, turbo: 0 },
    };
    this._syncLogicalInputsToPorts();
  }

  setSwappedPorts(swapped) {
    this.swappedPorts = Boolean(swapped);
    this._syncLogicalInputsToPorts();
  }

  setSeatInput(seatIdx, btnMask, turboMask = 0) {
    const idx = Number(seatIdx);
    if (idx < 0 || idx > 3) return;
    this.seatMasks[idx].btn = btnMask & 0xff;
    this.seatMasks[idx].turbo = turboMask & 0x03;
    this._syncLogicalInputsToPorts();
  }

  clearSeatInput(seatIdx) {
    this.setSeatInput(seatIdx, 0, 0);
  }

  setHostInput(btnMask, turboMask = 0) {
    this.setSeatInput(0, btnMask, turboMask);
  }

  setGuestInput(btnMask, turboMask = 0) {
    this.setSeatInput(1, btnMask, turboMask);
  }

  clearGuestInput() {
    this.clearSeatInput(1);
    this.clearSeatInput(2);
    this.clearSeatInput(3);
  }

  _syncLogicalInputsToPorts() {
    const p1Src = this.swappedPorts ? this.seatMasks[1] : this.seatMasks[0];
    const p2Src = this.swappedPorts ? this.seatMasks[0] : this.seatMasks[1];
    this._applyPortMask(1, p1Src.btn, p1Src.turbo);
    this._applyPortMask(2, p2Src.btn, p2Src.turbo);
    this._applyPortMask(3, this.seatMasks[2].btn, this.seatMasks[2].turbo);
    this._applyPortMask(4, this.seatMasks[3].btn, this.seatMasks[3].turbo);
  }

  _applyPortMask(port, btnMask, turboMask) {
    const prev = this.portMasks[port];
    if (!this.nes || !this.romLoaded) {
      prev.btn = btnMask;
      prev.turbo = turboMask;
      return;
    }
    const diffBtn = prev.btn ^ btnMask;
    if (diffBtn) {
      for (const [bit, jsnesBtn] of MASK_TO_JSNES) {
        if (diffBtn & bit) {
          if (btnMask & bit) this.nes.buttonDown(port, jsnesBtn);
          else this.nes.buttonUp(port, jsnesBtn);
        }
      }
      prev.btn = btnMask;
    }
    const diffTurbo = prev.turbo ^ turboMask;
    if (diffTurbo) {
      for (const [bit, jsnesBtn] of TURBO_TO_JSNES) {
        if (diffTurbo & bit) {
          if (turboMask & bit) this.nes.buttonDown(port, jsnesBtn);
          else this.nes.buttonUp(port, jsnesBtn);
        }
      }
      prev.turbo = turboMask;
    }
  }

  setExternalClock(enabled) {
    this.externalClock = Boolean(enabled);
    if (!this.externalClock) {
      this.lastTickMs = performance.now();
      this.accumMs = 0;
    }
  }

  /**
   * 帧同步（Lockstep）专用：按确定性双端输入严格推进 1 帧
   */
  stepDeterministicFrame(hostBtn, hostTurbo, guestBtn, guestTurbo) {
    if (!this.nes || !this.romLoaded) return false;
    this.logicalMasks.host.btn = hostBtn & 0xff;
    this.logicalMasks.host.turbo = hostTurbo & 0x03;
    this.logicalMasks.guest.btn = guestBtn & 0xff;
    this.logicalMasks.guest.turbo = guestTurbo & 0x03;
    this._syncLogicalInputsToPorts();
    this.nes.frame();
    this.fpsFrames += 1;
    const now = performance.now();
    if (now - this.fpsLastCheck >= 1000) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastCheck));
      this.fpsFrames = 0;
      this.fpsLastCheck = now;
      this.onFpsUpdate(fps);
    }
    return true;
  }

  /**
   * 轻量状态校验和（FNV-1a over 2KB NES WRAM + CPU 寄存器），用于帧同步防漂移检测
   */
  computeStateChecksum() {
    if (!this.nes || !this.nes.cpu) return 0;
    const mem = this.nes.cpu.mem;
    let h = 0x811c9dc5;
    for (let i = 0; i < 2048; i += 1) {
      h ^= mem[i] & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    const regs = [
      this.nes.cpu.REG_PC & 0xffff,
      this.nes.cpu.REG_ACC & 0xff,
      this.nes.cpu.REG_X & 0xff,
      this.nes.cpu.REG_Y & 0xff,
      this.nes.cpu.REG_SP & 0xff,
    ];
    for (const r of regs) {
      h ^= r & 0xff;
      h = Math.imul(h, 0x01000193);
      h ^= (r >> 8) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  saveState() {
    if (!this.nes || !this.romLoaded) return null;
    return {
      romHash: this.romMeta?.hashShort || '',
      romName: this.romMeta?.name || '',
      savedAt: Date.now(),
      snapshot: this.nes.toJSON(),
    };
  }

  loadState(stateObj) {
    if (!this.nes || !this.romLoaded || !stateObj?.snapshot) return false;
    if (stateObj.romHash && this.romMeta?.hashShort && stateObj.romHash !== this.romMeta.hashShort) {
      throw new Error('该存档属于另一张卡带，请先加载对应 ROM');
    }
    this._resetAudioBuffers();
    this.nes.fromJSON(stateObj.snapshot);
    return true;
  }

  destroy() {
    this.running = false;
    this.streamingActive = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this._stopStandbyLoop();
    document.removeEventListener('visibilitychange', this._boundVisibility);
    try {
      this.workletNode?.disconnect();
      this.scriptNode?.disconnect();
      this.localGain?.disconnect();
      this.audioCtx?.close();
    } catch {
      // ignore
    }
    this.workletNode = null;
    this.scriptNode = null;
    this.localGain = null;
    this.streamDest = null;
    this.audioCtx = null;
    this.nes = null;
  }
}
