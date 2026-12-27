import { $, $$ } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { sampleAmbientEnergy, setCyberBgOverdrive } from '../fx.js';
import { cyberAudio } from './AudioEngine.js';
import { BentoCommandGrid } from './BentoCommandGrid.js';
import { CharacterHUD } from './CharacterHUD.js';
import { CyberTerminal } from './CyberTerminal.js';
import { FlagshipShowcase } from './FlagshipShowcase.js';

let characterHud = null;
let bentoGrid = null;
let cyberTerminal = null;
let flagshipShowcase = null;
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

  const updateClockNow = () => {
    if (!clockHmsEl && !clockEl) return;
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
  };

  // 脚本初始化时立即写入真实当前时间，杜绝先闪现 00:00:00.000
  updateClockNow();

  let lastUiUpdate = 0;
  const loop = (ts) => {
    if (hudLoopPaused) {
      hudLoopRaf = null;
      return;
    }
    hudLoopRaf = requestAnimationFrame(loop);
    if (document.hidden || ts - lastUiUpdate < 42) return;
    lastUiUpdate = ts;

    updateClockNow();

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

  // 终端折叠开关（默认紧凑，一键展开完整黑客交互终端）
  const termToggle = $('#homeTerminalToggleBtn');
  const termWrap = $('#homeTerminalCollapsible');
  if (termToggle && termWrap) {
    termToggle.addEventListener('click', () => {
      const expanded = termWrap.classList.toggle('is-expanded');
      termToggle.textContent = expanded ? '收起终端 ▴' : '黑客终端 ▾';
      termToggle.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        setTimeout(() => $('#cyberTermInput')?.focus?.(), 120);
      }
    });
  }

  $('#homeQuickRandomGameBtn')?.addEventListener('click', () => {
    flagshipShowcase?.launchRandomGame();
  });

  document.addEventListener(
    'pointerover',
    (e) => {
      if (!cyberAudio.isEnabled()) return;
      const hit = e.target.closest(
        '.deck-card, .bento-jump-btn, .summon-capsule-btn, .terminal-chip, .mech-overdrive-switch, .nav-tab, .btn-primary, .home-game-tile'
      );
      if (hit && !hit.contains(e.relatedTarget)) {
        cyberAudio.playHover();
      }
    },
    { passive: true }
  );
}

export function initNeuralHomepage({
  getUser,
  onNavigate,
  onSummonChat,
  onOpenWork,
  onLaunchGame,
  onOpenOss,
  onJumpTrpgRoom,
  onOpenAccount,
  onCycleAmbient,
}) {
  bindHudControlsAndHoverSfx();
  startTopHudLoop();

  flagshipShowcase = new FlagshipShowcase({
    stageMount: $('#homeFlagshipStageMount'),
    discoverMount: $('#homeDiscoverMount'),
    onNavigate,
    onOpenWork,
    onLaunchGame,
    onOpenOss,
    onJumpTrpgRoom,
  }).mount();

  characterHud = new CharacterHUD($('#characterHudMount'), {
    getUser,
    onNavigate,
    onLaunchGame,
    onOpenAccount,
    onCycleAmbient,
    onLaunchRandomGame: () => flagshipShowcase?.launchRandomGame(),
  }).mount();

  bentoGrid = new BentoCommandGrid($('#bentoCommandMount'), {
    getUser,
    onNavigate,
    onSummonChat,
    onDiceAlert: showFullScreenBanner,
  }).mount();

  cyberTerminal = new CyberTerminal($('#cyberTerminalMount'), {
    onNavigate,
    onToggleOverdrive: toggleOverdriveMode,
    getOverdrive: () => overdriveActive,
    onFullBanner: showFullScreenBanner,
    onLaunchGame,
  }).mount();

  setOverdriveMode(overdriveActive, false);

  window.addEventListener(
    'beforeunload',
    () => {
      if (hudLoopRaf) cancelAnimationFrame(hudLoopRaf);
      characterHud?.destroy();
      bentoGrid?.destroy();
      flagshipShowcase?.destroy();
      cyberTerminal?.destroy();
    },
    { once: true }
  );
}

export async function refreshNeuralHomepage(liveStats = null) {
  await Promise.all([
    characterHud?.refreshFromServer(liveStats),
    bentoGrid?.refreshData(),
    flagshipShowcase?.refresh(),
  ]);
}
