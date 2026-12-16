/**
 * CyberBackground — 高性能 60fps 交互式 3D 赛博空间背景组件
 * 包含：
 * 1. 底部透视流动霓虹地平线网格（随鼠标产生 3D 视差偏移，OVERDRIVE 模式流速翻倍）
 * 2. 多层 Z 景深悬浮发光粒子与动态神经网络连线（鼠标引力吸附 + 近核排斥）
 * 3. 点击页面空白处触发扩散霓虹脉冲波与粒子爆裂
 * 4. 完整 destroy() 生命周期清理，杜绝内存与句柄泄漏
 */
export class CyberBackground {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext('2d') || null;
    this.enabled = localStorage.getItem('cyber_fx') !== 'off';
    this.paused = false;
    this.overdrive = false;
    this.dimmedForWorkView = false;
    this.rafId = null;

    this.width = 0;
    this.height = 0;
    this.gridOffset = 0;
    this.nodes = [];
    this.ripples = [];
    this.bursts = [];

    this.mouse = { x: -9999, y: -9999, normX: 0, normY: 0, active: false };

    this._onResize = () => this.resize();
    this._onMouseMove = (e) => {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      this.mouse.normX = (e.clientX / Math.max(1, this.width) - 0.5) * 2;
      this.mouse.normY = (e.clientY / Math.max(1, this.height) - 0.5) * 2;
      this.mouse.active = true;
    };
    this._onMouseLeave = () => {
      this.mouse.active = false;
      this.mouse.x = -9999;
      this.mouse.y = -9999;
    };
    this._onClick = (e) => {
      if (e.button !== 0 || !this.enabled || this.paused) return;
      // 仅在点击页面空白背景区域时触发脉冲波，不干扰卡片/按钮/终端输入
      const interactive = e.target.closest(
        'button, a, input, textarea, select, label, .deck-card, .cyber-card, .cyber-terminal, .modal-panel, .cyber-header, .mobile-tab-bar'
      );
      if (interactive) return;
      this.spawnPulse(e.clientX, e.clientY);
    };
    this._drawFrame = (ts) => this.render(ts);
  }

  mount() {
    if (!this.canvas || !this.ctx) return this;
    this.resize();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('mousemove', this._onMouseMove, { passive: true });
    window.addEventListener('mouseleave', this._onMouseLeave);
    document.addEventListener('mousedown', this._onClick);
    this.start();
    return this;
  }

  resize() {
    if (!this.canvas) return;
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = this.width;
    this.canvas.height = this.height;

    const count = this.width < 768 ? 22 : 46;
    this.nodes = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * this.width,
      y: Math.random() * this.height * 0.85,
      z: 0.45 + Math.random() * 1.15, // 3D 视差深度因子
      vx: (Math.random() - 0.5) * 0.48,
      vy: (Math.random() - 0.5) * 0.42,
      secondary: i % 4 === 0,
      r: 1.1 + Math.random() * 1.7,
    }));
  }

  spawnPulse(x, y) {
    this.ripples.push({ x, y, r: 6, maxR: 175, alpha: 0.92 });
    const sparkCount = 16;
    for (let i = 0; i < sparkCount; i++) {
      const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.25;
      const speed = 2.1 + Math.random() * 3.8;
      this.bursts.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 1,
        decay: 0.024 + Math.random() * 0.016,
        secondary: i % 3 === 0,
      });
    }
  }

  setOverdrive(active) {
    this.overdrive = Boolean(active);
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    localStorage.setItem('cyber_fx', this.enabled ? 'on' : 'off');
    if (this.canvas) {
      this.canvas.style.opacity = this.enabled ? (this.dimmedForWorkView ? '0.25' : '1') : '0';
    }
    if (this.enabled && !this.paused && !this.rafId) {
      this.start();
    }
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (this.enabled && !this.rafId) {
      this.start();
    }
  }

  setRouteView(view) {
    // 个人主页与跑团保持完整 3D 赛博空间沉浸感；纯文字工作台自动适度降噪
    this.dimmedForWorkView = ['todos', 'sparks', 'chat'].includes(view);
    if (this.canvas) {
      this.canvas.style.opacity = !this.enabled ? '0' : this.dimmedForWorkView ? '0.28' : '1';
    }
  }

  start() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame(this._drawFrame);
  }

  render() {
    if (!this.ctx || !this.canvas) return;
    if (!this.enabled) {
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.rafId = null;
      return;
    }
    if (this.paused) {
      this.rafId = null;
      return;
    }

    this.rafId = requestAnimationFrame(this._drawFrame);
    if (document.hidden) return;

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const primaryHex = this.overdrive ? '#FF003C' : '#00F3FF';
    const secondaryHex = this.overdrive ? '#FCEE0A' : '#FF00FF';
    const primaryRgb = this.overdrive ? '255, 0, 60' : '0, 243, 255';
    const secondaryRgb = this.overdrive ? '252, 238, 10' : '255, 0, 255';
    const speedMul = this.overdrive ? 2.25 : 1;

    /* ---------- 1. 底部 3D 透视流动霓虹网格地平线 ---------- */
    const horizonY = h * 0.66 + (this.mouse.active ? -this.mouse.normY * 14 : 0);
    const vpX = w * 0.5 + (this.mouse.active ? -this.mouse.normX * 38 : 0);
    const gridH = h - horizonY;

    if (gridH > 30) {
      // 地平线微光雾带
      const glow = ctx.createLinearGradient(0, horizonY - 22, 0, horizonY + 65);
      glow.addColorStop(0, 'rgba(0, 0, 0, 0)');
      glow.addColorStop(0.38, `rgba(${primaryRgb}, ${this.overdrive ? 0.18 : 0.11})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, horizonY - 22, w, 88);

      ctx.lineWidth = 1;
      // 纵向透视辐射线
      const cols = w < 768 ? 10 : 18;
      const spreadBottom = w * 1.9;
      for (let i = -cols / 2; i <= cols / 2; i++) {
        const ratio = i / (cols / 2);
        const bottomX = vpX + ratio * spreadBottom * 0.62;
        const topX = vpX + ratio * (w * 0.09);
        const edgeFade = 1 - Math.abs(ratio) * 0.55;
        ctx.strokeStyle = `rgba(${primaryRgb}, ${(this.overdrive ? 0.24 : 0.15) * edgeFade})`;
        ctx.beginPath();
        ctx.moveTo(topX, horizonY);
        ctx.lineTo(bottomX, h);
        ctx.stroke();
      }

      // 横向向前流动透视线（指数深度映射营造真实 3D 前进感）
      this.gridOffset = (this.gridOffset + 0.0065 * speedMul) % 1;
      const rows = 10;
      for (let r = 0; r < rows; r++) {
        const t = (r + this.gridOffset) / rows;
        const depthY = horizonY + Math.pow(t, 2.2) * gridH;
        const alpha = Math.min(0.36, Math.pow(t, 1.45) * (this.overdrive ? 0.38 : 0.24));
        ctx.strokeStyle = `rgba(${primaryRgb}, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(0, depthY);
        ctx.lineTo(w, depthY);
        ctx.stroke();
      }
    }

    /* ---------- 2. 空间悬浮神经网络粒子（视差 + 鼠标引力吸附/近核排斥） ---------- */
    const parallaxX = this.mouse.active ? -this.mouse.normX * 22 : 0;
    const parallaxY = this.mouse.active ? -this.mouse.normY * 16 : 0;

    const projected = new Array(this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      n.x += n.vx * speedMul * n.z;
      n.y += n.vy * speedMul * n.z;

      if (n.x < -20) n.x = w + 20;
      else if (n.x > w + 20) n.x = -20;
      if (n.y < -20) n.y = h + 20;
      else if (n.y > h + 20) n.y = -20;

      let px = n.x + parallaxX * n.z;
      let py = n.y + parallaxY * n.z;

      if (this.mouse.active) {
        const dx = this.mouse.x - px;
        const dy = this.mouse.y - py;
        const dist = Math.hypot(dx, dy);
        if (dist > 0 && dist < 52) {
          // 近核排斥防堆积
          const repel = ((52 - dist) / 52) * 1.1;
          n.x -= (dx / dist) * repel;
          n.y -= (dy / dist) * repel;
        } else if (dist >= 52 && dist < 190) {
          // 中距引力吸附
          const pull = ((190 - dist) / 190) * 0.42;
          n.x += (dx / dist) * pull;
          n.y += (dy / dist) * pull;
        }
        px = n.x + parallaxX * n.z;
        py = n.y + parallaxY * n.z;
      }

      projected[i] = { x: px, y: py, z: n.z, r: n.r * (0.75 + n.z * 0.35), secondary: n.secondary };
    }

    for (let i = 0; i < projected.length; i++) {
      const a = projected[i];
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fillStyle = a.secondary ? secondaryHex : primaryHex;
      ctx.globalAlpha = Math.min(0.85, 0.35 + a.z * 0.28);
      ctx.fill();

      for (let j = i + 1; j < projected.length; j++) {
        const b = projected[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < 135) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = a.secondary ? `rgba(${secondaryRgb}, 1)` : `rgba(${primaryRgb}, 1)`;
          ctx.globalAlpha = (1 - dist / 135) * 0.22;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    /* ---------- 3. 点击扩散霓虹脉冲波 & 粒子爆裂 ---------- */
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += 4.6 * (this.overdrive ? 1.3 : 1);
      rp.alpha *= 0.94;
      if (rp.r >= rp.maxR || rp.alpha < 0.03) {
        this.ripples.splice(i, 1);
        continue;
      }
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${primaryRgb}, ${rp.alpha})`;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r * 0.62, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${secondaryRgb}, ${rp.alpha * 0.65})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.x += b.vx;
      b.y += b.vy;
      b.vx *= 0.94;
      b.vy *= 0.94;
      b.life -= b.decay;
      if (b.life <= 0) {
        this.bursts.splice(i, 1);
        continue;
      }
      ctx.beginPath();
      ctx.arc(b.x, b.y, 2.1 * b.life + 0.6, 0, Math.PI * 2);
      ctx.fillStyle = b.secondary ? secondaryHex : primaryHex;
      ctx.globalAlpha = b.life;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  destroy() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mouseleave', this._onMouseLeave);
    document.removeEventListener('mousedown', this._onClick);
  }
}
