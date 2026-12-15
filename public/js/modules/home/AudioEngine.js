/**
 * CyberAudioEngine — 纯前端零外部依赖 Web Audio API 科幻音效合成器
 * 严格遵守浏览器自动播放策略：首次用户交互后惰性解锁 AudioContext，受顶部静音开关全局控制
 */
export class CyberAudioEngine {
  constructor() {
    const saved = localStorage.getItem('cyber_sfx_enabled');
    this.enabled = saved === null ? true : saved === 'on';
    this.ctx = null;
    this.master = null;
    this.analyser = null;
    this.freqBuf = null;
    this.lastHoverAt = 0;
    this.lastKeyAt = 0;
    this._unlockBound = () => this._ensureContext();

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this._unlockBound, { passive: true });
      window.addEventListener('keydown', this._unlockBound, { passive: true });
    }
  }

  _ensureContext() {
    if (!this.enabled) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.28;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.72;
      this.freqBuf = new Uint8Array(this.analyser.frequencyBinCount);

      this.master.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(next) {
    this.enabled = Boolean(next);
    localStorage.setItem('cyber_sfx_enabled', this.enabled ? 'on' : 'off');
    if (this.enabled) {
      this._ensureContext();
      this.playConfirmTick();
    }
    return this.enabled;
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  /**
   * 为顶部 HUD 迷你频谱柱提供 0..1 的律动幅度（音频激活时融合真实频谱，静音/空闲时平滑模拟呼吸律动）
   */
  sampleSpectrum(barCount = 10, ts = performance.now(), isOverdrive = false) {
    const out = new Array(barCount);
    let hasLiveEnergy = false;

    if (this.enabled && this.analyser && this.freqBuf && this.ctx?.state === 'running') {
      this.analyser.getByteFrequencyData(this.freqBuf);
      for (let i = 0; i < this.freqBuf.length; i++) {
        if (this.freqBuf[i] > 6) {
          hasLiveEnergy = true;
          break;
        }
      }
    }

    const speed = isOverdrive ? 0.0068 : 0.0038;
    for (let i = 0; i < barCount; i++) {
      const sim =
        0.22 +
        0.28 * Math.sin(ts * speed + i * 0.78) +
        0.18 * Math.cos(ts * speed * 1.63 - i * 1.15);
      if (hasLiveEnergy) {
        const idx = Math.min(this.freqBuf.length - 1, Math.floor((i / barCount) * 14) + 1);
        const live = this.freqBuf[idx] / 255;
        out[i] = Math.min(1, Math.max(0.14, sim * 0.35 + live * 0.85));
      } else {
        out[i] = Math.min(0.92, Math.max(0.14, sim * (isOverdrive ? 1.25 : 0.85)));
      }
    }
    return out;
  }

  /** 按钮 / 卡片 Hover 微弱高频科幻滴答声 */
  playHover() {
    if (!this.enabled) return;
    const now = performance.now();
    if (now - this.lastHoverAt < 52) return;
    this.lastHoverAt = now;

    const ctx = this._ensureContext();
    if (!ctx || ctx.state !== 'running') return;

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2350, t);
    osc.frequency.exponentialRampToValueAtTime(1450, t + 0.022);

    gain.gain.setValueAtTime(0.032, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.025);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.026);
  }

  /** 开启音效时的清脆确认微音 */
  playConfirmTick() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(1760, t + 0.07);
    gain.gain.setValueAtTime(0.11, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.09);
  }

  /** 终端打字时的清脆机械按键声 */
  playKeystroke() {
    if (!this.enabled) return;
    const now = performance.now();
    if (now - this.lastKeyAt < 22) return;
    this.lastKeyAt = now;

    const ctx = this._ensureContext();
    if (!ctx || ctx.state !== 'running') return;

    const t = ctx.currentTime;
    // 短促高频瞬态模拟机械轴段落感
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    const pitchJitter = 920 + Math.random() * 180;
    osc.frequency.setValueAtTime(pitchJitter, t);
    osc.frequency.exponentialRampToValueAtTime(280, t + 0.024);

    filter.type = 'bandpass';
    filter.frequency.value = 1400;
    filter.Q.value = 1.6;

    gain.gain.setValueAtTime(0.095, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.028);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.03);
  }

  /** 待办勾选时的青色激光划除音效 */
  playLaserCheck() {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1150, t);
    osc.frequency.exponentialRampToValueAtTime(2650, t + 0.09);
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.125);
  }

  /** 切换 OVERDRIVE 黑墙超频模式时的低频充能 / 警报嗡鸣 */
  playOverdrive(isOverdriveOn = true) {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const t = ctx.currentTime;
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    o1.type = 'sawtooth';
    o2.type = 'square';

    if (isOverdriveOn) {
      o1.frequency.setValueAtTime(58, t);
      o1.frequency.exponentialRampToValueAtTime(195, t + 0.28);
      o2.frequency.setValueAtTime(116, t);
      o2.frequency.exponentialRampToValueAtTime(390, t + 0.28);
      lp.frequency.setValueAtTime(240, t);
      lp.frequency.exponentialRampToValueAtTime(1600, t + 0.26);
    } else {
      o1.frequency.setValueAtTime(175, t);
      o1.frequency.exponentialRampToValueAtTime(55, t + 0.24);
      o2.frequency.setValueAtTime(350, t);
      o2.frequency.exponentialRampToValueAtTime(110, t + 0.24);
      lp.frequency.setValueAtTime(1200, t);
      lp.frequency.exponentialRampToValueAtTime(210, t + 0.24);
    }
    lp.type = 'lowpass';
    lp.Q.value = 4.2;

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.18, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);

    o1.connect(lp);
    o2.connect(lp);
    lp.connect(gain);
    gain.connect(this.master);

    o1.start(t);
    o2.start(t);
    o1.stop(t + 0.35);
    o2.stop(t + 0.35);
  }

  /** 掷骰大成功 (1-5)：清脆科幻泛音和弦 */
  playCriticalSuccess() {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    const base = ctx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = base + idx * 0.042;
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.12, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.36);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(start);
      osc.stop(start + 0.38);
    });
  }

  /** 掷骰大失败 (96-100) / 自毁拦截：低沉失谐双音警告 */
  playFumble() {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const base = ctx.currentTime;
    [0, 0.18].forEach((offset) => {
      const t = base + offset;
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      o1.type = 'sawtooth';
      o2.type = 'sawtooth';
      o1.frequency.setValueAtTime(118, t);
      o1.frequency.linearRampToValueAtTime(92, t + 0.15);
      o2.frequency.setValueAtTime(125, t);
      o2.frequency.linearRampToValueAtTime(98, t + 0.15);

      lp.type = 'lowpass';
      lp.frequency.value = 620;

      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

      o1.connect(lp);
      o2.connect(lp);
      lp.connect(gain);
      gain.connect(this.master);
      o1.start(t);
      o2.start(t);
      o1.stop(t + 0.17);
      o2.stop(t + 0.17);
    });
  }

  destroy() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this._unlockBound);
      window.removeEventListener('keydown', this._unlockBound);
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export const cyberAudio = new CyberAudioEngine();
