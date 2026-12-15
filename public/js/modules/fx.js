import { $, $$ } from '../api.js';

/* ==================== 1. 赛博粒子 + 工作页自动降噪 + 低霓虹专注模式 ==================== */
const prefersReduced =
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const isMobileScreen = typeof window !== 'undefined' && window.innerWidth < 768;

let fxUserPref = localStorage.getItem('cyber_fx');
let fxEnabled = fxUserPref ? fxUserPref === 'on' : !prefersReduced && !isMobileScreen;
let lowNeonMode = localStorage.getItem('cyber_low_neon') === 'on';
let currentRouteIsWorkPage = false; // 工作型页面（待办/灵感/聊天）默认暂停粒子降噪（评审 1.2）
let fxRaf = null;
let nodes = [];
const mouse = { x: -9999, y: -9999 };

function syncHudDots() {
  const fxDot = $('#hudDotFx');
  const audioDot = $('#hudDotAudio');
  const lowBtn = $('#lowNeonToggleBtn');
  const fxBtn = $('#fxToggleBtn');

  const effectiveParticles = fxEnabled && !lowNeonMode && !currentRouteIsWorkPage;
  if (fxDot) fxDot.classList.toggle('on', effectiveParticles);
  if (audioDot) audioDot.classList.toggle('on', isPlaying);
  if (fxBtn) {
    fxBtn.textContent = fxEnabled ? '粒子背景：开启' : '粒子背景：关闭';
    fxBtn.classList.toggle('active', fxEnabled);
  }
  if (lowBtn) {
    lowBtn.textContent = lowNeonMode ? '低霓虹专注：已开启' : '低霓虹专注：关闭';
    lowBtn.classList.toggle('active', lowNeonMode);
  }
  document.documentElement.dataset.fx = lowNeonMode ? 'low' : 'normal';
}

export function setLowNeonMode(on) {
  lowNeonMode = Boolean(on);
  localStorage.setItem('cyber_low_neon', lowNeonMode ? 'on' : 'off');
  syncHudDots();
}

export function notifyRouteForFx(view) {
  // 待办 / 灵感 / 聊天 / 今日驾驶舱 属于高频工作页，自动暂停粒子避免视觉疲劳
  currentRouteIsWorkPage = ['todos', 'sparks', 'chat', 'today'].includes(view);
  const canvas = $('#cyberFxCanvas');
  if (canvas) {
    canvas.style.opacity = currentRouteIsWorkPage || lowNeonMode ? '0' : '1';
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
  const ctx = canvas.getContext('2d');

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = window.innerWidth < 768 ? 14 : 30;
    nodes = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.4,
      vy: (Math.random() - 0.5) * 0.4,
      color: i % 4 === 0 ? '#ff2a6d' : '#00f0ff',
      r: Math.random() * 1.5 + 1,
    }));
  };

  window.addEventListener('resize', resize);
  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
  });
  window.addEventListener('mouseleave', () => {
    mouse.x = -9999;
    mouse.y = -9999;
  });

  let lastFrameTime = 0;
  const draw = (ts = 0) => {
    if (!fxEnabled) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      fxRaf = null;
      return;
    }
    fxRaf = requestAnimationFrame(draw);

    if (
      document.hidden ||
      lowNeonMode ||
      currentRouteIsWorkPage ||
      document.querySelector('.modal-backdrop.open')
    ) {
      return;
    }
    if (ts - lastFrameTime < 36) return;
    lastFrameTime = ts;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      a.x += a.vx;
      a.y += a.vy;
      if (a.x < 0 || a.x > canvas.width) a.vx *= -1;
      if (a.y < 0 || a.y > canvas.height) a.vy *= -1;

      const mdx = mouse.x - a.x;
      const mdy = mouse.y - a.y;
      const mdist = Math.hypot(mdx, mdy);
      if (mdist > 20 && mdist < 140) {
        a.x += (mdx / mdist) * 0.3;
        a.y += (mdy / mdist) * 0.3;
      }

      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fillStyle = a.color;
      ctx.globalAlpha = 0.55;
      ctx.fill();

      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < 125) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = a.color;
          ctx.globalAlpha = (1 - dist / 125) * 0.18;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  };

  resize();
  syncHudDots();
  if (fxEnabled) draw();

  $('#fxToggleBtn')?.addEventListener('click', () => {
    fxEnabled = !fxEnabled;
    localStorage.setItem('cyber_fx', fxEnabled ? 'on' : 'off');
    if (fxEnabled) currentRouteIsWorkPage = false;
    const c = $('#cyberFxCanvas');
    if (c) c.style.opacity = fxEnabled && !lowNeonMode ? '1' : '0';
    syncHudDots();
    if (fxEnabled && !fxRaf) draw();
  });

  $('#lowNeonToggleBtn')?.addEventListener('click', () => {
    setLowNeonMode(!lowNeonMode);
  });
}

/* ==================== 2. Web Audio 赛博氛围合成器 & 场景联动 ==================== */
let audioCtx = null;
let masterGain = null;
let analyser = null;
let activeNodes = [];
let currentScene = 'rain';
let isPlaying = false;
let vizRaf = null;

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

function drawIdleWaveform(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.38)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = 0; x <= w; x += 4) {
    const y = h / 2 + Math.sin(x * 0.09) * 4;
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.fillStyle = '#6b7f99';
  ctx.font = '10px Consolas, monospace';
  ctx.fillText('STANDBY // 点击启动音景', 10, 13);
}

function drawSpectrum() {
  const canvas = $('#ambientVizCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  if (!isPlaying || !analyser) {
    drawIdleWaveform(ctx, w, h);
    vizRaf = null;
    return;
  }

  ctx.clearRect(0, 0, w, h);
  const bars = 26;
  const barW = Math.floor((w - (bars - 1) * 3) / bars);
  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(data);
  const step = Math.max(1, Math.floor(data.length / bars));

  for (let i = 0; i < bars; i++) {
    const val = data[i * step] / 255;
    const bh = Math.max(5, Math.round(val * (h - 6)));
    ctx.fillStyle = i % 5 === 0 ? '#ff2a6d' : '#00f0ff';
    ctx.fillRect(i * (barW + 3), h - bh, barW, bh);
  }
  vizRaf = requestAnimationFrame(drawSpectrum);
}

/**
 * 音景 × 场景联动（评审 4.3.1）：仅当用户已开启音景时平滑切换声景，不强行打扰静音用户
 */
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

  const togglePlay = async () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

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
      buildScene(currentScene);
      isPlaying = true;
      if (!vizRaf) drawSpectrum();
    }
    syncUI();
    if (!isPlaying) drawSpectrum();
  };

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
}
