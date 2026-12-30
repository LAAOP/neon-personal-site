/**
 * NEON-NEKO // 多伙伴、羁绊养成与追逐激光小游戏桌宠引擎
 *
 * 特性：
 * - 5 位可切换赛博伙伴形态（NEON-NEKO / HOLO-SHIBA / TAC-DRONE / GLITCH-GHOST / MECHA-PANDA）
 * - 10 级羁绊养成 + 4 款解锁配饰 + 算力零食投喂 + 每日签到 + 全站 neon:pet-reward 自动掉落
 * - 「🔴 追逐激光点」15 秒实时互动小游戏彩蛋（桌面/触屏/低特效/Esc 即退 + 结算奖励 + 自动避让归位）
 * - 完整保留 Sprint 17 避让与沉浸态能力（≤4 次/秒障碍避让、全屏/模态/游戏舱/跑团/聊天室缩边、移动端 40px 圆标、访客安静模式、隐藏 24h）
 */

import { escapeHtml } from '../../api.js';
import {
  BOND_ACCESSORIES,
  BUILTIN_ACTIONS,
  BUILTIN_CHARACTERS,
  BUILTIN_SKINS,
  PET_REWARD_PRESETS,
  computeBondProgress,
  createBuiltinCommands,
  getAccessoryById,
  getCharacterById,
  isAccessoryUnlocked,
  pickRouteGreeting,
  resolvePetAudience,
} from './registry.js';
import {
  buildPetCharacterSvg,
  normalizeAccessoryId,
  normalizeCharacterId,
} from './svg.js';

const STORAGE_KEY = 'neon_cyber_pet_v1';
const PET_W = 108;
const PET_H = 102;
const MARGIN = 14;
const AVOID_THROTTLE_MS = 260; // ≤ 4 次/秒
const AVOID_SELECTOR = '[data-pet-avoid], button, a, input, [role="button"]';
const LASER_DURATION_MS = 15000;
const LASER_HIT_RADIUS = 54;
const LASER_HIT_COOLDOWN_MS = 450;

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

function getTodayDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function pickRandom(list, fallback = '') {
  if (!Array.isArray(list) || !list.length) return fallback;
  return list[Math.floor(Math.random() * list.length)] || fallback;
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
    this.characters = new Map();

    for (const char of BUILTIN_CHARACTERS) this.characters.set(char.id, char);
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

    // 伙伴与羁绊持久化状态（兼容既有 neon_cyber_pet_v1）
    this.characterId = normalizeCharacterId(saved.characterId);
    this.bondXp = Number.isFinite(Number(saved.bondXp)) ? Math.max(0, Math.floor(Number(saved.bondXp))) : 0;
    this.snacks =
      saved.snacks !== undefined && Number.isFinite(Number(saved.snacks))
        ? Math.max(0, Math.floor(Number(saved.snacks)))
        : 2;
    this.lastDailyClaimDate = typeof saved.lastDailyClaimDate === 'string' ? saved.lastDailyClaimDate : '';
    const initProgress = computeBondProgress(this.bondXp);
    const savedAcc = normalizeAccessoryId(saved.equippedAccessory);
    this.equippedAccessory = isAccessoryUnlocked(savedAcc, initProgress.level) ? savedAcc : 'none';
    this.laserBestScore = Number.isFinite(Number(saved.laserBestScore))
      ? Math.max(0, Math.floor(Number(saved.laserBestScore)))
      : 0;
    this.totalInteractions = Number.isFinite(Number(saved.totalInteractions))
      ? Math.max(0, Math.floor(Number(saved.totalInteractions)))
      : 0;

    // 防刷节流冷却记录
    this.rewardCooldowns = new Map();
    this.dailyTapXpDate = getTodayDateKey();
    this.dailyTapXpEarned = 0;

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
    this.menuAnchor = { x: 0, y: 0 };
    this.edgeMinimized = false;

    // 15 秒追逐激光点小游戏状态
    this.laserGame = {
      active: false,
      startTime: 0,
      durationMs: LASER_DURATION_MS,
      score: 0,
      targetX: 0,
      targetY: 0,
      vx: 0,
      vy: 0,
      lastHitAt: 0,
      lastFrameTs: 0,
      rafId: null,
      pounceTimer: null,
      onPointerMove: null,
      onPointerDown: null,
      onTouchMove: null,
    };

    this.root = null;
    this.actor = null;
    this.stage = null;
    this.bubble = null;
    this.particlesEl = null;
    this.menuEl = null;
    this.dockBtn = null;
    this.laserDotEl = null;
    this.laserHudEl = null;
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
      if (!this.docked && !this.hiddenForNow && !this.edgeMinimized && !this.laserGame.active) {
        this.avoidObstacles({ force: true });
      }
    }, 850);

    // 仅在非安静模式且未折叠/未隐藏时主动打招呼
    if (!this.docked && !this.muted && !this.quietMode && !this.hiddenForNow) {
      setTimeout(() => {
        if (!this.docked && !this.edgeMinimized && !this.quietMode && !this.hiddenForNow && !this.laserGame.active) {
          const char = this.getCurrentCharacter();
          const line = pickRouteGreeting(this.currentView, this.deps.getUser?.(), this.characterId);
          this.say(line || `${char.icon} ${char.code} ${char.name}已上线！戳我或右键解锁动作 ✨`, 4200);
        }
      }, 1600);
    }

    return this;
  }

  createDom() {
    const char = this.getCurrentCharacter();
    const root = document.createElement('div');
    root.id = 'cyberPetRoot';
    root.className = 'cyber-pet-root';
    root.setAttribute('aria-label', `${char.name}桌面宠物`);

    root.innerHTML = `
      <div class="cyber-pet-actor" id="cyberPetActor" role="button" tabindex="0" aria-label="${escapeHtml(char.name)}（点击互动、拖拽移动、右键打开菜单）" title="点击互动 · 拖拽移动 · 右键打开伙伴与动作菜单">
        <div class="cyber-pet-bubble" id="cyberPetBubble" role="status" aria-live="polite"></div>
        <div class="cyber-pet-particles" id="cyberPetParticles" aria-hidden="true"></div>
        <div class="cyber-pet-stage act-idle expr-normal acc-none" id="cyberPetStage">
          ${buildPetCharacterSvg(this.characterId, this.equippedAccessory)}
        </div>
      </div>

      <button class="cyber-pet-dock-pill" id="cyberPetDockPill" type="button" aria-label="唤出${escapeHtml(char.name)}" title="点击展开${escapeHtml(char.name)}">
        <span class="cyber-pet-dock-ears" aria-hidden="true">${escapeHtml(char.icon)}</span>
        <span class="cyber-pet-dock-label">${escapeHtml(char.shortCode)}</span>
      </button>

      <div class="cyber-pet-laser-dot" id="cyberPetLaserDot" aria-hidden="true"></div>
      <div class="cyber-pet-laser-hud" id="cyberPetLaserHud" role="status" aria-live="polite">
        <span class="pet-laser-hud-stat" id="cyberPetLaserTime">⏱ 15.0s</span>
        <span class="pet-laser-hud-sep" aria-hidden="true">·</span>
        <span class="pet-laser-hud-stat" id="cyberPetLaserScore">🎯 0 命中</span>
        <span class="pet-laser-hud-sep" aria-hidden="true">·</span>
        <span class="pet-laser-hud-best" id="cyberPetLaserBest">MAX ${this.laserBestScore}</span>
        <button class="pet-laser-exit-btn" type="button" data-pet-laser-exit aria-label="退出追逐激光挑战">退出</button>
      </div>

      <div class="cyber-pet-menu" id="cyberPetMenu" role="menu" aria-label="赛博伙伴档案与动作菜单"></div>
    `;

    document.body.appendChild(root);
    this.root = root;
    this.actor = root.querySelector('#cyberPetActor');
    this.stage = root.querySelector('#cyberPetStage');
    this.bubble = root.querySelector('#cyberPetBubble');
    this.particlesEl = root.querySelector('#cyberPetParticles');
    this.menuEl = root.querySelector('#cyberPetMenu');
    this.dockBtn = root.querySelector('#cyberPetDockPill');
    this.laserDotEl = root.querySelector('#cyberPetLaserDot');
    this.laserHudEl = root.querySelector('#cyberPetLaserHud');
  }

  /* ==================== 伙伴、配饰与羁绊养成系统 ==================== */
  getCurrentCharacter() {
    return getCharacterById(this.characterId);
  }

  listCharacters() {
    return BUILTIN_CHARACTERS.map((c) => ({ ...c }));
  }

  setCharacter(characterId, { silent = false } = {}) {
    const nextId = normalizeCharacterId(characterId);
    const changed = nextId !== this.characterId;
    this.characterId = nextId;
    saveState({ characterId: this.characterId });
    this.rerenderCharacterSvg();
    const char = this.getCurrentCharacter();
    if (!silent) {
      this.playAction('jump', { silentLine: true, durationMs: 1600 });
      this.say(char.voice?.switched || `${char.icon} 已切换为「${char.code} ${char.name}」！`, 3400, { force: true });
      if (changed) {
        this.deps.showToast?.(`${char.icon} 已切换赛博伙伴：${char.code} ${char.name}`, 'ok');
      }
    }
    if (this.menuOpen) this.refreshOpenMenu();
    return char;
  }

  getCurrentAccessory() {
    return getAccessoryById(this.equippedAccessory);
  }

  listAccessories() {
    const lv = computeBondProgress(this.bondXp).level;
    return BOND_ACCESSORIES.map((acc) => ({
      ...acc,
      unlocked: isAccessoryUnlocked(acc.id, lv),
      equipped: acc.id === this.equippedAccessory,
    }));
  }

  setAccessory(accessoryId, { silent = false } = {}) {
    const normalized = normalizeAccessoryId(accessoryId);
    const acc = getAccessoryById(normalized);
    const progress = computeBondProgress(this.bondXp);
    if (!isAccessoryUnlocked(acc.id, progress.level)) {
      if (!silent) {
        const msg = `🔒「${acc.label}」需羁绊达到 Lv.${acc.unlockLevel} 解锁（当前 Lv.${progress.level}）`;
        this.say(msg, 3200, { force: true });
        this.deps.showToast?.(msg, 'err');
      }
      return { ok: false, requiredLevel: acc.unlockLevel, currentLevel: progress.level, accessory: acc };
    }

    this.equippedAccessory = acc.id;
    saveState({ equippedAccessory: this.equippedAccessory });
    this.rerenderCharacterSvg();
    if (!silent) {
      this.playAction('jump', { silentLine: true, durationMs: 1400 });
      const msg = acc.id === 'none' ? '✨ 已卸下头饰/背饰，恢复原装赛博素体' : `${acc.icon} 已佩戴「${acc.label}」，赛博拉风值 +100%！`;
      this.say(msg, 3200, { force: true });
    }
    if (this.menuOpen) this.refreshOpenMenu();
    return { ok: true, accessory: acc };
  }

  rerenderCharacterSvg() {
    const char = this.getCurrentCharacter();
    if (this.stage) {
      this.stage.innerHTML = buildPetCharacterSvg(this.characterId, this.equippedAccessory);
    }
    if (this.root) {
      this.root.setAttribute('aria-label', `${char.name}桌面宠物`);
    }
    if (this.actor) {
      this.actor.setAttribute('aria-label', `${char.name}（点击互动、拖拽移动、右键打开菜单）`);
    }
    if (this.dockBtn) {
      this.dockBtn.setAttribute('aria-label', `唤出${char.name}`);
      this.dockBtn.setAttribute('title', `点击展开${char.name}`);
      const iconEl = this.dockBtn.querySelector('.cyber-pet-dock-ears');
      const labelEl = this.dockBtn.querySelector('.cyber-pet-dock-label');
      if (iconEl) iconEl.textContent = char.icon;
      if (labelEl) labelEl.textContent = char.shortCode;
    }
  }

  canClaimDaily() {
    return this.lastDailyClaimDate !== getTodayDateKey();
  }

  getBondState() {
    const progress = computeBondProgress(this.bondXp);
    return {
      characterId: this.characterId,
      character: this.getCurrentCharacter(),
      equippedAccessory: this.equippedAccessory,
      accessory: this.getCurrentAccessory(),
      bondXp: this.bondXp,
      snacks: this.snacks,
      lastDailyClaimDate: this.lastDailyClaimDate,
      canClaimDaily: this.canClaimDaily(),
      laserBestScore: this.laserBestScore,
      totalInteractions: this.totalInteractions,
      progress,
    };
  }

  claimDailyBonus() {
    const today = getTodayDateKey();
    if (this.lastDailyClaimDate === today) {
      const msg = '今日签到补给已领过啦，明天再来领新零食吧 ✨';
      this.say(msg, 2800, { force: true });
      this.deps.showToast?.(msg, 'ok');
      return { ok: false, alreadyClaimed: true, state: this.getBondState() };
    }

    this.lastDailyClaimDate = today;
    this.totalInteractions += 1;
    saveState({ lastDailyClaimDate: today, totalInteractions: this.totalInteractions });

    const res = this.awardBond('每日签到补给', 15, 3, {
      eventType: 'daily',
      silentBubble: true,
    });
    const char = this.getCurrentCharacter();
    this.playAction('jump', { silentLine: true, durationMs: 1800 });
    if (!res.leveledUp) {
      this.say(char.voice?.daily || '🎁 每日签到成功！+3 算力零食 · +15 XP', 3800, { force: true });
    }
    this.deps.showToast?.(`🎁 每日签到成功：+3 算力零食 · +15 羁绊 XP`, 'ok');
    if (this.menuOpen) this.refreshOpenMenu();
    return { ok: true, ...res, state: this.getBondState() };
  }

  feedSnack() {
    const char = this.getCurrentCharacter();
    if (this.snacks <= 0) {
      this.playAction('curious', { silentLine: true, durationMs: 2200 });
      const hungryLine = char.voice?.hungry || '算力零食吃光啦，签到或完成待办/灵感/成就即可补货！';
      this.say(hungryLine, 3800, { force: true });
      this.deps.showToast?.('🍖 算力零食不足，可通过每日签到或站内互动获取', 'err');
      return { ok: false, reason: 'no_snacks', state: this.getBondState() };
    }

    this.snacks = Math.max(0, this.snacks - 1);
    this.totalInteractions += 1;
    saveState({ snacks: this.snacks, totalInteractions: this.totalInteractions });

    const res = this.awardBond('投喂算力零食', 25, 0, {
      eventType: 'feed',
      silentBubble: true,
    });
    this.playAction('jump', { silentLine: true, durationMs: 1900 });
    this.spawnParticles('hearts');
    if (!res.leveledUp) {
      const feedLine = pickRandom(char.voice?.feed, `🍖 投喂${char.snackName}成功！+25 羁绊 XP 💖`);
      this.say(feedLine, 3600, { force: true });
    }
    if (this.menuOpen) this.refreshOpenMenu();
    return { ok: true, ...res, state: this.getBondState() };
  }

  awardBond(reason = '站内互动', xp = 10, snacks = 0, options = {}) {
    const safeXp = Number.isFinite(Number(xp)) ? clamp(Math.floor(Number(xp)), 0, 500) : 0;
    const safeSnacks = Number.isFinite(Number(snacks)) ? clamp(Math.floor(Number(snacks)), 0, 50) : 0;
    if (safeXp <= 0 && safeSnacks <= 0) {
      return { ok: false, throttled: false, xpAdded: 0, snacksAdded: 0, leveledUp: false, state: this.getBondState() };
    }

    const eventType = String(options.eventType || 'custom');
    const cooldownMs = Number(options.cooldownMs || 0);
    const now = Date.now();

    if (cooldownMs > 0) {
      const lastAt = this.rewardCooldowns.get(eventType) || 0;
      if (now - lastAt < cooldownMs) {
        return { ok: false, throttled: true, xpAdded: 0, snacksAdded: 0, leveledUp: false, state: this.getBondState() };
      }
      this.rewardCooldowns.set(eventType, now);
    }

    // 轻拍/摸头每日软上限（防脚本狂刷，不限制真实待办/番茄钟/灵感/成就）
    if (eventType === 'tap' || eventType === 'purr') {
      const today = getTodayDateKey();
      if (this.dailyTapXpDate !== today) {
        this.dailyTapXpDate = today;
        this.dailyTapXpEarned = 0;
      }
      if (this.dailyTapXpEarned >= 80) {
        return { ok: false, throttled: true, xpAdded: 0, snacksAdded: 0, leveledUp: false, state: this.getBondState() };
      }
      this.dailyTapXpEarned += safeXp;
    }

    const before = computeBondProgress(this.bondXp);
    this.bondXp += safeXp;
    this.snacks += safeSnacks;
    const after = computeBondProgress(this.bondXp);

    saveState({
      bondXp: this.bondXp,
      snacks: this.snacks,
      totalInteractions: this.totalInteractions,
    });

    const leveledUp = after.level > before.level;
    const newlyUnlocked = leveledUp
      ? BOND_ACCESSORIES.filter((a) => a.unlockLevel > before.level && a.unlockLevel <= after.level)
      : [];

    // 悬浮奖励粒子（桌面可见时飘字；收折/缩边时脉冲提示胶囊）
    const floatParts = [];
    if (safeXp > 0) floatParts.push(`+${safeXp} XP`);
    if (safeSnacks > 0) floatParts.push(`+${safeSnacks} 🍖`);
    const floatLabel = `${floatParts.join(' · ')} ⚡`;

    if (!this.docked && !this.hiddenForNow && !this.edgeMinimized) {
      this.spawnFloatingReward(floatLabel, leveledUp ? 'levelup' : 'xp');
    } else if (!this.hiddenForNow && this.dockBtn) {
      this.dockBtn.classList.remove('is-reward-pulse');
      void this.dockBtn.offsetWidth;
      this.dockBtn.classList.add('is-reward-pulse');
      setTimeout(() => this.dockBtn?.classList.remove('is-reward-pulse'), 1100);
    }

    if (leveledUp) {
      const unlockText = newlyUnlocked.length
        ? ` 解锁配饰：${newlyUnlocked.map((a) => `${a.icon}${a.label}`).join('、')}！`
        : '';
      const char = this.getCurrentCharacter();
      const upMsg = `🎉 ${char.icon} 羁绊升级 Lv.${after.level}「${after.title}」！${unlockText}`;
      if (!this.docked && !this.hiddenForNow && !this.edgeMinimized && !this.laserGame.active) {
        this.playAction('jump', { silentLine: true, durationMs: 2200 });
        this.spawnParticles('stars');
        this.spawnParticles('hearts');
        this.say(upMsg, 5200, { force: true });
      }
      this.deps.showToast?.(upMsg, 'ok');
    } else if (options.fromSiteEvent && !options.silentBubble) {
      if (!this.docked && !this.hiddenForNow && !this.edgeMinimized && !this.laserGame.active) {
        this.spawnParticles('spark');
        if (this.currentActionId === 'idle' || this.currentActionId === 'sleep') {
          this.playAction('jump', { silentLine: true, durationMs: 1400 });
        }
        if (!this.quietMode) {
          this.say(`⚡ ${String(reason || '站内联动')}！${floatParts.join(' · ')}`, 3200);
        }
      }
    }

    if (this.menuOpen) this.refreshOpenMenu();
    return {
      ok: true,
      throttled: false,
      xpAdded: safeXp,
      snacksAdded: safeSnacks,
      leveledUp,
      newlyUnlocked,
      state: this.getBondState(),
    };
  }

  handleSiteRewardEvent(detail) {
    const d = detail && typeof detail === 'object' ? detail : {};
    const type = String(d.type || 'custom');
    const preset = PET_REWARD_PRESETS[type] || { xp: 10, snacks: 1, label: '站内互动奖励', cooldownMs: 1200 };
    const xp = d.xp !== undefined && Number.isFinite(Number(d.xp)) ? Number(d.xp) : preset.xp;
    const snacks = d.snacks !== undefined && Number.isFinite(Number(d.snacks)) ? Number(d.snacks) : preset.snacks;
    const label = typeof d.label === 'string' && d.label.trim() ? d.label.trim().slice(0, 40) : preset.label;
    return this.awardBond(label, xp, snacks, {
      eventType: type,
      cooldownMs: preset.cooldownMs,
      fromSiteEvent: true,
    });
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
    if (this.laserGame.active) this.stopLaserGame({ aborted: false });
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

  setDocked(docked, { silent = false } = {}) {
    this.docked = Boolean(docked);
    const bounds = getViewportSafeBounds();
    if (bounds.isMobile) {
      saveState({ mobileDocked: this.docked });
    } else {
      saveState({ docked: this.docked });
    }
    if (this.docked && this.laserGame.active) {
      this.stopLaserGame({ aborted: false });
    }
    this.closeMenu();
    this.applyDockedUI();
    if (this.docked) {
      this.stopPatrol();
      this.hideBubble();
    } else if (!silent) {
      this.avoidObstacles({ force: true });
      this.playAction('jump', { silentLine: true, durationMs: 1400 });
      const char = this.getCurrentCharacter();
      this.say(`${char.icon} 我回来继续陪你啦 ✨`, 2800, { force: true });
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
    if (
      this.hiddenForNow ||
      this.docked ||
      this.dragging ||
      this.menuOpen ||
      this.edgeMinimized ||
      this.laserGame.active
    ) {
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

  spawnFloatingReward(text, variant = 'xp') {
    if (!this.particlesEl || !text) return;
    const badge = document.createElement('span');
    badge.className = `pet-float-reward is-${variant}`;
    badge.textContent = String(text);
    this.particlesEl.appendChild(badge);
    setTimeout(() => badge.remove(), prefersLowFx() ? 900 : 1550);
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

  /* ==================== 「🔴 追逐激光点」15 秒实时互动小游戏 ==================== */
  updateLaserDotPosition(x, y) {
    if (!this.laserDotEl) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const lx = clamp(x, 12, vw - 12);
    const ly = clamp(y, 70, vh - 14);
    this.laserGame.targetX = lx;
    this.laserGame.targetY = ly;
    this.laserDotEl.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0)`;
  }

  updateLaserHud(remainMs) {
    if (!this.laserHudEl) return;
    const timeEl = this.laserHudEl.querySelector('#cyberPetLaserTime');
    const scoreEl = this.laserHudEl.querySelector('#cyberPetLaserScore');
    const bestEl = this.laserHudEl.querySelector('#cyberPetLaserBest');
    const sec = Math.max(0, remainMs / 1000).toFixed(1);
    if (timeEl) timeEl.textContent = `⏱ ${sec}s`;
    if (scoreEl) scoreEl.textContent = `🎯 ${this.laserGame.score} 命中`;
    if (bestEl) bestEl.textContent = `MAX ${Math.max(this.laserBestScore, this.laserGame.score)}`;
  }

  startLaserGame() {
    if (this.laserGame.active) return true;
    if (this.edgeMinimized) {
      this.deps.showToast?.('请先关闭当前全屏弹窗或游戏舱，再开启追逐激光点挑战', 'err');
      return false;
    }

    if (this.hiddenForNow) this.show();
    if (this.docked) this.setDocked(false, { silent: true });

    this.closeMenu();
    this.stopPatrol();
    clearTimeout(this.actionEndTimer);
    clearTimeout(this.idleSchedulerTimer);

    const b = getViewportSafeBounds();
    const cx = this.x + b.w * 0.5;
    const cy = this.y + b.h * 0.5;
    const initX = cx > b.vw * 0.5 ? Math.max(60, cx - 220) : Math.min(b.vw - 60, cx + 220);
    const initY = clamp(cy - 80, 96, b.vh - 96);

    const lg = this.laserGame;
    lg.active = true;
    lg.startTime = performance.now();
    lg.lastFrameTs = lg.startTime;
    lg.durationMs = LASER_DURATION_MS;
    lg.score = 0;
    lg.vx = 0;
    lg.vy = 0;
    lg.lastHitAt = 0;

    this.currentActionId = 'laser-game';
    this.root?.classList.add('is-laser-active');
    if (this.stage) {
      this.stage.className = `cyber-pet-stage act-laser-chase expr-star acc-none${
        this.facing === -1 ? ' is-flipped' : ''
      }`;
    }

    this.updateLaserDotPosition(initX, initY);
    this.updateLaserHud(LASER_DURATION_MS);

    const char = this.getCurrentCharacter();
    this.say(char.voice?.laserStart || '🔴 追逐激光点挑战开始！移动鼠标或滑动屏幕逗我扑红点！', 2600, { force: true });

    lg.onPointerMove = (e) => {
      if (!lg.active) return;
      this.updateLaserDotPosition(e.clientX, e.clientY);
    };
    lg.onPointerDown = (e) => {
      if (!lg.active || e.target?.closest?.('#cyberPetLaserHud')) return;
      this.updateLaserDotPosition(e.clientX, e.clientY);
    };
    lg.onTouchMove = (e) => {
      if (!lg.active || !e.touches?.length) return;
      const t = e.touches[0];
      this.updateLaserDotPosition(t.clientX, t.clientY);
    };

    window.addEventListener('pointermove', lg.onPointerMove, { passive: true });
    window.addEventListener('pointerdown', lg.onPointerDown, { passive: true });
    window.addEventListener('touchmove', lg.onTouchMove, { passive: true });

    const tick = (now) => {
      if (!lg.active) return;
      const elapsed = now - lg.startTime;
      const remain = lg.durationMs - elapsed;
      if (remain <= 0) {
        this.finishLaserGame();
        return;
      }

      const dt = clamp((now - lg.lastFrameTs) / 1000, 0.004, 0.05);
      lg.lastFrameTs = now;

      const bounds = getViewportSafeBounds();
      const petCx = this.x + bounds.w * 0.5;
      const petCy = this.y + bounds.h * 0.5;
      const dx = lg.targetX - petCx;
      const dy = lg.targetY - petCy;
      const dist = Math.hypot(dx, dy);

      if (Math.abs(dx) > 10) {
        this.facing = dx >= 0 ? 1 : -1;
      }

      // 平滑加速度奔跑追踪（低特效下使用平稳恒速步进，不抖动且完全可玩）
      if (dist > 6) {
        const nx = dx / dist;
        const ny = dy / dist;
        const maxSpeed = prefersLowFx() ? 320 : 470;
        const desiredSpeed = Math.min(maxSpeed, dist * 4.8);
        const desiredVx = nx * desiredSpeed;
        const desiredVy = ny * desiredSpeed;
        const blend = clamp(dt * (prefersLowFx() ? 18 : 13), 0, 1);
        lg.vx += (desiredVx - lg.vx) * blend;
        lg.vy += (desiredVy - lg.vy) * blend;
      } else {
        lg.vx *= 0.72;
        lg.vy *= 0.72;
      }

      this.x = clamp(this.x + lg.vx * dt, bounds.minX, bounds.maxX);
      this.y = clamp(this.y + lg.vy * dt, bounds.minY, bounds.maxY);
      this.applyPosition({ animate: false });

      // 扑中判定（距离 < 54px + 450ms 冷却）
      if (dist < LASER_HIT_RADIUS && now - lg.lastHitAt >= LASER_HIT_COOLDOWN_MS) {
        lg.lastHitAt = now;
        lg.score += 1;
        lg.vx *= 0.3;
        lg.vy = -120;
        this.stage?.classList.remove('is-laser-pounce');
        void this.stage?.offsetWidth;
        this.stage?.classList.add('is-laser-pounce');
        clearTimeout(lg.pounceTimer);
        lg.pounceTimer = setTimeout(() => this.stage?.classList.remove('is-laser-pounce'), 320);

        this.spawnParticles('stars');
        this.spawnFloatingReward(`+1 🎯`, 'hit');
        const hitLine = pickRandom(char.voice?.laserHit, '扑中啦 🎯');
        this.say(hitLine, 1250, { force: true });
      }

      this.updateLaserHud(remain);
      lg.rafId = requestAnimationFrame(tick);
    };

    lg.rafId = requestAnimationFrame(tick);
    return true;
  }

  cleanupLaserListeners() {
    const lg = this.laserGame;
    if (lg.rafId) {
      cancelAnimationFrame(lg.rafId);
      lg.rafId = null;
    }
    clearTimeout(lg.pounceTimer);
    lg.pounceTimer = null;
    if (lg.onPointerMove) window.removeEventListener('pointermove', lg.onPointerMove);
    if (lg.onPointerDown) window.removeEventListener('pointerdown', lg.onPointerDown);
    if (lg.onTouchMove) window.removeEventListener('touchmove', lg.onTouchMove);
    lg.onPointerMove = null;
    lg.onPointerDown = null;
    lg.onTouchMove = null;
    lg.active = false;
    this.root?.classList.remove('is-laser-active');
    this.stage?.classList.remove('is-laser-pounce');
  }

  finishLaserGame() {
    if (!this.laserGame.active) return;
    const score = this.laserGame.score;
    this.cleanupLaserListeners();

    const isNewRecord = score > this.laserBestScore;
    if (isNewRecord) {
      this.laserBestScore = score;
    }
    this.totalInteractions += 1;

    const rewardXp = Math.min(45, 8 + score * 3);
    const rewardSnacks = score >= 10 ? 3 : score >= 5 ? 2 : score >= 1 ? 1 : 0;

    saveState({
      laserBestScore: this.laserBestScore,
      totalInteractions: this.totalInteractions,
    });

    const awardRes = this.awardBond('追逐激光挑战', rewardXp, rewardSnacks, {
      eventType: 'laser',
      silentBubble: true,
    });

    this.playAction(score > 0 ? 'jump' : 'stretch', { silentLine: true, durationMs: 2200 });
    const recordTag = isNewRecord ? ' 🏆 刷新纪录！' : `（最高 ${this.laserBestScore}）`;
    const rewardSummary = `+${rewardXp} XP${rewardSnacks ? ` · +${rewardSnacks} 零食` : ''}`;
    const summaryMsg = `🔴 追逐激光结束！命中 ${score} 次${recordTag} · ${rewardSummary}`;
    if (!awardRes.leveledUp) {
      this.say(summaryMsg, 5200, { force: true });
    }
    this.deps.showToast?.(summaryMsg, 'ok');

    // 自动避让退回安全边缘
    this.avoidObstacles({ force: true, animate: true });
    saveState({ x: Math.round(this.x), y: Math.round(this.y), facing: this.facing });
    this.scheduleNextIdleAction(9000);
  }

  stopLaserGame({ aborted = true } = {}) {
    if (!this.laserGame.active) return false;
    this.cleanupLaserListeners();
    this.playAction('idle', { silentLine: true });
    if (aborted) {
      this.say('🔴 已退出追逐激光挑战，随时再战！', 2400, { force: true });
    }
    this.avoidObstacles({ force: true, animate: true });
    saveState({ x: Math.round(this.x), y: Math.round(this.y), facing: this.facing });
    this.scheduleNextIdleAction(8500);
    return true;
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
      getCurrentCharacter: () => this.getCurrentCharacter(),
      setCharacter: (id) => this.setCharacter(id),
      getCurrentAccessory: () => this.getCurrentAccessory(),
      setAccessory: (id) => this.setAccessory(id),
      getBondState: () => this.getBondState(),
      awardBond: (reason, xp, snacks, opts) => this.awardBond(reason, xp, snacks, opts),
      feedSnack: () => this.feedSnack(),
      claimDailyBonus: () => this.claimDailyBonus(),
      getLaserBestScore: () => this.laserBestScore,
      startLaserGame: () => this.startLaserGame(),
      stopLaserGame: () => this.stopLaserGame(),
      isMuted: () => this.isMuted(),
      toggleMute: () => this.toggleMute(),
      isQuietMode: () => this.isQuietMode(),
      toggleQuietMode: () => this.toggleQuietMode(),
      setDocked: (d) => this.setDocked(d),
      hideForHours: (h) => this.hideForHours(h),
    };
  }

  playAction(actionId, options = {}) {
    if (this.laserGame.active) return;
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
        if (this.currentActionId === action.id && !this.dragging && !this.laserGame.active) {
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
        this.laserGame.active ||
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
        this.laserGame.active ||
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
          !this.laserGame.active &&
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
  renderMenuMarkup() {
    const ctx = this.createActionContext();
    const char = this.getCurrentCharacter();
    const bond = computeBondProgress(this.bondXp);
    const dailyAvail = this.canClaimDaily();
    const menuActions = [...this.actions.values()].filter((a) => a.showInMenu);
    const linkCmds = [...this.commands.values()].filter((c) => c.group === 'link');
    const settingCmds = [...this.commands.values()].filter((c) => c.group === 'settings');
    const resolveLabel = (item) => (typeof item.label === 'function' ? item.label(ctx) : item.label);

    const xpHint = bond.isMaxLevel
      ? `MAX 满级羁绊 · ${bond.xp} XP`
      : `${bond.xpInLevel}/${bond.xpNeededForNext} XP · ${bond.percent}%`;

    return `
      <div class="pet-menu-head">
        <span>${escapeHtml(char.icon)} ${escapeHtml(char.code)} // ${escapeHtml(char.name)}</span>
        <button class="pet-menu-close" type="button" data-pet-menu-close aria-label="关闭菜单">×</button>
      </div>

      <!-- 伙伴档案 & 羁绊养成摘要 -->
      <div class="pet-bond-card">
        <div class="pet-bond-top">
          <div class="pet-bond-title">
            <span class="pet-bond-lv">Lv.${bond.level}</span>
            <span class="pet-bond-rank">${escapeHtml(bond.title)}</span>
          </div>
          <span class="pet-bond-snacks" title="可通过每日签到、完成待办/番茄钟/灵感、解锁游戏成就或追逐激光获取">🍖 ×${this.snacks}</span>
        </div>
        <div class="pet-bond-bar" aria-label="羁绊经验进度 ${bond.percent}%">
          <div class="pet-bond-bar-fill" style="width:${bond.percent}%"></div>
        </div>
        <div class="pet-bond-meta">
          <span>${escapeHtml(xpHint)}</span>
          <span>互动 ${this.totalInteractions}</span>
        </div>
        <div class="pet-bond-actions">
          <button class="pet-bond-btn is-feed ${this.snacks <= 0 ? 'is-empty' : ''}" type="button" role="menuitem" data-pet-feed title="消耗 1 份算力零食，获得 +25 羁绊 XP">
            🍖 投喂算力零食
          </button>
          <button class="pet-bond-btn is-daily ${dailyAvail ? 'is-ready' : 'is-claimed'}" type="button" role="menuitem" data-pet-daily title="每日领取 +3 算力零食与 +15 羁绊 XP">
            ${dailyAvail ? '🎁 每日签到 +3' : '✓ 今日已签到'}
          </button>
        </div>
      </div>

      <!-- 伙伴形态切换 -->
      <div class="pet-menu-section-label">COMPANION // 伙伴形态</div>
      <div class="pet-switch-grid">
        ${BUILTIN_CHARACTERS.map(
          (c) => `
            <button class="pet-switch-pill ${c.id === this.characterId ? 'is-active' : ''}" type="button" role="menuitem" data-pet-char="${escapeHtml(c.id)}" title="${escapeHtml(`${c.code} ${c.name} — ${c.tagline}`)}">
              <span class="pet-switch-ico">${escapeHtml(c.icon)}</span>
              <span class="pet-switch-txt">${escapeHtml(c.shortName)}</span>
            </button>
          `
        ).join('')}
      </div>

      <!-- 羁绊配饰佩戴 -->
      <div class="pet-menu-section-label">ACCESSORIES // 羁绊配饰</div>
      <div class="pet-switch-grid">
        ${BOND_ACCESSORIES.map((acc) => {
          const unlocked = isAccessoryUnlocked(acc.id, bond.level);
          const active = acc.id === this.equippedAccessory;
          return `
            <button class="pet-switch-pill ${active ? 'is-active' : ''} ${unlocked ? '' : 'is-locked'}" type="button" role="menuitem" data-pet-acc="${escapeHtml(acc.id)}" title="${escapeHtml(unlocked ? `${acc.label} · ${acc.desc}` : `Lv.${acc.unlockLevel} 解锁 · ${acc.label}`)}">
              <span class="pet-switch-ico">${escapeHtml(acc.icon)}</span>
              <span class="pet-switch-txt">${escapeHtml(unlocked ? acc.shortLabel : `Lv.${acc.unlockLevel}`)}</span>
            </button>
          `;
        }).join('')}
      </div>

      <!-- 15 秒实时小游戏入口 -->
      <button class="pet-laser-cta" type="button" role="menuitem" data-pet-laser-start>
        <span class="pet-laser-cta-main">
          <span class="pet-laser-cta-dot" aria-hidden="true"></span>
          <span>追逐激光点（15秒挑战）</span>
        </span>
        <span class="pet-laser-cta-best">MAX ${this.laserBestScore}</span>
      </button>

      <div class="pet-menu-divider"></div>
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
  }

  positionMenu(clientX, clientY) {
    if (!this.menuEl) return;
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

  openMenu(clientX, clientY) {
    if (!this.menuEl || this.laserGame.active) return;
    this.menuAnchor = { x: clientX, y: clientY };
    this.menuEl.innerHTML = this.renderMenuMarkup();
    this.menuEl.classList.add('open');
    this.menuOpen = true;
    this.stopPatrol();
    this.positionMenu(clientX, clientY);
  }

  refreshOpenMenu() {
    if (!this.menuOpen || !this.menuEl) return;
    const prevScroll = this.menuEl.scrollTop;
    this.menuEl.innerHTML = this.renderMenuMarkup();
    this.menuEl.scrollTop = prevScroll;
    this.positionMenu(this.menuAnchor.x, this.menuAnchor.y);
  }

  closeMenu() {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuEl?.classList.remove('open');
  }

  /* ==================== 交互事件绑定 ==================== */
  bindEvents() {
    // 0. 监听全站羁绊联动奖励事件（成就 / 番茄钟 / 待办 / 灵感等）
    window.addEventListener('neon:pet-reward', (e) => {
      this.handleSiteRewardEvent(e?.detail);
    });

    // 0.5 激光挑战 HUD 退出按钮
    this.laserHudEl?.addEventListener('click', (e) => {
      if (e.target.closest('[data-pet-laser-exit]')) {
        e.stopPropagation();
        this.stopLaserGame({ aborted: true });
      }
    });

    // 1. 悬停说话（安静模式下也支持悬停响应当前路由三类身份文案）
    this.actor.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || this.dragging || this.menuOpen || this.edgeMinimized || this.laserGame.active) {
        return;
      }
      const now = Date.now();
      if (now - this.lastHoverGreetAt < 6000) return;
      this.lastHoverGreetAt = now;
      const line = pickRouteGreeting(this.currentView, this.deps.getUser?.(), this.characterId);
      if (line) {
        this.say(line, 3400, { force: true });
      }
    });

    // 2. 拖拽 + 单击 + 连击晕眩
    this.actor.addEventListener('pointerdown', (e) => {
      if (e.button === 2 || this.laserGame.active) return;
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
      if (this.laserGame.active) return;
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

      // 非拖拽时：摸头呼噜检测（含节流好感奖励）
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
                this.totalInteractions += 1;
                this.playAction('purr', { userInitiated: true });
                this.awardBond('摸头呼噜', PET_REWARD_PRESETS.purr.xp, 0, {
                  eventType: 'purr',
                  cooldownMs: PET_REWARD_PRESETS.purr.cooldownMs,
                  silentBubble: true,
                });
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
        this.totalInteractions += 1;
        saveState({
          x: Math.round(this.x),
          y: Math.round(this.y),
          facing: this.facing,
          totalInteractions: this.totalInteractions,
        });
        this.playAction('jump', { silentLine: true, durationMs: 1100 });
        const char = this.getCurrentCharacter();
        this.say(char.voice?.land || '安全着陆！这个观景位视野不错 🐾', 2600, { force: true });
        return;
      }

      this.handleTapInteraction();
    };

    this.actor.addEventListener('pointerup', finishPointer);
    this.actor.addEventListener('pointercancel', finishPointer);

    this.actor.addEventListener('keydown', (e) => {
      if (this.laserGame.active) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.handleTapInteraction();
      } else if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        e.preventDefault();
        const rect = this.actor.getBoundingClientRect();
        this.openMenu(rect.left, rect.top);
      }
    });

    // 3. 右键菜单
    this.actor.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.laserGame.active) return;
      this.lastInteractAt = Date.now();
      this.openMenu(e.clientX, e.clientY);
    });

    // 4. 菜单点击分发
    this.menuEl.addEventListener('click', async (e) => {
      if (e.target.closest('[data-pet-menu-close]')) {
        this.closeMenu();
        return;
      }
      if (e.target.closest('[data-pet-feed]')) {
        this.lastInteractAt = Date.now();
        this.feedSnack();
        return;
      }
      if (e.target.closest('[data-pet-daily]')) {
        this.lastInteractAt = Date.now();
        this.claimDailyBonus();
        return;
      }
      const charBtn = e.target.closest('[data-pet-char]');
      if (charBtn) {
        this.lastInteractAt = Date.now();
        this.setCharacter(charBtn.dataset.petChar);
        return;
      }
      const accBtn = e.target.closest('[data-pet-acc]');
      if (accBtn) {
        this.lastInteractAt = Date.now();
        this.setAccessory(accBtn.dataset.petAcc);
        return;
      }
      if (e.target.closest('[data-pet-laser-start]')) {
        this.lastInteractAt = Date.now();
        this.closeMenu();
        this.startLaserGame();
        return;
      }
      const actBtn = e.target.closest('[data-pet-action]');
      if (actBtn) {
        const id = actBtn.dataset.petAction;
        this.closeMenu();
        this.lastInteractAt = Date.now();
        this.totalInteractions += 1;
        saveState({ totalInteractions: this.totalInteractions });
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

    // 5. 边缘收起胶囊 / 移动端 40px 圆标 / 缩边小头像点击唤出
    this.dockBtn.addEventListener('click', () => {
      if (this.edgeMinimized && !this.docked) {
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
      if (e.key === 'Escape') {
        if (this.laserGame.active) {
          this.stopLaserGame({ aborted: true });
          return;
        }
        if (this.menuOpen) this.closeMenu();
      }
    });

    // 6. 眼球追踪鼠标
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
          this.laserGame.active ||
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

    // 7. 页面滚动与缩放时按节流自动避让遮挡元素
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
      if (b.isMobile && saved.mobileDocked === undefined && !this.laserGame.active) {
        this.docked = true;
      }
      this.applyDockedUI();
      this.applyPosition({ animate: false });
      this.scheduleThrottledAvoid();
    });
  }

  handleTapInteraction() {
    if (this.laserGame.active) return;
    this.lastInteractAt = Date.now();
    this.totalInteractions += 1;
    saveState({ totalInteractions: this.totalInteractions });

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
      const char = this.getCurrentCharacter();
      this.say(char.voice?.wake || '唔… 被你戳醒啦，伸个懒腰继续营业 🐾', 3000, { force: true });
      return;
    }

    const tapPool = ['jump', 'jump', 'jump', 'curious', 'scan', 'laser'];
    const picked = tapPool[Math.floor(Math.random() * tapPool.length)];
    this.playAction(picked, { userInitiated: true });

    // 防刷节流：单击轻拍偶尔给微量好感
    this.awardBond('互动轻拍', PET_REWARD_PRESETS.tap.xp, 0, {
      eventType: 'tap',
      cooldownMs: PET_REWARD_PRESETS.tap.cooldownMs,
      silentBubble: true,
    });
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
    const inMegaStage =
      document.body.classList.contains('mega-stage-open') ||
      Boolean(
        document.getElementById('megaStageOverlay') &&
          getComputedStyle(document.getElementById('megaStageOverlay')).display !== 'none'
      );
    const hasOpenOverlay = Boolean(
      document.querySelector(
        '.modal-backdrop.open, .works-inspect-backdrop.open, .works-drawer-backdrop.open, .arcade-player.open, .arcade-studio-backdrop.open, .cmdk-backdrop.open, .oss-drawer-backdrop.open, .oss-detail-backdrop.open, .mega-stage-overlay.open'
      )
    );

    const shouldMinimize = hasOpenOverlay || inArcadePlayer || inMegaStage || inTrpgDesktop || inLounge;
    if (shouldMinimize !== this.edgeMinimized) {
      this.edgeMinimized = shouldMinimize;
      this.applyDockedUI();
      if (shouldMinimize) {
        if (this.laserGame.active) this.stopLaserGame({ aborted: false });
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

    if (
      this.docked ||
      this.hiddenForNow ||
      this.edgeMinimized ||
      this.muted ||
      this.quietMode ||
      this.laserGame.active
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastRouteGreetAt < 18000) return;
    const msg = pickRouteGreeting(this.currentView, this.deps.getUser?.(), this.characterId);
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
    setCharacter: (id, opts) => instance.setCharacter(id, opts),
    getCharacter: () => instance.getCurrentCharacter(),
    listCharacters: () => instance.listCharacters(),
    setAccessory: (id, opts) => instance.setAccessory(id, opts),
    getAccessory: () => instance.getCurrentAccessory(),
    listAccessories: () => instance.listAccessories(),
    getBondState: () => instance.getBondState(),
    awardBond: (reason, xp, snacks, opts) => instance.awardBond(reason, xp, snacks, opts),
    feedSnack: () => instance.feedSnack(),
    claimDailyBonus: () => instance.claimDailyBonus(),
    startLaserGame: () => instance.startLaserGame(),
    stopLaserGame: () => instance.stopLaserGame({ aborted: true }),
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
