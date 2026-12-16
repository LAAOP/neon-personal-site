import { escapeHtml, showToast } from '../../api.js';
import {
  claimActiveMedia,
  dockAudioToHud,
  ensureAudioAnalyser,
  getDockedHudAudio,
  releaseActiveMedia,
  undockHudAudio,
} from './mediaBus.js';

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function parsePeaks(rawJson, workId, count = 96) {
  if (rawJson) {
    try {
      const arr = JSON.parse(rawJson);
      if (Array.isArray(arr) && arr.length >= 4) {
        const maxVal = arr.reduce((m, x) => Math.max(m, Math.abs(Number(x) || 0)), 0);
        const divisor = maxVal > 1.05 ? 255 : 1;
        return Array.from({ length: count }, (_, i) => {
          const v = Number(arr[Math.min(arr.length - 1, Math.floor((i / count) * arr.length))]) / divisor;
          return Number.isFinite(v) ? Math.min(1, Math.max(0.08, Math.abs(v))) : 0.25;
        });
      }
    } catch {
      // fallback
    }
  }
  let a = ((Number(workId) || 7) * 982451653) >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, (_, i) => {
    const env = Math.sin((i / (count - 1)) * Math.PI);
    return Math.min(0.96, Math.max(0.12, 0.16 + env * 0.52 + rand() * 0.3));
  });
}

/**
 * AudioViewer：大号可点击霓虹波形 + 实时频谱环 (AnalyserNode 复用) + BPM/调性 + 循环/下载 + 挂入 HUD 迷你播放器
 */
export function mountAudioViewer(stageEl, work, ctx = {}) {
  const assets = Array.isArray(work.assets) ? work.assets : [];
  const audioAsset =
    assets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('audio/')) ||
    assets.find((a) => String(a.mime || '').startsWith('audio/')) ||
    null;

  const audioUrl = sanitizeUrl(audioAsset?.url || '');
  if (!audioUrl) {
    stageEl.innerHTML = `<div class="works-viewer-fallback"><p>该音频作品暂未关联可播放的音频文件</p></div>`;
    return { destroy() {} };
  }

  const genMeta = work.gen_meta || {};
  const bpm = genMeta.bpm || genMeta.BPM || '';
  const musicalKey = genMeta.key || genMeta.scale || '';
  const canDownload = Boolean(work.allow_download || ctx.isAdmin);
  const coverUrl = sanitizeUrl(work.cover_url || '');

  // 若当前曲目已经挂在 HUD 迷你播放器上，直接无缝复用同一个 <audio> 元素
  const existingDocked = getDockedHudAudio(work.id);
  let audioEl = existingDocked?.audioEl || null;
  let dockedToHud = Boolean(existingDocked);

  if (!audioEl) {
    audioEl = new Audio();
    audioEl.crossOrigin = 'same-origin';
    audioEl.preload = 'metadata';
    audioEl.src = audioUrl;
  }

  const mediaHandle = existingDocked?.mediaHandle || {
    id: `audio-${work.id}`,
    kind: 'audio',
    pause: () => audioEl?.pause(),
    stop: () => {
      try {
        audioEl?.pause();
      } catch {
        // ignore
      }
    },
  };

  stageEl.innerHTML = `
    <div class="works-audio-viewer">
      <div class="works-audio-ring-stage">
        ${coverUrl ? `<img class="works-audio-ring-cover" src="${escapeHtml(coverUrl)}" alt="" />` : ''}
        <canvas class="works-audio-ring-canvas" data-ring-canvas width="320" height="320" aria-hidden="true"></canvas>
        <div class="works-audio-ring-center">
          <button class="works-audio-big-play" data-aact="toggle" type="button" aria-label="播放或暂停">${audioEl.paused ? '▶' : '⏸'}</button>
          <span class="works-audio-time-main" data-audio-time>${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration || work.duration_sec || 0)}</span>
        </div>
      </div>

      <div class="works-audio-meta-pills">
        ${bpm ? `<span class="badge badge-primary">BPM ${escapeHtml(String(bpm))}</span>` : ''}
        ${musicalKey ? `<span class="badge">KEY // ${escapeHtml(String(musicalKey))}</span>` : ''}
        ${work.ai_tool ? `<span class="works-tool-chip">${escapeHtml(work.ai_tool)}</span>` : ''}
      </div>

      <div class="works-audio-wave-box" data-wave-box role="slider" tabindex="0" aria-label="音频波形进度条" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <canvas class="works-audio-wave-canvas" data-wave-canvas width="760" height="140"></canvas>
      </div>

      <div class="works-audio-controls">
        <div class="works-audio-ctrl-group">
          <button class="btn btn-sm btn-ghost ${audioEl.loop ? 'active' : ''}" data-aact="loop" type="button">🔁 循环</button>
          <label class="works-audio-vol-wrap">
            <span>🔊</span>
            <input class="works-video-vol" data-audio-vol type="range" min="0" max="1" step="0.05" value="${audioEl.volume ?? 0.9}" aria-label="音量" />
          </label>
        </div>
        <div class="works-audio-ctrl-group">
          <button class="btn btn-sm btn-ghost-accent ${dockedToHud ? 'active' : ''}" data-aact="dock" type="button">
            ${dockedToHud ? '📌 已挂入顶栏 HUD' : '📌 挂入 HUD 迷你播放器'}
          </button>
          ${
            canDownload
              ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(audioUrl)}" download="${escapeHtml(audioAsset.original_name || `${work.title}.mp3`)}">⬇ 下载音频</a>`
              : ''
          }
        </div>
      </div>
    </div>
  `;

  const ringCanvas = stageEl.querySelector('[data-ring-canvas]');
  const waveCanvas = stageEl.querySelector('[data-wave-canvas]');
  const waveBox = stageEl.querySelector('[data-wave-box]');
  const bigPlayBtn = stageEl.querySelector('[data-aact="toggle"]');
  const loopBtn = stageEl.querySelector('[data-aact="loop"]');
  const dockBtn = stageEl.querySelector('[data-aact="dock"]');
  const timeEl = stageEl.querySelector('[data-audio-time]');
  const volInput = stageEl.querySelector('[data-audio-vol]');

  const peaks = parsePeaks(work.waveform_json, work.id, 96);
  let analyserBundle = null;
  let rafId = null;
  let waveDragging = false;
  let destroyed = false;

  const readColors = () => {
    const cs = getComputedStyle(stageEl);
    const rootCs = getComputedStyle(document.documentElement);
    return {
      kind: cs.getPropertyValue('--kind-color').trim() || rootCs.getPropertyValue('--c-highlight').trim(),
      primary: rootCs.getPropertyValue('--c-primary').trim(),
      accent: rootCs.getPropertyValue('--c-accent').trim(),
      muted: rootCs.getPropertyValue('--border-strong').trim(),
      subtle: rootCs.getPropertyValue('--border-subtle').trim(),
    };
  };

  const drawWaveform = () => {
    if (!waveCanvas) return;
    const c = waveCanvas.getContext('2d');
    if (!c) return;
    const { kind, primary, muted, subtle } = readColors();
    const w = waveCanvas.width;
    const h = waveCanvas.height;
    const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : work.duration_sec || 0;
    const ratio = dur ? Math.min(1, Math.max(0, (audioEl.currentTime || 0) / dur)) : 0;

    c.clearRect(0, 0, w, h);

    // 基准线
    c.strokeStyle = subtle;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(0, h / 2);
    c.lineTo(w, h / 2);
    c.stroke();

    const step = w / peaks.length;
    const barW = Math.max(3, step * 0.62);
    const maxHalf = h * 0.44;
    const playedIndex = Math.floor(ratio * peaks.length);

    for (let i = 0; i < peaks.length; i += 1) {
      const amp = peaks[i] * maxHalf;
      const x = i * step;
      c.fillStyle = i <= playedIndex ? kind : muted;
      c.globalAlpha = i <= playedIndex ? 0.96 : 0.42;
      c.fillRect(x, h / 2 - amp, barW, amp * 2);
    }

    // 播放游标线
    const playX = ratio * w;
    c.globalAlpha = 1;
    c.fillStyle = primary;
    c.fillRect(Math.max(0, playX - 1), 6, 2, h - 12);

    if (waveBox) waveBox.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    if (timeEl) timeEl.textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(dur)}`;
  };

  const drawRing = () => {
    if (destroyed || !ringCanvas) return;
    const c = ringCanvas.getContext('2d');
    if (!c) return;
    const { kind, primary, accent, subtle } = readColors();
    const w = ringCanvas.width;
    const h = ringCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const baseR = 92;

    c.clearRect(0, 0, w, h);

    // 外圈底环
    c.strokeStyle = subtle;
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(cx, cy, baseR, 0, Math.PI * 2);
    c.stroke();

    const bars = 48;
    let freqData = null;
    if (analyserBundle?.analyser && !audioEl.paused) {
      freqData = new Uint8Array(analyserBundle.analyser.frequencyBinCount);
      analyserBundle.analyser.getByteFrequencyData(freqData);
    }

    const t = performance.now() * 0.002;
    for (let i = 0; i < bars; i += 1) {
      const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
      let mag = 0.08 + Math.sin(t + i * 0.45) * 0.04;
      if (freqData) {
        const idx = Math.floor((i / bars) * freqData.length);
        mag = Math.max(0.08, freqData[idx] / 255);
      }
      const len = 8 + mag * 46;
      const x1 = cx + Math.cos(angle) * (baseR + 4);
      const y1 = cy + Math.sin(angle) * (baseR + 4);
      const x2 = cx + Math.cos(angle) * (baseR + 4 + len);
      const y2 = cy + Math.sin(angle) * (baseR + 4 + len);

      c.strokeStyle = i % 6 === 0 ? accent : i % 2 === 0 ? kind : primary;
      c.lineWidth = 3;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
    }

    drawWaveform();
    if (!audioEl.paused) {
      rafId = requestAnimationFrame(drawRing);
    } else {
      rafId = null;
    }
  };

  const ensureLoopRunning = () => {
    if (!rafId && !destroyed) {
      rafId = requestAnimationFrame(drawRing);
    }
  };

  const togglePlay = () => {
    if (audioEl.paused) {
      analyserBundle = ensureAudioAnalyser(audioEl);
      audioEl.play().catch((err) => {
        showToast(`音频播放受限：${err.message}`, 'err');
      });
    } else {
      audioEl.pause();
    }
  };

  const seekByClientX = (clientX) => {
    const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 0;
    if (!dur || !waveCanvas) return;
    const rect = waveCanvas.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    audioEl.currentTime = ratio * dur;
    drawWaveform();
  };

  const onPlay = () => {
    claimActiveMedia(mediaHandle);
    analyserBundle = ensureAudioAnalyser(audioEl);
    if (bigPlayBtn) bigPlayBtn.textContent = '⏸';
    ensureLoopRunning();
  };

  const onPauseOrEnd = () => {
    if (!dockedToHud || audioEl.ended) {
      releaseActiveMedia(mediaHandle);
    } else {
      releaseActiveMedia(mediaHandle);
    }
    if (bigPlayBtn) bigPlayBtn.textContent = '▶';
    drawRing();
  };

  const onStageClick = (e) => {
    const btn = e.target.closest('[data-aact]');
    if (!btn) return;
    const act = btn.dataset.aact;
    if (act === 'toggle') {
      togglePlay();
    } else if (act === 'loop') {
      audioEl.loop = !audioEl.loop;
      loopBtn?.classList.toggle('active', audioEl.loop);
    } else if (act === 'dock') {
      dockedToHud = !dockedToHud;
      if (dockedToHud) {
        dockAudioToHud({
          workId: work.id,
          title: work.title,
          audioEl,
          mediaHandle,
          onOpenWork: ctx.onReopenWork,
        });
        if (dockBtn) {
          dockBtn.classList.add('active');
          dockBtn.textContent = '📌 已挂入顶栏 HUD';
        }
        showToast('已挂入顶栏 HUD 迷你播放器，关闭检视舱后可跨页继续播放', 'ok');
      } else {
        undockHudAudio(false);
        if (dockBtn) {
          dockBtn.classList.remove('active');
          dockBtn.textContent = '📌 挂入 HUD 迷你播放器';
        }
      }
    }
  };

  const onWavePointerDown = (e) => {
    waveDragging = true;
    seekByClientX(e.clientX);
  };
  const onPointerMove = (e) => {
    if (waveDragging) seekByClientX(e.clientX);
  };
  const onPointerUp = () => {
    waveDragging = false;
  };
  const onVolInput = () => {
    audioEl.volume = Number(volInput.value);
  };
  const onKeyDown = (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      togglePlay();
    }
  };

  const themeObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          drawRing();
        })
      : null;
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  audioEl.addEventListener('play', onPlay);
  audioEl.addEventListener('pause', onPauseOrEnd);
  audioEl.addEventListener('ended', onPauseOrEnd);
  audioEl.addEventListener('timeupdate', drawWaveform);
  audioEl.addEventListener('loadedmetadata', drawWaveform);
  stageEl.addEventListener('click', onStageClick);
  waveBox?.addEventListener('pointerdown', onWavePointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  volInput?.addEventListener('input', onVolInput);
  document.addEventListener('keydown', onKeyDown);

  if (!audioEl.paused) {
    analyserBundle = ensureAudioAnalyser(audioEl);
    ensureLoopRunning();
  } else {
    drawRing();
  }

  return {
    destroy() {
      destroyed = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      themeObserver?.disconnect();
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      waveBox?.removeEventListener('pointerdown', onWavePointerDown);
      volInput?.removeEventListener('input', onVolInput);
      stageEl.removeEventListener('click', onStageClick);
      audioEl.removeEventListener('play', onPlay);
      audioEl.removeEventListener('pause', onPauseOrEnd);
      audioEl.removeEventListener('ended', onPauseOrEnd);
      audioEl.removeEventListener('timeupdate', drawWaveform);
      audioEl.removeEventListener('loadedmetadata', drawWaveform);

      // 若未挂入 HUD 迷你播放器，彻底停止并释放音频资源与互斥锁
      if (!dockedToHud) {
        releaseActiveMedia(mediaHandle);
        try {
          audioEl.pause();
          audioEl.removeAttribute('src');
          audioEl.load();
        } catch {
          // ignore
        }
      }
      stageEl.innerHTML = '';
    },
  };
}
