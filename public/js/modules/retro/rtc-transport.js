/* ==========================================================================
   NEON RETRO POD // WebRTC 双通道传输层（Host Offerer <-> Guest Answerer）
   - MediaStream: 60fps 像素放大视频流 + 立体声音频流（可动态调码率）
   - DataChannel 'input': ordered=false, maxRetransmits=0（5 字节全量位掩码 + 50ms 心跳 + 500ms 卡键清零）
   - DataChannel 'ctrl':  ordered=true（2s RTT 探测 / 插卡状态 / 快捷气泡）
   - 50ms ICE 候选批合并发送 + 断线 4s 自动 ICE Restart
   ========================================================================== */

const INPUT_PACKET_TYPE = 0x01;
const ICE_FLUSH_INTERVAL_MS = 50;
const INPUT_HEARTBEAT_MS = 50;
const INPUT_WATCHDOG_MS = 500;
const PING_INTERVAL_MS = 2000;
const STATS_INTERVAL_MS = 2000;

export class RetroRtcTransport {
  constructor(options) {
    this.role = options.role; // 'host' | 'guest'
    this.syncMode = options.syncMode || 'stream'; // 'stream' | 'lockstep'
    this.iceServers = options.iceServers || [];
    this.sendSignal = options.sendSignal; // async (kind, payload) => void
    this.getLocalMask = options.getLocalMask || (() => ({ btn: 0, turbo: 0 }));
    this.onRemoteInput = options.onRemoteInput || (() => {});
    this.onLockstepPacket = options.onLockstepPacket || (() => {});
    this.onRemoteStream = options.onRemoteStream || (() => {});
    this.onCtrlMessage = options.onCtrlMessage || (() => {});
    this.onStats = options.onStats || (() => {});
    this.onStateChange = options.onStateChange || (() => {});
    this.maxBitrate = options.maxBitrate || 1_500_000;

    this.pc = null;
    this.videoSender = null;
    this.inputDc = null;
    this.ctrlDc = null;
    this.destroyed = false;

    this.pendingIceSend = [];
    this.iceFlushTimer = null;
    this.pendingRemoteIce = [];
    this.remoteDescSet = false;

    this.inputSeq = 0;
    this.lastRemoteSeq = -1;
    this.lastRemoteInputAt = 0;
    this.inputHeartbeatTimer = null;
    this.inputWatchdogTimer = null;
    this.pingTimer = null;
    this.statsTimer = null;
    this.restartTimer = null;
    this.lastBytesSnapshot = null;
    this.latestRttMs = null;
  }

  _ensurePc() {
    if (this.pc) return this.pc;
    if (typeof window.RTCPeerConnection !== 'function') {
      throw new Error('当前浏览器不支持 WebRTC（RTCPeerConnection 不可用）');
    }

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 2,
    });
    this.pc = pc;

    pc.onicecandidate = (e) => {
      if (this.destroyed || !e.candidate) return;
      this.pendingIceSend.push(e.candidate.toJSON());
      if (!this.iceFlushTimer) {
        this.iceFlushTimer = setTimeout(() => this._flushIceCandidates(), ICE_FLUSH_INTERVAL_MS);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      const state = pc.iceConnectionState;
      this.onStateChange(state);

      if (state === 'connected' || state === 'completed') {
        this._clearRestartTimer();
      } else if (state === 'disconnected' && this.role === 'host') {
        this._scheduleIceRestart(4000);
      } else if (state === 'failed' && this.role === 'host') {
        this._scheduleIceRestart(800);
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      if (pc.connectionState === 'connected') {
        this._clearRestartTimer();
        this.onStateChange('connected');
      } else if (pc.connectionState === 'failed') {
        this.onStateChange('failed');
        if (this.role === 'host') this._scheduleIceRestart(1000);
      }
    };

    if (this.role === 'guest') {
      pc.ontrack = (e) => {
        if (this.destroyed) return;
        const stream = e.streams?.[0] || new MediaStream([e.track]);
        this.onRemoteStream(stream);
      };
      pc.ondatachannel = (e) => {
        if (this.destroyed) return;
        if (e.channel.label === 'input') {
          this._setupInputChannel(e.channel);
        } else if (e.channel.label === 'ctrl') {
          this._setupCtrlChannel(e.channel);
        }
      };
    }

    this._startStatsPolling();
    return pc;
  }

  async startAsHost(mediaStream = null) {
    if (this.destroyed) return;
    const pc = this._ensurePc();

    // 仅画面推流模式挂载音视频轨道；帧同步模式零视频轨道，纯 DataChannel 极速握手
    if (this.syncMode === 'stream' && mediaStream) {
      for (const track of mediaStream.getTracks()) {
        const sender = pc.addTrack(track, mediaStream);
        if (track.kind === 'video') {
          this.videoSender = sender;
        }
      }
      await this.setMaxBitrate(this.maxBitrate);
    }

    const inputDc = pc.createDataChannel('input', {
      ordered: false,
      maxRetransmits: 0,
    });
    inputDc.binaryType = 'arraybuffer';
    this._setupInputChannel(inputDc);

    const ctrlDc = pc.createDataChannel('ctrl', { ordered: true });
    this._setupCtrlChannel(ctrlDc);

    await this._createAndSendOffer(false);
  }

  async _createAndSendOffer(iceRestart = false) {
    if (this.destroyed || !this.pc) return;
    const offer = await this.pc.createOffer({ iceRestart });
    await this.pc.setLocalDescription(offer);
    this.onStateChange(iceRestart ? 'reconnecting' : 'connecting');
    await this.sendSignal(iceRestart ? 'ice_restart' : 'offer', {
      type: offer.type,
      sdp: offer.sdp,
    });
  }

  async triggerIceRestart() {
    if (this.destroyed || this.role !== 'host' || !this.pc) return;
    this._clearRestartTimer();
    try {
      await this._createAndSendOffer(true);
    } catch (err) {
      console.warn('[RetroRTC] ICE restart failed:', err);
    }
  }

  _scheduleIceRestart(delayMs) {
    if (this.restartTimer || this.destroyed) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.destroyed || !this.pc) return;
      const st = this.pc.iceConnectionState;
      if (st === 'disconnected' || st === 'failed') {
        this.triggerIceRestart();
      }
    }, delayMs);
  }

  _clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  async handleSignal(kind, payload) {
    if (this.destroyed) return;
    const pc = this._ensurePc();

    if (kind === 'offer' || kind === 'ice_restart') {
      if (this.role !== 'guest') return;
      await pc.setRemoteDescription(new RTCSessionDescription(payload));
      this.remoteDescSet = true;
      await this._drainPendingRemoteIce();

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.onStateChange('connecting');
      await this.sendSignal('answer', {
        type: answer.type,
        sdp: answer.sdp,
      });
      return;
    }

    if (kind === 'answer') {
      if (this.role !== 'host') return;
      if (pc.signalingState !== 'have-local-offer') return;
      await pc.setRemoteDescription(new RTCSessionDescription(payload));
      this.remoteDescSet = true;
      await this._drainPendingRemoteIce();
      return;
    }

    if (kind === 'ice') {
      const list = Array.isArray(payload) ? payload : [payload];
      for (const cand of list) {
        if (!cand || !cand.candidate) continue;
        if (!this.remoteDescSet) {
          this.pendingRemoteIce.push(cand);
        } else {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      }
    }
  }

  async _drainPendingRemoteIce() {
    if (!this.pc || !this.remoteDescSet) return;
    const queued = this.pendingRemoteIce.splice(0);
    for (const cand of queued) {
      await this.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    }
  }

  async _flushIceCandidates() {
    this.iceFlushTimer = null;
    if (this.destroyed || !this.pendingIceSend.length) return;
    const batch = this.pendingIceSend.splice(0);
    try {
      await this.sendSignal('ice', batch);
    } catch {
      // 忽略瞬时信令异常
    }
  }

  async setMaxBitrate(bps) {
    this.maxBitrate = bps;
    if (!this.videoSender || typeof this.videoSender.getParameters !== 'function') return;
    try {
      const params = this.videoSender.getParameters();
      if (!params.encodings || !params.encodings.length) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = bps;
      params.encodings[0].maxFramerate = 60;
      params.degradationPreference = 'maintain-framerate';
      await this.videoSender.setParameters(params);
    } catch {
      // 部分旧浏览器不支持动态参数修改，静默降级
    }
  }

  _setupInputChannel(dc) {
    this.inputDc = dc;
    dc.binaryType = 'arraybuffer';

    // 帧同步模式：双端互发 0x02 冗余按键帧，无需 50ms 推流心跳
    if (this.syncMode === 'lockstep') {
      dc.onmessage = (e) => {
        if (!(e.data instanceof ArrayBuffer) || e.data.byteLength < 7) return;
        const view = new Uint8Array(e.data);
        if (view[0] === 0x02) {
          this.onLockstepPacket(view);
        }
      };
      return;
    }

    if (this.role === 'guest') {
      dc.onopen = () => {
        const cur = this.getLocalMask();
        this.sendInputMask(cur.btn, cur.turbo);
        if (!this.inputHeartbeatTimer) {
          this.inputHeartbeatTimer = setInterval(() => {
            const m = this.getLocalMask();
            this.sendInputMask(m.btn, m.turbo);
          }, INPUT_HEARTBEAT_MS);
        }
      };
      dc.onclose = () => {
        if (this.inputHeartbeatTimer) {
          clearInterval(this.inputHeartbeatTimer);
          this.inputHeartbeatTimer = null;
        }
      };
    } else {
      dc.onmessage = (e) => {
        if (!(e.data instanceof ArrayBuffer) || e.data.byteLength < 5) return;
        const view = new Uint8Array(e.data);
        if (view[0] !== INPUT_PACKET_TYPE) return;
        const seq = view[1] | (view[2] << 8);
        if (this.lastRemoteSeq >= 0) {
          const delta = (seq - this.lastRemoteSeq + 65536) & 0xffff;
          if (delta === 0 || delta > 32768) return; // 丢弃乱序旧包
        }
        this.lastRemoteSeq = seq;
        this.lastRemoteInputAt = performance.now();
        this.onRemoteInput(view[3], view[4]);
      };
      dc.onopen = () => {
        this.lastRemoteInputAt = performance.now();
        if (!this.inputWatchdogTimer) {
          this.inputWatchdogTimer = setInterval(() => {
            if (performance.now() - this.lastRemoteInputAt > INPUT_WATCHDOG_MS) {
              this.onRemoteInput(0, 0);
            }
          }, 150);
        }
      };
      dc.onclose = () => {
        this.onRemoteInput(0, 0);
        if (this.inputWatchdogTimer) {
          clearInterval(this.inputWatchdogTimer);
          this.inputWatchdogTimer = null;
        }
      };
    }
  }

  sendRawInputPacket(uint8Array) {
    if (!this.inputDc || this.inputDc.readyState !== 'open') return false;
    try {
      this.inputDc.send(uint8Array);
      return true;
    } catch {
      return false;
    }
  }

  sendInputMask(btnMask, turboMask = 0) {
    if (this.role !== 'guest' || !this.inputDc || this.inputDc.readyState !== 'open') return;
    this.inputSeq = (this.inputSeq + 1) & 0xffff;
    const pkt = new Uint8Array(5);
    pkt[0] = INPUT_PACKET_TYPE;
    pkt[1] = this.inputSeq & 0xff;
    pkt[2] = (this.inputSeq >> 8) & 0xff;
    pkt[3] = btnMask & 0xff;
    pkt[4] = turboMask & 0x03;
    try {
      this.inputDc.send(pkt);
    } catch {
      // 忽略暂不可写状态
    }
  }

  _setupCtrlChannel(dc) {
    this.ctrlDc = dc;
    dc.onopen = () => {
      this.onCtrlMessage({ type: '__ctrl_ready' });
      if (!this.pingTimer) {
        this.pingTimer = setInterval(() => {
          this.sendCtrl({ type: 'ping', t: performance.now() });
        }, PING_INTERVAL_MS);
      }
    };
    dc.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'ping') {
        this.sendCtrl({ type: 'pong', t: msg.t });
        return;
      }
      if (msg.type === 'pong' && typeof msg.t === 'number') {
        this.latestRttMs = Math.max(1, Math.round(performance.now() - msg.t));
        return;
      }
      this.onCtrlMessage(msg);
    };
    dc.onclose = () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
    };
  }

  sendCtrl(obj) {
    if (!this.ctrlDc || this.ctrlDc.readyState !== 'open') return false;
    try {
      this.ctrlDc.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  _startStatsPolling() {
    if (this.statsTimer) return;
    this.statsTimer = setInterval(async () => {
      if (this.destroyed || !this.pc) return;
      try {
        const report = await this.pc.getStats();
        let candidateType = '';
        let rttMs = this.latestRttMs;
        let fps = 0;
        let bytes = 0;
        let ts = 0;
        const localCandidates = new Map();

        report.forEach((stat) => {
          if (stat.type === 'local-candidate') {
            localCandidates.set(stat.id, stat);
          }
        });

        report.forEach((stat) => {
          if (stat.type === 'candidate-pair' && (stat.nominated || stat.state === 'succeeded')) {
            if (typeof stat.currentRoundTripTime === 'number') {
              rttMs = Math.max(1, Math.round(stat.currentRoundTripTime * 1000));
            }
            const localCand = localCandidates.get(stat.localCandidateId);
            if (localCand?.candidateType) {
              candidateType = localCand.candidateType;
            }
          }
          if (this.syncMode === 'lockstep' && stat.type === 'data-channel') {
            bytes += (stat.bytesSent || 0) + (stat.bytesReceived || 0);
            ts = Math.max(ts, stat.timestamp || 0);
          }
          if (this.role === 'host' && stat.type === 'outbound-rtp' && stat.kind === 'video') {
            if (typeof stat.framesPerSecond === 'number') fps = Math.round(stat.framesPerSecond);
            bytes = stat.bytesSent || 0;
            ts = stat.timestamp || 0;
          }
          if (this.role === 'guest' && stat.type === 'inbound-rtp' && stat.kind === 'video') {
            if (typeof stat.framesPerSecond === 'number') fps = Math.round(stat.framesPerSecond);
            bytes = stat.bytesReceived || 0;
            ts = stat.timestamp || 0;
          }
        });

        let bitrateKbps = 0;
        if (bytes > 0 && ts > 0 && this.lastBytesSnapshot && ts > this.lastBytesSnapshot.ts) {
          const deltaBytes = bytes - this.lastBytesSnapshot.bytes;
          const deltaSec = (ts - this.lastBytesSnapshot.ts) / 1000;
          if (deltaBytes >= 0 && deltaSec > 0) {
            bitrateKbps = Math.round((deltaBytes * 8) / deltaSec / 1000);
          }
        }
        if (bytes > 0 && ts > 0) {
          this.lastBytesSnapshot = { bytes, ts };
        }

        this.onStats({
          iceState: this.pc.iceConnectionState,
          candidateType,
          rttMs,
          fps,
          bitrateKbps,
        });
      } catch {
        // ignore stats polling errors
      }
    }, STATS_INTERVAL_MS);
  }

  destroy() {
    this.destroyed = true;
    this._clearRestartTimer();
    if (this.iceFlushTimer) clearTimeout(this.iceFlushTimer);
    if (this.inputHeartbeatTimer) clearInterval(this.inputHeartbeatTimer);
    if (this.inputWatchdogTimer) clearInterval(this.inputWatchdogTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.iceFlushTimer = null;
    this.inputHeartbeatTimer = null;
    this.inputWatchdogTimer = null;
    this.pingTimer = null;
    this.statsTimer = null;

    if (this.role === 'host') {
      this.onRemoteInput(0, 0);
    }

    try {
      this.inputDc?.close();
      this.ctrlDc?.close();
      this.pc?.close();
    } catch {
      // ignore
    }
    this.inputDc = null;
    this.ctrlDc = null;
    this.videoSender = null;
    this.pc = null;
  }
}
