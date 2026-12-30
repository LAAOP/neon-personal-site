/**
 * MegaHostEngine // 插槽式 WebGL 宿主引擎底座
 * - 单例 WebGLRenderer 管理（DPR 钳位、即时按需截图、抗锯齿随初始画质配置）
 * - 统一 rAF 主循环（dt <= 0.05s、document.hidden 自动休眠）、ResizeObserver、4Hz 遥测回调
 * - MutationObserver 监听 <html data-theme / data-fx> 实时解析语义 CSS 变量为 THREE.Color 色板
 * - 音频桥接预留：优先读取本地离线解码频谱，其次回落 fx.js sampleAmbientEnergy()（零麦克风权限）
 * - 严格 GPU 资源清理 disposeObject3D + WebGL 不可用/上下文丢失降级 + 主站粒子联动启停
 */

import * as THREE from '../../../vendor/three/three.module.min.js';
import {
  isAmbientPlaying,
  pauseParticlesForModal,
  resumeParticlesAfterModal,
  sampleAmbientEnergy,
} from '../fx.js';

const QUALITY_DPR_CAP = {
  high: 2,
  medium: 1.5,
  low: 1,
};

export function detectWebGLSupport() {
  try {
    const canvas = document.createElement('canvas');
    if (!window.WebGLRenderingContext) {
      return { supported: false, version: 'none', state: 'fallback', label: 'WebGL 降级态' };
    }
    const gl2 = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false });
    if (gl2) {
      gl2.getExtension('WEBGL_lose_context')?.loseContext();
      return { supported: true, version: 'webgl2', state: 'webgl2', label: 'WebGL2 READY' };
    }
    const gl1 =
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    if (gl1) {
      gl1.getExtension('WEBGL_lose_context')?.loseContext();
      return { supported: true, version: 'webgl1', state: 'webgl1', label: 'WebGL1 READY' };
    }
    return { supported: false, version: 'none', state: 'fallback', label: 'WebGL 降级态' };
  } catch {
    return { supported: false, version: 'none', state: 'fallback', label: 'WebGL 降级态' };
  }
}

export function resolveRecommendedQuality(defaultQuality = 'high') {
  const lowFx = document.documentElement.dataset.fx === 'low';
  const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const cores = Number(navigator.hardwareConcurrency || 0);
  const mem = Number(navigator.deviceMemory || 0);
  if (lowFx || reduced) return 'low';
  if ((cores > 0 && cores <= 4) || (mem > 0 && mem <= 4)) {
    return defaultQuality === 'low' ? 'low' : 'medium';
  }
  return QUALITY_DPR_CAP[defaultQuality] ? defaultQuality : 'high';
}

function parseCssColor(cs, varName, fallbackVar = '--c-primary') {
  const raw =
    cs.getPropertyValue(varName).trim() ||
    cs.getPropertyValue(fallbackVar).trim() ||
    '';
  const col = new THREE.Color();
  if (raw) {
    try {
      col.setStyle(raw);
    } catch {
      col.setRGB(1, 1, 1);
    }
  }
  return { raw, color: col };
}

export function readSemanticPalette() {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const theme = root.dataset.theme === 'overdrive' ? 'overdrive' : 'netrunner';
  const lowFx = root.dataset.fx === 'low';
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const bg0 = parseCssColor(cs, '--bg-0', '--bg-0');
  const bg1 = parseCssColor(cs, '--bg-1', '--bg-0');
  const fg1 = parseCssColor(cs, '--fg-1', '--fg-1');
  const fg2 = parseCssColor(cs, '--fg-2', '--fg-1');
  const primary = parseCssColor(cs, '--c-primary', '--c-primary');
  const secondary = parseCssColor(cs, '--c-secondary', '--c-accent');
  const accent = parseCssColor(cs, '--c-accent', '--c-primary');
  const highlight = parseCssColor(cs, '--c-highlight', '--c-primary');
  const success = parseCssColor(cs, '--c-success', '--c-primary');
  const danger = parseCssColor(cs, '--c-danger', '--c-accent');
  const privateCol = parseCssColor(cs, '--c-private', '--c-accent');

  return {
    theme,
    lowFx,
    reducedMotion,
    raw: {
      bg0: bg0.raw,
      bg1: bg1.raw,
      fg1: fg1.raw,
      fg2: fg2.raw,
      primary: primary.raw,
      secondary: secondary.raw,
      accent: accent.raw,
      highlight: highlight.raw,
      success: success.raw,
      danger: danger.raw,
      privateCol: privateCol.raw,
    },
    bg0: bg0.color,
    bg1: bg1.color,
    fg1: fg1.color,
    fg2: fg2.color,
    primary: primary.color,
    secondary: secondary.color,
    accent: accent.color,
    highlight: highlight.color,
    success: success.color,
    danger: danger.color,
    privateCol: privateCol.color,
  };
}

export function disposeMaterial(material) {
  if (!material) return;
  const list = Array.isArray(material) ? material : [material];
  for (const mat of list) {
    if (!mat) continue;
    for (const val of Object.values(mat)) {
      if (val && typeof val === 'object' && val.isTexture && typeof val.dispose === 'function') {
        val.dispose();
      }
    }
    if (mat.uniforms && typeof mat.uniforms === 'object') {
      for (const u of Object.values(mat.uniforms)) {
        const uv = u?.value;
        if (uv && typeof uv === 'object' && uv.isTexture && typeof uv.dispose === 'function') {
          uv.dispose();
        }
      }
    }
    mat.dispose?.();
  }
}

export function disposeObject3D(root) {
  if (!root || typeof root.traverse !== 'function') return;
  root.traverse((node) => {
    if (node.geometry && typeof node.geometry.dispose === 'function') {
      node.geometry.dispose();
    }
    if (node.material) {
      disposeMaterial(node.material);
    }
    if (node.isRenderTarget && typeof node.dispose === 'function') {
      node.dispose();
    }
  });
}

export class MegaHostEngine {
  constructor(options = {}) {
    this.canvasHost = options.canvasHost || null;
    this.overlaySlot = options.overlaySlot || null;
    this.onTelemetry = options.onTelemetry || null;
    this.onError = options.onError || null;
    this.onContextLost = options.onContextLost || null;
    this.onContextRestored = options.onContextRestored || null;
    this.onQualityApplied = options.onQualityApplied || null;

    this.renderer = null;
    this.controller = null;
    this.activeEntry = null;
    this.quality = 'high';
    this.params = {};
    this.palette = null;
    this.paused = false;
    this.destroyed = false;
    this.particlesPausedByMega = false;

    this.rafId = null;
    this.lastFrameTs = 0;
    this.elapsed = 0;
    this.teleAccumMs = 0;
    this.teleFrames = 0;
    this.teleLastReportTs = 0;

    this.resizeObserver = null;
    this.themeObserver = null;
    this.onVisibilityChange = null;
    this.onCanvasContextLost = null;
    this.onCanvasContextRestored = null;

    // 本地离线音频桥接状态（供后续音频/粒子巨构复用）
    this.localAudioCtx = null;
    this.localAudioSource = null;
    this.localAnalyser = null;
    this.localGain = null;
    this.localSpectrumBuf = null;
  }

  setHosts({ canvasHost, overlaySlot }) {
    if (canvasHost) this.canvasHost = canvasHost;
    if (overlaySlot) this.overlaySlot = overlaySlot;
  }

  createAudioBridge() {
    const getAudioSpectrum = () => {
      if (this.localAnalyser && this.localSpectrumBuf) {
        this.localAnalyser.getByteFrequencyData(this.localSpectrumBuf);
        return this.localSpectrumBuf;
      }
      return sampleAmbientEnergy();
    };

    const getAudioLevel = () => {
      const bins = getAudioSpectrum();
      if (!bins || !bins.length) return 0;
      let sum = 0;
      const n = Math.min(32, bins.length);
      for (let i = 0; i < n; i += 1) sum += bins[i];
      return sum / (n * 255);
    };

    const attachLocalAudioFile = async (file) => {
      if (!file || typeof file.arrayBuffer !== 'function') {
        throw new Error('无效的音频文件对象');
      }
      this.detachLocalAudio();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('当前浏览器不支持 Web Audio API');
      }
      const ctx = new AudioCtx();
      const buf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(buf);
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.loop = true;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const gain = ctx.createGain();
      gain.gain.value = 0.75;

      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(ctx.destination);
      source.start(0);

      this.localAudioCtx = ctx;
      this.localAudioSource = source;
      this.localAnalyser = analyser;
      this.localGain = gain;
      this.localSpectrumBuf = new Uint8Array(analyser.frequencyBinCount);

      return {
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        stop: () => this.detachLocalAudio(),
      };
    };

    return {
      getAudioSpectrum,
      getAudioLevel,
      attachLocalAudioFile,
      detachLocalAudio: () => this.detachLocalAudio(),
      isAmbientActive: () => Boolean(this.localAnalyser || isAmbientPlaying()),
    };
  }

  detachLocalAudio() {
    if (this.localAudioSource) {
      try {
        this.localAudioSource.stop();
        this.localAudioSource.disconnect();
      } catch {
        // ignore
      }
      this.localAudioSource = null;
    }
    if (this.localAnalyser) {
      try {
        this.localAnalyser.disconnect();
      } catch {
        // ignore
      }
      this.localAnalyser = null;
    }
    if (this.localGain) {
      try {
        this.localGain.disconnect();
      } catch {
        // ignore
      }
      this.localGain = null;
    }
    if (this.localAudioCtx) {
      this.localAudioCtx.close().catch(() => {});
      this.localAudioCtx = null;
    }
    this.localSpectrumBuf = null;
  }

  pauseMainParticlesOnce() {
    if (this.particlesPausedByMega) return;
    this.particlesPausedByMega = true;
    pauseParticlesForModal();
  }

  resumeMainParticlesOnce() {
    if (!this.particlesPausedByMega) return;
    this.particlesPausedByMega = false;
    resumeParticlesAfterModal();
  }

  computeDpr(quality) {
    const cap = QUALITY_DPR_CAP[quality] || 2;
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  async mountScene(entry, { quality = null, params = {} } = {}) {
    this.unmountScene({ keepParticlesPaused: true });
    this.destroyed = false;

    if (!this.canvasHost) {
      throw new Error('缺少 WebGL 舞台挂载容器');
    }
    if (!entry || typeof entry.loader !== 'function') {
      throw new Error('该巨构尚处于蓝图规划阶段，暂不可启动');
    }

    const probe = detectWebGLSupport();
    if (!probe.supported) {
      const err = new Error('当前浏览器环境未启用或不支持 WebGL');
      err.code = 'WEBGL_UNAVAILABLE';
      throw err;
    }

    this.pauseMainParticlesOnce();
    this.activeEntry = entry;
    this.quality = QUALITY_DPR_CAP[quality] ? quality : resolveRecommendedQuality(entry.defaultQuality);
    this.params = { ...params };
    this.palette = readSemanticPalette();
    this.paused = false;
    this.elapsed = 0;

    const width = Math.max(300, this.canvasHost.clientWidth || window.innerWidth || 1280);
    const height = Math.max(240, this.canvasHost.clientHeight || window.innerHeight || 720);

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: this.quality !== 'low',
        alpha: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
    } catch (e) {
      const err = new Error(`创建 WebGLRenderer 失败：${e?.message || e}`);
      err.code = 'WEBGL_INIT_FAILED';
      this.resumeMainParticlesOnce();
      throw err;
    }

    renderer.setPixelRatio(this.computeDpr(this.quality));
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(this.palette.bg0, 1);

    this.canvasHost.innerHTML = '';
    this.canvasHost.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.onCanvasContextLost = (ev) => {
      ev.preventDefault();
      this.stopLoop();
      this.onContextLost?.('WebGL 图形上下文已丢失，请点击重试恢复渲染。');
    };
    this.onCanvasContextRestored = () => {
      this.onContextRestored?.();
      if (!this.destroyed && !this.paused) {
        this.startLoop();
      }
    };
    renderer.domElement.addEventListener('webglcontextlost', this.onCanvasContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', this.onCanvasContextRestored, false);

    if (this.overlaySlot) {
      this.overlaySlot.innerHTML = '';
    }

    try {
      const sceneModule = await entry.loader();
      if (this.destroyed || this.renderer !== renderer) {
        return null;
      }
      if (!sceneModule || typeof sceneModule.createScene !== 'function') {
        throw new Error(`场景模块 ${entry.id} 缺少 createScene(ctx) 工厂导出`);
      }

      const audioBridge = this.createAudioBridge();
      const ctx = {
        THREE,
        renderer,
        canvas: renderer.domElement,
        container: this.canvasHost,
        overlaySlot: this.overlaySlot,
        width,
        height,
        quality: this.quality,
        palette: this.palette,
        params: { ...this.params },
        audio: audioBridge,
        disposeObject3D,
        disposeMaterial,
      };

      const controller = await sceneModule.createScene(ctx);
      if (this.destroyed || this.renderer !== renderer) {
        controller?.dispose?.();
        return null;
      }
      this.controller = controller;
      this.onQualityApplied?.(this.quality);

      this.bindObservers();
      this.renderFrameOnce();
      this.startLoop();
      return controller;
    } catch (err) {
      this.unmountScene();
      this.onError?.(err);
      throw err;
    }
  }

  bindObservers() {
    this.unbindObservers();

    const handleResize = () => {
      if (this.destroyed || !this.renderer || !this.canvasHost) return;
      const w = Math.max(260, this.canvasHost.clientWidth || window.innerWidth);
      const h = Math.max(200, this.canvasHost.clientHeight || window.innerHeight);
      this.renderer.setPixelRatio(this.computeDpr(this.quality));
      this.renderer.setSize(w, h, false);
      this.controller?.resize?.(w, h);
      if (this.paused) {
        this.renderFrameOnce();
      }
    };

    if (typeof ResizeObserver !== 'undefined' && this.canvasHost) {
      this.resizeObserver = new ResizeObserver(handleResize);
      this.resizeObserver.observe(this.canvasHost);
    }

    if (typeof MutationObserver !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (this.destroyed || !this.renderer) return;
        this.palette = readSemanticPalette();
        this.renderer.setClearColor(this.palette.bg0, 1);
        this.controller?.onThemeChange?.(this.palette);
        if (this.paused) {
          this.renderFrameOnce();
        }
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-fx'],
      });
    }

    this.onVisibilityChange = () => {
      if (this.destroyed) return;
      if (document.hidden) {
        this.stopLoop();
      } else if (!this.paused) {
        this.lastFrameTs = 0;
        this.startLoop();
      }
    };
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  unbindObservers() {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (this.onVisibilityChange) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.onVisibilityChange = null;
    }
  }

  renderFrameOnce() {
    if (!this.renderer || !this.controller) return;
    if (typeof this.controller.render === 'function') {
      this.controller.render();
    } else if (this.controller.scene && this.controller.camera) {
      this.renderer.render(this.controller.scene, this.controller.camera);
    }
  }

  startLoop() {
    if (this.rafId !== null || this.destroyed || !this.renderer || !this.controller) return;
    this.lastFrameTs = 0;
    this.teleAccumMs = 0;
    this.teleFrames = 0;
    this.teleLastReportTs = performance.now();

    const audio = this.createAudioBridge();

    const tick = (now) => {
      if (this.destroyed || !this.renderer || !this.controller) {
        this.rafId = null;
        return;
      }
      if (document.hidden) {
        this.rafId = null;
        return;
      }

      const rawMs = this.lastFrameTs ? now - this.lastFrameTs : 16.67;
      this.lastFrameTs = now;
      const dt = Math.min(0.05, Math.max(0, rawMs / 1000));

      if (!this.paused) {
        this.elapsed += dt;
        const spectrum = this.activeEntry?.supportsAudio ? audio.getAudioSpectrum() : null;
        const audioLevel = spectrum ? audio.getAudioLevel() : 0;
        this.controller.update?.(dt, this.elapsed, {
          paused: false,
          quality: this.quality,
          palette: this.palette,
          params: this.params,
          spectrum,
          audioLevel,
        });
      }

      this.renderFrameOnce();

      this.teleFrames += 1;
      this.teleAccumMs += rawMs;
      if (now - this.teleLastReportTs >= 250) {
        const span = Math.max(1, now - this.teleLastReportTs);
        const fps = Math.round((this.teleFrames * 1000) / span);
        const frameMs = this.teleFrames > 0 ? this.teleAccumMs / this.teleFrames : 0;
        const info = this.renderer.info?.render || {};
        this.onTelemetry?.({
          fps,
          frameMs: Number(frameMs.toFixed(1)),
          calls: Number(info.calls || 0),
          triangles: Number(info.triangles || 0),
        });
        this.teleFrames = 0;
        this.teleAccumMs = 0;
        this.teleLastReportTs = now;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  setPaused(nextPaused) {
    this.paused = Boolean(nextPaused);
    if (!this.paused && !document.hidden && this.rafId === null) {
      this.lastFrameTs = 0;
      this.startLoop();
    }
    return this.paused;
  }

  setQuality(level) {
    if (!QUALITY_DPR_CAP[level]) return this.quality;
    this.quality = level;
    if (this.renderer && this.canvasHost) {
      const w = Math.max(260, this.canvasHost.clientWidth || window.innerWidth);
      const h = Math.max(200, this.canvasHost.clientHeight || window.innerHeight);
      this.renderer.setPixelRatio(this.computeDpr(level));
      this.renderer.setSize(w, h, false);
    }
    this.controller?.onQualityChange?.(level);
    this.onQualityApplied?.(level);
    if (this.paused) {
      this.renderFrameOnce();
    }
    return this.quality;
  }

  setParam(key, value) {
    this.params[key] = value;
    this.controller?.onParamChange?.(key, value);
    if (this.paused) {
      this.renderFrameOnce();
    }
  }

  resetCamera() {
    this.controller?.resetCamera?.();
    if (this.paused) {
      this.renderFrameOnce();
    }
  }

  captureScreenshot(baseName = 'megastructure') {
    if (!this.renderer || !this.controller) {
      return Promise.resolve(false);
    }
    // 截图帧前主动即时渲染一帧，避免常开 preserveDrawingBuffer 带来的显存与帧率损耗
    this.renderFrameOnce();
    const safeName = String(baseName || 'megastructure').replace(/[\\/:*?"<>|\s]+/g, '_');
    const filename = `${safeName}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;

    return new Promise((resolve) => {
      const triggerDownload = (url, revoke = false) => {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
        resolve(true);
      };

      const canvas = this.renderer.domElement;
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((blob) => {
          if (blob) {
            triggerDownload(URL.createObjectURL(blob), true);
          } else {
            try {
              triggerDownload(canvas.toDataURL('image/png'), false);
            } catch {
              resolve(false);
            }
          }
        }, 'image/png');
      } else {
        try {
          triggerDownload(canvas.toDataURL('image/png'), false);
        } catch {
          resolve(false);
        }
      }
    });
  }

  unmountScene({ keepParticlesPaused = false } = {}) {
    this.stopLoop();
    this.unbindObservers();
    this.detachLocalAudio();

    if (this.controller) {
      try {
        this.controller.dispose?.();
      } catch (err) {
        console.warn('[MegaHostEngine] controller.dispose error:', err);
      }
      if (this.controller.scene) {
        try {
          disposeObject3D(this.controller.scene);
        } catch {
          // ignore
        }
      }
      this.controller = null;
    }

    if (this.overlaySlot) {
      this.overlaySlot.innerHTML = '';
    }

    if (this.renderer) {
      const dom = this.renderer.domElement;
      if (dom && this.onCanvasContextLost) {
        dom.removeEventListener('webglcontextlost', this.onCanvasContextLost, false);
      }
      if (dom && this.onCanvasContextRestored) {
        dom.removeEventListener('webglcontextrestored', this.onCanvasContextRestored, false);
      }
      this.onCanvasContextLost = null;
      this.onCanvasContextRestored = null;

      try {
        this.renderer.dispose();
        this.renderer.forceContextLoss?.();
      } catch {
        // ignore
      }
      dom?.remove();
      this.renderer = null;
    }

    if (this.canvasHost) {
      this.canvasHost.innerHTML = '';
    }

    this.activeEntry = null;
    this.paused = false;
    if (!keepParticlesPaused) {
      this.resumeMainParticlesOnce();
    }
  }

  dispose() {
    this.destroyed = true;
    this.unmountScene({ keepParticlesPaused: false });
  }
}
