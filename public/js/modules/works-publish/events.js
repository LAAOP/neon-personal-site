import { $, $$, api, showToast } from '../../api.js';
import { renderScriptMarkdown } from '../markdown.js';
import {
  computeScriptStats,
  generateScriptDossierCover,
  processModelFile,
} from '../works-processing.js';
import { defaultFormState, fmtSec } from './state.js';

export function createPublishEvents(ctx, render, actions) {
  function bindEventsOnce() {
    if (ctx.bound) return;
    ctx.bound = true;

    const drawer = ctx.drawerEl();
    if (!drawer) return;

    $('#worksPublishCloseBtn')?.addEventListener('click', () => close(false));
    drawer.addEventListener('click', (e) => {
      if (e.target === drawer) close(false);
    });

    // 步骤指示器点击切换
    $('#worksPublishSteps')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pub-step]');
      if (!btn || btn.disabled) return;
      const targetStep = Number(btn.dataset.pubStep);
      if (ctx.form.id && targetStep === 1) return; // 编辑模式禁止切回改 kind
      ctx.step = targetStep;
      render.renderCurrentStep();
    });

    // 底部按钮
    ctx.footEl()?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pub-act]');
      if (!btn) return;
      const act = btn.dataset.pubAct;
      if (act === 'cancel') close(false);
      else if (act === 'prev') {
        if (ctx.step === 2 && ctx.form.id) close(false);
        else {
          ctx.step = Math.max(1, ctx.step - 1);
          render.renderCurrentStep();
        }
      } else if (act === 'next') {
        ctx.step = Math.min(3, ctx.step + 1);
        render.renderCurrentStep();
      } else if (act === 'draft') {
        actions.submitForm(true);
      } else if (act === 'publish') {
        actions.submitForm(false);
      }
    });

    // 主体点击代理
    ctx.bodyEl()?.addEventListener('click', async (e) => {
      const kindBtn = e.target.closest('[data-select-kind]');
      if (kindBtn) {
        ctx.form.kind = kindBtn.dataset.selectKind;
        ctx.step = 2;
        ctx.markDirty();
        render.renderCurrentStep();
        return;
      }

      if (e.target.closest('#worksDropzone')) {
        $('#worksMainFileInput')?.click();
        return;
      }

      if (e.target.closest('#worksPickModelSourceBtn')) {
        $('#worksModelSourceInput')?.click();
        return;
      }

      const multiModeBtn = e.target.closest('[data-multi-img-mode]');
      if (multiModeBtn && ctx.pendingMultiImages?.length) {
        const files = ctx.pendingMultiImages;
        ctx.pendingMultiImages = null;
        if (multiModeBtn.dataset.multiImgMode === 'split') {
          await actions.batchSplitImagesAsSeparateWorks(files);
        } else {
          render.renderCurrentStep();
          for (let i = 0; i < files.length; i += 1) {
            await actions.handleImageUploadSingle(files[i], i === 0 ? 'main' : 'gallery', i === 0);
          }
        }
        return;
      }

      const cancelQ = e.target.closest('[data-q-cancel]');
      if (cancelQ) {
        const qItem = ctx.queue.find((q) => q.id === Number(cancelQ.dataset.qCancel));
        qItem?.abortCtrl?.abort();
        return;
      }

      const retryQ = e.target.closest('[data-q-retry]');
      if (retryQ) {
        const qItem = ctx.queue.find((q) => q.id === Number(retryQ.dataset.qRetry));
        qItem?.retryFn?.();
        return;
      }

      const rerenderBtn = e.target.closest('[data-rerender-model]');
      if (rerenderBtn && ctx.modelLocalFile) {
        ctx.modelCoverMode = rerenderBtn.dataset.rerenderModel;
        try {
          showToast(`正在按「${ctx.modelCoverMode === 'hologram' ? '全息' : '实体'}」模式重新渲染封面…`, 'ok');
          const parsed = await processModelFile(ctx.modelLocalFile, { renderMode: ctx.modelCoverMode });
          if (ctx.modelCoverPreviewUrl) URL.revokeObjectURL(ctx.modelCoverPreviewUrl);
          ctx.modelCoverPreviewUrl = URL.createObjectURL(parsed.thumbBlob);
          render.renderStep2ExtrasOnly();
          await actions.uploadSinglePreparedBlob(parsed.thumbBlob, {
            kind: 'model',
            role: 'thumb',
            originalName: `${ctx.modelLocalFile.name.replace(/\.[^.]+$/, '')}_${ctx.modelCoverMode}.webp`,
            width: parsed.width,
            height: parsed.height,
            replaceRole: true,
          });
        } catch (err) {
          showToast(err.message, 'err');
        }
        return;
      }

      const rmAssetBtn = e.target.closest('[data-remove-asset-idx]');
      if (rmAssetBtn) {
        const idx = Number(rmAssetBtn.dataset.removeAssetIdx);
        if (idx >= 0 && idx < ctx.form.assets.length) {
          ctx.form.assets.splice(idx, 1);
          if (ctx.form.cover_url?.startsWith('/media/works/')) ctx.form.cover_url = '';
          ctx.markDirty();
          render.renderAssetsListOnly();
        }
        return;
      }

      const rmTag = e.target.closest('[data-remove-pub-tag]');
      if (rmTag) {
        const t = rmTag.dataset.removePubTag;
        ctx.form.tags = ctx.form.tags.filter((x) => x !== t);
        ctx.markDirty();
        render.renderTagChipsOnly();
        return;
      }

      const visBtn = e.target.closest('[data-pub-vis]');
      if (visBtn) {
        ctx.form.visibility = visBtn.dataset.pubVis;
        ctx.markDirty();
        $$('#pubVisibilitySeg [data-pub-vis]').forEach((b) =>
          b.classList.toggle('active', b === visBtn)
        );
        return;
      }

      const scriptTabBtn = e.target.closest('[data-script-tab]');
      if (scriptTabBtn) {
        ctx.scriptTab = scriptTabBtn.dataset.scriptTab;
        const ta = $('#pubBodyMd');
        const pv = $('#pubBodyPreview');
        if (ta) ta.style.display = ctx.scriptTab === 'edit' ? 'block' : 'none';
        if (pv) {
          pv.style.display = ctx.scriptTab === 'preview' ? 'block' : 'none';
          if (ctx.scriptTab === 'preview') {
            pv.innerHTML = renderScriptMarkdown(ctx.form.body_md || '').html;
          }
        }
        $$('[data-script-tab]').forEach((b) => b.classList.toggle('active', b === scriptTabBtn));
        return;
      }

      const sparkPick = e.target.closest('[data-pick-spark-id]');
      if (sparkPick) {
        const sid = Number(sparkPick.dataset.pickSparkId);
        ctx.form.source_spark_id = ctx.form.source_spark_id === sid ? null : sid;
        ctx.markDirty();
        render.renderCurrentStep();
        return;
      }

      if (e.target.closest('#pubClearSparkBtn')) {
        ctx.form.source_spark_id = null;
        ctx.markDirty();
        render.renderCurrentStep();
      }
    });

    // 文件选择 / 表单输入变化
    ctx.bodyEl()?.addEventListener('change', async (e) => {
      if (e.target.id === 'worksMainFileInput') {
        await actions.handleIncomingFiles(e.target.files);
        e.target.value = '';
        return;
      }

      if (e.target.id === 'worksModelSourceInput') {
        const f = e.target.files?.[0];
        if (f) {
          await actions.uploadSinglePreparedBlob(f, {
            kind: 'model',
            role: 'source',
            originalName: f.name,
            replaceRole: false,
          }).catch(() => {});
        }
        e.target.value = '';
        return;
      }

      if (e.target.id === 'worksPosterRange' && ctx.videoSession) {
        const sec = Number(e.target.value) || 0;
        const lbl = $('#worksPosterTimeLabel');
        if (lbl) lbl.textContent = fmtSec(sec);
        try {
          const cap = await ctx.videoSession.captureAt(sec);
          if (ctx.videoPreviewUrl) URL.revokeObjectURL(ctx.videoPreviewUrl);
          ctx.videoPreviewUrl = URL.createObjectURL(cap.blob);
          const previewImg = $('#worksPosterPreviewImg');
          if (previewImg) previewImg.src = ctx.videoPreviewUrl;
          await actions.uploadSinglePreparedBlob(cap.blob, {
            kind: 'video',
            role: 'poster',
            originalName: `poster_${Math.round(sec * 10)}.webp`,
            width: cap.width,
            height: cap.height,
            replaceRole: true,
          });
        } catch (err) {
          showToast(err.message, 'err');
        }
        return;
      }

      if (e.target.id === 'pubIsAi') {
        ctx.form.is_ai_generated = e.target.checked;
        ctx.markDirty();
      } else if (e.target.id === 'pubFeatured') {
        ctx.form.featured = e.target.checked;
        ctx.markDirty();
      } else if (e.target.id === 'pubAllowDownload') {
        ctx.form.allow_download = e.target.checked;
        ctx.markDirty();
      } else if (e.target.dataset?.metaBool) {
        ctx.form.gen_meta[e.target.dataset.metaBool] = e.target.checked;
        ctx.markDirty();
      } else if (e.target.dataset?.metaKey) {
        ctx.form.gen_meta[e.target.dataset.metaKey] = e.target.value;
        ctx.markDirty();
      }
    });

    ctx.bodyEl()?.addEventListener('input', (e) => {
      const id = e.target.id;
      if (id === 'pubTitle') {
        ctx.form.title = e.target.value;
        ctx.markDirty();
      } else if (id === 'pubSummary') {
        ctx.form.summary = e.target.value;
        const cnt = $('#pubSummaryCount');
        if (cnt) cnt.textContent = `${Array.from(ctx.form.summary).length} / 200`;
        ctx.markDirty();
      } else if (id === 'pubAiTool') {
        ctx.form.ai_tool = e.target.value;
        ctx.markDirty();
      } else if (id === 'pubLicense') {
        ctx.form.license = e.target.value;
        ctx.markDirty();
      } else if (id === 'pubBodyMd') {
        ctx.form.body_md = e.target.value;
        const st = computeScriptStats(ctx.form.body_md);
        const statEl = $('#pubScriptWordStat');
        if (statEl) statEl.textContent = `${st.wordCount.toLocaleString()} 字 · 约 ${st.readingMinutes} 分钟`;
        ctx.markDirty();
      } else if (id === 'pubSparkSearch') {
        ctx.sparkSearchQuery = e.target.value;
        render.renderSparkPickerList();
      } else if (id === 'worksPosterRange') {
        const lbl = $('#worksPosterTimeLabel');
        if (lbl) lbl.textContent = fmtSec(Number(e.target.value) || 0);
      } else if (e.target.dataset?.metaKey) {
        ctx.form.gen_meta[e.target.dataset.metaKey] = e.target.value;
        ctx.markDirty();
      }
    });

    ctx.bodyEl()?.addEventListener('keydown', (e) => {
      if (e.target.id === 'pubTagInput') {
        if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
          e.preventDefault();
          ctx.addTagFromInput(e.target.value);
          e.target.value = '';
        } else if (e.key === '#' && e.target.value.trim()) {
          e.preventDefault();
          ctx.addTagFromInput(e.target.value);
          e.target.value = '';
        }
      }
    });

    // 拖放文件上传 + gallery 附件拖拽排序
    ctx.bodyEl()?.addEventListener('dragover', (e) => {
      const dz = e.target.closest('#worksDropzone');
      if (dz) {
        e.preventDefault();
        dz.classList.add('is-dragover');
        return;
      }
      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (assetRow && ctx.dragAssetIdx !== null) {
        e.preventDefault();
        assetRow.classList.add('is-drop-target');
      }
    });

    ctx.bodyEl()?.addEventListener('dragleave', (e) => {
      e.target.closest('#worksDropzone')?.classList.remove('is-dragover');
      e.target.closest('.works-asset-item')?.classList.remove('is-drop-target');
    });

    ctx.bodyEl()?.addEventListener('drop', async (e) => {
      const dz = e.target.closest('#worksDropzone');
      if (dz) {
        e.preventDefault();
        dz.classList.remove('is-dragover');
        if (e.dataTransfer?.files?.length) {
          await actions.handleIncomingFiles(e.dataTransfer.files);
        }
        return;
      }

      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (assetRow && ctx.dragAssetIdx !== null) {
        e.preventDefault();
        assetRow.classList.remove('is-drop-target');
        const targetIdx = Number(assetRow.dataset.assetIdx);
        if (targetIdx !== ctx.dragAssetIdx && targetIdx >= 0 && targetIdx < ctx.form.assets.length) {
          const [moved] = ctx.form.assets.splice(ctx.dragAssetIdx, 1);
          ctx.form.assets.splice(targetIdx, 0, moved);
          ctx.form.assets.forEach((a, i) => {
            a.sort_order = i;
          });
          ctx.markDirty();
          render.renderAssetsListOnly();
        }
        ctx.dragAssetIdx = null;
      }
    });

    ctx.bodyEl()?.addEventListener('dragstart', (e) => {
      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (!assetRow) return;
      ctx.dragAssetIdx = Number(assetRow.dataset.assetIdx);
      e.dataTransfer?.setData('text/plain', String(ctx.dragAssetIdx));
    });

    ctx.bodyEl()?.addEventListener('dragend', () => {
      ctx.dragAssetIdx = null;
      $$('.works-asset-item.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    });

    // Ctrl+V 粘贴支持（抽屉打开且处于步骤 2 时接收图片和剧本文本）
    document.addEventListener('paste', async (e) => {
      if (!ctx.isOpen || ctx.step !== 2) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;

      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);

      if (imgFiles.length && ctx.form.kind === 'image') {
        e.preventDefault();
        await actions.handleIncomingFiles(imgFiles);
        return;
      }

      const text = e.clipboardData?.getData('text/plain') || '';
      if (text.trim() && ctx.form.kind === 'script') {
        e.preventDefault();
        const blob = new File([text], `pasted_script_${Date.now()}.md`, { type: 'text/markdown' });
        await actions.handleScriptUpload(blob);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ctx.isOpen) {
        e.preventDefault();
        close(false);
      }
    });
  }

  async function openForCreate({
    kind = '',
    title = '',
    summary = '',
    body_md = '',
    tags = [],
    ai_tool = '',
    source_spark_id = null,
    step: presetStep = null,
  } = {}) {
    bindEventsOnce();
    ctx.cleanupLocalSessions();
    ctx.dirty = Boolean(title || summary || body_md || source_spark_id || (tags && tags.length));
    ctx.saving = false;
    ctx.scriptTab = 'edit';
    ctx.sparkSearchQuery = '';
    ctx.form = defaultFormState(kind || 'image');
    if (title) ctx.form.title = String(title).slice(0, 120);
    if (summary) ctx.form.summary = String(summary).slice(0, 200);
    if (body_md) {
      ctx.form.body_md = String(body_md);
      if (ctx.form.kind === 'script') {
        const st = computeScriptStats(ctx.form.body_md);
        ctx.form.stats = { wordCount: st.wordCount, readingMinutes: st.readingMinutes };
        if (!ctx.form.title && st.defaultTitle) ctx.form.title = st.defaultTitle;
      }
    }
    if (Array.isArray(tags) && tags.length) {
      ctx.form.tags = tags
        .map((t) => String(t).replace(/^#+/, '').trim().slice(0, 16))
        .filter(Boolean)
        .slice(0, 12);
    }
    if (ai_tool) ctx.form.ai_tool = String(ai_tool).slice(0, 80);
    if (source_spark_id) ctx.form.source_spark_id = Number(source_spark_id);

    ctx.step = presetStep ? Number(presetStep) : kind ? 2 : 1;

    if (ctx.titleEl()) ctx.titleEl().textContent = '发布造物 // NEW ARCHIVE ENTRY';
    ctx.drawerEl()?.classList.add('open');
    document.body.classList.add('works-drawer-open');
    ctx.isOpen = true;
    render.renderCurrentStep();
  }

  async function openForEdit(workId) {
    bindEventsOnce();
    ctx.cleanupLocalSessions();
    ctx.dirty = false;
    ctx.saving = false;
    ctx.scriptTab = 'edit';
    ctx.sparkSearchQuery = '';

    if (ctx.titleEl()) ctx.titleEl().textContent = `编辑造物 #${workId} // EDIT ENTRY`;
    ctx.drawerEl()?.classList.add('open');
    document.body.classList.add('works-drawer-open');
    ctx.isOpen = true;

    const body = ctx.bodyEl();
    if (body) body.innerHTML = '<div class="empty-hint">正在读取作品档案数据…</div>';

    try {
      const { work } = await api(`/api/works/${workId}`);
      ctx.form = {
        id: work.id,
        kind: work.kind,
        title: work.title || '',
        summary: work.summary || '',
        body_md: work.body_md || '',
        cover_url: work.cover_url || '',
        tags: Array.isArray(work.tags) ? [...work.tags] : [],
        ai_tool: work.ai_tool || '',
        is_ai_generated: Boolean(work.is_ai_generated),
        visibility: work.visibility || 'public',
        featured: Boolean(work.featured),
        allow_download: Boolean(work.allow_download),
        license: work.license || 'CC BY-NC 4.0',
        source_spark_id: work.source_spark_id || null,
        width: work.width || 0,
        height: work.height || 0,
        duration_sec: work.duration_sec || 0,
        waveform_json: work.waveform_json || '',
        stats: work.stats && typeof work.stats === 'object' ? { ...work.stats } : {},
        gen_meta: work.gen_meta && typeof work.gen_meta === 'object' ? { ...work.gen_meta } : {},
        assets: Array.isArray(work.assets) ? work.assets.map((a) => ({ ...a })) : [],
      };
      ctx.step = 3;
      render.renderCurrentStep();
    } catch (err) {
      showToast(`加载作品详情失败：${err.message}`, 'err');
      close(true);
    }
  }

  function close(force = false) {
    if (!ctx.isOpen) return;
    if (!force && ctx.dirty) {
      const ok = window.confirm('当前表单有未保存的改动，确定放弃修改吗？');
      if (!ok) return;
    }
    ctx.isOpen = false;
    ctx.dirty = false;
    ctx.cleanupLocalSessions();
    ctx.drawerEl()?.classList.remove('open');
    document.body.classList.remove('works-drawer-open');
  }

  return {
    openForCreate,
    openForEdit,
    close,
    isOpen: () => ctx.isOpen,
  };
}
