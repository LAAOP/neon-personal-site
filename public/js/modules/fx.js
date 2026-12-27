import { $, $$ } from '../api.js';
import { CyberBackground } from './home/CyberBackground.js';

/* ==================== 1. 3D 赛博空间背景控制器 + 低霓虹专注模式 ==================== */
const prefersReduced =
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function detectLowSpecDevice() {
  if (typeof navigator === 'undefined') return Boolean(prefersReduced);
  const cores = Number(navigator.hardwareConcurrency || 0);
  const mem = Number(navigator.deviceMemory || 0);
  const saveData = Boolean(navigator.connection?.saveData);
  return Boolean(
    (cores > 0 && cores <= 4) ||
      (mem > 0 && mem <= 4) ||
      saveData ||
      prefersReduced
  );
}

const storedLowNeon = localStorage.getItem('cyber_low_neon');
const storedFxPref = localStorage.getItem('cyber_fx');
const userHasExplicitFxPref = storedLowNeon !== null || storedFxPref !== null;
let autoLowSpecEnabled = !userHasExplicitFxPref && detectLowSpecDevice();
let lowNeonMode = storedLowNeon !== null ? storedLowNeon === 'on' : autoLowSpecEnabled;
let bgEngine = null;
let modalPauseCount = 0;

// Web Audio 氛围音景状态
let audioCtx = null;
let masterGain = null;
let analyser = null;
let activeNodes = [];
let currentScene = 'rain';
let isPlaying = false;
let vizRaf = null;
let vizResizeObserver = null;
let vizLogicalW = 360;
let vizLogicalH = 42;
let duckedForMedia = false;
let wasPlayingBeforeDuck = false;
let duckFadeTimer = null;
let ambientSyncUIFn = null;
let ambientTogglePlayFn = null;

export function pauseParticlesForModal() {
  modalPauseCount += 1;
  bgEngine?.setPaused(true);
}

export function resumeParticlesAfterModal() {
  modalPauseCount = Math.max(0, modalPauseCount - 1);
  if (modalPauseCount === 0) {
    bgEngine?.setPaused(false);
  }
}

export function duckAmbientForMedia() {
  if (duckedForMedia) return;
  if (!isPlaying) {
    wasPlayingBeforeDuck = false;
    return;
  }
  wasPlayingBeforeDuck = true;
  duckedForMedia = true;
  clearTimeout(duckFadeTimer);

  if (audioCtx && masterGain) {
    const now = audioCtx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
      masterGain.gain.setTargetAtTime(0.0001, now, 0.055);
    } catch {
      // ignore
    }
    duckFadeTimer = setTimeout(() => {
      if (!duckedForMedia) return;
      stopSoundNodes();
      isPlaying = false;
      ambientSyncUIFn?.();
      drawSpectrum();
    }, 220);
  } else {
    stopSoundNodes();
    isPlaying = false;
    ambientSyncUIFn?.();
    drawSpectrum();
  }
}

export function restoreAmbientAfterMedia() {
  clearTimeout(duckFadeTimer);
  duckFadeTimer = null;
  if (!duckedForMedia) return;
  const shouldResume = wasPlayingBeforeDuck;
  duckedForMedia = false;
  wasPlayingBeforeDuck = false;

  if (!shouldResume || !audioCtx || !masterGain) return;

  const targetVol = Number($('#ambientVolume')?.value || 0.35);
  const doFadeIn = () => {
    if (!isPlaying) {
      buildScene(currentScene);
      isPlaying = true;
    }
    const now = audioCtx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
      masterGain.gain.setTargetAtTime(targetVol, now, 0.09);
    } catch {
      masterGain.gain.value = targetVol;
    }
    if (!vizRaf) drawSpectrum();
    ambientSyncUIFn?.();
  };

  if (audioCtx.state === 'suspended') {
    audioCtx.resume().then(doFadeIn).catch(() => {});
  } else {
    doFadeIn();
  }
}

export function isAmbientPlaying() {
  return isPlaying;
}

export function getCurrentAmbientScene() {
  return currentScene;
}

export function sampleAmbientEnergy() {
  if (!isPlaying || !analyser) return null;
  const buf = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(buf);
  return buf;
}

function syncHudDots() {
  const fxDot = $('#hudDotFx');
  const audioDot = $('#hudDotAudio');
  const lowBtn = $('#lowNeonToggleBtn');
  const fxBtn = $('#fxToggleBtn');
  const autoHint = $('#hudAutoLowSpecHint');
  const fxEnabled = bgEngine ? bgEngine.enabled : true;

  if (fxDot) fxDot.classList.toggle('on', fxEnabled && !lowNeonMode);
  if (audioDot) audioDot.classList.toggle('on', isPlaying);
  if (fxBtn) {
    fxBtn.textContent = fxEnabled ? '3D空间背景：开启' : '3D空间背景：关闭';
    fxBtn.classList.toggle('active', fxEnabled);
  }
  if (lowBtn) {
    lowBtn.textContent = lowNeonMode ? '低霓虹专注：已开启' : '低霓虹专注：关闭';
    lowBtn.classList.toggle('active', lowNeonMode);
  }
  if (autoHint) {
    autoHint.style.display = autoLowSpecEnabled && lowNeonMode ? 'block' : 'none';
  }
  document.documentElement.dataset.fx = lowNeonMode ? 'low' : 'normal';
}

export function setLowNeonMode(on, { manual = true } = {}) {
  lowNeonMode = Boolean(on);
  if (manual) {
    autoLowSpecEnabled = false;
    localStorage.setItem('cyber_low_neon', lowNeonMode ? 'on' : 'off');
  }
  if (bgEngine) {
    if (lowNeonMode) {
      bgEngine.setPaused(true);
    } else if (modalPauseCount === 0 && bgEngine.enabled) {
      bgEngine.setPaused(false);
    }
    if (bgEngine.canvas) {
      bgEngine.canvas.style.opacity = lowNeonMode || !bgEngine.enabled ? '0' : '1';
    }
  }
  syncHudDots();
}

export function setCyberBgOverdrive(active) {
  bgEngine?.setOverdrive(active);
}

export function notifyRouteForFx(view) {
  if (!lowNeonMode) {
    bgEngine?.setRouteView(view);
  }
  syncHudDots();
}

export function triggerGlitchFlash() {
  if (prefersReduced || lowNeonMode) return;
  document.body.classList.add('glitch-flash');
  setTimeout(() => document.body.classList.remove('glitch-flash'), 420);
}

export function initCyberParticles() {
  const canvas = $('#cyberFxCanvas');
  if (!canvas) return;
  if (bgEngine) bgEngine.destroy();

  bgEngine = new CyberBackground(canvas).mount();
  if ((prefersReduced || autoLowSpecEnabled) && localStorage.getItem('cyber_fx') === null) {
    bgEngine.setPaused(true);
    if (bgEngine.canvas) bgEngine.canvas.style.opacity = '0';
  }
  syncHudDots();

  $('#fxToggleBtn')?.addEventListener('click', () => {
    autoLowSpecEnabled = false;
    const next = !bgEngine.enabled;
    bgEngine.setEnabled(next);
    if (next && !lowNeonMode && modalPauseCount === 0) {
      bgEngine.setPaused(false);
      if (bgEngine.canvas) bgEngine.canvas.style.opacity = '1';
    }
    syncHudDots();
  });

  $('#lowNeonToggleBtn')?.addEventListener('click', () => {
    setLowNeonMode(!lowNeonMode, { manual: true });
  });

  window.addEventListener(
    'beforeunload',
    () => {
      bgEngine?.destroy();
    },
    { once: true }
  );
}

/* ==================== 2. Web Audio 赛博氛围音景合成器 & 场景联动 ==================== */
function stopSoundNodes() {
  for (const n of activeNodes) {
    try {
      n.stop?.();
      n.disconnect?.();
    } catch {
      // ignore
    }
  }
  activeNodes = [];
}

function createNoiseBuffer(ctx, seconds = 3) {
  const len = ctx.sampleRate * seconds;
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.04 * white) / 1.04;
    data[i] = last * 3.2;
  }
  return buffer;
}

function buildScene(scene) {
  if (!audioCtx || !masterGain) return;
  stopSoundNodes();

  if (scene === 'rain') {
    const src = audioCtx.createBufferSource();
    src.buffer = createNoiseBuffer(audioCtx, 4);
    src.loop = true;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 950;
    bp.Q.value = 0.65;
    const lfo = audioCtx.createOscillator();
    const lfoGain = audioCtx.createGain();
    lfo.frequency.value = 0.14;
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(bp.frequency);
    src.connect(bp).connect(masterGain);
    src.start();
    lfo.start();
    activeNodes.push(src, bp, lfo, lfoGain);
  } else if (scene === 'synth') {
    const freqs = [110, 164.81, 220, 261.63];
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    lp.Q.value = 3.5;
    const lfo = audioCtx.createOscillator();
    const lfoGain = audioCtx.createGain();
    lfo.frequency.value = 0.22;
    lfoGain.gain.value = 220;
    lfo.connect(lfoGain).connect(lp.frequency);
    lfo.start();
    lp.connect(masterGain);
    activeNodes.push(lp, lfo, lfoGain);
    freqs.forEach((f, idx) => {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      osc.detune.value = (idx - 1.5) * 9;
      g.gain.value = 0.09;
      osc.connect(g).connect(lp);
      osc.start();
      activeNodes.push(osc, g);
    });
  } else if (scene === 'lofi') {
    const src = audioCtx.createBufferSource();
    src.buffer = createNoiseBuffer(audioCtx, 3);
    src.loop = true;
    const hp = audioCtx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const gNoise = audioCtx.createGain();
    gNoise.gain.value = 0.16;
    src.connect(hp).connect(gNoise).connect(masterGain);
    src.start();
    const pad = audioCtx.createOscillator();
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 320;
    const gPad = audioCtx.createGain();
    gPad.gain.value = 0.22;
    pad.type = 'triangle';
    pad.frequency.value = 146.83;
    pad.connect(lp).connect(gPad).connect(masterGain);
    pad.start();
    activeNodes.push(src, hp, gNoise, pad, lp, gPad);
  } else {
    const o1 = audioCtx.createOscillator();
    const o2 = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o1.type = 'sine';
    o2.type = 'sine';
    o1.frequency.value = 73.42;
    o2.frequency.value = 77.42;
    g.gain.value = 0.24;
    o1.connect(g);
    o2.connect(g);
    g.connect(masterGain);
    o1.start();
    o2.start();
    activeNodes.push(o1, o2, g);
  }
}

function syncAmbientCanvasDpr(canvas) {
  if (!canvas) return { w: 360, h: 42 };
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(180, Math.round(rect.width || canvas.clientWidth || 360));
  const cssH = Math.max(36, Math.round(rect.height || canvas.clientHeight || 42));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  vizLogicalW = cssW;
  vizLogicalH = cssH;
  return { w: cssW, h: cssH };
}

function drawIdleWaveform(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(0, 243, 255, 0.38)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = 0; x <= w; x += 4) {
    const y = h / 2 + Math.sin(x * 0.09) * 4;
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.fillStyle = '#9fb8cc';
  ctx.font = '11px "JetBrains Mono", Consolas, monospace';
  ctx.textBaseline = 'top';
  ctx.fillText('STANDBY // 点击启动音景', 10, 6);
}

function drawSpectrum() {
  const canvas = $('#ambientVizCanvas');
  if (!canvas) return;
  const { w, h } = syncAmbientCanvasDpr(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (!isPlaying || !analyser) {
    drawIdleWaveform(ctx, w, h);
    vizRaf = null;
    return;
  }

  ctx.clearRect(0, 0, w, h);
  const bars = Math.max(18, Math.min(36, Math.floor(w / 14)));
  const barW = Math.max(3, Math.floor((w - (bars - 1) * 3) / bars));
  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(data);
  const step = Math.max(1, Math.floor(data.length / bars));

  for (let i = 0; i < bars; i++) {
    const val = data[i * step] / 255;
    const bh = Math.max(5, Math.round(val * (h - 6)));
    ctx.fillStyle = i % 5 === 0 ? '#FF00FF' : '#00F3FF';
    ctx.fillRect(i * (barW + 3), h - bh, barW, bh);
  }
  vizRaf = requestAnimationFrame(drawSpectrum);
}

export function syncSceneWithActivity(sceneKey) {
  if (!['rain', 'synth', 'lofi', 'orbit'].includes(sceneKey)) return;
  currentScene = sceneKey;
  $$('[data-ambient-scene]').forEach((b) =>
    b.classList.toggle('active', b.dataset.ambientScene === currentScene)
  );
  if (isPlaying) {
    buildScene(currentScene);
  }
}

export async function toggleAmbientPlay() {
  if (typeof ambientTogglePlayFn === 'function') {
    await ambientTogglePlayFn();
  }
  return isPlaying;
}

export async function cycleAmbientScene() {
  const order = ['rain', 'synth', 'lofi', 'orbit'];
  const idx = order.indexOf(currentScene);
  currentScene = order[(idx + 1) % order.length];
  if (!isPlaying && typeof ambientTogglePlayFn === 'function') {
    await ambientTogglePlayFn();
  } else {
    if (isPlaying) buildScene(currentScene);
    ambientSyncUIFn?.();
  }
  return currentScene;
}

export function initAmbientSynth() {
  const syncUI = () => {
    $$('.ambient-toggle-btn').forEach((btn) => {
      btn.textContent = isPlaying ? '⏸ 暂停音景' : '▶ 启动音景';
      btn.classList.toggle('btn-primary', !isPlaying);
    });
    $$('[data-ambient-scene]').forEach((b) =>
      b.classList.toggle('active', b.dataset.ambientScene === currentScene)
    );
    syncHudDots();
  };
  ambientSyncUIFn = syncUI;

  const togglePlay = async () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    clearTimeout(duckFadeTimer);
    duckFadeTimer = null;
    duckedForMedia = false;
    wasPlayingBeforeDuck = false;

    if (!audioCtx) {
      audioCtx = new AudioCtx();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = Number($('#ambientVolume')?.value || 0.35);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      masterGain.connect(analyser);
      analyser.connect(audioCtx.destination);
    }

    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    if (isPlaying) {
      stopSoundNodes();
      isPlaying = false;
    } else {
      const vol = Number($('#ambientVolume')?.value || 0.35);
      try {
        masterGain.gain.cancelScheduledValues(audioCtx.currentTime);
        masterGain.gain.setValueAtTime(vol, audioCtx.currentTime);
      } catch {
        masterGain.gain.value = vol;
      }
      buildScene(currentScene);
      isPlaying = true;
      if (!vizRaf) drawSpectrum();
    }
    syncUI();
    if (!isPlaying) drawSpectrum();
  };
  ambientTogglePlayFn = togglePlay;

  $$('.ambient-toggle-btn').forEach((b) => b.addEventListener('click', togglePlay));

  $$('[data-ambient-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentScene = btn.dataset.ambientScene;
      syncUI();
      if (isPlaying) buildScene(currentScene);
    });
  });

  $('#ambientVolume')?.addEventListener('input', (e) => {
    if (masterGain && audioCtx) {
      masterGain.gain.setTargetAtTime(Number(e.target.value), audioCtx.currentTime, 0.05);
    }
  });

  syncUI();
  drawSpectrum();

  const vizCanvas = $('#ambientVizCanvas');
  if (vizCanvas && typeof ResizeObserver !== 'undefined') {
    vizResizeObserver?.disconnect();
    vizResizeObserver = new ResizeObserver(() => {
      syncAmbientCanvasDpr(vizCanvas);
      if (!isPlaying) drawSpectrum();
    });
    vizResizeObserver.observe(vizCanvas);
  }
}
