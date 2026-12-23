import { $, $$ } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { sampleAmbientEnergy, setCyberBgOverdrive } from '../fx.js';
import { cyberAudio } from './AudioEngine.js';
import { BentoCommandGrid } from './BentoCommandGrid.js';
import { CharacterHUD } from './CharacterHUD.js';
import { CyberTerminal } from './CyberTerminal.js';
import { WorksFilmstrip } from './WorksFilmstrip.js';
import { ArcadeHighScoreStrip } from './ArcadeHighScoreStrip.js';

let characterHud = null;
let bentoGrid = null;
let cyberTerminal = null;
let worksFilmstrip = null;
let arcadeHighScoreStrip = null;
let overdriveActive = localStorage.getItem('neural_overdrive') === 'on';
let hudLoopRaf = null;
let hudLoopPaused = false;
let bannerTimer = null;

/**
 * 全屏大成功 / 大失败 / 防火墙警报闪光横幅
 */
export function showFullScreenBanner(kind, message) {
  let banner = $('#cyberFullAlertBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'cyberFullAlertBanner';
    banner.className = 'cyber-full-alert-banner';
    document.body.appendChild(banner);
  }

  clearTimeout(bannerTimer);
  banner.className = `cyber-full-alert-banner open ${kind === 'critical' ? 'is-critical' : 'is-fumble'}`;
  banner.innerHTML = `<div class="alert-banner-core">${message}</div>`;

  bannerTimer = setTimeout(() => {
    banner.classList.remove('open');
  }, 2100);
}

/**
 * 切换 NETRUNNER (常规) <-> OVERDRIVE / BLACKWALL (荒坂黑墙超频) 双主题模式
 */
export function setOverdriveMode(nextState, withShockEffect = true) {
  overdriveActive = Boolean(nextState);
  localStorage.setItem('neural_overdrive', overdriveActive ? 'on' : 'off');
  document.documentElement.dataset.theme = overdriveActive ? 'overdrive' : 'netrunner';

  setCyberBgOverdrive(overdriveActive);
  cyberTerminal?.syncOverdrivePrompt(overdriveActive);

  const mechBtn = $('#overdriveSwitchBtn');
  if (mechBtn) {
    mechBtn.classList.toggle('active', overdriveActive);
    mechBtn.setAttribute('aria-pressed', String(overdriveActive));
  }
  const sysTitle = $('#navSystemId');
  if (sysTitle) {
    sysTitle.textContent = overdriveActive
      ? HOMEPAGE_CONFIG.hud.overdriveSystemId || 'BLACKWALL'
      : HOMEPAGE_CONFIG.hud.systemId || 'NEON // OS';
  }
  const brandBtn = $('#brandHomeBtn') || $('.brand-wrap');
  if (brandBtn) {
    brandBtn.title = overdriveActive
      ? HOMEPAGE_CONFIG.hud.overdriveStatus
      : HOMEPAGE_CONFIG.hud.subStatus;
  }

  if (withShockEffect) {
    cyberAudio.playOverdrive(overdriveActive);
    document.body.classList.remove('overdrive-shock');
    void document.body.offsetWidth;
    document.body.classList.add('overdrive-shock');
    setTimeout(() => document.body.classList.remove('overdrive-shock'), 320);
  }
  return overdriveActive;
}

export function toggleOverdriveMode() {
  return setOverdriveMode(!overdriveActive, true);
}

/**
 * 顶部 HUD 毫秒级赛博实时时钟 + 动态霓虹迷你频谱柱循环
 */
function startTopHudLoop() {
  const clockEl = $('#hudClock');
  const clockHmsEl = $('#hudClockHms');
  const clockMsEl = $('#hudClockMs');
  const specContainer = $('#hudSpectrumBars');
  const barCount = HOMEPAGE_CONFIG.hud.spectrumBars || 10;

  if (specContainer && !specContainer.children.length) {
    specContainer.innerHTML = Array.from(
      { length: barCount },
      () => '<i class="hud-spec-bar"></i>'
    ).join('');
  }
  const barEls = $$('#hudSpectrumBars .hud-spec-bar');

  let lastUiUpdate = 0;
  const loop = (ts) => {
    if (hudLoopPaused) {
      hudLoopRaf = null;
      return;
    }
    hudLoopRaf = requestAnimationFrame(loop);
    if (document.hidden || ts - lastUiUpdate < 42) return;
    lastUiUpdate = ts;

    // 1. 精确到毫秒的赛博实时时钟 HH:MM:SS(.mmm)，≤1200px 由 CSS 隐藏毫秒段
    if (clockHmsEl || clockEl) {
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, '0');
      const pad3 = (n) => String(n).padStart(3, '0');
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      const ms = `.${pad3(now.getMilliseconds())}`;
      if (clockHmsEl && clockMsEl) {
        if (clockHmsEl.textContent !== hms) clockHmsEl.textContent = hms;
        clockMsEl.textContent = ms;
      } else if (clockEl) {
        clockEl.textContent = `${hms}${ms}`;
      }
    }

    // 2. 8~12 根动态霓虹频谱柱（融合音效引擎 + 氛围音景真实频谱；静音时平滑模拟律动）
    if (barEls.length) {
      const levels = cyberAudio.sampleSpectrum(barEls.length, ts, overdriveActive);
      const ambientBuf = sampleAmbientEnergy();
      for (let i = 0; i < barEls.length; i++) {
        let lv = levels[i];
        if (ambientBuf) {
          const ambVal = ambientBuf[Math.min(ambientBuf.length - 1, i * 2 + 1)] / 255;
          lv = Math.min(1, Math.max(lv, ambVal * 0.92));
        }
        barEls[i].style.transform = `scaleY(${lv.toFixed(3)})`;
      }
    }
  };

  if (hudLoopRaf) cancelAnimationFrame(hudLoopRaf);
  if (!hudLoopPaused) {
    hudLoopRaf = requestAnimationFrame(loop);
  }
}

export function pauseHomeHudLoop() {
  hudLoopPaused = true;
  if (hudLoopRaf) {
    cancelAnimationFrame(hudLoopRaf);
    hudLoopRaf = null;
  }
  cyberTerminal?.toggleMatrix(false);
}

export function resumeHomeHudLoop() {
  if (!hudLoopPaused) return;
  hudLoopPaused = false;
  startTopHudLoop();
}

function bindHudControlsAndHoverSfx() {
  const sysTitle = $('#navSystemId');
  if (sysTitle) sysTitle.textContent = HOMEPAGE_CONFIG.hud.systemId;

  const sfxBtn = $('#sfxToggleBtn');
  const syncSfxBtn = () => {
    if (!sfxBtn) return;
    const on = cyberAudio.isEnabled();
    sfxBtn.classList.toggle('active', on);
    sfxBtn.setAttribute('aria-pressed', String(on));
    sfxBtn.textContent = on ? '🔊 交互音效：开启' : '🔇 交互音效：关闭';
  };
  syncSfxBtn();

  sfxBtn?.addEventListener('click', () => {
    cyberAudio.toggle();
    syncSfxBtn();
  });

  $('#overdriveSwitchBtn')?.addEventListener('click', () => {
    toggleOverdriveMode();
  });

  // 全局轻量委托：悬停卡片与战术按钮触发微弱高频滴答声
  document.addEventListener(
    'pointerover',
    (e) => {
      if (!cyberAudio.isEnabled()) return;
      const hit = e.target.closest(
        '.deck-card, .bento-jump-btn, .summon-capsule-btn, .terminal-chip, .mech-overdrive-switch, .nav-tab, .btn-primary'
      );
      if (hit && !hit.contains(e.relatedTarget)) {
        cyberAudio.playHover();
      }
    },
    { passive: true }
  );
}

export function initNeuralHomepage({ getUser, onNavigate, onSummonChat, onOpenWork, onLaunchGame }) {
  bindHudControlsAndHoverSfx();
  startTopHudLoop();

  characterHud = new CharacterHUD($('#characterHudMount')).mount();
  bentoGrid = new BentoCommandGrid($('#bentoCommandMount'), {
    getUser,
    onNavigate,
    onSummonChat,
    onDiceAlert: showFullScreenBanner,
  }).mount();
  worksFilmstrip = new WorksFilmstrip($('#homeWorksFilmstripMount'), {
    onOpenWork,
    onOpenArchive: () => onNavigate?.('works'),
  }).mount();
  arcadeHighScoreStrip = new ArcadeHighScoreStrip($('#homeArcadeHighScoreMount'), {
    onLaunchGame,
    onOpenArcade: () => onNavigate?.('arcade'),
  }).mount();
  cyberTerminal = new CyberTerminal($('#cyberTerminalMount'), {
    onNavigate,
    onToggleOverdrive: toggleOverdriveMode,
    getOverdrive: () => overdriveActive,
    onFullBanner: showFullScreenBanner,
    onLaunchGame,
  }).mount();

  // 应用初始主题状态（首次加载不触发震屏）
  setOverdriveMode(overdriveActive, false);

  window.addEventListener(
    'beforeunload',
    () => {
      if (hudLoopRaf) cancelAnimationFrame(hudLoopRaf);
      characterHud?.destroy();
      bentoGrid?.destroy();
      worksFilmstrip?.destroy();
      arcadeHighScoreStrip?.destroy();
      cyberTerminal?.destroy();
    },
    { once: true }
  );
}

export async function refreshNeuralHomepage(liveStats = null) {
  await Promise.all([
    bentoGrid?.refreshData(),
    worksFilmstrip?.refresh(),
    arcadeHighScoreStrip?.refresh(),
  ]);
  if (liveStats) {
    characterHud?.animateCounters(liveStats);
  }
}
