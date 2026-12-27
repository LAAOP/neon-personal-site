/**
 * NEON-NEKO // 可扩展赛博黑猫桌宠主引擎（Sprint 17 避让与沉浸态升级）
 *
 * 特性：
 * - 智能元素避让引擎（≤4 次/秒节流，自动检测 [data-pet-avoid] 与所有交互控件并移至最近空白边缘）
 * - 模态框 / 作品检视舱 / 游戏舱 / 跑团桌面 / 聊天室自动缩回屏幕边缘变为半透明小头像，关闭后恢复
 * - 移动端（≤768px）默认最小化为右下角、底部 Tab 栏上方的 40px 圆形小标，点击展开
 * - 首次访问的访客默认「安静模式」（不主动冒气泡，仅悬停或主动互动时说话）
 * - 右键菜单支持「隐藏 24 小时」（持久化到 localStorage）与三类身份（访客 / 成员 / 站长）文案
 */

import { escapeHtml } from '../../api.js';
import {
  BUILTIN_ACTIONS,
  BUILTIN_SKINS,
  createBuiltinCommands,
  pickRouteGreeting,
  resolvePetAudience,
} from './registry.js';
import { buildCyberCatSvg } from './svg.js';

const STORAGE_KEY = 'neon_cyber_pet_v1';
const PET_W = 108;
const PET_H = 102;
const MARGIN = 14;
const AVOID_THROTTLE_MS = 260; // ≤ 4 次/秒
const AVOID_SELECTOR = '[data-pet-avoid], button, a, input, [role="button"]';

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
    vw,
    vh,
    minX: MARGIN,
    maxX: Math.max(MARGIN, vw - w - MARGIN),
    minY: 72,
    maxY: Math.max(72, vh - h - bottomPad),
    w,
    h,
    isMobile,
  };
}

function rectsIntersectArea(a, b, pad = 6) {
  const x1 = Math.max(a.left, b.left - pad);
  const y1 = Math.max(a.top, b.top - pad);
  const x2 = Math.min(a.right, b.right + pad);
  const y2 = Math.min(a.bottom, b.bottom + pad);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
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
    this.facing = saved.facing === -1 ? -1 : 1;
    this.skinId = this.skins.has(saved.skinId) ? saved.skinId : 'theme';
    this.muted = Boolean(saved.muted);

    // 移动端默认最小化为 40px 小圆标（点击才展开）
    if (bounds.isMobile) {
      this.docked = saved.mobileDocked !== undefined ? Boolean(saved.mobileDocked) : true;
    } else {
      this.docked = Boolean(saved.docked);
    }

    // 首次访问的访客默认安静模式（不主动冒气泡，悬停或点击互动才说话）
    const isGuestNow = resolvePetAudience(deps.getUser?.()) === 'guest';
    this.quietMode =
      typeof saved.quietMode === 'boolean' ? saved.quietMode : isGuestNow;

    // 隐藏 24 小时偏好
    this.hiddenUntil = Number(saved.hiddenUntil || 0);
    this.hiddenForNow = this.hiddenUntil > Date.now();

    this.currentView = 'home';
    this.currentActionId = 'idle';
    this.actionEndTimer = null;
    this.idleSchedulerTimer = null;
    this.blinkTimer = null;
    this.bubbleTimer = null;
    this.patrolRaf = null;
    this.audioBeatRaf = null;
    this.avoidTimer = null;
    this.lastAvoidCheckAt = 0;
    this.lastRouteGreetAt = 0;
    this.lastHoverGreetAt = 0;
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
    this.edgeMinimized = false;

    this.root = null;
    this.actor = null;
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
    this.applyHiddenState();
    this.applyPosition();
    this.applyDockedUI();
    this.bindEvents();
    this.startBlinkLoop();
    this.scheduleNextIdleAction(9500);
    this.startOverlayObserver();
    this.startAudioBeatLoop();

    // 初次落地后执行一次避让检查（错开首屏内容渲染）
    setTimeout(() => {
      if (!this.docked && !this.hiddenForNow && !this.edgeMinimized) {
        this.avoidObstacles({ force: true });
      }
    }, 850);

    // 仅在非安静模式且未折叠/未隐藏时主动打招呼
    if (!this.docked && !this.muted && !this.quietMode && !this.hiddenForNow) {
      setTimeout(() => {
        if (!this.docked && !this.edgeMinimized && !this.quietMode && !this.hiddenForNow) {
          const line = pickRouteGreeting(this.currentView, this.deps.getUser?.());
          this.say(line || '喵～ 赛博黑猫 UNIT-09 已上线！戳我或右键解锁动作 ✨', 4200);
        }
      }, 1600);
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

      <button class="cyber-pet-dock-pill" id="cyberPetDockPill" type="button" aria-label="唤出赛博黑猫" title="点击展开赛博黑猫">
        <span class="cyber-pet-dock-ears" aria-hidden="true">🐱</span>
        <span class="cyber-pet-dock-label">NEKO</span>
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

  /* ==================== 公开扩展接口 ==================== */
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

  isQuietMode() {
    return this.quietMode;
  }

  toggleQuietMode() {
    this.quietMode = !this.quietMode;
    saveState({ quietMode: this.quietMode });
    if (this.quietMode) this.hideBubble();
    return this.quietMode;
  }

  hideForHours(hours = 24) {
    const ms = Math.max(1, Number(hours) || 24) * 3600 * 1000;
    this.hiddenUntil = Date.now() + ms;
    this.hiddenForNow = true;
    saveState({ hiddenUntil: this.hiddenUntil });
    this.closeMenu();
    this.stopPatrol();
    this.hideBubble();
    this.applyHiddenState();
  }

  show() {
    this.hiddenUntil = 0;
    this.hiddenForNow = false;
    saveState({ hiddenUntil: 0 });
    this.applyHiddenState();
    this.applyDockedUI();
    this.avoidObstacles({ force: true });
  }

  applyHiddenState() {
    if (!this.root) return;
    this.root.classList.toggle('is-hidden-24h', this.hiddenForNow);
  }

  setDocked(docked) {
    this.docked = Boolean(docked);
    const bounds = getViewportSafeBounds();
    if (bounds.isMobile) {
      saveState({ mobileDocked: this.docked });
    } else {
      saveState({ docked: this.docked });
    }
    this.closeMenu();
    this.applyDockedUI();
    if (this.docked) {
      this.stopPatrol();
      this.hideBubble();
    } else {
      this.avoidObstacles({ force: true });
      this.playAction('jump', { silentLine: true, durationMs: 1400 });
      this.say('喵！我回来继续陪你啦 ✨', 2800, { force: true });
      this.scheduleNextIdleAction(9000);
    }
  }

  /* ==================== 样式、位置与自动避让引擎 ==================== */
  applySkin() {
    const skin = this.getCurrentSkin();
    if (!this.root) return;
    this.root.style.setProperty('--pet-accent', skin.accent);
    this.root.style.setProperty('--pet-accent2', skin.accent2);
    this.root.style.setProperty('--pet-collar', skin.collar);
  }

  applyPosition({ animate = false } = {}) {
    if (!this.actor) return;
    const bounds = getViewportSafeBounds();
    this.x = clamp(this.x, bounds.minX, bounds.maxX);
    this.y = clamp(this.y, bounds.minY, bounds.maxY);
    this.actor.classList.toggle('is-avoid-gliding', Boolean(animate) && !prefersLowFx());
    this.actor.style.transform = `translate3d(${Math.round(this.x)}px, ${Math.round(this.y)}px, 0)`;
    this.stage?.classList.toggle('is-flipped', this.facing === -1);
  }

  applyDockedUI() {
    if (!this.root) return;
    this.root.classList.toggle('is-docked', this.docked);
    this.root.classList.toggle('is-edge-minimized', this.edgeMinimized && !this.docked);
  }

  collectObstacleRects() {
    const nodes = document.querySelectorAll(AVOID_SELECTOR);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const rects = [];

    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (this.root && this.root.contains(el)) continue;
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      // 跳过占据几乎整屏的容器（防止误把整页当作障碍导致无处可躲）
      if (r.width > vw * 0.85 && r.height > vh * 0.72) continue;
      rects.push(r);
    }
    return rects;
  }

  computeOverlapScore(cx, cy, w, h, obstacleRects) {
    const box = { left: cx, top: cy, right: cx + w, bottom: cy + h };
    let score = 0;
    for (let i = 0; i < obstacleRects.length; i += 1) {
      score += rectsIntersectArea(box, obstacleRects[i], 6);
    }
    return score;
  }

  avoidObstacles({ force = false, animate = true } = {}) {
    if (this.hiddenForNow || this.docked || this.dragging || this.menuOpen || this.edgeMinimized) {
      return false;
    }
    const now = Date.now();
    if (!force && now - this.lastAvoidCheckAt < AVOID_THROTTLE_MS) {
      return false;
    }
    this.lastAvoidCheckAt = now;

    const b = getViewportSafeBounds();
    const obstacles = this.collectObstacleRects();
    if (!obstacles.length) return false;

    const currentOverlap = this.computeOverlapScore(this.x, this.y, b.w, b.h, obstacles);
    if (currentOverlap <= 0) return false;

    // 沿左右边缘与四角采样候选停靠位（优先零遮挡，其次最小遮挡，再其次距当前最近）
    const ySteps = [
      b.maxY,
      b.maxY - 96,
      b.maxY - 192,
      Math.round((b.minY + b.maxY) * 0.5),
      b.minY + 120,
      b.minY + 12,
    ].map((v) => clamp(v, b.minY, b.maxY));

    const candidates = [];
    for (const cy of ySteps) {
      candidates.push({ x: b.maxX, y: cy });
      candidates.push({ x: b.minX, y: cy });
    }
    // 补充底部左右偏移位
    candidates.push(
      { x: clamp(b.maxX - 110, b.minX, b.maxX), y: b.maxY },
      { x: clamp(b.minX + 110, b.minX, b.maxX), y: b.maxY },
      { x: clamp(Math.round(b.vw * 0.5 - b.w / 2), b.minX, b.maxX), y: b.maxY }
    );

    let best = null;
    for (const c of candidates) {
      const ov = this.computeOverlapScore(c.x, c.y, b.w, b.h, obstacles);
      const dist = Math.hypot(c.x - this.x, c.y - this.y);
      if (
        !best ||
        ov < best.ov - 1 ||
        (Math.abs(ov - best.ov) <= 1 && dist < best.dist)
      ) {
        best = { x: c.x, y: c.y, ov, dist };
      }
    }

    if (best && best.ov < currentOverlap) {
      this.x = best.x;
      this.y = best.y;
      this.facing = this.x < b.vw * 0.5 ? 1 : -1;
      this.applyPosition({ animate });
      return true;
    }
    return false;
  }

  scheduleThrottledAvoid() {
    if (this.avoidTimer) return;
    this.avoidTimer = setTimeout(() => {
      this.avoidTimer = null;
      this.avoidObstacles({ force: false, animate: true });
    }, AVOID_THROTTLE_MS);
  }

  /* ==================== 气泡与粒子特效 ==================== */
  say(text, durationMs = 3400, { force = false } = {}) {
    if (
      !this.bubble ||
      this.muted ||
      this.docked ||
      this.hiddenForNow ||
      this.edgeMinimized ||
      !text
    ) {
      return;
    }
    if (this.quietMode && !force) return;

    clearTimeout(this.bubbleTimer);
    this.bubble.textContent = String(text);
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
      say: (text, ms, opts) => this.say(text, ms, opts),
      spawnParticles: (type) => this.spawnParticles(type),
      getCurrentSkin: () => this.getCurrentSkin(),
      cycleSkin: () => this.cycleSkin(),
      setSkin: (id) => this.setSkin(id),
      isMuted: () => this.isMuted(),
      toggleMute: () => this.toggleMute(),
      isQuietMode: () => this.isQuietMode(),
      toggleQuietMode: () => this.toggleQuietMode(),
      setDocked: (d) => this.setDocked(d),
      hideForHours: (h) => this.hideForHours(h),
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
      this.say(line, Math.min(4200, Math.max(2600, action.durationMs || 3200)), {
        force: Boolean(options.userInitiated),
      });
    }

    if (typeof action.onStart === 'function') {
      try {
        action.onStart(this.createActionContext());
      } catch {
        // ignore plugin hook errors
      }
    }

    if (action.id === 'patrol' && !prefersLowFx() && !this.edgeMinimized) {
      this.startPatrol();
    }

    const dur = typeof options.durationMs === 'number' ? options.durationMs : action.durationMs;
    if (dur > 0) {
      this.actionEndTimer = setTimeout(() => {
        if (this.currentActionId === action.id && !this.dragging) {
          this.playAction('idle', { silentLine: true });
          this.avoidObstacles({ force: false, animate: true });
          this.scheduleNextIdleAction();
        }
      }, dur);
    }
  }

  startPatrol() {
    this.stopPatrol();
    const bounds = getViewportSafeBounds();
    if (this.x <= bounds.minX + 36) this.facing = 1;
    else if (this.x >= bounds.maxX - 36) this.facing = -1;
    else this.facing = Math.random() < 0.5 ? -1 : 1;

    let lastTs = performance.now();
    let lastCheck = 0;
    const step = (now) => {
      if (
        this.currentActionId !== 'patrol' ||
        this.dragging ||
        this.docked ||
        this.hiddenForNow ||
        this.edgeMinimized ||
        document.hidden ||
        this.menuOpen
      ) {
        this.patrolRaf = null;
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const b = getViewportSafeBounds();
      this.x += this.facing * 40 * dt;
      if (this.x <= b.minX) {
        this.x = b.minX;
        this.facing = 1;
      } else if (this.x >= b.maxX) {
        this.x = b.maxX;
        this.facing = -1;
      }
      this.applyPosition({ animate: false });

      // 巡逻途中按 ≤4 次/秒节流检测障碍，若撞上按钮或 [data-pet-avoid] 立即停步避让
      if (now - lastCheck >= AVOID_THROTTLE_MS) {
        lastCheck = now;
        const moved = this.avoidObstacles({ force: false, animate: true });
        if (moved) {
          this.stopPatrol();
          this.playAction('idle', { silentLine: true });
          return;
        }
      }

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
        this.hiddenForNow ||
        this.dragging ||
        this.menuOpen ||
        this.edgeMinimized ||
        document.hidden ||
        this.currentActionId !== 'idle'
      ) {
        this.scheduleNextIdleAction(8000);
        return;
      }

      const idleFor = Date.now() - this.lastInteractAt;
      if (idleFor > 60000 && Math.random() < 0.45) {
        this.playAction('sleep');
        return;
      }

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
          !this.hiddenForNow &&
          !this.edgeMinimized &&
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
        !this.hiddenForNow &&
        !this.edgeMinimized &&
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
    // 0. 悬停说话（安静模式下也支持悬停响应当前路由三类身份文案）
    this.actor.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || this.dragging || this.menuOpen || this.edgeMinimized) return;
      const now = Date.now();
      if (now - this.lastHoverGreetAt < 6000) return;
      this.lastHoverGreetAt = now;
      const line = pickRouteGreeting(this.currentView, this.deps.getUser?.());
      if (line) {
        this.say(line, 3400, { force: true });
      }
    });

    // 1. 拖拽 + 单击 + 连击晕眩
    this.actor.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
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
          this.playAction('drag', { userInitiated: true });
        }
        if (this.dragMoved) {
          const vx = e.clientX - this.dragPrevX;
          this.dragPrevX = e.clientX;
          const tilt = clamp(vx * 1.4, -18, 18);
          this.stage?.style.setProperty('--pet-drag-tilt', `${tilt.toFixed(1)}deg`);
          this.x = this.dragOriginX + dx;
          this.y = this.dragOriginY + dy;
          this.applyPosition({ animate: false });
        }
        return;
      }

      // 非拖拽时：摸头呼噜检测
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
                this.playAction('purr', { userInitiated: true });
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
        const b = getViewportSafeBounds();
        if (this.x < b.minX + 26) this.x = b.minX;
        else if (this.x > b.maxX - 26) this.x = b.maxX;
        if (this.y > b.maxY - 26) this.y = b.maxY;
        this.applyPosition({ animate: true });
        this.avoidObstacles({ force: true, animate: true });
        saveState({ x: Math.round(this.x), y: Math.round(this.y), facing: this.facing });
        this.playAction('jump', { silentLine: true, durationMs: 1100 });
        this.say('安全着陆！这个观景位视野不错喵 🐾', 2600, { force: true });
        return;
      }

      this.handleTapInteraction();
    };

    this.actor.addEventListener('pointerup', finishPointer);
    this.actor.addEventListener('pointercancel', finishPointer);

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

    // 2. 右键菜单
    this.actor.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.lastInteractAt = Date.now();
      this.openMenu(e.clientX, e.clientY);
    });

    // 3. 菜单点击分发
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
        this.playAction(id, { userInitiated: true });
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

    // 4. 边缘收起胶囊 / 移动端 40px 圆标 / 缩边小头像点击唤出
    this.dockBtn.addEventListener('click', () => {
      if (this.edgeMinimized && !this.docked) {
        // 沉浸态小头像被点击时展示右键菜单便于使用快捷联动
        const rect = this.dockBtn.getBoundingClientRect();
        this.openMenu(rect.left, rect.top);
        return;
      }
      this.setDocked(false);
    });

    document.addEventListener('pointerdown', (e) => {
      if (this.menuOpen && !e.target.closest('#cyberPetMenu')) {
        this.closeMenu();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.menuOpen) this.closeMenu();
    });

    // 5. 眼球追踪鼠标
    let eyeRaf = 0;
    document.addEventListener(
      'pointermove',
      (e) => {
        if (
          eyeRaf ||
          e.pointerType !== 'mouse' ||
          this.docked ||
          this.hiddenForNow ||
          this.dragging ||
          this.edgeMinimized ||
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

    // 6. 页面滚动与缩放时按节流自动避让遮挡元素
    window.addEventListener(
      'scroll',
      () => {
        this.scheduleThrottledAvoid();
      },
      { passive: true }
    );

    window.addEventListener('resize', () => {
      this.closeMenu();
      const b = getViewportSafeBounds();
      const saved = loadSavedState();
      if (b.isMobile && saved.mobileDocked === undefined) {
        this.docked = true;
      }
      this.applyDockedUI();
      this.applyPosition({ animate: false });
      this.scheduleThrottledAvoid();
    });
  }

  handleTapInteraction() {
    this.lastInteractAt = Date.now();
    this.clickStreak += 1;
    clearTimeout(this.clickResetTimer);
    this.clickResetTimer = setTimeout(() => {
      this.clickStreak = 0;
    }, 1500);

    if (this.clickStreak >= 5) {
      this.clickStreak = 0;
      this.playAction('dizzy', { userInitiated: true });
      return;
    }

    if (this.currentActionId === 'sleep') {
      this.playAction('stretch', { silentLine: true, durationMs: 2400 });
      this.say('唔… 被你戳醒啦，伸个懒腰继续营业 🐾', 3000, { force: true });
      return;
    }

    const tapPool = ['jump', 'jump', 'jump', 'curious', 'scan', 'laser'];
    const picked = tapPool[Math.floor(Math.random() * tapPool.length)];
    this.playAction(picked, { userInitiated: true });
  }

  /* ==================== 模态框 / 检视舱 / 游戏舱 / 跑团桌面 / 聊天室缩边监听 ==================== */
  checkEdgeMinimized() {
    const trpgRoomEl = document.getElementById('trpgRoomView');
    const inTrpgDesktop = Boolean(
      this.currentView === 'trpg' &&
        trpgRoomEl &&
        getComputedStyle(trpgRoomEl).display !== 'none'
    );
    const inLounge = this.currentView === 'lounge';
    const inArcadePlayer =
      document.body.classList.contains('arcade-player-open') ||
      Boolean(
        document.getElementById('arcadePlayer') &&
          getComputedStyle(document.getElementById('arcadePlayer')).display !== 'none'
      );
    const hasOpenOverlay = Boolean(
      document.querySelector(
        '.modal-backdrop.open, .works-inspect-backdrop.open, .works-drawer-backdrop.open, .arcade-player.open, .arcade-studio-backdrop.open, .cmdk-backdrop.open, .oss-drawer-backdrop.open, .oss-detail-backdrop.open'
      )
    );

    const shouldMinimize = hasOpenOverlay || inArcadePlayer || inTrpgDesktop || inLounge;
    if (shouldMinimize !== this.edgeMinimized) {
      this.edgeMinimized = shouldMinimize;
      this.applyDockedUI();
      if (shouldMinimize) {
        this.closeMenu();
        this.stopPatrol();
        this.hideBubble();
      } else {
        this.scheduleThrottledAvoid();
      }
    }
  }

  startOverlayObserver() {
    const check = () => this.checkEdgeMinimized();
    this.overlayObserver = new MutationObserver(check);
    this.overlayObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    check();
  }

  notifyRoute(view) {
    this.currentView = view || 'home';
    this.checkEdgeMinimized();

    // 切页后错开首屏内容渲染执行一次避让检查
    setTimeout(() => this.avoidObstacles({ force: true, animate: true }), 420);

    if (this.docked || this.hiddenForNow || this.edgeMinimized || this.muted || this.quietMode) {
      return;
    }
    const now = Date.now();
    if (now - this.lastRouteGreetAt < 18000) return;
    const msg = pickRouteGreeting(this.currentView, this.deps.getUser?.());
    if (!msg) return;
    this.lastRouteGreetAt = now;
    this.say(msg, 3400);
  }
}

export function initCyberPet(deps) {
  if (instance) return instance;
  instance = new CyberPetEngine(deps).mount();

  window.CyberPet = {
    registerAction: (id, config) => instance.registerAction(id, config),
    registerCommand: (id, config) => instance.registerCommand(id, config),
    registerSkin: (id, config) => instance.registerSkin(id, config),
    playAction: (id, opts) => instance.playAction(id, opts),
    say: (text, ms, opts) => instance.say(text, ms, opts),
    setSkin: (id) => instance.setSkin(id),
    setDocked: (d) => instance.setDocked(d),
    show: () => instance.show(),
    hideForHours: (h) => instance.hideForHours(h),
    avoidNow: () => instance.avoidObstacles({ force: true, animate: true }),
    listActions: () => [...instance.actions.keys()],
    listCommands: () => [...instance.commands.keys()],
    listSkins: () => [...instance.skins.keys()],
  };

  return instance;
}

export function notifyRouteForPet(view) {
  instance?.notifyRoute(view);
}
