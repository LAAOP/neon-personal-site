import { $ } from '../../api.js';
import { duckAmbientForMedia, restoreAmbientAfterMedia } from '../fx.js';

/**
 * 全站作品媒体互斥总线 + AudioContext 源节点缓存 + HUD 迷你播放器管理
 * - 同一时间全站只允许一个作品媒体在播放
 * - 作品视频/音频开始播放时淡出环境音景，暂停/结束/销毁时恢复
 * - 每个 HTMLAudioElement 仅调用一次 createMediaElementSource 并缓存复用
 */

let activeMediaHandle = null;
let sharedAudioCtx = null;
const mediaSourceCache = new WeakMap();

let hudDocked = null; // { workId, title, audioEl, onOpenWork, onCleanup }
let hudBound = false;

export function claimActiveMedia(handle) {
  if (!handle) return;
  if (activeMediaHandle && activeMediaHandle !== handle) {
    const prev = activeMediaHandle;
    activeMediaHandle = null;
    try {
      prev.pause?.();
    } catch {
      // ignore
    }
  }
  activeMediaHandle = handle;
  duckAmbientForMedia();
}

export function releaseActiveMedia(handle) {
  if (!handle || activeMediaHandle !== handle) return;
  activeMediaHandle = null;
  restoreAmbientAfterMedia();
}

export function stopAllWorksMedia() {
  if (activeMediaHandle) {
    const prev = activeMediaHandle;
    activeMediaHandle = null;
    try {
      prev.stop?.();
    } catch {
      try {
        prev.pause?.();
      } catch {
        // ignore
      }
    }
    restoreAmbientAfterMedia();
  }
}

/**
 * 为指定 HTMLAudioElement 获取或复用单一 MediaElementAudioSourceNode + AnalyserNode
 */
export function ensureAudioAnalyser(audioEl) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx || !audioEl) return null;

  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }

  let cached = mediaSourceCache.get(audioEl);
  if (!cached || cached.ctx !== sharedAudioCtx) {
    const source = sharedAudioCtx.createMediaElementSource(audioEl);
    const analyser = sharedAudioCtx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.8;
    source.connect(analyser);
    analyser.connect(sharedAudioCtx.destination);
    cached = { ctx: sharedAudioCtx, source, analyser };
    mediaSourceCache.set(audioEl, cached);
  }
  return cached;
}

/* ==================== 顶栏 HUD 迷你音频播放器（跨页不断音） ==================== */
function renderHudMini() {
  const box = $('#worksHudMini');
  const titleEl = $('#worksHudMiniTitle');
  const toggleBtn = $('#worksHudMiniToggle');
  if (!box) return;

  if (!hudDocked) {
    box.style.display = 'none';
    if (titleEl) titleEl.textContent = '';
    return;
  }

  box.style.display = 'inline-flex';
  if (titleEl) {
    titleEl.textContent = hudDocked.title;
    titleEl.title = `正在播放：${hudDocked.title}（点击打开检视舱）`;
  }
  if (toggleBtn) {
    const playing = !hudDocked.audioEl.paused;
    toggleBtn.textContent = playing ? '⏸' : '▶';
    toggleBtn.setAttribute('aria-label', playing ? '暂停迷你播放器' : '继续播放');
    box.classList.toggle('is-playing', playing);
  }
}

function bindHudMiniControls() {
  if (hudBound) return;
  hudBound = true;

  $('#worksHudMiniTitle')?.addEventListener('click', () => {
    if (hudDocked?.onOpenWork) {
      hudDocked.onOpenWork(hudDocked.workId);
    }
  });

  $('#worksHudMiniToggle')?.addEventListener('click', () => {
    if (!hudDocked?.audioEl) return;
    const audio = hudDocked.audioEl;
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
    renderHudMini();
  });

  $('#worksHudMiniClose')?.addEventListener('click', () => {
    undockHudAudio(true);
  });
}

export function getDockedHudAudio(workId = null) {
  if (!hudDocked) return null;
  if (workId !== null && hudDocked.workId !== Number(workId)) return null;
  return hudDocked;
}

export function dockAudioToHud({ workId, title, audioEl, mediaHandle, onOpenWork }) {
  bindHudMiniControls();
  if (hudDocked && hudDocked.audioEl !== audioEl) {
    undockHudAudio(true);
  }
  const onState = () => renderHudMini();
  audioEl.addEventListener('play', onState);
  audioEl.addEventListener('pause', onState);
  audioEl.addEventListener('ended', onState);

  hudDocked = {
    workId: Number(workId),
    title: String(title || '音频作品'),
    audioEl,
    mediaHandle,
    onOpenWork,
    cleanupListeners: () => {
      audioEl.removeEventListener('play', onState);
      audioEl.removeEventListener('pause', onState);
      audioEl.removeEventListener('ended', onState);
    },
  };
  renderHudMini();
}

export function undockHudAudio(stopAudio = false) {
  if (!hudDocked) return;
  const current = hudDocked;
  hudDocked = null;
  current.cleanupListeners?.();
  if (stopAudio) {
    try {
      current.audioEl.pause();
      current.audioEl.removeAttribute('src');
      current.audioEl.load();
    } catch {
      // ignore
    }
    releaseActiveMedia(current.mediaHandle);
  }
  renderHudMini();
}
