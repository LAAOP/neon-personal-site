import { escapeHtml, showToast } from '../../api.js';
import { claimActiveMedia, releaseActiveMedia } from './mediaBus.js';

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * VideoViewer：自定义赛博控制条 + 缓冲段霓虹进度条 + 倍速/画中画/全屏 + 原生控制条切换 + 快捷键 + 媒体互斥
 */
export function mountVideoViewer(stageEl, work) {
  const assets = Array.isArray(work.assets) ? work.assets : [];
  const videoAsset =
    assets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('video/')) ||
    assets.find((a) => a.role === 'preview' && String(a.mime || '').startsWith('video/')) ||
    assets.find((a) => String(a.mime || '').startsWith('video/')) ||
    null;

  const posterAsset =
    assets.find((a) => a.role === 'poster' && String(a.mime || '').startsWith('image/')) || null;

  const videoUrl = sanitizeUrl(videoAsset?.url || '');
  const posterUrl = sanitizeUrl(work.cover_url || posterAsset?.url || '');

  if (!videoUrl) {
    stageEl.innerHTML = `<div class="works-viewer-fallback"><p>该视频作品暂未关联可播放的视频流文件</p></div>`;
    return { destroy() {} };
  }

  const pipSupported = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  stageEl.innerHTML = `
    <div class="works-video-viewer" data-video-wrap>
      <video
        class="works-video-el"
        data-video-el
        src="${escapeHtml(videoUrl)}"
        ${posterUrl ? `poster="${escapeHtml(posterUrl)}"` : ''}
        playsinline
        preload="metadata"
      ></video>

      <div class="works-video-controls" data-video-controls>
        <div class="works-video-progress-wrap" data-progress-track role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="works-video-buffered" data-progress-buffered></div>
          <div class="works-video-played" data-progress-played></div>
          <span class="works-video-thumb" data-progress-thumb></span>
        </div>

        <div class="works-video-bar">
          <div class="works-video-bar-left">
            <button class="works-vctrl-btn" data-vact="toggle" type="button" aria-label="播放或暂停">▶</button>
            <span class="works-video-time" data-video-time>00:00 / 00:00</span>
            <button class="works-vctrl-btn" data-vact="mute" type="button" aria-label="静音切换">🔊</button>
            <input class="works-video-vol" data-video-vol type="range" min="0" max="1" step="0.05" value="0.85" aria-label="音量" />
          </div>

          <div class="works-video-bar-right">
            <select class="works-video-rate" data-video-rate aria-label="播放倍速">
              <option value="0.5">0.5x</option>
              <option value="1" selected>1.0x</option>
              <option value="1.5">1.5x</option>
              <option value="2">2.0x</option>
            </select>
            ${pipSupported ? `<button class="works-vctrl-btn" data-vact="pip" type="button" title="画中画">⧉</button>` : ''}
            <button class="works-vctrl-btn" data-vact="native" type="button" title="切换原生播放器控制条">⚙ 原生</button>
            <button class="works-vctrl-btn" data-vact="fs" type="button" title="视频全屏">⛶</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const wrap = stageEl.querySelector('[data-video-wrap]');
  const video = stageEl.querySelector('[data-video-el]');
  const controlsBar = stageEl.querySelector('[data-video-controls]');
  const track = stageEl.querySelector('[data-progress-track]');
  const bufferedBar = stageEl.querySelector('[data-progress-buffered]');
  const playedBar = stageEl.querySelector('[data-progress-played]');
  const thumbEl = stageEl.querySelector('[data-progress-thumb]');
  const timeEl = stageEl.querySelector('[data-video-time]');
  const toggleBtn = stageEl.querySelector('[data-vact="toggle"]');
  const muteBtn = stageEl.querySelector('[data-vact="mute"]');
  const nativeBtn = stageEl.querySelector('[data-vact="native"]');
  const volInput = stageEl.querySelector('[data-video-vol]');
  const rateSel = stageEl.querySelector('[data-video-rate]');

  let useNativeControls = false;
  let seeking = false;

  const mediaHandle = {
    id: `video-${work.id}`,
    kind: 'video',
    pause: () => video?.pause(),
    stop: () => {
      try {
        video?.pause();
      } catch {
        // ignore
      }
    },
  };

  video.volume = 0.85;

  const syncPlayUI = () => {
    if (toggleBtn) toggleBtn.textContent = video.paused ? '▶' : '⏸';
    if (muteBtn) muteBtn.textContent = video.muted || video.volume === 0 ? '🔇' : '🔊';
  };

  const syncProgressUI = () => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const cur = video.currentTime || 0;
    const pct = dur ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
    if (playedBar) playedBar.style.width = `${pct}%`;
    if (thumbEl) thumbEl.style.left = `${pct}%`;
    if (timeEl) timeEl.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
    if (track) track.setAttribute('aria-valuenow', String(Math.round(pct)));

    if (bufferedBar && dur && video.buffered.length > 0) {
      const end = video.buffered.end(video.buffered.length - 1);
      bufferedBar.style.width = `${Math.min(100, (end / dur) * 100)}%`;
    }
  };

  const seekByClientX = (clientX) => {
    if (!track || !video.duration) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    video.currentTime = ratio * video.duration;
    syncProgressUI();
  };

  const togglePlay = () => {
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const onPlay = () => {
    claimActiveMedia(mediaHandle);
    syncPlayUI();
  };
  const onPauseOrEnd = () => {
    releaseActiveMedia(mediaHandle);
    syncPlayUI();
  };

  const onTrackPointerDown = (e) => {
    seeking = true;
    seekByClientX(e.clientX);
  };
  const onWindowPointerMove = (e) => {
    if (seeking) seekByClientX(e.clientX);
  };
  const onWindowPointerUp = () => {
    seeking = false;
  };

  const onControlsClick = async (e) => {
    const btn = e.target.closest('[data-vact]');
    if (!btn) return;
    const act = btn.dataset.vact;
    if (act === 'toggle') {
      togglePlay();
    } else if (act === 'mute') {
      video.muted = !video.muted;
      syncPlayUI();
    } else if (act === 'pip') {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await video.requestPictureInPicture();
        }
      } catch {
        showToast('当前浏览器不支持或已拒绝画中画模式', 'err');
      }
    } else if (act === 'native') {
      useNativeControls = !useNativeControls;
      video.controls = useNativeControls;
      if (controlsBar) controlsBar.classList.toggle('is-native-fallback', useNativeControls);
      if (nativeBtn) nativeBtn.classList.toggle('active', useNativeControls);
      showToast(useNativeControls ? '已切换为浏览器原生控制条' : '已切换为赛博自定义控制条', 'ok');
    } else if (act === 'fs') {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await (wrap?.requestFullscreen?.() || video.requestFullscreen?.());
      } catch {
        // ignore
      }
    }
  };

  const onVideoClick = () => {
    if (!useNativeControls) togglePlay();
  };

  const onVolInput = () => {
    video.volume = Number(volInput.value);
    video.muted = video.volume === 0;
    syncPlayUI();
  };

  const onRateChange = () => {
    video.playbackRate = Number(rateSel.value) || 1;
  };

  const onKeyDown = (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      video.muted = !video.muted;
      syncPlayUI();
    } else if (e.key === 'ArrowLeft' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      video.currentTime = Math.max(0, (video.currentTime || 0) - 5);
      syncProgressUI();
    } else if (e.key === 'ArrowRight' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const maxT = Number.isFinite(video.duration) ? video.duration : Infinity;
      video.currentTime = Math.min(maxT, (video.currentTime || 0) + 5);
      syncProgressUI();
    }
  };

  video.addEventListener('play', onPlay);
  video.addEventListener('pause', onPauseOrEnd);
  video.addEventListener('ended', onPauseOrEnd);
  video.addEventListener('timeupdate', syncProgressUI);
  video.addEventListener('progress', syncProgressUI);
  video.addEventListener('loadedmetadata', syncProgressUI);
  video.addEventListener('click', onVideoClick);
  controlsBar?.addEventListener('click', onControlsClick);
  volInput?.addEventListener('input', onVolInput);
  rateSel?.addEventListener('change', onRateChange);
  track?.addEventListener('pointerdown', onTrackPointerDown);
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  document.addEventListener('keydown', onKeyDown, true);

  return {
    destroy() {
      releaseActiveMedia(mediaHandle);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      track?.removeEventListener('pointerdown', onTrackPointerDown);
      controlsBar?.removeEventListener('click', onControlsClick);
      volInput?.removeEventListener('input', onVolInput);
      rateSel?.removeEventListener('change', onRateChange);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPauseOrEnd);
      video.removeEventListener('ended', onPauseOrEnd);
      video.removeEventListener('timeupdate', syncProgressUI);
      video.removeEventListener('progress', syncProgressUI);
      video.removeEventListener('loadedmetadata', syncProgressUI);
      video.removeEventListener('click', onVideoClick);
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
      stageEl.innerHTML = '';
    },
  };
}
