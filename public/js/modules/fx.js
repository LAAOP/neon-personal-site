import { $, $$ } from '../api.js';

/* ==================== 1. 赛博粒子神经网格背景 ==================== */
let fxEnabled = localStorage.getItem('cyber_fx') !== 'off';
let fxRaf = null;
let nodes = [];
const mouse = { x: -9999, y: -9999 };

export function initCyberParticles() {
  const canvas = $('#cyberFxCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const toggleBtn = $('#fxToggleBtn');

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = window.innerWidth < 768 ? 18 : 36;
    nodes = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.45,
      vy: (Math.random() - 0.5) * 0.45,
      color: i % 3 === 0 ? '#ff007f' : i % 5 === 0 ? '#fcee0a' : '#00f0ff',
      r: Math.random() * 1.6 + 1.1,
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

    // 弹窗打开或标签页后台时跳过重绘，大幅降低 GPU 占用，并节流至 ~28fps
    if (document.hidden || document.querySelector('.modal-backdrop.open')) return;
    if (ts - lastFrameTime < 35) return;
    lastFrameTime = ts;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      a.x += a.vx;
      a.y += a.vy;
      if (a.x < 0 || a.x > canvas.width) a.vx *= -1;
      if (a.y < 0 || a.y > canvas.height) a.vy *= -1;

      // 轻微鼠标引力
      const mdx = mouse.x - a.x;
      const mdy = mouse.y - a.y;
      const mdist = Math.hypot(mdx, mdy);
      if (mdist > 20 && mdist < 150) {
        a.x += (mdx / mdist) * 0.35;
        a.y += (mdy / mdist) * 0.35;
      }

      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fillStyle = a.color;
      ctx.globalAlpha = 0.65;
      ctx.fill();

      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < 130) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = a.color;
          ctx.globalAlpha = (1 - dist / 130) * 0.2;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  };

  const syncBtn = () => {
    if (!toggleBtn) return;
    toggleBtn.textContent = fxEnabled ? '✨ 粒子开' : '✨ 粒子关';
    toggleBtn.classList.toggle('btn-primary', fxEnabled);
  };

  resize();
  syncBtn();
  if (fxEnabled) draw();

  toggleBtn?.addEventListener('click', () => {
    fxEnabled = !fxEnabled;
    localStorage.setItem('cyber_fx', fxEnabled ? 'on' : 'off');
    syncBtn();
    if (fxEnabled && !fxRaf) draw();
  });
}

/* ==================== 2. Web Audio 赛博氛围合成器 + 实时频谱 ==================== */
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
    // deep orbit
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

function drawSpectrum() {
  const canvas = $('#ambientVizCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const bars = 28;
  const barW = Math.floor((w - (bars - 1) * 3) / bars);

  if (!isPlaying || !analyser) {
    // 静默待机微脉动线
    for (let i = 0; i < bars; i++) {
      const bh = 4 + ((i * 7) % 7);
      ctx.fillStyle = 'rgba(0, 240, 255, 0.22)';
      ctx.fillRect(i * (barW + 3), h - bh, barW, bh);
    }
    vizRaf = null;
    return;
  }

  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(data);
  const step = Math.max(1, Math.floor(data.length / bars));

  for (let i = 0; i < bars; i++) {
    const val = data[i * step] / 255;
    const bh = Math.max(5, Math.round(val * (h - 6)));
    const grad = ctx.createLinearGradient(0, h - bh, 0, h);
    grad.addColorStop(0, '#ff007f');
    grad.addColorStop(0.55, '#00f0ff');
    grad.addColorStop(1, '#00ff9d');
    ctx.fillStyle = grad;
    ctx.fillRect(i * (barW + 3), h - bh, barW, bh);
  }
  vizRaf = requestAnimationFrame(drawSpectrum);
}

export function initAmbientSynth() {
  const playBtn = $('#ambientPlayBtn');
  const navAudioBtn = $('#navAudioBtn');
  const volSlider = $('#ambientVolume');
  if (!playBtn) return;

  const syncUI = () => {
    playBtn.textContent = isPlaying ? '⏸ 暂停音景' : '▶ 启动音景';
    playBtn.classList.toggle('btn-magenta', isPlaying);
    playBtn.classList.toggle('btn-primary', !isPlaying);
    if (navAudioBtn) {
      navAudioBtn.textContent = isPlaying ? '🔊 音景 ON' : '🔇 音景';
      navAudioBtn.classList.toggle('btn-magenta', isPlaying);
    }
    $$('[data-ambient-scene]').forEach((b) =>
      b.classList.toggle('btn-primary', b.dataset.ambientScene === currentScene)
    );
  };

  const togglePlay = async () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtx) {
      audioCtx = new AudioCtx();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = Number(volSlider?.value || 0.35);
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

  playBtn.addEventListener('click', togglePlay);
  navAudioBtn?.addEventListener('click', togglePlay);

  $$('[data-ambient-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentScene = btn.dataset.ambientScene;
      syncUI();
      if (isPlaying) buildScene(currentScene);
    });
  });

  volSlider?.addEventListener('input', () => {
    if (masterGain && audioCtx) {
      masterGain.gain.setTargetAtTime(Number(volSlider.value), audioCtx.currentTime, 0.05);
    }
  });

  syncUI();
  drawSpectrum();
}
