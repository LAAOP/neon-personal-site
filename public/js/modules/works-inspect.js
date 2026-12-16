import { $, api, closeModal, escapeHtml, openModal, showToast, timeTagHtml } from '../api.js';
import {
  getCurrentAmbientScene,
  isAmbientPlaying,
  pauseParticlesForModal,
  resumeParticlesAfterModal,
  syncSceneWithActivity,
} from './fx.js';

const KIND_CODE = {
  image: { code: 'IMG', label: '图像' },
  video: { code: 'VID', label: '视频' },
  model: { code: '3D', label: '3D 模型' },
  audio: { code: 'AUD', label: '音频' },
  script: { code: 'DOC', label: '剧本' },
};

const PARAM_LABELS = {
  model: '底模 Model',
  lora: 'LoRA',
  seed: 'Seed',
  steps: 'Steps',
  sampler: 'Sampler',
  cfg: 'CFG Scale',
  scheduler: 'Scheduler',
  resolution: '分辨率',
  aspect_ratio: '画幅比',
  fps: '帧率 FPS',
  motion: '动态幅度',
  bpm: 'BPM',
  key: '调性 Key',
  scale: '音阶',
  style: '风格',
  polycount: '面数',
  engine: '渲染引擎',
  software: '制作软件',
  temperature: 'Temperature',
};

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '';
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

async function copyText(text, okMsg = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg, 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(okMsg, 'ok');
  }
}

async function loadViewerModule(kind) {
  if (kind === 'image') {
    const m = await import('./works-viewers/ImageViewer.js');
    return m.mountImageViewer;
  }
  if (kind === 'video') {
    const m = await import('./works-viewers/VideoViewer.js');
    return m.mountVideoViewer;
  }
  if (kind === 'model') {
    const m = await import('./works-viewers/ModelViewer.js');
    return m.mountModelViewer;
  }
  if (kind === 'audio') {
    const m = await import('./works-viewers/AudioViewer.js');
    return m.mountAudioViewer;
  }
  if (kind === 'script') {
    const m = await import('./works-viewers/ScriptViewer.js');
    return m.mountScriptViewer;
  }
  const m = await import('./works-viewers/ImageViewer.js');
  return m.mountImageViewer;
}

/**
 * 作品详情「检视舱 INSPECTION BAY」单例控制器
 */
export function createWorksInspectBay(deps = {}) {
  let isOpen = false;
  let currentWork = null;
  let activeViewer = null;
  let panelCollapsed = false;
  let drawerExpanded = false;
  let loadSeq = 0;
  let onCloseCallback = null;
  let bound = false;
  let savedAmbientSceneForModel = null;

  function applyModelAmbientScene(kind) {
    if (kind === 'model') {
      if (isAmbientPlaying() && savedAmbientSceneForModel === null) {
        const cur = getCurrentAmbientScene();
        if (cur !== 'orbit') {
          savedAmbientSceneForModel = cur;
          syncSceneWithActivity('orbit');
        }
      }
    } else {
      restoreModelAmbientScene();
    }
  }

  function restoreModelAmbientScene() {
    if (savedAmbientSceneForModel !== null) {
      const prev = savedAmbientSceneForModel;
      savedAmbientSceneForModel = null;
      if (isAmbientPlaying()) {
        syncSceneWithActivity(prev);
      }
    }
  }

  const modalEl = () => $('#worksInspectModal');
  const shellEl = () => $('#worksInspectShell');
  const stageMountEl = () => $('#worksInspectStageMount');
  const panelBodyEl = () => $('#worksInspectPanelBody');
  const cornerLabelEl = () => $('#worksInspectCornerCode');
  const posCounterEl = () => $('#worksInspectPosCounter');
  const prevBtnEl = () => $('#worksInspectPrevBtn');
  const nextBtnEl = () => $('#worksInspectNextBtn');
  const togglePanelBtnEl = () => $('#worksInspectTogglePanelBtn');

  function destroyActiveViewer() {
    if (activeViewer) {
      try {
        activeViewer.destroy?.();
      } catch (err) {
        console.error('[WorksInspect] destroy viewer error:', err);
      }
      activeViewer = null;
    }
    const mount = stageMountEl();
    if (mount) mount.innerHTML = '';
  }

  function syncNavButtons() {
    const list = deps.getOrderedIds?.() || [];
    const idx = currentWork ? list.indexOf(currentWork.id) : -1;
    const prevBtn = prevBtnEl();
    const nextBtn = nextBtnEl();
    const counter = posCounterEl();

    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx < 0 || idx >= list.length - 1;
    if (counter) {
      counter.textContent = idx >= 0 ? `${idx + 1} / ${list.length}` : 'SINGLE';
    }
  }

  function syncPanelLayoutState() {
    const shell = shellEl();
    const btn = togglePanelBtnEl();
    if (shell) {
      shell.classList.toggle('is-panel-collapsed', panelCollapsed);
      shell.classList.toggle('is-drawer-open', drawerExpanded);
    }
    if (btn) {
      btn.setAttribute('aria-pressed', String(!panelCollapsed));
      btn.textContent = panelCollapsed ? '◧ 展开档案 (I)' : '◨ 折叠档案 (I)';
    }
  }

  function renderGenLogPanel(work) {
    const body = panelBodyEl();
    if (!body) return;

    const isAdmin = deps.getUser?.()?.role === 'admin';
    const km = KIND_CODE[work.kind] || KIND_CODE.image;
    const genMeta = work.gen_meta && typeof work.gen_meta === 'object' ? work.gen_meta : {};
    const promptText = String(genMeta.prompt || '').trim();
    const negPromptText = String(genMeta.negative_prompt || '').trim();

    const paramRows = Object.entries(genMeta)
      .filter(([k, v]) => {
        if (k === 'prompt' || k === 'negative_prompt') return false;
        if (v === null || v === undefined || String(v).trim() === '') return false;
        return true;
      })
      .map(([k, v]) => {
        const label = PARAM_LABELS[k] || k;
        const valStr = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(valStr)}</td></tr>`;
      })
      .join('');

    const tagsHtml = (work.tags || [])
      .map(
        (t) =>
          `<button class="chip-btn works-inspect-tag-btn" data-inspect-tag="${escapeHtml(t)}" type="button">#${escapeHtml(t)}</button>`
      )
      .join('');

    // 附件列表：allow_download 为真或站长可见；.blend/.fbx 显式标注源文件与 GLB 预览说明
    const assets = Array.isArray(work.assets) ? work.assets : [];
    const downloadableAssets =
      work.allow_download || isAdmin
        ? assets.filter((a) => ['source', 'extra', 'main'].includes(a.role))
        : [];

    const hasNonWebModelSource = assets.some((a) =>
      /\.(blend|fbx)$/i.test(String(a.original_name || a.storage_name || ''))
    );

    const downloadListHtml = downloadableAssets.length
      ? `
        <section class="works-gen-section">
          <div class="works-gen-sec-title">ATTACHMENTS // 下载附件</div>
          ${
            hasNonWebModelSource
              ? `<p class="works-gen-hint">注：<code>.blend</code> / <code>.fbx</code> 作为源文件提供下载，网页实时 3D 预览使用 GLB 格式。</p>`
              : ''
          }
          <div class="works-dl-list">
            ${downloadableAssets
              .map((a) => {
                const name = a.original_name || a.storage_name || `asset-${a.id}`;
                const isSource3d = /\.(blend|fbx)$/i.test(name);
                const roleTag = isSource3d
                  ? '源文件下载 · 预览用 GLB'
                  : a.role === 'source'
                    ? '源文件'
                    : a.role === 'extra'
                      ? '附件'
                      : '主文件';
                const href = sanitizeUrl(a.url);
                if (!href) return '';
                return `
                  <a class="works-dl-item" href="${escapeHtml(href)}" download="${escapeHtml(name)}">
                    <span class="works-dl-main">
                      <strong>${escapeHtml(name)}</strong>
                      <small>${escapeHtml(roleTag)} · ${escapeHtml(formatBytes(a.size_bytes))}</small>
                    </span>
                    <span class="works-dl-ico">⬇</span>
                  </a>
                `;
              })
              .join('')}
          </div>
        </section>
      `
      : '';

    const statsItems = [];
    statsItems.push(`👁 ${work.views || 0} 浏览`);
    statsItems.push(`♥ ${work.likes || 0} 喜欢`);
    if (work.width > 0 && work.height > 0) statsItems.push(`${work.width}×${work.height}`);
    if (work.duration_sec > 0) statsItems.push(`⏱ ${formatDuration(work.duration_sec)}`);
    if (work.stats?.triangles) statsItems.push(`▲ ${Number(work.stats.triangles).toLocaleString()} 面`);
    if (work.stats?.wordCount) statsItems.push(`✍ ${Number(work.stats.wordCount).toLocaleString()} 字`);

    body.innerHTML = `
      <div class="works-gen-head">
        <div class="works-gen-kicker">GEN LOG // 生成档案</div>
        <h2 class="works-gen-title">${escapeHtml(work.title)}</h2>
        <div class="works-gen-badges">
          <span class="works-kind-pill" data-kind="${escapeHtml(work.kind)}">${km.code} · ${km.label}</span>
          ${
            work.is_ai_generated
              ? '<span class="works-ai-badge" title="依据《人工智能生成合成内容标识办法》显式标识">AI 生成</span>'
              : '<span class="badge">原创手工</span>'
          }
          ${work.ai_tool ? `<span class="works-tool-chip">${escapeHtml(work.ai_tool)}</span>` : ''}
          ${timeTagHtml(work.created_at)}
        </div>
        ${work.summary ? `<p class="works-gen-summary">${escapeHtml(work.summary)}</p>` : ''}
        ${tagsHtml ? `<div class="works-gen-tags">${tagsHtml}</div>` : ''}
      </div>

      <div class="works-gen-actions">
        <button class="btn btn-sm btn-ghost-accent works-inspect-like-btn ${work.liked_by_me ? 'liked' : ''}" data-inspect-act="like" type="button">
          ♥ 喜欢 (<span data-inspect-like-num>${work.likes || 0}</span>)
        </button>
        <button class="btn btn-sm btn-ghost" data-inspect-act="share" type="button">🔗 复制分享链接</button>
      </div>

      ${
        isAdmin && work.source_spark_id
          ? `
        <div class="works-spark-origin-row">
          <button class="btn btn-sm btn-ghost works-spark-origin-btn" data-inspect-spark="${work.source_spark_id}" type="button">
            ⚡ 灵感来源 #${work.source_spark_id}（仅站长可见）→
          </button>
        </div>
      `
          : ''
      }

      ${
        promptText || negPromptText || paramRows
          ? `
        <section class="works-gen-section">
          <div class="works-gen-sec-title">GENERATION META // 参数记录</div>
          ${
            promptText
              ? `
            <details class="works-prompt-box" open>
              <summary>
                <span>Prompt</span>
                <button class="works-mini-copy-btn" data-copy-field="prompt" type="button">复制</button>
              </summary>
              <pre class="works-prompt-code"><code>${escapeHtml(promptText)}</code></pre>
            </details>
          `
              : ''
          }
          ${
            negPromptText
              ? `
            <details class="works-prompt-box">
              <summary>
                <span>Negative Prompt</span>
                <button class="works-mini-copy-btn" data-copy-field="negative" type="button">复制</button>
              </summary>
              <pre class="works-prompt-code"><code>${escapeHtml(negPromptText)}</code></pre>
            </details>
          `
              : ''
          }
          ${
            paramRows
              ? `<table class="works-param-table"><tbody>${paramRows}</tbody></table>`
              : ''
          }
        </section>
      `
          : ''
      }

      <section class="works-gen-section">
        <div class="works-gen-sec-title">TELEMETRY // 统计与许可</div>
        <div class="works-telemetry-strip">
          ${statsItems.map((s) => `<span class="works-telemetry-chip">${escapeHtml(s)}</span>`).join('')}
        </div>
        <div class="works-license-line">
          <span>许可协议</span>
          <strong>${escapeHtml(work.license || 'CC BY-NC 4.0')}</strong>
        </div>
      </section>

      ${downloadListHtml}
    `;
  }

  async function loadWorkIntoBay(workId) {
    const seq = ++loadSeq;
    destroyActiveViewer();

    const mount = stageMountEl();
    const panel = panelBodyEl();
    const corner = cornerLabelEl();
    if (mount) {
      mount.innerHTML = `<div class="works-viewer-loading"><span>CONNECTING MEDIA STREAM…</span></div>`;
    }
    if (panel) {
      panel.innerHTML = `<div class="empty-hint">正在读取生成档案…</div>`;
    }
    if (corner) {
      corner.textContent = `INSPECTING // #${String(workId).padStart(4, '0')}`;
    }

    try {
      const { work } = await api(`/api/works/${workId}`);
      if (seq !== loadSeq || !isOpen) return;

      currentWork = work;
      const km = KIND_CODE[work.kind] || KIND_CODE.image;
      if (shellEl()) shellEl().dataset.kind = work.kind;
      if (corner) {
        corner.textContent = `INSPECTING // ${km.code}-${String(work.id).padStart(4, '0')}`;
      }

      const targetHash = `#works/${work.id}`;
      if (window.location.hash !== targetHash) {
        history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
      }

      syncNavButtons();
      renderGenLogPanel(work);
      applyModelAmbientScene(work.kind);

      // 按需动态 import 对应媒体查看器
      const mountFn = await loadViewerModule(work.kind);
      if (seq !== loadSeq || !isOpen) return;

      activeViewer = mountFn(mount, work, {
        isAdmin: deps.getUser?.()?.role === 'admin',
        getUser: deps.getUser,
        openAuthLoginModal: deps.openAuthLoginModal,
        jumpToTrpgRoom: deps.jumpToTrpgRoom,
        closeInspect: () => close(),
        onReopenWork: (wid) => open(wid),
      });
    } catch (err) {
      if (seq !== loadSeq || !isOpen) return;
      currentWork = null;
      if (mount) {
        mount.innerHTML = `
          <div class="works-viewer-fallback">
            <div class="works-fallback-note">
              <strong>档案加载失败或无访问权限</strong>
              <p>${escapeHtml(err.message)}</p>
            </div>
          </div>
        `;
      }
      if (panel) panel.innerHTML = '';
    }
  }

  function stepWork(delta) {
    const list = deps.getOrderedIds?.() || [];
    if (!currentWork || !list.length) return;
    const idx = list.indexOf(currentWork.id);
    if (idx < 0) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    loadWorkIntoBay(list[targetIdx]);
  }

  async function toggleFullscreen() {
    const el = modalEl();
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen?.();
      }
    } catch {
      // ignore
    }
  }

  function bindEventsOnce() {
    if (bound) return;
    bound = true;

    $('#worksInspectCloseBtn')?.addEventListener('click', () => close());
    prevBtnEl()?.addEventListener('click', () => stepWork(-1));
    nextBtnEl()?.addEventListener('click', () => stepWork(1));
    $('#worksInspectFsBtn')?.addEventListener('click', () => toggleFullscreen());
    togglePanelBtnEl()?.addEventListener('click', () => {
      panelCollapsed = !panelCollapsed;
      syncPanelLayoutState();
    });

    $('#worksInspectDrawerHandle')?.addEventListener('click', () => {
      drawerExpanded = !drawerExpanded;
      syncPanelLayoutState();
    });

    panelBodyEl()?.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy-field]');
      if (copyBtn && currentWork) {
        e.preventDefault();
        e.stopPropagation();
        const field = copyBtn.dataset.copyField;
        const txt =
          field === 'prompt'
            ? String(currentWork.gen_meta?.prompt || '')
            : String(currentWork.gen_meta?.negative_prompt || '');
        if (txt) await copyText(txt, field === 'prompt' ? '已复制 Prompt' : '已复制 Negative Prompt');
        return;
      }

      const tagBtn = e.target.closest('[data-inspect-tag]');
      if (tagBtn) {
        const tag = tagBtn.dataset.inspectTag;
        close();
        deps.onFilterByTag?.(tag);
        return;
      }

      const sparkBtn = e.target.closest('[data-inspect-spark]');
      if (sparkBtn) {
        const sid = sparkBtn.dataset.inspectSpark;
        close();
        deps.switchView?.('sparks');
        showToast(`⚡ 已前往灵感库（来源灵感 #${sid}）`, 'ok');
        return;
      }

      const actBtn = e.target.closest('[data-inspect-act]');
      if (actBtn && currentWork) {
        const act = actBtn.dataset.inspectAct;
        if (act === 'like') {
          try {
            const res = await api(`/api/works/${currentWork.id}/like`, { method: 'POST' });
            currentWork.likes = res.likes;
            currentWork.liked_by_me = true;
            actBtn.classList.add('liked');
            const numEl = actBtn.querySelector('[data-inspect-like-num]');
            if (numEl) numEl.textContent = String(res.likes);
            deps.onLikeUpdated?.(currentWork.id, res.likes);
            showToast('♥ 已为该作品点亮喜欢', 'ok');
          } catch (err) {
            showToast(err.message, 'err');
          }
        } else if (act === 'share') {
          const shareUrl = `${window.location.origin}/w/${currentWork.id}`;
          await copyText(shareUrl, '🔗 已复制作品分享卡片链接 (/w/' + currentWork.id + ')');
        }
      }
    });

    // 全局键盘：←/→ 切上下件、Esc 关闭、I 折叠档案面板、F 全屏
    document.addEventListener('keydown', (e) => {
      if (!isOpen) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        if (window.innerWidth <= 900) {
          drawerExpanded = !drawerExpanded;
        } else {
          panelCollapsed = !panelCollapsed;
        }
        syncPanelLayoutState();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'ArrowLeft') {
        // VideoViewer 在 capture 阶段已消费未按 Shift 的 ← 做快退，这里安全响应常规切换及 Shift+←
        e.preventDefault();
        stepWork(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepWork(1);
      }
    });

    // 兜底监听：若外部代码移除了 modal 的 open 类，也确保完整销毁 viewer
    const m = modalEl();
    if (m && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        if (isOpen && !m.classList.contains('open')) {
          close();
        }
      });
      obs.observe(m, { attributes: true, attributeFilter: ['class'] });
    }
  }

  async function open(workId, options = {}) {
    bindEventsOnce();
    if (options.onClose) onCloseCallback = options.onClose;

    const wasOpen = isOpen;
    isOpen = true;
    drawerExpanded = false;
    syncPanelLayoutState();

    if (!wasOpen) {
      openModal('worksInspectModal');
      document.body.classList.add('works-inspect-open');
      pauseParticlesForModal();
    }

    await loadWorkIntoBay(workId);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    loadSeq += 1;
    destroyActiveViewer();
    restoreModelAmbientScene();
    currentWork = null;

    if (document.fullscreenElement === modalEl()) {
      document.exitFullscreen?.().catch(() => {});
    }

    closeModal('worksInspectModal');
    document.body.classList.remove('works-inspect-open');
    resumeParticlesAfterModal();

    const cb = onCloseCallback;
    onCloseCallback = null;
    cb?.();
  }

  return {
    open,
    close,
    isOpen: () => isOpen,
  };
}
