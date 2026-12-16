import { escapeHtml } from '../../api.js';

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function collectImageItems(work) {
  const assets = Array.isArray(work.assets) ? work.assets : [];
  const thumbAsset = assets.find((a) => a.role === 'thumb' && String(a.mime || '').startsWith('image/'));
  const mainAsset = assets.find((a) => a.role === 'main' && String(a.mime || '').startsWith('image/'));
  const previewAsset = assets.find((a) => a.role === 'preview' && String(a.mime || '').startsWith('image/'));
  const galleryAssets = assets
    .filter((a) => a.role === 'gallery' && String(a.mime || '').startsWith('image/'))
    .sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100));

  const list = [];
  const seen = new Set();

  const pushItem = (label, fullUrl, previewUrl) => {
    const cleanFull = sanitizeUrl(fullUrl);
    if (!cleanFull || seen.has(cleanFull)) return;
    seen.add(cleanFull);
    list.push({
      label: label || `图 ${list.length + 1}`,
      fullUrl: cleanFull,
      previewUrl: sanitizeUrl(previewUrl) || cleanFull,
    });
  };

  if (mainAsset) {
    pushItem(
      mainAsset.original_name || '主图',
      mainAsset.url,
      previewAsset?.url || thumbAsset?.url || work.cover_url
    );
  } else if (work.cover_url) {
    pushItem('主图', work.cover_url, thumbAsset?.url || work.cover_url);
  }

  galleryAssets.forEach((g, idx) => {
    pushItem(g.original_name || `图集 #${idx + 1}`, g.url, g.url);
  });

  if (!list.length && previewAsset) {
    pushItem(previewAsset.original_name || '预览图', previewAsset.url, previewAsset.url);
  }

  return list;
}

/**
 * ImageViewer：滚轮以光标为中心缩放 (0.5x–8x)、拖拽平移、双击适应/1:1、渐进加载、多图缩略图条、AB 对比滑块
 */
export function mountImageViewer(stageEl, work) {
  const images = collectImageItems(work);
  if (!images.length) {
    stageEl.innerHTML = `<div class="works-viewer-fallback"><p>该图像作品暂未关联可展示的媒体文件</p></div>`;
    return { destroy() {} };
  }

  let activeIdx = 0;
  let compareMode = false;
  let compareLeftIdx = 0;
  let compareRightIdx = images.length > 1 ? 1 : 0;
  let compareSplit = 50; // percentage

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let isOneToOne = false;
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTx = 0;
  let dragStartTy = 0;
  let compareDragging = false;
  let activePreloader = null;
  let destroyed = false;

  const hasGallery = images.length > 1;

  stageEl.innerHTML = `
    <div class="works-img-viewer">
      <div class="works-img-viewport" data-img-viewport>
        <div class="works-img-canvas" data-img-canvas>
          <img class="works-img-main" data-img-el alt="${escapeHtml(work.title)}" draggable="false" />
        </div>
        <div class="works-img-scan-mask" data-img-scan style="display:none;" aria-hidden="true">
          <span>LOADING HI-RES SIGNAL…</span>
        </div>

        <!-- 对比模式图层 -->
        <div class="works-img-compare" data-compare-wrap style="display:none;">
          <img class="works-compare-base" data-compare-right alt="右侧对比图" draggable="false" />
          <div class="works-compare-overlay" data-compare-overlay>
            <img class="works-compare-top" data-compare-left alt="左侧对比图" draggable="false" />
          </div>
          <div class="works-compare-divider" data-compare-divider role="slider" tabindex="0" aria-label="拖动对比滑块" aria-valuemin="5" aria-valuemax="95" aria-valuenow="50">
            <span class="works-compare-knob">⇄</span>
          </div>
          <div class="works-compare-pickers">
            <label class="works-compare-pick">
              <span>A</span>
              <select data-compare-select="left">
                ${images.map((im, idx) => `<option value="${idx}" ${idx === 0 ? 'selected' : ''}>${escapeHtml(im.label)}</option>`).join('')}
              </select>
            </label>
            <label class="works-compare-pick">
              <span>B</span>
              <select data-compare-select="right">
                ${images.map((im, idx) => `<option value="${idx}" ${idx === compareRightIdx ? 'selected' : ''}>${escapeHtml(im.label)}</option>`).join('')}
              </select>
            </label>
          </div>
        </div>

        <!-- 右下角缩放比例与工具条 -->
        <div class="works-img-hud">
          <button class="works-hud-chip" data-img-act="zoom-out" type="button" title="缩小">−</button>
          <span class="works-img-zoom-readout" data-zoom-readout>100%</span>
          <button class="works-hud-chip" data-img-act="zoom-in" type="button" title="放大">+</button>
          <button class="works-hud-chip" data-img-act="fit" type="button" title="适应屏幕">适应</button>
          <button class="works-hud-chip" data-img-act="1to1" type="button" title="1:1 原图尺寸">1:1</button>
          ${
            hasGallery
              ? `<button class="works-hud-chip" data-img-act="compare" type="button" title="开启两图对比滑块">⇄ 对比模式</button>`
              : ''
          }
        </div>
      </div>

      ${
        hasGallery
          ? `
        <div class="works-img-thumbs" data-img-thumbs>
          ${images
            .map(
              (im, idx) => `
            <button class="works-img-thumb ${idx === 0 ? 'active' : ''}" data-thumb-idx="${idx}" type="button" title="${escapeHtml(im.label)}">
              <img src="${escapeHtml(im.previewUrl)}" alt="${escapeHtml(im.label)}" loading="lazy" decoding="async" />
              <span>${String(idx + 1).padStart(2, '0')}</span>
            </button>
          `
            )
            .join('')}
        </div>
      `
          : ''
      }
    </div>
  `;

  const viewport = stageEl.querySelector('[data-img-viewport]');
  const canvas = stageEl.querySelector('[data-img-canvas]');
  const imgEl = stageEl.querySelector('[data-img-el]');
  const scanMask = stageEl.querySelector('[data-img-scan]');
  const zoomReadout = stageEl.querySelector('[data-zoom-readout]');
  const compareWrap = stageEl.querySelector('[data-compare-wrap]');
  const compareOverlay = stageEl.querySelector('[data-compare-overlay]');
  const compareDivider = stageEl.querySelector('[data-compare-divider]');
  const compareLeftEl = stageEl.querySelector('[data-compare-left]');
  const compareRightEl = stageEl.querySelector('[data-compare-right]');
  const compareBtn = stageEl.querySelector('[data-img-act="compare"]');

  const clampScale = (s) => Math.min(8, Math.max(0.5, s));

  const applyTransform = () => {
    if (!canvas) return;
    canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    if (zoomReadout) {
      zoomReadout.textContent = `${Math.round(scale * 100)}%`;
    }
  };

  const resetToFit = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    isOneToOne = false;
    applyTransform();
  };

  const toggleOneToOne = () => {
    if (!imgEl || !viewport) return;
    if (isOneToOne) {
      resetToFit();
      return;
    }
    const natW = imgEl.naturalWidth || 0;
    const rect = imgEl.getBoundingClientRect();
    const renderedBaseW = rect.width / Math.max(scale, 0.01);
    if (natW > 0 && renderedBaseW > 0) {
      scale = clampScale(natW / renderedBaseW);
    } else {
      scale = 2;
    }
    tx = 0;
    ty = 0;
    isOneToOne = true;
    applyTransform();
  };

  const zoomAtPoint = (nextScale, clientX, clientY) => {
    if (!viewport) return;
    const clamped = clampScale(nextScale);
    if (Math.abs(clamped - scale) < 0.001) return;
    const rect = viewport.getBoundingClientRect();
    const cx = clientX - (rect.left + rect.width / 2);
    const cy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / scale;
    tx = cx - (cx - tx) * ratio;
    ty = cy - (cy - ty) * ratio;
    scale = clamped;
    isOneToOne = false;
    applyTransform();
  };

  const loadImageAt = (idx) => {
    const item = images[idx];
    if (!item || !imgEl) return;
    activeIdx = idx;
    resetToFit();

    if (activePreloader) {
      activePreloader.onload = null;
      activePreloader.onerror = null;
      activePreloader = null;
    }

    stageEl.querySelectorAll('.works-img-thumb').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.thumbIdx) === idx);
    });

    // 渐进加载：先显示中图/预览图，同时叠加扫描线并后台加载原图
    const needProgressive = item.previewUrl && item.previewUrl !== item.fullUrl;
    if (scanMask) scanMask.style.display = 'flex';
    imgEl.src = needProgressive ? item.previewUrl : item.fullUrl;

    const hiRes = new Image();
    activePreloader = hiRes;
    hiRes.onload = () => {
      if (destroyed || activePreloader !== hiRes) return;
      if (imgEl.src !== item.fullUrl) {
        imgEl.src = item.fullUrl;
      }
      if (scanMask) scanMask.style.display = 'none';
      activePreloader = null;
    };
    hiRes.onerror = () => {
      if (destroyed || activePreloader !== hiRes) return;
      if (scanMask) scanMask.style.display = 'none';
      activePreloader = null;
    };
    hiRes.src = item.fullUrl;
  };

  const syncCompare = () => {
    if (!compareOverlay || !compareDivider || !compareLeftEl || !compareRightEl) return;
    const leftItem = images[compareLeftIdx] || images[0];
    const rightItem = images[compareRightIdx] || images[Math.min(1, images.length - 1)];
    compareLeftEl.src = leftItem.fullUrl;
    compareRightEl.src = rightItem.fullUrl;
    compareOverlay.style.clipPath = `inset(0 ${100 - compareSplit}% 0 0)`;
    compareDivider.style.left = `${compareSplit}%`;
    compareDivider.setAttribute('aria-valuenow', String(Math.round(compareSplit)));
  };

  const setCompareMode = (on) => {
    if (!hasGallery) return;
    compareMode = Boolean(on);
    if (canvas) canvas.style.display = compareMode ? 'none' : 'flex';
    if (compareWrap) compareWrap.style.display = compareMode ? 'block' : 'none';
    if (compareBtn) compareBtn.classList.toggle('active', compareMode);
    if (compareMode) {
      if (compareLeftIdx === compareRightIdx) {
        compareLeftIdx = activeIdx;
        compareRightIdx = (activeIdx + 1) % images.length;
      }
      syncCompare();
    }
  };

  const onWheel = (e) => {
    if (compareMode) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 0.86;
    zoomAtPoint(scale * factor, e.clientX, e.clientY);
  };

  const onPointerDown = (e) => {
    if (compareMode) {
      if (e.target.closest('[data-compare-divider]') || e.target.closest('[data-compare-wrap]')) {
        if (e.target.closest('select')) return;
        compareDragging = true;
        updateCompareByClientX(e.clientX);
      }
      return;
    }
    if (e.button !== 0 || e.target.closest('.works-img-hud')) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragStartTx = tx;
    dragStartTy = ty;
    viewport?.classList.add('is-dragging');
  };

  const updateCompareByClientX = (clientX) => {
    if (!compareWrap) return;
    const rect = compareWrap.getBoundingClientRect();
    if (!rect.width) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    compareSplit = Math.min(95, Math.max(5, pct));
    if (compareOverlay) compareOverlay.style.clipPath = `inset(0 ${100 - compareSplit}% 0 0)`;
    if (compareDivider) {
      compareDivider.style.left = `${compareSplit}%`;
      compareDivider.setAttribute('aria-valuenow', String(Math.round(compareSplit)));
    }
  };

  const onPointerMove = (e) => {
    if (compareDragging) {
      updateCompareByClientX(e.clientX);
      return;
    }
    if (!dragging) return;
    tx = dragStartTx + (e.clientX - dragStartX);
    ty = dragStartTy + (e.clientY - dragStartY);
    applyTransform();
  };

  const onPointerUp = () => {
    dragging = false;
    compareDragging = false;
    viewport?.classList.remove('is-dragging');
  };

  const onDblClick = (e) => {
    if (compareMode || e.target.closest('.works-img-hud')) return;
    toggleOneToOne();
  };

  const onStageClick = (e) => {
    const actBtn = e.target.closest('[data-img-act]');
    if (actBtn) {
      const act = actBtn.dataset.imgAct;
      const rect = viewport?.getBoundingClientRect();
      const cx = rect ? rect.left + rect.width / 2 : 0;
      const cy = rect ? rect.top + rect.height / 2 : 0;
      if (act === 'zoom-in') zoomAtPoint(scale * 1.25, cx, cy);
      else if (act === 'zoom-out') zoomAtPoint(scale * 0.8, cx, cy);
      else if (act === 'fit') resetToFit();
      else if (act === '1to1') toggleOneToOne();
      else if (act === 'compare') setCompareMode(!compareMode);
      return;
    }

    const thumb = e.target.closest('[data-thumb-idx]');
    if (thumb) {
      const idx = Number(thumb.dataset.thumbIdx);
      if (compareMode) setCompareMode(false);
      loadImageAt(idx);
    }
  };

  const onSelectChange = (e) => {
    const sel = e.target.closest('[data-compare-select]');
    if (!sel) return;
    const val = Number(sel.value);
    if (sel.dataset.compareSelect === 'left') compareLeftIdx = val;
    else compareRightIdx = val;
    syncCompare();
  };

  const onDividerKeyDown = (e) => {
    if (!compareMode) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      compareSplit = Math.max(5, compareSplit - 4);
      syncCompare();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      compareSplit = Math.min(95, compareSplit + 4);
      syncCompare();
    }
  };

  viewport?.addEventListener('wheel', onWheel, { passive: false });
  viewport?.addEventListener('pointerdown', onPointerDown);
  viewport?.addEventListener('dblclick', onDblClick);
  stageEl.addEventListener('click', onStageClick);
  stageEl.addEventListener('change', onSelectChange);
  compareDivider?.addEventListener('keydown', onDividerKeyDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  loadImageAt(0);

  return {
    destroy() {
      destroyed = true;
      if (activePreloader) {
        activePreloader.onload = null;
        activePreloader.onerror = null;
        activePreloader = null;
      }
      viewport?.removeEventListener('wheel', onWheel);
      viewport?.removeEventListener('pointerdown', onPointerDown);
      viewport?.removeEventListener('dblclick', onDblClick);
      stageEl.removeEventListener('click', onStageClick);
      stageEl.removeEventListener('change', onSelectChange);
      compareDivider?.removeEventListener('keydown', onDividerKeyDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      stageEl.innerHTML = '';
    },
  };
}
