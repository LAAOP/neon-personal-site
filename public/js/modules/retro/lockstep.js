/* ==========================================================================
   NEON RETRO POD // Phase 2 FC/NES 确定性帧同步引擎 (Lockstep + 校验纠偏)
   - 每帧仅交换 6 字节按键状态（附带最近 4 帧冗余包防 UDP 丢包卡顿），带宽仅 ~4 KB/s
   - 支持可调输入缓冲延迟（默认 3 帧 = 50ms），P2 享受 100% 本地无损像素画面与零延迟音频
   - 每 180 帧校验 WRAM + CPU FNV-1a 哈希；发现不同步自动经 gzip 分片同步房主状态快照拉齐
   ========================================================================== */

export const LOCKSTEP_PACKET_TYPE = 0x02;
const REDUNDANCY_FRAMES = 4;
const CHECKSUM_INTERVAL_FRAMES = 180;
const SNAPSHOT_CHUNK_CHARS = 10_000;
const TARGET_FRAME_MS = 1000 / 60;

export function encodeLockstepPacket(entries) {
  const list = entries.slice(-REDUNDANCY_FRAMES);
  const pkt = new Uint8Array(2 + list.length * 5);
  pkt[0] = LOCKSTEP_PACKET_TYPE;
  pkt[1] = list.length & 0xff;
  let off = 2;
  for (const e of list) {
    const f = e.frame >>> 0;
    pkt[off] = f & 0xff;
    pkt[off + 1] = (f >> 8) & 0xff;
    pkt[off + 2] = (f >> 16) & 0xff;
    pkt[off + 3] = e.btn & 0xff;
    pkt[off + 4] = e.turbo & 0x03;
    off += 5;
  }
  return pkt;
}

export function decodeLockstepPacket(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 7 || bytes[0] !== LOCKSTEP_PACKET_TYPE) {
    return [];
  }
  const count = Math.min(bytes[1], Math.floor((bytes.length - 2) / 5));
  const out = [];
  let off = 2;
  for (let i = 0; i < count; i += 1) {
    const frame = bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
    const btn = bytes[off + 3];
    const turbo = bytes[off + 4] & 0x03;
    out.push({ frame, btn, turbo });
    off += 5;
  }
  return out;
}

async function compressTextToBase64(text) {
  const raw = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'function') {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(raw);
    writer.close();
    const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    return { encoding: 'gzip', b64: uint8ToBase64(compressed) };
  }
  return { encoding: 'raw', b64: uint8ToBase64(raw) };
}

async function decompressBase64ToText(b64, encoding) {
  const bytes = base64ToUint8(b64);
  if (encoding === 'gzip' && typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const raw = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    return new TextDecoder().decode(raw);
  }
  return new TextDecoder().decode(bytes);
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class RetroLockstepSession {
  constructor(options) {
    this.role = options.role; // 'host' | 'guest'
    this.engine = options.engine;
    this.inputDelay = Math.min(Math.max(Number(options.inputDelay) || 3, 1), 8);
    this.getLocalMask = options.getLocalMask || (() => ({ btn: 0, turbo: 0 }));
    this.sendInputPacket = options.sendInputPacket || (() => {});
    this.sendCtrl = options.sendCtrl || (() => false);
    this.onStats = options.onStats || (() => {});
    this.onResyncNotice = options.onResyncNotice || (() => {});

    this.currentFrame = 0;
    this.scheduledUpTo = -1;
    this.localInputs = new Map();
    this.remoteInputs = new Map();
    this.recentSent = [];
    this.localHashes = new Map();

    this.running = false;
    this.paused = false;
    this.rafId = 0;
    this.lastTickMs = 0;
    this.accumMs = 0;
    this.stallFrames = 0;
    this.resyncCount = 0;
    this.lastResyncReqAt = 0;
    this.sendingSnapshot = false;

    // 客机分片重组缓冲
    this.incomingSnap = null;

    this._seedNeutralFrames(0);
  }

  _seedNeutralFrames(baseFrame) {
    this.currentFrame = baseFrame;
    this.localInputs.clear();
    this.remoteInputs.clear();
    this.recentSent = [];
    this.localHashes.clear();
    for (let f = baseFrame; f < baseFrame + this.inputDelay; f += 1) {
      this.localInputs.set(f, { btn: 0, turbo: 0 });
      this.remoteInputs.set(f, { btn: 0, turbo: 0 });
    }
    this.scheduledUpTo = baseFrame + this.inputDelay - 1;
  }

  setInputDelay(delay) {
    const clean = Math.min(Math.max(Number(delay) || 3, 1), 8);
    this.inputDelay = clean;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.engine.setExternalClock(true);
    this.lastTickMs = performance.now();
    this.accumMs = 0;

    const tick = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);

      if (this.paused || !this.engine?.romLoaded) {
        this.lastTickMs = now;
        this.accumMs = 0;
        return;
      }

      const dt = Math.min(Math.max(now - this.lastTickMs, 0), 80);
      this.lastTickMs = now;
      this.accumMs += dt;

      let steps = 0;
      while (this.accumMs >= TARGET_FRAME_MS && steps < 2) {
        this.stepOnce();
        this.accumMs -= TARGET_FRAME_MS;
        steps += 1;
      }
      if (this.accumMs > TARGET_FRAME_MS * 2) this.accumMs = 0;
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * 单步推进逻辑（可在浏览器 RAF 驱动，也可在 Node 24 单元测试中直接同步驱动）
   */
  stepOnce() {
    if (!this.engine?.romLoaded || this.paused) return false;

    // 为 targetFrame = currentFrame + inputDelay 采样本地输入并发送冗余 UDP 包
    const targetFrame = this.currentFrame + this.inputDelay;
    while (this.scheduledUpTo < targetFrame) {
      const nextF = this.scheduledUpTo + 1;
      const mask = this.getLocalMask();
      const entry = { frame: nextF, btn: mask.btn & 0xff, turbo: mask.turbo & 0x03 };
      this.localInputs.set(nextF, { btn: entry.btn, turbo: entry.turbo });
      this.recentSent.push(entry);
      if (this.recentSent.length > REDUNDANCY_FRAMES) {
        this.recentSent.shift();
      }
      this.scheduledUpTo = nextF;
    }

    if (this.recentSent.length) {
      this.sendInputPacket(encodeLockstepPacket(this.recentSent));
    }

    const loc = this.localInputs.get(this.currentFrame);
    const rem = this.remoteInputs.get(this.currentFrame);
    if (!loc || !rem) {
      this.stallFrames += 1;
      if (this.stallFrames % 30 === 1) {
        this._emitStats();
      }
      return false;
    }

    const hostIn = this.role === 'host' ? loc : rem;
    const guestIn = this.role === 'host' ? rem : loc;
    this.engine.stepDeterministicFrame(hostIn.btn, hostIn.turbo, guestIn.btn, guestIn.turbo);

    this.localInputs.delete(this.currentFrame - 16);
    this.remoteInputs.delete(this.currentFrame - 16);
    this.currentFrame += 1;

    if (this.currentFrame > 0 && this.currentFrame % CHECKSUM_INTERVAL_FRAMES === 0) {
      const hash = this.engine.computeStateChecksum();
      if (this.role === 'host') {
        this.sendCtrl({ type: 'ls_hash', frame: this.currentFrame, hash });
      } else {
        this.localHashes.set(this.currentFrame, hash);
        if (this.localHashes.size > 10) {
          const oldest = this.localHashes.keys().next().value;
          this.localHashes.delete(oldest);
        }
      }
      this._emitStats();
    }
    return true;
  }

  handleRemoteInputPacket(bytes) {
    const entries = decodeLockstepPacket(bytes);
    for (const e of entries) {
      if (e.frame >= this.currentFrame - 4 && !this.remoteInputs.has(e.frame)) {
        this.remoteInputs.set(e.frame, { btn: e.btn, turbo: e.turbo });
      }
    }
  }

  async sendFullSnapshotSync(reason = 'resync') {
    if (this.role !== 'host' || this.sendingSnapshot || !this.engine?.romLoaded) return;
    this.sendingSnapshot = true;
    try {
      const snap = this.engine.saveState();
      if (!snap) return;
      const syncFrame = this.currentFrame;
      const jsonStr = JSON.stringify(snap);
      const { encoding, b64 } = await compressTextToBase64(jsonStr);
      const totalChunks = Math.ceil(b64.length / SNAPSHOT_CHUNK_CHARS);
      const snapId = `${syncFrame}_${Date.now()}`;

      this.sendCtrl({
        type: 'ls_snap_start',
        snapId,
        syncFrame,
        inputDelay: this.inputDelay,
        encoding,
        totalChunks,
        reason,
      });
      for (let i = 0; i < totalChunks; i += 1) {
        const chunk = b64.slice(i * SNAPSHOT_CHUNK_CHARS, (i + 1) * SNAPSHOT_CHUNK_CHARS);
        this.sendCtrl({ type: 'ls_snap_chunk', snapId, idx: i, data: chunk });
      }
      this.sendCtrl({ type: 'ls_snap_end', snapId, syncFrame });

      // 房主自身同步重设后续缓冲窗口，保证与客机在 syncFrame 完全一致起跑
      this._seedNeutralFrames(syncFrame);
      this.resyncCount += 1;
      this._emitStats();
    } finally {
      this.sendingSnapshot = false;
    }
  }

  async handleCtrlMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'ls_hash' && this.role === 'guest') {
      const localHash = this.localHashes.get(msg.frame);
      if (localHash !== undefined && localHash !== msg.hash) {
        const now = Date.now();
        if (now - this.lastResyncReqAt > 2500) {
          this.lastResyncReqAt = now;
          this.sendCtrl({ type: 'ls_resync_req', frame: msg.frame });
          this.onResyncNotice('检测到轻微状态漂移，正在向房主拉取压缩快照自动纠偏…');
        }
      }
      return true;
    }

    if (msg.type === 'ls_resync_req' && this.role === 'host') {
      await this.sendFullSnapshotSync('desync_fix');
      return true;
    }

    if (msg.type === 'ls_ready' && this.role === 'host') {
      // 客机加载完同款 ROM 后立即下发当前帧快照实现中途无缝加入
      await this.sendFullSnapshotSync('guest_join');
      return true;
    }

    if (msg.type === 'ls_snap_start' && this.role === 'guest') {
      this.incomingSnap = {
        snapId: msg.snapId,
        syncFrame: Number(msg.syncFrame) || 0,
        inputDelay: Number(msg.inputDelay) || this.inputDelay,
        encoding: msg.encoding || 'raw',
        totalChunks: Number(msg.totalChunks) || 0,
        chunks: new Array(Number(msg.totalChunks) || 0),
        received: 0,
      };
      return true;
    }

    if (msg.type === 'ls_snap_chunk' && this.role === 'guest') {
      if (!this.incomingSnap || this.incomingSnap.snapId !== msg.snapId) return true;
      if (msg.idx >= 0 && msg.idx < this.incomingSnap.totalChunks && this.incomingSnap.chunks[msg.idx] === undefined) {
        this.incomingSnap.chunks[msg.idx] = msg.data;
        this.incomingSnap.received += 1;
      }
      return true;
    }

    if (msg.type === 'ls_snap_end' && this.role === 'guest') {
      const cur = this.incomingSnap;
      this.incomingSnap = null;
      if (!cur || cur.snapId !== msg.snapId || cur.received !== cur.totalChunks) return true;
      try {
        const jsonStr = await decompressBase64ToText(cur.chunks.join(''), cur.encoding);
        const stateObj = JSON.parse(jsonStr);
        this.engine.loadState(stateObj);
        this.inputDelay = Math.min(Math.max(cur.inputDelay, 1), 8);
        this._seedNeutralFrames(cur.syncFrame);
        this.resyncCount += 1;
        this._emitStats();
        this.onResyncNotice('✅ 帧同步快照已拉齐，进入零压缩无损联机！');
      } catch (err) {
        console.warn('[RetroLockstep] snapshot restore failed:', err);
      }
      return true;
    }

    return false;
  }

  _emitStats() {
    this.onStats({
      frame: this.currentFrame,
      stallFrames: this.stallFrames,
      resyncCount: this.resyncCount,
    });
  }

  destroy() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.engine?.setExternalClock(false);
    this.localInputs.clear();
    this.remoteInputs.clear();
    this.recentSent = [];
    this.incomingSnap = null;
  }
}
