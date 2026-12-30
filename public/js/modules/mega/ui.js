/**
 * MegaUI // 巨构大厅渲染、筛选交互与沉浸实验舱调度器
 */

import { $, $$, escapeHtml, showToast } from '../../api.js';
import {
  MEGA_SCENES,
  getDefaultParamsForScene,
  getFeaturedMegaScene,
  getMegaSceneById,
} from './registry.js';
import {
  MegaHostEngine,
  detectWebGLSupport,
  resolveRecommendedQuality,
} from './engine.js';
import { createMegaHudController } from './hud.js';

const QUALITY_LABELS = {
  high: '高',
  medium: '中',
  low: '低',
};

let initialized = false;
let engine = null;
let hud = null;
let activeStatusFilter = 'all';
let activeTagFilter = '';
let currentStageEntry = null;
let stageOpen = false;
let webglEnv = null;

function updateEnvChips() {
  if (!webglEnv) {
    webglEnv = detectWebGLSupport();
  }
  const chip = $('#megaWebglStatusChip');
  const txt = $('#megaWebglStatusText');
  if (chip) chip.dataset.state = webglEnv.state;
  if (txt) txt.textContent = webglEnv.label;

  const qChip = $('#megaQualityPresetText');
  if (qChip) {
    const rec = resolveRecommendedQuality('high');
    qChip.textContent = `画质预设：${QUALITY_LABELS[rec] || '高'}`;
  }
}

function renderFeaturedBay() {
  const bay = $('#megaFeaturedBay');
  if (!bay) return;
  const featured = getFeaturedMegaScene();
  if (!featured) return;

  bay.innerHTML = `
    <div class="mega-featured-grid">
      <div class="mega-featured-copy">
        <div class="mega-featured-badges">
          <span class="mega-code-badge">${escapeHtml(featured.code)} // FEATURED BAY</span>
          <span class="mega-status-pill is-online">● ONLINE · 已上线</span>
        </div>
        <h2 class="mega-featured-title">${escapeHtml(featured.title)}</h2>
        <p class="mega-featured-en">${escapeHtml(featured.subtitleEn)}</p>
        <p class="mega-featured-desc">${escapeHtml(featured.summary)}</p>
        <ul class="mega-featured-highlights">
          ${(featured.highlights || [])
            .map((h) => `<li>${escapeHtml(h)}</li>`)
            .join('')}
        </ul>
        <div class="mega-tag-row">
          ${(featured.tags || [])
            .map((t) => `<span class="mega-tech-tag">${escapeHtml(t)}</span>`)
            .join('')}
        </div>
        <div class="mega-featured-actions">
          <button class="btn btn-ghost-accent" type="button" data-mega-launch="${escapeHtml(featured.id)}">
            ⚡ 进入全屏实验舱
          </button>
          <span class="mega-card-meta">大厅零常驻 GPU 负载 · 支持双主题与纯净模式 (H)</span>
        </div>
      </div>

      <div class="mega-featured-visual" aria-hidden="true">
        <div class="mega-iso-blueprint-grid"></div>
        <div class="mega-iso-orb-stack">
          <span class="mega-iso-ring r1"></span>
          <span class="mega-iso-ring r2"></span>
          <span class="mega-iso-ring r3"></span>
          <span class="mega-iso-core-diamond"></span>
        </div>
        <div class="mega-visual-caption">
          <span>ISO_CONSOLE // ${escapeHtml(featured.code)}</span>
          <span>CLICK TO LAUNCH</span>
        </div>
      </div>
    </div>
  `;
}

function renderFilterCountsAndTags() {
  const allCount = MEGA_SCENES.length;
  const onlineCount = MEGA_SCENES.filter((s) => s.status === 'online').length;
  const bpCount = MEGA_SCENES.filter((s) => s.status === 'blueprint').length;

  const setTxt = (sel, val) => {
    const el = $(sel);
    if (el) el.textContent = String(val);
  };
  setTxt('#megaCountAll', allCount);
  setTxt('#megaCountOnline', onlineCount);
  setTxt('#megaCountBlueprint', bpCount);

  const tagWrap = $('#megaTagFilters');
  if (!tagWrap) return;
  const tagSet = new Set();
  for (const s of MEGA_SCENES) {
    for (const t of s.tags || []) tagSet.add(t);
  }
  const tags = Array.from(tagSet).slice(0, 8);
  tagWrap.innerHTML = [
    `<button class="mega-tag-chip ${activeTagFilter === '' ? 'active' : ''}" type="button" data-mega-tag="">全部标签</button>`,
    ...tags.map(
      (t) =>
        `<button class="mega-tag-chip ${activeTagFilter === t ? 'active' : ''}" type="button" data-mega-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`
    ),
  ].join('');
}

function renderMatrix() {
  const grid = $('#megaMatrixGrid');
  const sumEl = $('#megaMatrixSummary');
  if (!grid) return;

  const filtered = MEGA_SCENES.filter((s) => {
    if (activeStatusFilter !== 'all' && s.status !== activeStatusFilter) return false;
    if (activeTagFilter && !(s.tags || []).includes(activeTagFilter)) return false;
    return true;
  });

  if (sumEl) {
    sumEl.textContent = `显示 ${filtered.length} / ${MEGA_SCENES.length} 座巨构`;
  }

  if (!filtered.length) {
    grid.innerHTML = '<div class="empty-hint">当前筛选条件下暂无巨构，可切换「全部」查看完整序列。</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((s) => {
      const isOnline = s.status === 'online';
      return `
        <article class="mega-card ${isOnline ? 'is-online' : 'is-blueprint'}" data-mega-card="${escapeHtml(s.id)}">
          <div class="mega-card-top">
            <span class="mega-code-badge">${escapeHtml(s.code)}</span>
            <span class="mega-status-pill ${isOnline ? 'is-online' : 'is-blueprint'}">
              ${isOnline ? '● 已上线' : '◇ 蓝图规划'}
            </span>
          </div>
          <h3 class="mega-card-title">${escapeHtml(s.title)}</h3>
          <p class="mega-card-en">${escapeHtml(s.subtitleEn)}</p>
          <p class="mega-card-summary">${escapeHtml(s.summary)}</p>
          <div class="mega-tag-row">
            ${(s.tags || [])
              .map((t) => `<span class="mega-tech-tag">${escapeHtml(t)}</span>`)
              .join('')}
          </div>
          <div class="mega-card-foot">
            <span class="mega-card-meta">${s.supportsAudio ? '🎵 音频联动预留' : '🧊 空间交互舱'}</span>
            ${
              isOnline
                ? `<button class="btn btn-sm btn-ghost-accent mega-card-act" type="button" data-mega-launch="${escapeHtml(s.id)}">⚡ 启动实验舱</button>`
                : `<button class="btn btn-sm btn-ghost mega-card-act" type="button" data-mega-blueprint="${escapeHtml(s.id)}">📐 即将构建</button>`
            }
          </div>
        </article>
      `;
    })
    .join('');
}

function showBlueprintBrief(entry) {
  const box = $('#megaBlueprintBrief');
  if (!box || !entry) return;
  box.style.display = 'flex';
  box.innerHTML = `
    <div class="mega-blueprint-head">
      <div>
        <span class="section-kicker" style="margin:0;">BLUEPRINT SLOT // ${escapeHtml(entry.code)} · ${escapeHtml(entry.subtitleEn)}</span>
        <h3>📐 ${escapeHtml(entry.title)} — 即将构建</h3>
      </div>
      <button class="btn btn-sm btn-ghost" type="button" id="megaCloseBlueprintBriefBtn">收起说明</button>
    </div>
    <p class="mega-card-summary" style="margin:0;">${escapeHtml(entry.summary)}</p>
    <ul class="mega-blueprint-list">
      ${(entry.highlights || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
    </ul>
  `;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function showStageLoading(visible, text = '正在初始化 WebGL 实验舱…') {
  const el = $('#megaStageLoading');
  const txt = $('#megaLoadingText');
  if (txt) txt.textContent = text;
  if (el) el.style.display = visible ? 'flex' : 'none';
}

function showStageFallback(visible, title = '', desc = '') {
  const el = $('#megaStageFallback');
  if (!el) return;
  if (title && $('#megaFallbackTitle')) $('#megaFallbackTitle').textContent = title;
  if (desc && $('#megaFallbackDesc')) $('#megaFallbackDesc').textContent = desc;
  el.style.display = visible ? 'flex' : 'none';
}

function ensureEngineAndHud() {
  if (!engine) {
    engine = new MegaHostEngine({
      canvasHost: $('#megaCanvasHost'),
      overlaySlot: $('#megaSceneOverlaySlot'),
      onTelemetry: (stats) => hud?.updateTelemetry(stats),
      onContextLost: (msg) => {
        showStageFallback(true, 'WebGL 图形上下文已丢失', msg);
      },
      onContextRestored: () => {
        showStageFallback(false);
        showToast('✅ WebGL 上下文已恢复', 'ok');
      },
      onQualityApplied: (level) => {
        hud?.setQuality(level);
      },
    });
  } else {
    engine.setHosts({
      canvasHost: $('#megaCanvasHost'),
      overlaySlot: $('#megaSceneOverlaySlot'),
    });
  }

  if (!hud) {
    hud = createMegaHudController({
      onClose: () => closeMegaStage({ syncHash: true }),
      onRetry: () => {
        if (currentStageEntry) {
          openMegaScene(currentStageEntry.id);
        }
      },
      onSwitchScene: (sceneId) => openMegaScene(sceneId),
      onQualityChange: (level) => {
        engine?.setQuality(level);
        showToast(`画质已切换为「${QUALITY_LABELS[level] || level}」`, 'ok');
      },
      onTogglePause: () => {
        if (!engine) return;
        const next = engine.setPaused(!engine.paused);
        hud?.setPaused(next);
      },
      onResetCamera: () => {
        engine?.resetCamera();
      },
      onScreenshot: async () => {
        if (!engine) return;
        const ok = await engine.captureScreenshot(currentStageEntry?.id || 'megastructure');
        if (ok) {
          showToast('📷 已导出当前实验舱 PNG 截图', 'ok');
        } else {
          showToast('截图导出失败，请稍后重试', 'err');
        }
      },
      onParamChange: (key, val) => {
        engine?.setParam(key, val);
      },
    });
    hud.bind();
  }
}

export async function openMegaScene(sceneId, { syncHash = true } = {}) {
  const entry = getMegaSceneById(sceneId);
  if (!entry) {
    showToast(`未找到巨构场景「${sceneId}」`, 'err');
    return false;
  }
  if (entry.status !== 'online') {
    showBlueprintBrief(entry);
    showToast(`📐「${entry.title}」处于蓝图规划阶段，敬请期待`, 'ok');
    return false;
  }

  ensureEngineAndHud();
  const overlay = $('#megaStageOverlay');
  if (!overlay) return false;

  currentStageEntry = entry;
  stageOpen = true;
  overlay.style.display = 'block';
  overlay.classList.add('open');
  document.body.classList.add('mega-stage-open');
  hud.setStageOpen(true);

  if (syncHash) {
    const targetHash = `#mega/${entry.id}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
    }
  }

  const initialQuality = resolveRecommendedQuality(entry.defaultQuality);
  const initialParams = getDefaultParamsForScene(entry);
  hud.setScene(entry, initialParams, initialQuality);
  showStageFallback(false);
  showStageLoading(true, `正在加载「${entry.code} · ${entry.title}」…`);

  try {
    await engine.mountScene(entry, {
      quality: initialQuality,
      params: initialParams,
    });
    showStageLoading(false);
    return true;
  } catch (err) {
    showStageLoading(false);
    showStageFallback(
      true,
      err?.code === 'WEBGL_UNAVAILABLE' ? '当前环境不支持 WebGL' : '实验舱初始化失败',
      err?.message || '请检查浏览器硬件加速设置后重试。'
    );
    return false;
  }
}

export function closeMegaStage({ syncHash = false } = {}) {
  if (!stageOpen && !engine?.renderer) return;
  stageOpen = false;
  currentStageEntry = null;
  engine?.unmountScene();
  hud?.setStageOpen(false);
  showStageLoading(false);
  showStageFallback(false);

  const overlay = $('#megaStageOverlay');
  if (overlay) {
    overlay.classList.remove('open');
    overlay.style.display = 'none';
  }
  document.body.classList.remove('mega-stage-open');

  if (syncHash && window.location.hash.startsWith('#mega/')) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}#mega`);
  }
}

export function bindMegaLobbyEvents() {
  if (initialized) return;
  initialized = true;

  $('#megaLaunchFeaturedBtn')?.addEventListener('click', () => {
    const featured = getFeaturedMegaScene();
    if (featured) openMegaScene(featured.id);
  });

  $('#megaStatusTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mega-status]');
    if (!btn) return;
    activeStatusFilter = btn.dataset.megaStatus || 'all';
    $$('#megaStatusTabs [data-mega-status]').forEach((b) => {
      const isAct = b === btn;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-selected', String(isAct));
    });
    renderMatrix();
  });

  $('#megaTagFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mega-tag]');
    if (!btn) return;
    activeTagFilter = btn.dataset.megaTag || '';
    $$('#megaTagFilters [data-mega-tag]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderMatrix();
  });

  $('#view-mega')?.addEventListener('click', (e) => {
    const launchBtn = e.target.closest('[data-mega-launch]');
    if (launchBtn) {
      openMegaScene(launchBtn.dataset.megaLaunch);
      return;
    }

    const bpBtn = e.target.closest('[data-mega-blueprint]');
    if (bpBtn) {
      const entry = getMegaSceneById(bpBtn.dataset.megaBlueprint);
      if (entry) showBlueprintBrief(entry);
      return;
    }

    if (e.target.closest('#megaCloseBlueprintBriefBtn')) {
      const box = $('#megaBlueprintBrief');
      if (box) box.style.display = 'none';
    }
  });
}

export async function renderMegaLobby({ deepLinkSceneId = null } = {}) {
  bindMegaLobbyEvents();
  updateEnvChips();
  renderFeaturedBay();
  renderFilterCountsAndTags();
  renderMatrix();

  if (deepLinkSceneId) {
    await openMegaScene(deepLinkSceneId, { syncHash: false });
  } else if (stageOpen) {
    closeMegaStage({ syncHash: false });
  }
}

export function leaveMegaModule() {
  closeMegaStage({ syncHash: false });
}
