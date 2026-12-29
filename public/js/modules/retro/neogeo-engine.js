/* ==========================================================================
   NEON RETRO // Phase 2 街机 Neo Geo 模拟器适配器 (FbNeoAdapter)
   - 基于自托管单线程 @mantou/fbneo (fbneo-neogeo.wasm, 2.08 MB, 无 SharedArrayBuffer)
   - 支持纯 HTTP 与 HTTPS 运行，原生支持《合金弹头 1/2/X/3/4/5》《拳皇 97/98》等 Neo Geo MVS .zip
   - neogeo.zip BIOS 仅缓存在用户浏览器本地 IndexedDB，绝不上传服务器
   - 与 JsNesAdapter 实现统一接口，无缝复用 WebRTC 60fps 像素推流、音频、存档与双人手柄
   ========================================================================== */

import { assetUrl } from '../../api.js';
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
  NEOGEO_KNOWN_TITLES,
} from './state.js';
import { computeShortRomHash } from './nes-engine.js';

const BIOS_DB_NAME = 'neon_retro_bios_v1';
const BIOS_STORE_NAME = 'bios';
const BIOS_KEY_NEOGEO = 'neogeo.zip';
const INT16_MAX = 32767;
const TARGET_FPS = 60;
const FRAME_MS = 1000 / TARGET_FPS;

// FBNeo SDL2 12-bit 街机位掩码（与 @mantou/fbneo inp_sdl2.cpp 完全一致）
const INP_LEFT = 1 << 0;
const INP_RIGHT = 1 << 1;
const INP_UP = 1 << 2;
const INP_DOWN = 1 << 3;
const INP_START = 1 << 4;
const INP_SELECT = 1 << 5; // Coin (投币)
const INP_B1 = 1 << 6; // A (射击/轻拳)
const INP_B2 = 1 << 7; // B (跳跃/轻脚)
const INP_B3 = 1 << 8; // C (手雷/重拳)
const INP_B4 = 1 << 9; // D (特殊/重脚)

function mapRetroMaskToFbNeo(btnMask, extraMask) {
  let state = 0;
  if (btnMask & BTN_LEFT) state |= INP_LEFT;
  if (btnMask & BTN_RIGHT) state |= INP_RIGHT;
  if (btnMask & BTN_UP) state |= INP_UP;
  if (btnMask & BTN_DOWN) state |= INP_DOWN;
  if (btnMask & BTN_START) state |= INP_START;
  if (btnMask & BTN_SELECT) state |= INP_SELECT;
  if (btnMask & BTN_A) state |= INP_B1;
  if (btnMask & BTN_B) state |= INP_B2;
  if (extraMask & TURBO_A) state |= INP_B3;
  if (extraMask & TURBO_B) state |= INP_B4;
  return state;
}

export function isZipBuffer(bytes) {
  return bytes instanceof Uint8Array && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function openBiosDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('浏览器不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(BIOS_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BIOS_STORE_NAME)) {
        db.createObjectStore(BIOS_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地 BIOS 缓存'));
  });
}

export async function loadCachedNeoGeoBios() {
  try {
    const db = await openBiosDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(BIOS_STORE_NAME, 'readonly');
      const req = tx.objectStore(BIOS_STORE_NAME).get(BIOS_KEY_NEOGEO);
      req.onsuccess = () => {
        const val = req.result;
        if (val?.bytes instanceof Uint8Array && isZipBuffer(val.bytes)) {
          resolve(val);
        } else if (val?.bytes instanceof ArrayBuffer) {
          resolve({ ...val, bytes: new Uint8Array(val.bytes) });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveCachedNeoGeoBios(bytes, fileName = 'neogeo.zip') {
  if (!isZipBuffer(bytes)) {
    throw new Error('neogeo.zip 不是有效的 ZIP 压缩包');
  }
  const db = await openBiosDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BIOS_STORE_NAME, 'readwrite');
    tx.objectStore(BIOS_STORE_NAME).put(
      { bytes, name: String(fileName || 'neogeo.zip').slice(0, 64), savedAt: Date.now() },
      BIOS_KEY_NEOGEO
    );
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('缓存 neogeo.zip 失败'));
  });
}

export async function clearCachedNeoGeoBios() {
  try {
    const db = await openBiosDb();
    await new Promise((resolve) => {
      const tx = db.transaction(BIOS_STORE_NAME, 'readwrite');
      tx.objectStore(BIOS_STORE_NAME).delete(BIOS_KEY_NEOGEO);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export class FbNeoAdapter {
  constructor(canvasEl, options = {}) {
    this.platform = 'neogeo';
    this.canvas = canvasEl;
    this.width = 304;
    this.height = 224;
    this.vidBits = 32;
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.imageData = this.ctx.createImageData(this.width, this.height);

    this.streamScale = options.streamScale || 2;
    this.streamCanvas = document.createElement('canvas');
    this.streamCanvas.width = this.width * this.streamScale;
    this.streamCanvas.height = this.height * this.streamScale;
    this.streamCtx = this.streamCanvas.getContext('2d', { alpha: false });
    this.streamCtx.imageSmoothingEnabled = false;

    this.onFpsUpdate = options.onFpsUpdate || (() => {});
    this.onAudioMode = options.onAudioMode || (() => {});
    this.onVisibilityPause = options.onVisibilityPause || (() => {});

    this.mod = null;
    this.romShortName = '';
    this.statePath = '';
    this.romLoaded = false;
    this.romMeta = null;
    this.running = false;
    this.paused = false;
    this.muted = Boolean(options.muted);
    this.streamingActive = false;
    this.swappedPorts = false;

    this.rafId = 0;
    this.standbyTimer = null;
    this.standbyPhase = 0;
    this.lastTickMs = 0;
    this.accumMs = 0;
    this.fpsFrames = 0;
    this.fpsLastCheck = performance.now();

    this.logicalMasks = {
      host: { btn: 0, turbo: 0 },
      guest: { btn: 0, turbo: 0 },
    };

    // 音频状态（FBNeo 固定输出 44100Hz 立体声 Int16）
    this.audioCtx = null;
    this.localGain = null;
    this.streamDest = null;
    this.workletNode = null;
    this.scriptNode = null;
    this.audioMode = 'pending';

    this.ringCap = 16384;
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

    let ctx;
    try {
      ctx = new AudioCtx({ sampleRate: 44100 });
    } catch {
      ctx = new AudioCtx();
    }
    this.audioCtx = ctx;

    this.localGain = ctx.createGain();
    this.localGain.gain.value = this.muted ? 0 : 0.72;
    this.localGain.connect(ctx.destination);
    this.streamDest = ctx.createMediaStreamDestination();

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

  _pushPcmInterleaved(int16Arr) {
    if (!this.audioCtx || !int16Arr || int16Arr.length < 2) return;
    const frames = Math.floor(int16Arr.length / 2);
    if (this.workletNode) {
      const l = new Float32Array(frames);
      const r = new Float32Array(frames);
      for (let i = 0; i < frames; i += 1) {
        l[i] = int16Arr[i * 2] / INT16_MAX;
        r[i] = int16Arr[i * 2 + 1] / INT16_MAX;
      }
      this.workletNode.port.postMessage({ type: 'samples', left: l, right: r }, [l.buffer, r.buffer]);
      return;
    }

    if (this.scriptNode) {
      for (let i = 0; i < frames; i += 1) {
        const nextW = (this.ringWrite + 1) & this.ringMask;
        if (nextW === this.ringRead) {
          this.ringRead = (this.ringRead + 1) & this.ringMask;
        }
        this.ringL[this.ringWrite] = int16Arr[i * 2] / INT16_MAX;
        this.ringR[this.ringWrite] = int16Arr[i * 2 + 1] / INT16_MAX;
        this.ringWrite = nextW;
      }
    }
  }

  _resetAudioBuffers() {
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
    this.streamCanvas.width = this.width * clean;
    this.streamCanvas.height = this.height * clean;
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
    const w = this.width;
    const h = this.height;
    const ctx = this.ctx;
    ctx.fillStyle = '#09060e';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255, 42, 109, 0.16)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
      ctx.stroke();
    }

    ctx.strokeStyle = '#ff2a6d';
    ctx.strokeRect(20.5, 56.5, w - 41, 112);

    ctx.fillStyle = '#fcee0a';
    ctx.font = 'bold 15px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('NEON ARCADE // NEO GEO MVS', w / 2, 92);

    ctx.fillStyle = '#00f3ff';
    ctx.font = '11px monospace';
    ctx.fillText('INSERT neogeo.zip + mslug.zip', w / 2, 118);

    ctx.fillStyle = this.standbyPhase % 16 < 8 ? '#ff2a6d' : '#f8fafc';
    ctx.font = '10px monospace';
    ctx.fillText('FBNEO SINGLE-THREAD WASM READY', w / 2, 144);

    this._blitToStreamCanvas();
  }

  _blitToStreamCanvas() {
    if (!this.streamCtx) return;
    this.streamCtx.imageSmoothingEnabled = false;
    this.streamCtx.drawImage(
      this.canvas,
      0,
      0,
      this.width,
      this.height,
      0,
      0,
      this.streamCanvas.width,
      this.streamCanvas.height
    );
  }

  _resizeCanvas(w, h) {
    if (w <= 0 || h <= 0) return;
    if (this.width === w && this.height === h) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.imageData = this.ctx.createImageData(w, h);
    this.streamCanvas.width = w * this.streamScale;
    this.streamCanvas.height = h * this.streamScale;
    this.streamCtx.imageSmoothingEnabled = false;
  }

  async loadRom(romBytesInput, fileName = 'mslug.zip', biosBytesInput = null) {
    const romBytes = romBytesInput instanceof Uint8Array ? romBytesInput : new Uint8Array(romBytesInput);
    if (!isZipBuffer(romBytes)) {
      throw new Error('Neo Geo 街机卡带必须是标准 FBNeo .zip 压缩包（例如 mslug.zip / kof97.zip）');
    }

    let biosBytes = biosBytesInput
      ? (biosBytesInput instanceof Uint8Array ? biosBytesInput : new Uint8Array(biosBytesInput))
      : null;
    if (!biosBytes) {
      const cached = await loadCachedNeoGeoBios();
      biosBytes = cached?.bytes || null;
    }

    const shortName = String(fileName || '')
      .replace(/\.zip$/i, '')
      .trim()
      .toLowerCase();
    if (!shortName || shortName === 'neogeo') {
      throw new Error('请拖入具体游戏 ROM（例如 mslug.zip），neogeo.zip 仅作为 BIOS 底座');
    }

    await this.ensureAudio();
    this._stopStandbyLoop();
    this._resetAudioBuffers();

    // 每次切换 Neo Geo ROM 重建干净的 Emscripten 实例，避免旧状态残留
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }

    const fbneoJsUrl = assetUrl('/vendor/fbneo/fbneo-neogeo.js', window.location.origin);
    const fbneoWasmUrl = assetUrl('/vendor/fbneo/fbneo-neogeo.wasm', window.location.origin);
    const { default: initFbNeo } = await import(fbneoJsUrl);

    const missingFiles = [];
    let resolvedProps = false;
    let resolveProps;
    const propsPromise = new Promise((res) => {
      resolveProps = res;
    });

    const mod = await initFbNeo({
      locateFile: (p, prefix) => {
        if (String(p).endsWith('.wasm')) return fbneoWasmUrl;
        return prefix + p;
      },
      print: () => {},
      printErr: () => {},
      setRomProps: (w, h, _rotate, _flipped, vidBits) => {
        this.vidBits = vidBits || 32;
        this._resizeCanvas(w || 304, h || 224);
        if (!resolvedProps) {
          resolvedProps = true;
          resolveProps(true);
        }
      },
      setVisibleSize: () => {},
      setAspectRatio: () => {},
      audioCallback: (soundPtr, length) => {
        if (!this.mod || !length) return;
        const pcm = new Int16Array(this.mod.HEAP16.buffer, soundPtr, length);
        this._pushPcmInterleaved(pcm);
      },
      drawScreen: (vidImagePtr) => {
        if (!this.mod) return;
        const pixelCount = this.width * this.height;
        const dst = this.imageData.data;
        if (this.vidBits === 16) {
          const b = new Uint8Array(this.mod.HEAP8.buffer, vidImagePtr, pixelCount << 1);
          let idx = 0;
          for (let i = 0; i < pixelCount; i += 1) {
            const off = i << 1;
            const color = ((b[off + 1] << 8) & 0xff00) | (b[off] & 0xff);
            dst[idx++] = ((color >> 11) & 0x1f) << 3;
            dst[idx++] = ((color >> 5) & 0x3f) << 2;
            dst[idx++] = (color & 0x1f) << 3;
            dst[idx++] = 255;
          }
        } else {
          const b = new Uint8Array(this.mod.HEAP8.buffer, vidImagePtr, pixelCount << 2);
          let idx = 0;
          for (let i = 0; i < pixelCount; i += 1) {
            const off = i << 2;
            dst[idx++] = b[off + 2];
            dst[idx++] = b[off + 1];
            dst[idx++] = b[off];
            dst[idx++] = 255;
          }
        }
        this.ctx.putImageData(this.imageData, 0, 0);
        if (this.streamingActive) {
          this._blitToStreamCanvas();
        }
      },
      addFile: (namePtr, _type, ret) => {
        if (ret !== 0 && mod?.UTF8ToString) {
          try {
            missingFiles.push(mod.UTF8ToString(namePtr));
          } catch {
            // ignore
          }
        }
      },
      addInput: () => {},
      addArchive: () => {},
    });

    this.mod = mod;
    try {
      mod.FS.mkdir('roms');
    } catch {
      // already exists
    }
    if (biosBytes) {
      mod.FS.writeFile('roms/neogeo.zip', biosBytes);
    }
    mod.FS.writeFile(`roms/${shortName}.zip`, romBytes);

    this.romShortName = shortName;
    this.statePath = `/libsdl/fbneo/states/${shortName}.fs.all`;
    const startMain = mod.cwrap('startMain', 'number', ['string']);
    startMain(shortName);

    await Promise.race([
      propsPromise,
      new Promise((r) => setTimeout(r, 1800)),
    ]);

    if (missingFiles.length > 0) {
      const biosMissing = missingFiles.some((f) => /sm1|sfix|sp-|000-lo|uni-bios/i.test(f));
      if (biosMissing && !biosBytes) {
        throw new Error(
          `缺少 Neo Geo BIOS（neogeo.zip）！请先拖入本地 neogeo.zip（浏览器会自动缓存到本地，之后只需拖游戏包）`
        );
      }
      if (biosMissing) {
        throw new Error(
          `当前 neogeo.zip BIOS 缺少关键芯片文件（${missingFiles.slice(0, 4).join(', ')}），请更换标准 FBNeo 版 neogeo.zip`
        );
      }
      throw new Error(
        `游戏 ROM (${shortName}.zip) 与 FBNeo 版本不匹配或缺失文件：${missingFiles.slice(0, 4).join(', ')}（如为克隆版请同时确保对应主版/FBNeo ROM 集完整）`
      );
    }

    const hashShort = await computeShortRomHash(romBytes);
    const friendlyTitle = NEOGEO_KNOWN_TITLES[shortName] || `Neo Geo · ${shortName.toUpperCase()}`;

    this.romLoaded = true;
    this.paused = false;
    this.romMeta = {
      name: friendlyTitle,
      mapper: `NEO GEO MVS (${this.width}×${this.height})`,
      hashShort,
    };

    this._syncLogicalInputsToPorts();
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

      if (this.paused || !this.mod) {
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
          this.mod._collectGameInputs();
          this.mod._doLoop();
        } catch (err) {
          console.error('[FbNeoAdapter] frame error:', err);
          this.paused = true;
          break;
        }
        this.accumMs -= FRAME_MS;
        steps += 1;
        this.fpsFrames += 1;
      }
      if (this.accumMs > FRAME_MS * 2) this.accumMs = 0;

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
    if (this.paused) this._resetAudioBuffers();
    else {
      this.lastTickMs = performance.now();
      this.accumMs = 0;
    }
  }

  reset() {
    if (!this.mod || !this.romLoaded || !this.romShortName) return;
    this._resetAudioBuffers();
    try {
      this.mod.cwrap('startMain', 'number', ['string'])(this.romShortName);
    } catch {
      // ignore
    }
  }

  setSwappedPorts(swapped) {
    this.swappedPorts = Boolean(swapped);
    this._syncLogicalInputsToPorts();
  }

  setSeatInput(seatIdx, btnMask, extraMask = 0) {
    if (seatIdx === 0) this.setHostInput(btnMask, extraMask);
    else if (seatIdx === 1) this.setGuestInput(btnMask, extraMask);
  }

  clearSeatInput(seatIdx) {
    if (seatIdx === 1) this.clearGuestInput();
  }

  setHostInput(btnMask, extraMask = 0) {
    this.logicalMasks.host.btn = btnMask & 0xff;
    this.logicalMasks.host.turbo = extraMask & 0x0f;
    this._syncLogicalInputsToPorts();
  }

  setGuestInput(btnMask, extraMask = 0) {
    this.logicalMasks.guest.btn = btnMask & 0xff;
    this.logicalMasks.guest.turbo = extraMask & 0x0f;
    this._syncLogicalInputsToPorts();
  }

  clearGuestInput() {
    this.setGuestInput(0, 0);
  }

  _syncLogicalInputsToPorts() {
    if (!this.mod || !this.romLoaded) return;
    const p1Src = this.swappedPorts ? this.logicalMasks.guest : this.logicalMasks.host;
    const p2Src = this.swappedPorts ? this.logicalMasks.host : this.logicalMasks.guest;
    this.mod._setEmInput(0, mapRetroMaskToFbNeo(p1Src.btn, p1Src.turbo), 0, 0, 0, 0);
    this.mod._setEmInput(1, mapRetroMaskToFbNeo(p2Src.btn, p2Src.turbo), 0, 0, 0, 0);
  }

  saveState() {
    if (!this.mod || !this.romLoaded || !this.statePath) return null;
    this.mod._saveAllState(1);
    const bytes = this.mod.FS.readFile(this.statePath);
    return {
      romHash: this.romMeta?.hashShort || '',
      romName: this.romMeta?.name || '',
      savedAt: Date.now(),
      snapshotBytes: new Uint8Array(bytes),
    };
  }

  loadState(stateObj) {
    if (!this.mod || !this.romLoaded || !stateObj?.snapshotBytes) return false;
    if (stateObj.romHash && this.romMeta?.hashShort && stateObj.romHash !== this.romMeta.hashShort) {
      throw new Error('该存档属于另一张街机 ROM');
    }
    this._resetAudioBuffers();
    this.mod.FS.writeFile(this.statePath, stateObj.snapshotBytes);
    this.mod._saveAllState(0);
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
    this.mod = null;
  }
}
