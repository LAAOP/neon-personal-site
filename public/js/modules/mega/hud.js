/**
 * MegaHUD // 巨构全屏实验舱 HUD、声明式参数抽屉与快捷键管理器
 */

import { $, $$, escapeHtml } from '../../api.js';
import { getOnlineMegaScenes } from './registry.js';

function formatTriangles(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M Δ`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K Δ`;
  return `${num} Δ`;
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

export function createMegaHudController(callbacks = {}) {
  let bound = false;
  let stageOpen = false;
  let pureMode = false;
  let drawerOpen = false;
  let paused = false;
  let activeQuality = 'high';
  let currentEntry = null;

  const syncFullscreenBtn = () => {
    const btn = $('#megaFullscreenBtn');
    if (!btn) return;
    const isFs = Boolean(document.fullscreenElement);
    btn.setAttribute('aria-pressed', String(isFs));
    btn.classList.toggle('is-active', isFs);
  };

  const setPureMode = (on) => {
    pureMode = Boolean(on);
    const overlay = $('#megaStageOverlay');
    const btn = $('#megaPureModeBtn');
    if (overlay) overlay.classList.toggle('is-pure-mode', pureMode);
    if (btn) {
      btn.setAttribute('aria-pressed', String(pureMode));
      btn.classList.toggle('is-active', pureMode);
    }
  };

  const setDrawerOpen = (open) => {
    drawerOpen = Boolean(open);
    const drawer = $('#megaParamsDrawer');
    const btn = $('#megaDrawerToggleBtn');
    if (drawer) {
      drawer.classList.toggle('open', drawerOpen);
      drawer.setAttribute('aria-hidden', String(!drawerOpen));
    }
    if (btn) {
      btn.setAttribute('aria-expanded', String(drawerOpen));
      btn.classList.toggle('is-active', drawerOpen);
    }
  };

  const setPaused = (nextPaused) => {
    paused = Boolean(nextPaused);
    const btn = $('#megaPauseBtn');
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(paused));
    btn.classList.toggle('is-active', paused);
    btn.innerHTML = `<span aria-hidden="true">${paused ? '▶' : '⏸'}</span><span class="mega-hud-btn-label">${paused ? '继续' : '暂停'}</span>`;
  };

  const setQuality = (level) => {
    activeQuality = level;
    $$('#megaStageOverlay [data-mega-quality]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.megaQuality === level);
    });
  };

  const updateTelemetry = ({ fps, frameMs, calls, triangles }) => {
    const fpsEl = $('#megaTeleFps');
    const msEl = $('#megaTeleMs');
    const callsEl = $('#megaTeleCalls');
    const trisEl = $('#megaTeleTris');
    if (fpsEl) fpsEl.textContent = `${fps} FPS`;
    if (msEl) msEl.textContent = `${frameMs.toFixed(1)} ms`;
    if (callsEl) callsEl.textContent = `${calls} DC`;
    if (trisEl) trisEl.textContent = formatTriangles(triangles);
  };

  const renderControls = (entry, initialParams = {}) => {
    const mount = $('#megaControlsMount');
    const drawerTitle = $('#megaDrawerTitle');
    if (drawerTitle) {
      drawerTitle.textContent = entry ? `${entry.code} · ${entry.title}` : '场景控制台';
    }
    if (!mount) return;
    const controls = Array.isArray(entry?.controls) ? entry.controls : [];
    if (!controls.length) {
      mount.innerHTML = '<div class="empty-hint">该巨构暂未声明可调参数。</div>';
      return;
    }

    mount.innerHTML = controls
      .map((ctrl) => {
        const keyAttr = escapeHtml(ctrl.key);
        const labelHtml = escapeHtml(ctrl.label);
        const val = initialParams[ctrl.key] !== undefined ? initialParams[ctrl.key] : ctrl.default;

        if (ctrl.type === 'range') {
          const min = Number(ctrl.min ?? 0);
          const max = Number(ctrl.max ?? 1);
          const step = Number(ctrl.step ?? 0.05);
          const unit = escapeHtml(ctrl.unit || '');
          const display = `${Number(val).toFixed(step < 0.1 ? 2 : 1)}${unit}`;
          return `
            <div class="mega-ctrl-group">
              <div class="mega-ctrl-head">
                <label class="mega-ctrl-label" for="megaCtrl-${keyAttr}">${labelHtml}</label>
                <span class="mega-ctrl-val" data-mega-val-for="${keyAttr}">${escapeHtml(display)}</span>
              </div>
              <input
                class="mega-ctrl-range"
                id="megaCtrl-${keyAttr}"
                type="range"
                min="${min}"
                max="${max}"
                step="${step}"
                value="${Number(val)}"
                data-mega-ctrl-key="${keyAttr}"
                data-mega-ctrl-type="range"
                data-mega-ctrl-unit="${unit}"
                data-mega-ctrl-step="${step}"
              />
            </div>
          `;
        }

        if (ctrl.type === 'toggle') {
          return `
            <div class="mega-ctrl-group">
              <label class="mega-ctrl-toggle-row" for="megaCtrl-${keyAttr}">
                <span class="mega-ctrl-label">${labelHtml}</span>
                <input
                  class="mega-ctrl-toggle-input"
                  id="megaCtrl-${keyAttr}"
                  type="checkbox"
                  ${val ? 'checked' : ''}
                  data-mega-ctrl-key="${keyAttr}"
                  data-mega-ctrl-type="toggle"
                />
              </label>
            </div>
          `;
        }

        if (ctrl.type === 'select') {
          const optsHtml = (ctrl.options || [])
            .map(
              (o) =>
                `<option value="${escapeHtml(o.value)}" ${String(o.value) === String(val) ? 'selected' : ''}>${escapeHtml(o.label)}</option>`
            )
            .join('');
          return `
            <div class="mega-ctrl-group">
              <label class="mega-ctrl-label" for="megaCtrl-${keyAttr}">${labelHtml}</label>
              <select
                class="mega-ctrl-select"
                id="megaCtrl-${keyAttr}"
                data-mega-ctrl-key="${keyAttr}"
                data-mega-ctrl-type="select"
              >${optsHtml}</select>
            </div>
          `;
        }

        if (ctrl.type === 'action') {
          return `
            <div class="mega-ctrl-group">
              <button
                class="btn btn-ghost-accent mega-ctrl-action-btn"
                type="button"
                data-mega-ctrl-key="${keyAttr}"
                data-mega-ctrl-type="action"
              >${escapeHtml(ctrl.buttonText || ctrl.label)}</button>
            </div>
          `;
        }

        return '';
      })
      .join('');
  };

  const renderSceneSwitcher = (activeId) => {
    const sel = $('#megaSceneSwitchSelect');
    if (!sel) return;
    const online = getOnlineMegaScenes();
    sel.innerHTML = online
      .map(
        (s) =>
          `<option value="${escapeHtml(s.id)}" ${s.id === activeId ? 'selected' : ''}>${escapeHtml(`${s.code} · ${s.title}`)}</option>`
      )
      .join('');
    sel.style.display = online.length > 0 ? 'inline-block' : 'none';
  };

  const setScene = (entry, params = {}, quality = 'high') => {
    currentEntry = entry;
    const codeEl = $('#megaHudCode');
    const titleEl = $('#megaHudTitle');
    const subEl = $('#megaHudSubtitle');
    if (codeEl) codeEl.textContent = entry?.code || '00';
    if (titleEl) titleEl.textContent = entry?.title || '巨构实验舱';
    if (subEl) subEl.textContent = entry?.subtitleEn || 'MEGASTRUCTURE';
    renderSceneSwitcher(entry?.id);
    renderControls(entry, params);
    setQuality(quality);
    setPaused(false);
    setPureMode(false);
  };

  const setStageOpen = (open) => {
    stageOpen = Boolean(open);
    if (!stageOpen) {
      setPureMode(false);
      setDrawerOpen(false);
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
    }
  };

  const onKeyDown = (e) => {
    if (!stageOpen) return;
    // 若顶层有站点弹窗（如 Ctrl+K / 登录框）打开，交由全局弹窗优先处理 Esc
    if (document.querySelector('.modal-backdrop.open')) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      if (pureMode) {
        setPureMode(false);
        return;
      }
      callbacks.onClose?.();
      return;
    }

    if (isTypingTarget(e.target)) return;

    const k = e.key.toLowerCase();
    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault();
      callbacks.onTogglePause?.();
    } else if (k === 'h') {
      e.preventDefault();
      setPureMode(!pureMode);
    } else if (k === 'r') {
      e.preventDefault();
      callbacks.onResetCamera?.();
    }
  };

  const onFullscreenChange = () => syncFullscreenBtn();

  const bind = () => {
    if (bound) return;
    bound = true;

    $('#megaBackBtn')?.addEventListener('click', () => callbacks.onClose?.());
    $('#megaFallbackBackBtn')?.addEventListener('click', () => callbacks.onClose?.());
    $('#megaFallbackRetryBtn')?.addEventListener('click', () => callbacks.onRetry?.());

    $('#megaSceneSwitchSelect')?.addEventListener('change', (e) => {
      const nextId = e.target.value;
      if (nextId && nextId !== currentEntry?.id) {
        callbacks.onSwitchScene?.(nextId);
      }
    });

    $('#megaTeleToggleBtn')?.addEventListener('click', () => {
      const chip = $('#megaTelemetryChip');
      if (!chip) return;
      const collapsed = chip.classList.toggle('is-collapsed');
      $('#megaTeleToggleBtn')?.setAttribute('aria-expanded', String(!collapsed));
    });

    $('#megaStageOverlay')?.addEventListener('click', (e) => {
      const qBtn = e.target.closest('[data-mega-quality]');
      if (qBtn) {
        const level = qBtn.dataset.megaQuality;
        if (level && level !== activeQuality) {
          callbacks.onQualityChange?.(level);
        }
        return;
      }

      const actBtn = e.target.closest('[data-mega-ctrl-type="action"]');
      if (actBtn) {
        callbacks.onParamChange?.(actBtn.dataset.megaCtrlKey, Date.now());
      }
    });

    $('#megaControlsMount')?.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-mega-ctrl-type="range"]');
      if (!inp) return;
      const key = inp.dataset.megaCtrlKey;
      const val = Number(inp.value);
      const step = Number(inp.dataset.megaCtrlStep || 0.05);
      const unit = inp.dataset.megaCtrlUnit || '';
      const valEl = $(`#megaControlsMount [data-mega-val-for="${key}"]`);
      if (valEl) valEl.textContent = `${val.toFixed(step < 0.1 ? 2 : 1)}${unit}`;
      callbacks.onParamChange?.(key, val);
    });

    $('#megaControlsMount')?.addEventListener('change', (e) => {
      const toggle = e.target.closest('[data-mega-ctrl-type="toggle"]');
      if (toggle) {
        callbacks.onParamChange?.(toggle.dataset.megaCtrlKey, Boolean(toggle.checked));
        return;
      }
      const sel = e.target.closest('[data-mega-ctrl-type="select"]');
      if (sel) {
        callbacks.onParamChange?.(sel.dataset.megaCtrlKey, sel.value);
      }
    });

    $('#megaPauseBtn')?.addEventListener('click', () => callbacks.onTogglePause?.());
    $('#megaResetCamBtn')?.addEventListener('click', () => callbacks.onResetCamera?.());
    $('#megaShotBtn')?.addEventListener('click', () => callbacks.onScreenshot?.());
    $('#megaPureModeBtn')?.addEventListener('click', () => setPureMode(!pureMode));
    $('#megaPureExitBtn')?.addEventListener('click', () => setPureMode(false));

    $('#megaFullscreenBtn')?.addEventListener('click', () => {
      const overlay = $('#megaStageOverlay');
      if (!overlay) return;
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        overlay.requestFullscreen?.().catch(() => {});
      }
    });

    $('#megaDrawerToggleBtn')?.addEventListener('click', () => setDrawerOpen(!drawerOpen));
    $('#megaDrawerCloseBtn')?.addEventListener('click', () => setDrawerOpen(false));

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
  };

  return {
    bind,
    setStageOpen,
    setScene,
    updateTelemetry,
    setPaused,
    setQuality,
    setPureMode,
    setDrawerOpen,
  };
}
