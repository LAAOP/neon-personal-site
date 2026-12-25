/**
 * NEON-NEKO // 可扩展赛博黑猫桌宠主引擎
 *
 * 特性：
 * - 插件化动作注册表、右键命令注册表、皮肤注册表（window.CyberPet）
 * - 待机多状态自主轮换（巡逻/洗脸/伸懒腰/打盹/扫描/敲代码/蹦迪/追激光/歪头）
 * - 鼠标眼球追踪、摸头呼噜检测、连点晕眩彩蛋、全屏自由拖拽（含速度倾斜与边界回弹）
 * - 自适应方向赛博右键菜单（动作点播 + 音乐/骰子/随机灵感/留言板联动 + 配色与收起）
 * - 自动避让全屏游戏（.arcade-player）与作品抽屉、尊重 [data-fx="low"] 与省电休眠
 */

import { escapeHtml } from '../../api.js';
import {
  BUILTIN_ACTIONS,
  BUILTIN_SKINS,
  ROUTE_GREETINGS,
  createBuiltinCommands,
} from './registry.js';
import { buildCyberCatSvg } from './svg.js';

const STORAGE_KEY = 'neon_cyber_pet_v1';
const PET_W = 108;
const PET_H = 102;
const MARGIN = 14;

let instance = null;

function prefersLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveState(patch) {
  const cur = loadSavedState();
  const next = { ...cur, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

function getViewportSafeBounds() {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const isMobile = vw <= 768;
  const scale = isMobile ? 0.8 : 1;
  const w = Math.round(PET_W * scale);
  const h = Math.round(PET_H * scale);
  const bottomPad = isMobile ? 76 : MARGIN;
  return {
    minX: MARGIN,
    maxX: Math.max(MARGIN, vw - w - MARGIN),
    minY: 64,
    maxY: Math.max(64, vh - h - bottomPad),
    w,
    h,
    isMobile,
  };
}

class CyberPetEngine {
  constructor(deps) {
    this.deps = deps;
    this.actions = new Map();
    this.commands = new Map();
    this.skins = new Map();

    for (const skin of BUILTIN_SKINS) this.skins.set(skin.id, skin);
    for (const act of BUILTIN_ACTIONS) this.actions.set(act.id, act);
    for (const cmd of createBuiltinCommands(deps)) this.commands.set(cmd.id, cmd);

    const saved = loadSavedState();
    const bounds = getViewportSafeBounds();
    this.x = typeof saved.x === 'number' ? clamp(saved.x, bounds.minX, bounds.maxX) : bounds.maxX - 18;
    this.y = typeof saved.y === 'number' ? clamp(saved.y, bounds.minY, bounds.maxY) : bounds.maxY - 6;
    this.facing = saved.facing === -1 ? -1 : 1; // 1 朝右，-1 朝左
    this.skinId = this.skins.has(saved.skinId) ? saved.skinId : 'theme';
    this.muted = Boolean(saved.muted);
    this.docked = Boolean(saved.docked);

    this.currentActionId = 'idle';
    this.actionEndTimer = null;
    this.idleSchedulerTimer = null;
    this.blinkTimer = null;
    this.bubbleTimer = null;
    this.patrolRaf = null;
    this.audioBeatRaf = null;
    this.lastRouteGreetAt = 0;
    this.lastInteractAt = Date.now();
    this.clickStreak = 0;
    this.clickResetTimer = null;

    // 拖拽与摸头追踪状态
    this.dragging = false;
    this.dragMoved = false;
    this.dragStartPtrX = 0;
    this.dragStartPtrY = 0;
    this.dragOriginX = 0;
    this.dragOriginY = 0;
    this.dragPrevX = 0;
    this.petStrokeCount = 0;
    this.petStrokeDir = 0;
    this.petStrokeLastX = 0;
    this.petStrokeLastAt = 0;
    this.menuOpen = false;
    this.suppressedByOverlay = false;

    this.root = null;
    this.stage = null;
    this.bubble = null;
    this.particlesEl = null;
    this.menuEl = null;
    this.dockBtn = null;
    this.overlayObserver = null;
  }

  mount() {
    this.createDom();
    this.applySkin();
    this.applyPosition();
    this.applyDockedUI();
    this.bindEvents();
    this.startBlinkLoop();
    this.scheduleNextIdleAction(9500);
    this.startOverlayObserver();
    this.startAudioBeatLoop();

    if (!this.docked && !this.muted) {
      setTimeout(() => {
        if (!this.docked && !this.suppressedByOverlay) {
          this.say('喵～ 赛博黑猫 UNIT-09 已上线！戳我、拎我或右键解锁更多动作 ✨', 4600);
        }
      }, 1500);
    }

    return this;
  }

  createDom() {
    const root = document.createElement('div');
    root.id = 'cyberPetRoot';
    root.className = 'cyber-pet-root';
    root.setAttribute('aria-label', '赛博黑猫桌面宠物');

    root.innerHTML = `
      <div class="cyber-pet-actor" id="cyberPetActor" role="button" tabindex="0" aria-label="赛博黑猫（点击互动、拖拽移动、右键打开菜单）" title="点击互动 · 拖拽移动 · 右键打开动作与联动菜单">
        <div class="cyber-pet-bubble" id="cyberPetBubble" role="status" aria-live="polite"></div>
        <div class="cyber-pet-particles" id="cyberPetParticles" aria-hidden="true"></div>
        <div class="cyber-pet-stage act-idle expr-normal acc-none" id="cyberPetStage">
          ${buildCyberCatSvg()}
        </div>
      </div>

      <button class="cyber-pet-dock-pill" id="cyberPetDockPill" type="button" title="唤出赛博黑猫">
        <span class="cyber-pet-dock-ears" aria-hidden="true">🐱</span>
        <span>NEKO</span>
      </button>

      <div class="cyber-pet-menu" id="cyberPetMenu" role="menu" aria-label="赛博黑猫动作与快捷菜单"></div>
    `;

    document.body.appendChild(root);
    this.root = root;
    this.actor = root.querySelector('#cyberPetActor');
    this.stage = root.querySelector('#cyberPetStage');
    this.bubble = root.querySelector('#cyberPetBubble');
    this.particlesEl = root.querySelector('#cyberPetParticles');
    this.menuEl = root.querySelector('#cyberPetMenu');
    this.dockBtn = root.querySelector('#cyberPetDockPill');
  }

  /* ==================== 公开扩展接口（供外部插件/未来功能调用） ==================== */
  registerAction(id, config) {
    if (!id || !config) return this;
    this.actions.set(id, {
      id,
      label: config.label || id,
      icon: config.icon || '✨',
      durationMs: config.durationMs ?? 3000,
      expression: config.expression || 'normal',
      bodyClass: config.bodyClass || 'act-jump',
      accessory: config.accessory || 'none',
      idleWeight: config.idleWeight ?? 1,
      showInMenu: config.showInMenu !== false,
      particles: config.particles || 'none',
      lines: Array.isArray(config.lines) ? config.lines : [],
      onStart: config.onStart || null,
      onEnd: config.onEnd || null,
    });
    return this;
  }

  registerCommand(id, config) {
    if (!id || !config || typeof config.run !== 'function') return this;
    this.commands.set(id, {
      id,
      group: config.group || 'link',
      icon: config.icon || '⚡',
      label: config.label || id,
      run: config.run,
    });
    return this;
  }

  registerSkin(id, config) {
    if (!id || !config) return this;
    this.skins.set(id, {
      id,
      label: config.label || id,
      accent: config.accent || '#00f0ff',
      accent2: config.accent2 || '#ff2a6d',
      collar: config.collar || '#fcee0a',
    });
    return this;
  }

  getCurrentSkin() {
    return this.skins.get(this.skinId) || BUILTIN_SKINS[0];
  }

  setSkin(skinId) {
    if (!this.skins.has(skinId)) return this.getCurrentSkin();
    this.skinId = skinId;
    saveState({ skinId });
    this.applySkin();
    return this.getCurrentSkin();
  }

  cycleSkin() {
    const list = [...this.skins.values()];
    const idx = list.findIndex((s) => s.id === this.skinId);
    const next = list[(idx + 1) % list.length];
    return this.setSkin(next.id);
  }

  isMuted() {
    return this.muted;
  }

  toggleMute() {
    this.muted = !this.muted;
    saveState({ muted: this.muted });
    if (this.muted) this.hideBubble();
    return this.muted;
  }

  setDocked(docked) {
    this.docked = Boolean(docked);
    saveState({ docked: this.docked });
    this.closeMenu();
    this.applyDockedUI();
    if (this.docked) {
      this.stopPatrol();
      this.hideBubble();
    } else {
      this.playAction('jump', { silentLine: true, durationMs: 1400 });
      this.say('喵！我回来继续陪你啦 ✨', 2800);
      this.scheduleNextIdleAction(9000);
    }
  }

  /* ==================== 样式与位置更新 ==================== */
  applySkin() {
    const skin = this.getCurrentSkin();
    if (!this.root) return;
    this.root.style.setProperty('--pet-accent', skin.accent);
    this.root.style.setProperty('--pet-accent2', skin.accent2);
    this.root.style.setProperty('--pet-collar', skin.collar);
  }

  applyPosition() {
    if (!this.actor) return;
    const bounds = getViewportSafeBounds();
    this.x = clamp(this.x, bounds.minX, bounds.maxX);
    this.y = clamp(this.y, bounds.minY, bounds.maxY);
    this.actor.style.transform = `translate3d(${Math.round(this.x)}px, ${Math.round(this.y)}px, 0)`;
    this.stage?.classList.toggle('is-flipped', this.facing === -1);
  }

  applyDockedUI() {
    if (!this.root) return;
    this.root.classList.toggle('is-docked', this.docked);
  }

  /* ==================== 气泡与粒子特效 ==================== */
  say(text, durationMs = 3400) {
    if (!this.bubble || this.muted || this.docked || this.suppressedByOverlay || !text) return;
    clearTimeout(this.bubbleTimer);
    this.bubble.textContent = String(text);
    // 贴近顶部时把气泡改为显示在下方，靠近左侧则右对齐防出屏
    const bounds = getViewportSafeBounds();
    this.bubble.classList.toggle('bubble-below', this.y < 115);
    this.bubble.classList.toggle('bubble-align-left', this.x < 160);
    this.bubble.classList.toggle('bubble-align-right', this.x > bounds.maxX - 90);
    this.bubble.classList.add('open');
    this.bubbleTimer = setTimeout(() => this.hideBubble(), durationMs);
  }

  hideBubble() {
    clearTimeout(this.bubbleTimer);
    this.bubble?.classList.remove('open');
  }

  spawnParticles(type) {
    if (!this.particlesEl || !type || type === 'none' || prefersLowFx()) return;
    const map = {
      hearts: ['💖', '✦', '💗'],
      stars: ['★', '✦', '⚡'],
      notes: ['♪', '♫', '♬'],
      code: ['0', '1', '{ }', '>_'],
      zzz: ['z', 'Z'],
      spark: ['⚡', '◈', '✦'],
    };
    const glyphs = map[type] || ['✦'];
    const count = type === 'code' ? 6 : 4;
    for (let i = 0; i < count; i++) {
      const span = document.createElement('span');
      span.className = `pet-particle p-${type}`;
      span.textContent = glyphs[i % glyphs.length];
      span.style.setProperty('--px', `${Math.round((Math.random() - 0.5) * 68)}px`);
      span.style.setProperty('--py', `${Math.round(-26 - Math.random() * 44)}px`);
      span.style.animationDelay = `${i * 110}ms`;
      this.particlesEl.appendChild(span);
      setTimeout(() => span.remove(), 1400 + i * 120);
    }
  }

  /* ==================== 动作状态机 ==================== */
  createActionContext() {
    return {
      engine: this,
      playAction: (id, opts) => this.playAction(id, opts),
      say: (text, ms) => this.say(text, ms),
      spawnParticles: (type) => this.spawnParticles(type),
      getCurrentSkin: () => this.getCurrentSkin(),
      cycleSkin: () => this.cycleSkin(),
      setSkin: (id) => this.setSkin(id),
      isMuted: () => this.isMuted(),
      toggleMute: () => this.toggleMute(),
      setDocked: (d) => this.setDocked(d),
    };
  }

  playAction(actionId, options = {}) {
    const action = this.actions.get(actionId) || this.actions.get('idle');
    if (!action || !this.stage) return;

    const prev = this.actions.get(this.currentActionId);
    if (prev && prev.id !== action.id && typeof prev.onEnd === 'function') {
      try {
        prev.onEnd(this.createActionContext());
      } catch {
        // ignore plugin hook errors
      }
    }

    clearTimeout(this.actionEndTimer);
    this.stopPatrol();

    this.currentActionId = action.id;
    this.stage.className = `cyber-pet-stage ${action.bodyClass} expr-${action.expression} acc-${action.accessory}${
      this.facing === -1 ? ' is-flipped' : ''
    }`;

    if (action.particles && action.particles !== 'none') {
      this.spawnParticles(action.particles);
    }

    if (!options.silentLine && action.lines?.length && !this.dragging) {
      const line = action.lines[Math.floor(Math.random() * action.lines.length)];
      this.say(line, Math.min(4200, Math.max(2600, action.durationMs || 3200)));
    }

    if (typeof action.onStart === 'function') {
      try {
        action.onStart(this.createActionContext());
      } catch {
        // ignore plugin hook errors
      }
    }

    if (action.id === 'patrol' && !prefersLowFx()) {
      this.startPatrol();
    }

    const dur = typeof options.durationMs === 'number' ? options.durationMs : action.durationMs;
    if (dur > 0) {
      this.actionEndTimer = setTimeout(() => {
        if (this.currentActionId === action.id && !this.dragging) {
          this.playAction('idle', { silentLine: true });
          this.scheduleNextIdleAction();
        }
      }, dur);
    }
  }

  startPatrol() {
    this.stopPatrol();
    const bounds = getViewportSafeBounds();
    // 巡逻时朝更宽阔的方向迈步
    if (this.x <= bounds.minX + 36) this.facing = 1;
    else if (this.x >= bounds.maxX - 36) this.facing = -1;
    else this.facing = Math.random() < 0.5 ? -1 : 1;

    let lastTs = performance.now();
    const step = (now) => {
      if (this.currentActionId !== 'patrol' || this.dragging || this.docked || document.hidden || this.menuOpen) {
        this.patrolRaf = null;
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const b = getViewportSafeBounds();
      this.x += this.facing * 44 * dt;
      if (this.x <= b.minX) {
        this.x = b.minX;
        this.facing = 1;
      } else if (this.x >= b.maxX) {
        this.x = b.maxX;
        this.facing = -1;
      }
      this.applyPosition();
      this.patrolRaf = requestAnimationFrame(step);
    };
    this.patrolRaf = requestAnimationFrame(step);
  }

  stopPatrol() {
    if (this.patrolRaf) {
      cancelAnimationFrame(this.patrolRaf);
      this.patrolRaf = null;
    }
  }

  scheduleNextIdleAction(customDelayMs = null) {
    clearTimeout(this.idleSchedulerTimer);
    const delay = customDelayMs ?? 11000 + Math.floor(Math.random() * 11000);
    this.idleSchedulerTimer = setTimeout(() => {
      if (
        this.docked ||
        this.dragging ||
        this.menuOpen ||
        this.suppressedByOverlay ||
        document.hidden ||
        this.currentActionId !== 'idle'
      ) {
        this.scheduleNextIdleAction(8000);
        return;
      }

      // 长时间无互动（> 60 秒）大概率趴下打盹
      const idleFor = Date.now() - this.lastInteractAt;
      if (idleFor > 60000 && Math.random() < 0.45) {
        this.playAction('sleep');
        return;
      }

      // 站点音景正在播放时，提高赛博蹦迪权重
      const musicOn = Boolean(this.deps.isAmbientPlaying?.());
      const pool = [];
      for (const act of this.actions.values()) {
        if (!act.idleWeight || act.idleWeight <= 0) continue;
        if (act.id === 'patrol' && prefersLowFx()) continue;
        const w = act.id === 'dance' && musicOn ? act.idleWeight * 3 : act.idleWeight;
        for (let i = 0; i < w; i++) pool.push(act.id);
      }

      if (!pool.length) return;
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      this.playAction(chosen);
    }, delay);
  }

  startBlinkLoop() {
    const tick = () => {
      const wait = 2600 + Math.floor(Math.random() * 3600);
      this.blinkTimer = setTimeout(() => {
        if (
          this.stage &&
          !this.docked &&
          !document.hidden &&
          this.currentActionId === 'idle' &&
          !prefersLowFx()
        ) {
          this.stage.classList.add('is-blinking');
          setTimeout(() => this.stage?.classList.remove('is-blinking'), 150);
        }
        tick();
      }, wait);
    };
    tick();
  }

  startAudioBeatLoop() {
    let lastTick = 0;
    const loop = (ts) => {
      if (
        ts - lastTick > 90 &&
        !this.docked &&
        !document.hidden &&
        !prefersLowFx() &&
        this.deps.isAmbientPlaying?.()
      ) {
        lastTick = ts;
        const bins = this.deps.sampleAmbientEnergy?.();
        if (bins && bins.length) {
          let sum = 0;
          const n = Math.min(12, bins.length);
          for (let i = 0; i < n; i++) sum += bins[i];
          const avg = sum / (n * 255);
          this.root?.style.setProperty('--pet-beat', (1 + avg * 0.24).toFixed(3));
          this.stage?.classList.add('music-synced');
        }
      } else if (ts - lastTick > 260 && !this.deps.isAmbientPlaying?.()) {
        lastTick = ts;
        this.stage?.classList.remove('music-synced');
        this.root?.style.setProperty('--pet-beat', '1');
      }
      this.audioBeatRaf = requestAnimationFrame(loop);
    };
    this.audioBeatRaf = requestAnimationFrame(loop);
  }

  /* ==================== 右键菜单渲染与自适应定位 ==================== */
  openMenu(clientX, clientY) {
    if (!this.menuEl) return;
    const ctx = this.createActionContext();

    const menuActions = [...this.actions.values()].filter((a) => a.showInMenu);
    const linkCmds = [...this.commands.values()].filter((c) => c.group === 'link');
    const settingCmds = [...this.commands.values()].filter((c) => c.group === 'settings');

    const resolveLabel = (item) => (typeof item.label === 'function' ? item.label(ctx) : item.label);

    this.menuEl.innerHTML = `
      <div class="pet-menu-head">
        <span>🐾 NEON-NEKO // 赛博黑猫</span>
        <button class="pet-menu-close" type="button" data-pet-menu-close aria-label="关闭菜单">×</button>
      </div>

      <div class="pet-menu-section-label">ACTIONS // 动作点播</div>
      <div class="pet-menu-action-grid">
        ${menuActions
          .map(
            (a) => `
              <button class="pet-menu-chip ${this.currentActionId === a.id ? 'active' : ''}" type="button" role="menuitem" data-pet-action="${escapeHtml(a.id)}">
                <span>${escapeHtml(a.icon)}</span>
                <span>${escapeHtml(a.label)}</span>
              </button>
            `
          )
          .join('')}
      </div>

      <div class="pet-menu-divider"></div>
      <div class="pet-menu-section-label">NEURAL LINKS // 站内小联动</div>
      <div class="pet-menu-cmd-list">
        ${linkCmds
          .map(
            (c) => `
              <button class="pet-menu-row" type="button" role="menuitem" data-pet-cmd="${escapeHtml(c.id)}">
                <span class="pet-menu-row-ico">${escapeHtml(c.icon)}</span>
                <span class="pet-menu-row-label">${escapeHtml(resolveLabel(c))}</span>
              </button>
            `
          )
          .join('')}
      </div>

      <div class="pet-menu-divider"></div>
      <div class="pet-menu-cmd-list is-compact">
        ${settingCmds
          .map(
            (c) => `
              <button class="pet-menu-row" type="button" role="menuitem" data-pet-cmd="${escapeHtml(c.id)}">
                <span class="pet-menu-row-ico">${escapeHtml(c.icon)}</span>
                <span class="pet-menu-row-label">${escapeHtml(resolveLabel(c))}</span>
              </button>
            `
          )
          .join('')}
      </div>
    `;

    this.menuEl.classList.add('open');
    this.menuOpen = true;
    this.stopPatrol();

    // 测量后自动防裁切定位
    const rect = this.menuEl.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let mx = clientX;
    let my = clientY;
    if (mx + rect.width + 12 > vw) mx = vw - rect.width - 12;
    if (my + rect.height + 12 > vh) my = vh - rect.height - 12;
    mx = Math.max(12, mx);
    my = Math.max(12, my);
    this.menuEl.style.left = `${Math.round(mx)}px`;
    this.menuEl.style.top = `${Math.round(my)}px`;
  }

  closeMenu() {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuEl?.classList.remove('open');
  }

  /* ==================== 交互事件绑定 ==================== */
  bindEvents() {
    // 1. 拖拽 + 单击 + 连击晕眩
    this.actor.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return; // 右键留给 contextmenu
      this.closeMenu();
      this.lastInteractAt = Date.now();
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartPtrX = e.clientX;
      this.dragStartPtrY = e.clientY;
      this.dragOriginX = this.x;
      this.dragOriginY = this.y;
      this.dragPrevX = e.clientX;
      this.actor.setPointerCapture?.(e.pointerId);
    });

    this.actor.addEventListener('pointermove', (e) => {
      if (this.dragging) {
        const dx = e.clientX - this.dragStartPtrX;
        const dy = e.clientY - this.dragStartPtrY;
        if (!this.dragMoved && Math.hypot(dx, dy) > 6) {
          this.dragMoved = true;
          this.actor.classList.add('is-dragging');
          this.playAction('drag');
        }
        if (this.dragMoved) {
          const vx = e.clientX - this.dragPrevX;
          this.dragPrevX = e.clientX;
          const tilt = clamp(vx * 1.4, -18, 18);
          this.stage?.style.setProperty('--pet-drag-tilt', `${tilt.toFixed(1)}deg`);
          this.x = this.dragOriginX + dx;
          this.y = this.dragOriginY + dy;
          this.applyPosition();
        }
        return;
      }

      // 非拖拽时：摸头呼噜检测（指针在猫头部区域快速左右来回滑动 3 次）
      if (e.pointerType === 'mouse' && this.currentActionId !== 'purr' && this.currentActionId !== 'dizzy') {
        const rect = this.actor.getBoundingClientRect();
        const relY = e.clientY - rect.top;
        if (relY < rect.height * 0.56) {
          const now = Date.now();
          if (now - this.petStrokeLastAt > 650) {
            this.petStrokeCount = 0;
            this.petStrokeDir = 0;
          }
          const deltaX = e.clientX - this.petStrokeLastX;
          if (Math.abs(deltaX) > 10) {
            const dir = deltaX > 0 ? 1 : -1;
            if (this.petStrokeDir && dir !== this.petStrokeDir) {
              this.petStrokeCount += 1;
              if (this.petStrokeCount >= 3) {
                this.petStrokeCount = 0;
                this.lastInteractAt = now;
                this.playAction('purr');
              }
            }
            this.petStrokeDir = dir;
            this.petStrokeLastX = e.clientX;
            this.petStrokeLastAt = now;
          }
        }
      }
    });

    const finishPointer = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.actor.releasePointerCapture?.(e.pointerId);
      this.actor.classList.remove('is-dragging');
      this.stage?.style.setProperty('--pet-drag-tilt', '0deg');

      if (this.dragMoved) {
        // 靠边缘轻微吸附 + 持久化位置
        const b = getViewportSafeBounds();
        if (this.x < b.minX + 26) this.x = b.minX;
        else if (this.x > b.maxX - 26) this.x = b.maxX;
        if (this.y > b.maxY - 26) this.y = b.maxY;
        this.applyPosition();
        saveState({ x: Math.round(this.x), y: Math.round(this.y), facing: this.facing });
        this.playAction('jump', { silentLine: true, durationMs: 1100 });
        this.say('安全着陆！这个观景位视野不错喵 🐾', 2600);
        return;
      }

      // 普通单击互动 + 快速连击晕眩彩蛋
      this.handleTapInteraction();
    };

    this.actor.addEventListener('pointerup', finishPointer);
    this.actor.addEventListener('pointercancel', finishPointer);

    // 键盘回车/空格交互，Shift+F10 打开右键菜单
    this.actor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.handleTapInteraction();
      } else if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        e.preventDefault();
        const rect = this.actor.getBoundingClientRect();
        this.openMenu(rect.left, rect.top);
      }
    });

    // 2. 右键自定义动作与站内联动菜单
    this.actor.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.lastInteractAt = Date.now();
      this.openMenu(e.clientX, e.clientY);
    });

    // 3. 右键菜单点击分发
    this.menuEl.addEventListener('click', async (e) => {
      if (e.target.closest('[data-pet-menu-close]')) {
        this.closeMenu();
        return;
      }
      const actBtn = e.target.closest('[data-pet-action]');
      if (actBtn) {
        const id = actBtn.dataset.petAction;
        this.closeMenu();
        this.lastInteractAt = Date.now();
        this.playAction(id);
        return;
      }
      const cmdBtn = e.target.closest('[data-pet-cmd]');
      if (cmdBtn) {
        const cmd = this.commands.get(cmdBtn.dataset.petCmd);
        this.closeMenu();
        this.lastInteractAt = Date.now();
        if (cmd) {
          try {
            await cmd.run(this.createActionContext());
          } catch (err) {
            this.deps.showToast?.(`指令执行失败：${err.message}`, 'err');
          }
        }
      }
    });

    // 4. 边缘收起胶囊点击唤出
    this.dockBtn.addEventListener('click', () => this.setDocked(false));

    // 5. 全局点击关闭菜单 / Esc 关闭菜单
    document.addEventListener('pointerdown', (e) => {
      if (this.menuOpen && !e.target.closest('#cyberPetMenu')) {
        this.closeMenu();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.menuOpen) this.closeMenu();
    });

    // 6. 眼球追踪鼠标（节流，低特效/隐藏时跳过）
    let eyeRaf = 0;
    document.addEventListener(
      'pointermove',
      (e) => {
        if (
          eyeRaf ||
          e.pointerType !== 'mouse' ||
          this.docked ||
          this.dragging ||
          this.suppressedByOverlay ||
          prefersLowFx() ||
          this.currentActionId !== 'idle'
        ) {
          return;
        }
        eyeRaf = requestAnimationFrame(() => {
          eyeRaf = 0;
          const rect = this.actor.getBoundingClientRect();
          const cx = rect.left + rect.width * 0.5;
          const cy = rect.top + rect.height * 0.44;
          const angle = Math.atan2(e.clientY - cy, e.clientX - cx);
          const dist = Math.min(2.6, Math.hypot(e.clientX - cx, e.clientY - cy) / 90);
          const ox = Math.cos(angle) * dist * (this.facing === -1 ? -1 : 1);
          const oy = Math.sin(angle) * dist;
          this.stage?.style.setProperty('--pet-eye-x', `${ox.toFixed(2)}px`);
          this.stage?.style.setProperty('--pet-eye-y', `${oy.toFixed(2)}px`);
        });
      },
      { passive: true }
    );

    // 7. 窗口缩放时自动防出屏
    window.addEventListener('resize', () => {
      this.closeMenu();
      this.applyPosition();
    });
  }

  handleTapInteraction() {
    this.lastInteractAt = Date.now();
    this.clickStreak += 1;
    clearTimeout(this.clickResetTimer);
    this.clickResetTimer = setTimeout(() => {
      this.clickStreak = 0;
    }, 1500);

    // 连点 5 次触发晕眩彩蛋
    if (this.clickStreak >= 5) {
      this.clickStreak = 0;
      this.playAction('dizzy');
      return;
    }

    // 睡觉中被戳醒
    if (this.currentActionId === 'sleep') {
      this.playAction('stretch', { silentLine: true, durationMs: 2400 });
      this.say('唔… 被你戳醒啦，伸个懒腰继续营业 🐾', 3000);
      return;
    }

    // 单击在开心弹跳 / 扫描 / 追激光 / 歪头之间带点惊喜变化
    const tapPool = ['jump', 'jump', 'jump', 'curious', 'scan', 'laser'];
    const picked = tapPool[Math.floor(Math.random() * tapPool.length)];
    this.playAction(picked);
  }

  /* ==================== 全屏浮层避让监听 ==================== */
  startOverlayObserver() {
    const check = () => {
      const blocked = Boolean(
        document.querySelector('.arcade-player.open, .arcade-studio-backdrop.open, .works-drawer-backdrop.open')
      );
      if (blocked !== this.suppressedByOverlay) {
        this.suppressedByOverlay = blocked;
        this.root?.classList.toggle('is-suppressed', blocked);
        if (blocked) {
          this.closeMenu();
          this.stopPatrol();
        }
      }
    };
    this.overlayObserver = new MutationObserver(check);
    this.overlayObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    check();
  }

  notifyRoute(view) {
    if (this.docked || this.suppressedByOverlay || this.muted) return;
    const now = Date.now();
    if (now - this.lastRouteGreetAt < 18000) return;
    const lines = ROUTE_GREETINGS[view];
    if (!lines?.length) return;
    this.lastRouteGreetAt = now;
    const msg = lines[Math.floor(Math.random() * lines.length)];
    this.say(msg, 3200);
  }
}

export function initCyberPet(deps) {
  if (instance) return instance;
  instance = new CyberPetEngine(deps).mount();

  // 挂载全局可扩展 API，便于后期快速新增动作、右键指令与皮肤
  window.CyberPet = {
    registerAction: (id, config) => instance.registerAction(id, config),
    registerCommand: (id, config) => instance.registerCommand(id, config),
    registerSkin: (id, config) => instance.registerSkin(id, config),
    playAction: (id, opts) => instance.playAction(id, opts),
    say: (text, ms) => instance.say(text, ms),
    setSkin: (id) => instance.setSkin(id),
    setDocked: (d) => instance.setDocked(d),
    listActions: () => [...instance.actions.keys()],
    listCommands: () => [...instance.commands.keys()],
    listSkins: () => [...instance.skins.keys()],
  };

  return instance;
}

export function notifyRouteForPet(view) {
  instance?.notifyRoute(view);
}
