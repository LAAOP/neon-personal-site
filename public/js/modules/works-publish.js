import { $, $$, api, escapeHtml, showToast } from '../api.js';
import { renderScriptMarkdown } from './markdown.js';
import {
  computeScriptStats,
  generateScriptDossierCover,
  inspectVideoFile,
  processAudioFile,
  processImageFile,
  processModelFile,
  processScriptFile,
  uploadBlobWithProgress,
} from './works-processing.js';

const KIND_CARDS = [
  {
    kind: 'image',
    code: 'IMG',
    icon: '🖼',
    label: '图像作品',
    formats: 'PNG / JPEG / WebP / GIF / AVIF',
    limit: '单图 ≤ 25 MB · 自动解析 A1111 / ComfyUI 参数',
    accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif,.png,.jpg,.jpeg,.webp,.gif,.avif',
  },
  {
    kind: 'video',
    code: 'VID',
    icon: '🎬',
    label: '视频影像',
    formats: 'MP4 (H.264) / MOV / WebM',
    limit: '单文件 ≤ 400 MB · 支持滑块自由挑选封面帧',
    accept: 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov',
  },
  {
    kind: 'model',
    code: '3D',
    icon: '🧊',
    label: '3D 模型',
    formats: 'GLB / glTF / STL / OBJ（可附 .blend / .fbx）',
    limit: '预览 ≤ 120 MB · 源文件 ≤ 300 MB · 自动算面数与封面',
    accept: '.glb,.gltf,.stl,.obj',
  },
  {
    kind: 'audio',
    code: 'AUD',
    icon: '🎵',
    label: '音频音乐',
    formats: 'MP3 / WAV / OGG / FLAC / M4A',
    limit: '单文件 ≤ 60 MB · 自动提取 1000 桶霓虹波形',
    accept: 'audio/*,.mp3,.wav,.ogg,.flac,.m4a',
  },
  {
    kind: 'script',
    code: 'DOC',
    icon: '📜',
    label: '剧本文字',
    formats: 'Markdown (.md) / TXT（或在线撰写）',
    limit: '单文件 ≤ 2 MB · 自动统计字数并生成机密档案封面',
    accept: '.md,.markdown,.txt,text/markdown,text/plain',
  },
];

const AI_TOOL_PRESETS = [
  'Midjourney',
  'Stable Diffusion',
  'Flux',
  'DALL·E',
  '即梦',
  '可灵',
  'Sora',
  'Runway',
  'Suno',
  'Udio',
  'Blender',
  'Meshy',
  'Tripo',
  'ChatGPT',
  'Gemini',
  'Claude',
];

const LICENSE_PRESETS = [
  'CC BY-NC 4.0',
  'CC BY 4.0',
  'CC BY-NC-SA 4.0',
  'CC0 1.0 (公有领域)',
  'All Rights Reserved (保留所有权利)',
];

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function fmtSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${rem}`;
}

function defaultFormState(kind = 'image') {
  return {
    id: null,
    kind,
    title: '',
    summary: '',
    body_md: '',
    cover_url: '',
    tags: [],
    ai_tool: '',
    is_ai_generated: true,
    visibility: 'public',
    featured: false,
    allow_download: false,
    license: 'CC BY-NC 4.0',
    source_spark_id: null,
    width: 0,
    height: 0,
    duration_sec: 0,
    waveform_json: '',
    stats: {},
    gen_meta: {},
    assets: [],
  };
}

/**
 * 站长「发布造物 / 编辑作品」三步式宽抽屉控制器
 */
export function createWorksPublishDrawer(deps = {}) {
  let isOpen = false;
  let step = 1; // 1 | 2 | 3
  let dirty = false;
  let saving = false;
  let form = defaultFormState('image');
  let queue = []; // { id, name, size, role, status: 'parsing'|'uploading'|'done'|'error'|'canceled', pct, error, abortCtrl, retryFn }
  let pendingMultiImages = null; // File[] when user drops/picks >=2 images
  let videoSession = null; // { duration, width, height, captureAt, dispose }
  let videoPreviewUrl = '';
  let modelLocalFile = null;
  let modelCoverMode = 'solid';
  let modelCoverPreviewUrl = '';
  let sparksCache = null;
  let sparkSearchQuery = '';
  let scriptTab = 'edit'; // 'edit' | 'preview'
  let dragAssetIdx = null;
  let bound = false;
  let seqId = 0;

  const drawerEl = () => $('#worksPublishDrawer');
  const bodyEl = () => $('#worksPublishBody');
  const footEl = () => $('#worksPublishFoot');
  const titleEl = () => $('#worksPublishHeading');

  function markDirty() {
    dirty = true;
  }

  function cleanupLocalSessions() {
    for (const item of queue) {
      if (item.abortCtrl && (item.status === 'uploading' || item.status === 'parsing')) {
        item.abortCtrl.abort();
      }
    }
    queue = [];
    pendingMultiImages = null;
    if (videoSession) {
      videoSession.dispose?.();
      videoSession = null;
    }
    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
      videoPreviewUrl = '';
    }
    if (modelCoverPreviewUrl) {
      URL.revokeObjectURL(modelCoverPreviewUrl);
      modelCoverPreviewUrl = '';
    }
    modelLocalFile = null;
  }

  function syncStepIndicator() {
    $$('#worksPublishSteps .works-step-pill').forEach((el) => {
      const s = Number(el.dataset.pubStep);
      el.classList.toggle('active', s === step);
      el.classList.toggle('done', s < step);
      el.disabled = !form.kind && s > 1;
    });
  }

  function renderFooter() {
    const foot = footEl();
    if (!foot) return;

    if (step === 1) {
      foot.innerHTML = `
        <button class="btn btn-sm btn-ghost" data-pub-act="cancel" type="button">取消</button>
        <span class="works-pub-foot-hint">选择一种造物媒介以继续</span>
      `;
      return;
    }

    if (step === 2) {
      const uploadingCount = queue.filter((q) => q.status === 'parsing' || q.status === 'uploading').length;
      foot.innerHTML = `
        <button class="btn btn-sm btn-ghost" data-pub-act="prev" type="button">${form.id ? '取消' : '← 上一步'}</button>
        <button class="btn btn-sm btn-primary" data-pub-act="next" type="button" ${uploadingCount > 0 ? 'disabled' : ''}>
          ${uploadingCount > 0 ? `正在上传 (${uploadingCount})…` : '下一步：档案信息 →'}
        </button>
      `;
      return;
    }

    // Step 3: 「保存草稿」用幽灵按钮，「发布」是本抽屉唯一实心 .btn-primary
    const hasPendingUpload = queue.some((q) => q.status === 'parsing' || q.status === 'uploading');
    foot.innerHTML = `
      <button class="btn btn-sm btn-ghost" data-pub-act="prev" type="button">← 上传与附件</button>
      <div class="works-pub-foot-right">
        <button class="btn btn-sm btn-ghost" data-pub-act="draft" type="button" ${saving || hasPendingUpload ? 'disabled' : ''}>
          保存草稿
        </button>
        <button class="btn btn-sm btn-primary" data-pub-act="publish" type="button" ${saving || hasPendingUpload ? 'disabled' : ''}>
          ${saving ? '正在同步…' : form.id ? '保存修改' : '发布造物'}
        </button>
      </div>
    `;
  }

  /* ==================== 队列渲染与上传辅助 ==================== */
  function addQueueEntry({ name, size, role, retryFn }) {
    const id = ++seqId;
    const abortCtrl = new AbortController();
    const entry = {
      id,
      name,
      size,
      role,
      status: 'parsing',
      pct: 0,
      error: '',
      abortCtrl,
      retryFn,
    };
    queue.push(entry);
    renderQueueOnly();
    renderFooter();
    return entry;
  }

  function renderQueueOnly() {
    const box = $('#worksUploadQueue');
    if (!box) return;
    if (!queue.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = queue
      .map((item) => {
        let statusLabel = '解析中…';
        if (item.status === 'uploading') statusLabel = `上传中 ${item.pct}%`;
        else if (item.status === 'done') statusLabel = '✓ 已就绪';
        else if (item.status === 'canceled') statusLabel = '已取消';
        else if (item.status === 'error') statusLabel = `失败：${item.error || '请重试'}`;

        return `
          <div class="works-upload-row is-${item.status}" data-q-id="${item.id}">
            <div class="works-upload-row-top">
              <div class="works-upload-row-name">
                <span class="works-upload-role">${escapeHtml(item.role.toUpperCase())}</span>
                <strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
                <small>${fmtBytes(item.size)}</small>
              </div>
              <div class="works-upload-row-acts">
                <span class="works-upload-status">${escapeHtml(statusLabel)}</span>
                ${
                  item.status === 'parsing' || item.status === 'uploading'
                    ? `<button class="works-mini-act-btn" data-q-cancel="${item.id}" type="button">取消</button>`
                    : ''
                }
                ${
                  (item.status === 'error' || item.status === 'canceled') && item.retryFn
                    ? `<button class="works-mini-act-btn" data-q-retry="${item.id}" type="button">重试</button>`
                    : ''
                }
              </div>
            </div>
            <div class="works-upload-bar">
              <div class="works-upload-bar-fill" style="width:${item.status === 'done' ? 100 : item.pct}%;"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function upsertAsset(newAsset, replaceSingleRole = false) {
    if (replaceSingleRole) {
      form.assets = form.assets.filter((a) => a.role !== newAsset.role);
    }
    form.assets.push(newAsset);
    // 封面/主图被替换时，清空旧站内 cover_url，让服务端按最新 asset 自动绑定
    if (
      ['thumb', 'poster', 'main'].includes(newAsset.role) &&
      (!form.cover_url || form.cover_url.startsWith('/media/works/'))
    ) {
      form.cover_url = '';
    }
    markDirty();
  }

  async function uploadSinglePreparedBlob(blob, { kind, role, originalName, width = 0, height = 0, replaceRole = false }) {
    const entry = addQueueEntry({
      name: originalName,
      size: blob.size || 0,
      role,
      retryFn: null,
    });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'uploading';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const res = await uploadBlobWithProgress(blob, {
          kind,
          role,
          originalName,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = pct;
            renderQueueOnly();
          },
        });
        entry.status = 'done';
        entry.pct = 100;
        upsertAsset(
          {
            role,
            storage_name: res.storageName,
            original_name: res.originalName || originalName,
            mime: res.mime,
            size_bytes: res.sizeBytes,
            width: res.width || width,
            height: res.height || height,
            sort_order: form.assets.length,
          },
          replaceRole
        );
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
        return res;
      } catch (err) {
        if (err?.name === 'AbortError') {
          entry.status = 'canceled';
          entry.error = '已取消';
        } else {
          entry.status = 'error';
          entry.error = err?.message || '上传失败';
        }
        renderQueueOnly();
        renderFooter();
        throw err;
      }
    };

    entry.retryFn = run;
    return run();
  }

  /* ==================== 五类文件处理与上传流水线 ==================== */
  async function handleImageUploadSingle(file, role = 'main', isFirst = true) {
    const entry = addQueueEntry({
      name: file.name,
      size: file.size,
      role,
      retryFn: null,
    });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const parsed = await processImageFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        if (isFirst) {
          form.width = parsed.width;
          form.height = parsed.height;
          if (!form.title) {
            form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
          }
          if (parsed.extractedMeta) {
            if (parsed.extractedMeta.ai_tool && !form.ai_tool) {
              form.ai_tool = parsed.extractedMeta.ai_tool;
            }
            form.gen_meta = { ...parsed.extractedMeta.gen_meta, ...form.gen_meta };
            showToast('✨ 已从 PNG 元数据自动提取 AI 生成参数并预填', 'ok');
          }
        }

        // 先上传原图（main 或 gallery，保持原始画质不压缩）
        entry.status = 'uploading';
        renderQueueOnly();

        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'image',
          role,
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.78);
            renderQueueOnly();
          },
        });

        upsertAsset(
          {
            role,
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: parsed.width,
            height: parsed.height,
            sort_order: form.assets.length,
          },
          role === 'main'
        );

        // 主图额外上传 640px thumb 和 1920px preview 中图
        if (role === 'main') {
          const baseName = file.name.replace(/\.[^.]+$/, '');
          const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
            kind: 'image',
            role: 'thumb',
            originalName: `${baseName}_thumb.webp`,
            signal: entry.abortCtrl.signal,
            onProgress: (pct) => {
              entry.pct = 78 + Math.round(pct * 0.11);
              renderQueueOnly();
            },
          });
          upsertAsset(
            {
              role: 'thumb',
              storage_name: thumbRes.storageName,
              original_name: thumbRes.originalName,
              mime: thumbRes.mime,
              size_bytes: thumbRes.sizeBytes,
              width: parsed.thumbWidth,
              height: parsed.thumbHeight,
              sort_order: 0,
            },
            true
          );

          const previewRes = await uploadBlobWithProgress(parsed.previewBlob, {
            kind: 'image',
            role: 'preview',
            originalName: `${baseName}_preview.webp`,
            signal: entry.abortCtrl.signal,
            onProgress: (pct) => {
              entry.pct = 89 + Math.round(pct * 0.11);
              renderQueueOnly();
            },
          });
          upsertAsset(
            {
              role: 'preview',
              storage_name: previewRes.storageName,
              original_name: previewRes.originalName,
              mime: previewRes.mime,
              size_bytes: previewRes.sizeBytes,
              width: parsed.previewWidth,
              height: parsed.previewHeight,
              sort_order: 1,
            },
            true
          );
        }

        entry.status = 'done';
        entry.pct = 100;
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
      } catch (err) {
        if (err?.name === 'AbortError') {
          entry.status = 'canceled';
          entry.error = '已取消';
        } else {
          entry.status = 'error';
          entry.error = err?.message || '上传失败';
        }
        renderQueueOnly();
        renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function batchSplitImagesAsSeparateWorks(files) {
    pendingMultiImages = null;
    renderCurrentStep();
    let createdCount = 0;

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const entry = addQueueEntry({
        name: file.name,
        size: file.size,
        role: 'main',
        retryFn: null,
      });

      try {
        entry.status = 'parsing';
        renderQueueOnly();
        const parsed = await processImageFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        entry.status = 'uploading';
        const baseName = file.name.replace(/\.[^.]+$/, '');
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'image',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.7);
            renderQueueOnly();
          },
        });
        const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
          kind: 'image',
          role: 'thumb',
          originalName: `${baseName}_thumb.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 70 + Math.round(pct * 0.15);
            renderQueueOnly();
          },
        });
        const prevRes = await uploadBlobWithProgress(parsed.previewBlob, {
          kind: 'image',
          role: 'preview',
          originalName: `${baseName}_preview.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 85 + Math.round(pct * 0.15);
            renderQueueOnly();
          },
        });

        await api('/api/works', {
          method: 'POST',
          body: JSON.stringify({
            kind: 'image',
            title: baseName.slice(0, 80) || `图像造物 ${i + 1}`,
            ai_tool: parsed.extractedMeta?.ai_tool || '',
            gen_meta: parsed.extractedMeta?.gen_meta || {},
            is_ai_generated: true,
            visibility: 'public',
            width: parsed.width,
            height: parsed.height,
            assets: [
              {
                role: 'thumb',
                storageName: thumbRes.storageName,
                originalName: thumbRes.originalName,
                mime: thumbRes.mime,
                width: parsed.thumbWidth,
                height: parsed.thumbHeight,
                sort_order: 0,
              },
              {
                role: 'preview',
                storageName: prevRes.storageName,
                originalName: prevRes.originalName,
                mime: prevRes.mime,
                width: parsed.previewWidth,
                height: parsed.previewHeight,
                sort_order: 1,
              },
              {
                role: 'main',
                storageName: mainRes.storageName,
                originalName: mainRes.originalName,
                mime: mainRes.mime,
                width: parsed.width,
                height: parsed.height,
                sort_order: 2,
              },
            ],
          }),
        });
        entry.status = 'done';
        entry.pct = 100;
        createdCount += 1;
        renderQueueOnly();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '批量发布失败';
        renderQueueOnly();
      }
    }

    if (createdCount > 0) {
      showToast(`✅ 已拆分并发布 ${createdCount} 件独立图像造物`, 'ok');
      dirty = false;
      deps.onSaved?.();
      close(true);
    }
  }

  async function handleVideoUpload(file) {
    if (videoSession) {
      videoSession.dispose?.();
      videoSession = null;
    }
    const entry = addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const info = await inspectVideoFile(file);
        if (entry.abortCtrl.signal.aborted) {
          info.dispose();
          throw new DOMException('已取消', 'AbortError');
        }
        videoSession = info;
        form.width = info.width;
        form.height = info.height;
        form.duration_sec = info.duration;
        form.gen_meta = {
          ...form.gen_meta,
          duration: `${info.duration}s`,
          resolution: `${info.width}×${info.height}`,
        };
        if (!form.title) form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
        videoPreviewUrl = URL.createObjectURL(info.posterBlob);
        renderStep2ExtrasOnly();

        entry.status = 'uploading';
        renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'video',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.9);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'main',
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: info.width,
            height: info.height,
            sort_order: 1,
          },
          true
        );

        const posterRes = await uploadBlobWithProgress(info.posterBlob, {
          kind: 'video',
          role: 'poster',
          originalName: `${file.name.replace(/\.[^.]+$/, '')}_poster.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 90 + Math.round(pct * 0.1);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'poster',
            storage_name: posterRes.storageName,
            original_name: posterRes.originalName,
            mime: posterRes.mime,
            size_bytes: posterRes.sizeBytes,
            width: info.posterWidth,
            height: info.posterHeight,
            sort_order: 0,
          },
          true
        );

        entry.status = 'done';
        entry.pct = 100;
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '视频处理失败';
        renderQueueOnly();
        renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleModelUpload(file) {
    modelLocalFile = file;
    const entry = addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const parsed = await processModelFile(file, { renderMode: modelCoverMode });
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        form.stats = parsed.stats;
        form.width = parsed.width;
        form.height = parsed.height;
        if (!form.title) form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        if (modelCoverPreviewUrl) URL.revokeObjectURL(modelCoverPreviewUrl);
        modelCoverPreviewUrl = URL.createObjectURL(parsed.thumbBlob);
        renderStep2ExtrasOnly();

        entry.status = 'uploading';
        renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'model',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.85);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'main',
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: 0,
            height: 0,
            sort_order: 1,
          },
          true
        );

        const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
          kind: 'model',
          role: 'thumb',
          originalName: `${file.name.replace(/\.[^.]+$/, '')}_cover.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 85 + Math.round(pct * 0.15);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'thumb',
            storage_name: thumbRes.storageName,
            original_name: thumbRes.originalName,
            mime: thumbRes.mime,
            size_bytes: thumbRes.sizeBytes,
            width: parsed.width,
            height: parsed.height,
            sort_order: 0,
          },
          true
        );

        entry.status = 'done';
        entry.pct = 100;
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '3D 模型处理失败';
        renderQueueOnly();
        renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleAudioUpload(file) {
    const entry = addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const parsed = await processAudioFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        form.duration_sec = parsed.duration;
        form.waveform_json = parsed.waveformJson;
        if (!form.title) form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        if (parsed.decodeFallback) {
          showToast('音频波形解码受限，已降级为仅记录时长', 'ok');
        }

        entry.status = 'uploading';
        renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'audio',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.88);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'main',
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: 0,
            height: 0,
            sort_order: 1,
          },
          true
        );

        if (parsed.thumbBlob) {
          const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
            kind: 'audio',
            role: 'thumb',
            originalName: `${file.name.replace(/\.[^.]+$/, '')}_wave.webp`,
            signal: entry.abortCtrl.signal,
            onProgress: (pct) => {
              entry.pct = 88 + Math.round(pct * 0.12);
              renderQueueOnly();
            },
          });
          upsertAsset(
            {
              role: 'thumb',
              storage_name: thumbRes.storageName,
              original_name: thumbRes.originalName,
              mime: thumbRes.mime,
              size_bytes: thumbRes.sizeBytes,
              width: 960,
              height: 420,
              sort_order: 0,
            },
            true
          );
        }

        entry.status = 'done';
        entry.pct = 100;
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '音频处理失败';
        renderQueueOnly();
        renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleScriptUpload(file) {
    const entry = addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      renderQueueOnly();
      renderFooter();

      try {
        const parsed = await processScriptFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        form.body_md = parsed.text;
        form.stats = { wordCount: parsed.wordCount, readingMinutes: parsed.readingMinutes };
        if (!form.title) form.title = parsed.defaultTitle || file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        entry.status = 'uploading';
        renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'script',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.7);
            renderQueueOnly();
          },
        });
        upsertAsset(
          {
            role: 'main',
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: 0,
            height: 0,
            sort_order: 1,
          },
          true
        );

        if (parsed.thumbBlob) {
          const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
            kind: 'script',
            role: 'thumb',
            originalName: `${file.name.replace(/\.[^.]+$/, '')}_dossier.webp`,
            signal: entry.abortCtrl.signal,
            onProgress: (pct) => {
              entry.pct = 70 + Math.round(pct * 0.3);
              renderQueueOnly();
            },
          });
          upsertAsset(
            {
              role: 'thumb',
              storage_name: thumbRes.storageName,
              original_name: thumbRes.originalName,
              mime: thumbRes.mime,
              size_bytes: thumbRes.sizeBytes,
              width: 720,
              height: 960,
              sort_order: 0,
            },
            true
          );
        }

        entry.status = 'done';
        entry.pct = 100;
        renderQueueOnly();
        renderAssetsListOnly();
        renderFooter();
        showToast(`📜 已解析剧本：${parsed.wordCount.toLocaleString()} 字 · 预计阅读 ${parsed.readingMinutes} 分钟`, 'ok');
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '剧本解析失败';
        renderQueueOnly();
        renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    markDirty();

    if (form.kind === 'image') {
      const hasMainAlready = form.assets.some((a) => a.role === 'main');
      if (files.length >= 2 && !form.id && !hasMainAlready) {
        pendingMultiImages = files;
        renderCurrentStep();
        return;
      }
      for (let i = 0; i < files.length; i += 1) {
        const role = !form.assets.some((a) => a.role === 'main') && i === 0 ? 'main' : 'gallery';
        await handleImageUploadSingle(files[i], role, role === 'main');
      }
      return;
    }

    if (form.kind === 'video') {
      await handleVideoUpload(files[0]);
    } else if (form.kind === 'model') {
      await handleModelUpload(files[0]);
    } else if (form.kind === 'audio') {
      await handleAudioUpload(files[0]);
    } else if (form.kind === 'script') {
      await handleScriptUpload(files[0]);
    }
  }

  /* ==================== 步骤 1 / 2 / 3 渲染 ==================== */
  function renderStep2ExtrasOnly() {
    const extras = $('#worksStep2Extras');
    if (!extras) return;

    if (form.kind === 'video' && videoSession) {
      extras.innerHTML = `
        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">🎬 视频封面帧选择器（默认 1 秒处，可拖动滑块挑选）</div>
          <div class="works-video-poster-picker">
            ${videoPreviewUrl ? `<img class="works-poster-preview" id="worksPosterPreviewImg" src="${escapeHtml(videoPreviewUrl)}" alt="封面帧预览" />` : ''}
            <div class="works-poster-slider-wrap">
              <div class="works-poster-slider-meta">
                <span>分辨率 ${videoSession.width}×${videoSession.height} · 时长 ${fmtSec(videoSession.duration)}</span>
                <strong id="worksPosterTimeLabel">${fmtSec(videoSession.defaultTime)}</strong>
              </div>
              <input
                id="worksPosterRange"
                type="range"
                min="0"
                max="${Math.max(0.1, videoSession.duration)}"
                step="0.1"
                value="${videoSession.defaultTime}"
              />
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (form.kind === 'model') {
      const st = form.stats || {};
      const bb = st.boundingBox;
      extras.innerHTML = `
        ${
          modelCoverPreviewUrl || st.triangles
            ? `
          <div class="works-pub-subpanel">
            <div class="works-pub-subhead">🧊 离屏 3D 统计与 1024×1024 封面</div>
            <div class="works-model-prep-row">
              ${modelCoverPreviewUrl ? `<img class="works-model-cover-preview" src="${escapeHtml(modelCoverPreviewUrl)}" alt="3D 封面预览" />` : ''}
              <div class="works-model-prep-meta">
                ${st.triangles ? `<div>三角面：<strong>${Number(st.triangles).toLocaleString()}</strong> · 顶点：<strong>${Number(st.vertices || 0).toLocaleString()}</strong></div>` : ''}
                ${st.materials !== undefined ? `<div>材质：<strong>${st.materials}</strong> · 贴图：<strong>${st.textures || 0}</strong></div>` : ''}
                ${bb ? `<div>包围盒：<strong>${bb.x} × ${bb.y} × ${bb.z}</strong></div>` : ''}
                ${
                  modelLocalFile
                    ? `
                  <div class="works-model-mode-btns">
                    <button class="btn btn-sm ${modelCoverMode === 'solid' ? 'btn-ghost-accent' : 'btn-ghost'}" data-rerender-model="solid" type="button">实体封面</button>
                    <button class="btn btn-sm ${modelCoverMode === 'hologram' ? 'btn-ghost-accent' : 'btn-ghost'}" data-rerender-model="hologram" type="button">全息封面</button>
                  </div>
                `
                    : ''
                }
              </div>
            </div>
          </div>
        `
            : ''
        }

        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">📦 次级上传位：添加源文件（.blend / .fbx / .zip，上限 300 MB）</div>
          <p class="works-pub-tip">Blender 导出网页预览 <code>.glb</code> 时请勿勾选 Draco 压缩；此处可额外上传原始工程文件供授权下载。</p>
          <div class="works-source-upload-row">
            <input id="worksModelSourceInput" type="file" accept=".blend,.fbx,.zip" style="display:none;" />
            <button class="btn btn-sm btn-ghost" id="worksPickModelSourceBtn" type="button">+ 选择源文件 (.blend / .fbx / .zip)</button>
          </div>
        </div>
      `;
      return;
    }

    if (form.kind === 'script') {
      extras.innerHTML = `
        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">📜 剧本快捷提示</div>
          <p class="works-pub-tip">可上传 <code>.md</code> / <code>.txt</code> 或直接按 <code>Ctrl+V</code> 粘贴剧本文本，也可以直接点击「下一步」在线撰写正文并自动生成机密档案封面。</p>
        </div>
      `;
      return;
    }

    extras.innerHTML = '';
  }

  function renderAssetsListOnly() {
    const box = $('#worksExistingAssets');
    if (!box) return;
    if (!form.assets.length) {
      box.innerHTML = '';
      return;
    }

    const canReorderGallery = form.kind === 'image';
    box.innerHTML = `
      <div class="works-pub-subpanel">
        <div class="works-pub-subhead">已关联媒体文件 (${form.assets.length})${canReorderGallery ? ' · 图集支持拖拽排序' : ''}</div>
        <div class="works-asset-manage-list" id="worksAssetManageList">
          ${form.assets
            .map((a, idx) => {
              const draggable = canReorderGallery && a.role === 'gallery';
              return `
                <div
                  class="works-asset-item ${draggable ? 'is-draggable' : ''}"
                  data-asset-idx="${idx}"
                  ${draggable ? 'draggable="true"' : ''}
                >
                  <div class="works-asset-item-left">
                    ${draggable ? '<span class="works-drag-grip" title="拖拽调整图集顺序">⋮⋮</span>' : ''}
                    <span class="works-upload-role">${escapeHtml(String(a.role || 'main').toUpperCase())}</span>
                    <span class="works-asset-name" title="${escapeHtml(a.original_name || a.storage_name)}">${escapeHtml(a.original_name || a.storage_name)}</span>
                    <small>${fmtBytes(a.size_bytes)}</small>
                  </div>
                  <button class="works-mini-act-btn danger" data-remove-asset-idx="${idx}" type="button" title="移除此附件">移除</button>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderKindGenMetaFields() {
    const m = form.gen_meta || {};
    if (form.kind === 'image') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt（正向提示词）</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="3" placeholder="正向提示词…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-field">
          <label for="pubMetaNegPrompt">Negative Prompt（负向提示词）</label>
          <textarea id="pubMetaNegPrompt" data-meta-key="negative_prompt" rows="2" placeholder="负向提示词…">${escapeHtml(m.negative_prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaSeed">Seed</label>
            <input id="pubMetaSeed" data-meta-key="seed" type="text" value="${escapeHtml(m.seed || '')}" placeholder="如：31415926" />
          </div>
          <div class="form-field">
            <label for="pubMetaSteps">Steps</label>
            <input id="pubMetaSteps" data-meta-key="steps" type="text" value="${escapeHtml(m.steps || '')}" placeholder="如：28" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaSampler">Sampler</label>
            <input id="pubMetaSampler" data-meta-key="sampler" type="text" value="${escapeHtml(m.sampler || '')}" placeholder="如：DPM++ 2M Karras" />
          </div>
          <div class="form-field">
            <label for="pubMetaCfg">CFG Scale</label>
            <input id="pubMetaCfg" data-meta-key="cfg" type="text" value="${escapeHtml(m.cfg || '')}" placeholder="如：7.0" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaModel">底模 Model</label>
            <input id="pubMetaModel" data-meta-key="model" type="text" value="${escapeHtml(m.model || '')}" placeholder="如：Flux.1-dev / SDXL" />
          </div>
          <div class="form-field">
            <label for="pubMetaLora">LoRA</label>
            <input id="pubMetaLora" data-meta-key="lora" type="text" value="${escapeHtml(m.lora || '')}" placeholder="如：cyberpunk_neon_v2" />
          </div>
        </div>
      `;
    }

    if (form.kind === 'video') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt（视频生成提示词）</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="3" placeholder="镜头语言、主体动作与风格提示词…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaModel">生成模型</label>
            <input id="pubMetaModel" data-meta-key="model" type="text" value="${escapeHtml(m.model || '')}" placeholder="如：Kling 1.6 / Sora / Runway Gen-3" />
          </div>
          <div class="form-field">
            <label for="pubMetaDur">时长</label>
            <input id="pubMetaDur" data-meta-key="duration" type="text" value="${escapeHtml(m.duration || (form.duration_sec ? `${form.duration_sec}s` : ''))}" placeholder="如：10s" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaRes">分辨率</label>
            <input id="pubMetaRes" data-meta-key="resolution" type="text" value="${escapeHtml(m.resolution || (form.width ? `${form.width}×${form.height}` : ''))}" placeholder="如：1920×1080" />
          </div>
          <div class="form-field">
            <label for="pubMetaFps">帧率 FPS</label>
            <input id="pubMetaFps" data-meta-key="fps" type="text" value="${escapeHtml(m.fps || '')}" placeholder="如：24 / 30 / 60" />
          </div>
        </div>
      `;
    }

    if (form.kind === 'model') {
      const creationMode = m.creation_mode || 'AI + 手工';
      return `
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaCreation">生成方式</label>
            <select id="pubMetaCreation" data-meta-key="creation_mode">
              <option value="AI 生成" ${creationMode === 'AI 生成' ? 'selected' : ''}>AI 生成</option>
              <option value="手工建模" ${creationMode === '手工建模' ? 'selected' : ''}>手工建模</option>
              <option value="AI + 手工" ${creationMode === 'AI + 手工' ? 'selected' : ''}>AI + 手工</option>
            </select>
          </div>
          <div class="form-field">
            <label for="pubMetaSoftware">软件版本</label>
            <input id="pubMetaSoftware" data-meta-key="software" type="text" value="${escapeHtml(m.software || '')}" placeholder="如：Blender 4.2 / Meshy 4" />
          </div>
        </div>
        <div class="form-field">
          <label for="pubMetaTopology">拓扑说明</label>
          <input id="pubMetaTopology" data-meta-key="topology" type="text" value="${escapeHtml(m.topology || '')}" placeholder="如：四边面重拓扑 / PBR 4K 贴图" />
        </div>
        <label class="works-check-line">
          <input type="checkbox" data-meta-bool="rigged_animated" ${m.rigged_animated ? 'checked' : ''} />
          <span>已绑定骨骼 / 包含动画</span>
        </label>
      `;
    }

    if (form.kind === 'audio') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt / 风格描述</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="2" placeholder="如：cyberpunk darksynth, analog bassline, rain ambience…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaBpm">BPM</label>
            <input id="pubMetaBpm" data-meta-key="bpm" type="text" value="${escapeHtml(m.bpm || '')}" placeholder="如：118" />
          </div>
          <div class="form-field">
            <label for="pubMetaKey">调性 Key</label>
            <input id="pubMetaKey" data-meta-key="key" type="text" value="${escapeHtml(m.key || '')}" placeholder="如：D minor" />
          </div>
        </div>
        <label class="works-check-line">
          <input type="checkbox" data-meta-bool="instrumental" ${m.instrumental ? 'checked' : ''} />
          <span>纯音乐（Instrumental）</span>
        </label>
        <div class="form-field">
          <label for="pubMetaLyrics">歌词（选填）</label>
          <textarea id="pubMetaLyrics" data-meta-key="lyrics" rows="4" placeholder="粘贴或输入多行歌词…">${escapeHtml(m.lyrics || '')}</textarea>
        </div>
      `;
    }

    // script
    const playMode = m.play_mode || '剧本杀';
    const scriptStats = computeScriptStats(form.body_md);
    return `
      <div class="form-row-2">
        <div class="form-field">
          <label for="pubMetaGenre">题材</label>
          <input id="pubMetaGenre" data-meta-key="genre" type="text" value="${escapeHtml(m.genre || '')}" placeholder="如：赛博硬科幻 / 密室推理" />
        </div>
        <div class="form-field">
          <label for="pubMetaPlayMode">适用玩法</label>
          <select id="pubMetaPlayMode" data-meta-key="play_mode">
            <option value="剧本杀" ${playMode === '剧本杀' ? 'selected' : ''}>剧本杀</option>
            <option value="TRPG" ${playMode === 'TRPG' ? 'selected' : ''}>TRPG</option>
            <option value="规则怪谈" ${playMode === '规则怪谈' ? 'selected' : ''}>规则怪谈</option>
            <option value="自由扮演" ${playMode === '自由扮演' ? 'selected' : ''}>自由扮演</option>
          </select>
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-field">
          <label for="pubMetaPlayers">人数</label>
          <input id="pubMetaPlayers" data-meta-key="players" type="text" value="${escapeHtml(m.players || '')}" placeholder="如：4–6 人" />
        </div>
        <div class="form-field">
          <label for="pubMetaPlayDur">游玩时长</label>
          <input id="pubMetaPlayDur" data-meta-key="play_duration" type="text" value="${escapeHtml(m.play_duration || '')}" placeholder="如：3–4 小时" />
        </div>
      </div>

      <div class="form-field">
        <div class="works-script-editor-head">
          <label for="pubBodyMd">剧本正文（Markdown · <span id="pubScriptWordStat">${scriptStats.wordCount.toLocaleString()} 字 · 约 ${scriptStats.readingMinutes} 分钟</span>）</label>
          <div class="segmented-ctrl">
            <button class="seg-btn ${scriptTab === 'edit' ? 'active' : ''}" data-script-tab="edit" type="button">编辑</button>
            <button class="seg-btn ${scriptTab === 'preview' ? 'active' : ''}" data-script-tab="preview" type="button">预览</button>
          </div>
        </div>
        <textarea
          id="pubBodyMd"
          rows="11"
          style="display:${scriptTab === 'edit' ? 'block' : 'none'};"
          placeholder="# 第一幕：序章&#10;【场景：雨夜旧城区】&#10;（全息广告屏在雾气中闪烁）&#10;调查员：这里的数据接口还亮着…"
        >${escapeHtml(form.body_md || '')}</textarea>
        <div
          id="pubBodyPreview"
          class="works-script-inline-preview"
          style="display:${scriptTab === 'preview' ? 'block' : 'none'};"
        >${scriptTab === 'preview' ? renderScriptMarkdown(form.body_md || '').html : ''}</div>
      </div>
    `;
  }

  function renderSparkPickerList() {
    const listBox = $('#pubSparkPickerList');
    if (!listBox) return;
    if (!Array.isArray(sparksCache)) {
      listBox.innerHTML = '<div class="works-pub-tip">正在加载灵感库…</div>';
      return;
    }
    const kw = sparkSearchQuery.trim().toLowerCase();
    const filtered = sparksCache
      .filter((s) => !kw || String(s.content || '').toLowerCase().includes(kw) || String(s.tags || '').toLowerCase().includes(kw))
      .slice(0, 8);

    if (!filtered.length) {
      listBox.innerHTML = '<div class="works-pub-tip">未找到匹配的灵感记录</div>';
      return;
    }
    listBox.innerHTML = filtered
      .map((s) => {
        const selected = Number(form.source_spark_id) === Number(s.id);
        const snippet = String(s.content || '').replace(/\s+/g, ' ').slice(0, 64);
        return `
          <button class="works-spark-pick-item ${selected ? 'active' : ''}" data-pick-spark-id="${s.id}" type="button">
            <span>#${s.id} · ${escapeHtml(snippet)}</span>
            ${selected ? '<strong>✓ 已关联</strong>' : ''}
          </button>
        `;
      })
      .join('');
  }

  function renderTagChipsOnly() {
    const box = $('#pubTagChips');
    if (!box) return;
    box.innerHTML = form.tags
      .map(
        (t) => `
        <span class="works-pub-tag-chip">
          #${escapeHtml(t)}
          <button data-remove-pub-tag="${escapeHtml(t)}" type="button" aria-label="移除标签 ${escapeHtml(t)}">×</button>
        </span>
      `
      )
      .join('');
  }

  function renderCurrentStep() {
    const body = bodyEl();
    if (!body) return;
    syncStepIndicator();
    renderFooter();

    if (step === 1) {
      body.innerHTML = `
        <div class="works-step1-grid">
          ${KIND_CARDS.map(
            (c) => `
            <button class="works-kind-select-card ${form.kind === c.kind ? 'active' : ''}" data-select-kind="${c.kind}" data-kind="${c.kind}" type="button">
              <div class="works-ksc-head">
                <span class="works-ksc-ico">${c.icon}</span>
                <span class="works-ksc-code">${c.code}</span>
              </div>
              <strong>${c.label}</strong>
              <span class="works-ksc-fmt">${c.formats}</span>
              <small>${c.limit}</small>
            </button>
          `
          ).join('')}
        </div>
      `;
      return;
    }

    if (step === 2) {
      const meta = KIND_CARDS.find((c) => c.kind === form.kind) || KIND_CARDS[0];
      body.innerHTML = `
        <div class="works-step2-wrap">
          <div class="works-dropzone" id="worksDropzone" tabindex="0" role="button" aria-label="点击或拖放文件到此处上传">
            <input id="worksMainFileInput" type="file" accept="${escapeHtml(meta.accept)}" ${form.kind === 'image' ? 'multiple' : ''} style="display:none;" />
            <div class="works-dz-ico">${meta.icon}</div>
            <div class="works-dz-title">拖放 ${meta.label} 到此处，或点击选择文件</div>
            <div class="works-dz-sub">${meta.formats} · ${meta.limit}</div>
            <div class="works-dz-paste">支持 <code>Ctrl+V</code> 直接粘贴剪贴板${form.kind === 'script' ? '剧本文本' : '图像'}</div>
          </div>

          ${
            pendingMultiImages?.length
              ? `
            <div class="works-multi-img-prompt">
              <strong>检测到已选择 ${pendingMultiImages.length} 张图像，请选择入库方式：</strong>
              <div class="works-multi-img-actions">
                <button class="btn btn-sm btn-ghost-accent" data-multi-img-mode="gallery" type="button">合并为一个系列作品（主图 + 图集）</button>
                <button class="btn btn-sm btn-ghost" data-multi-img-mode="split" type="button">拆分为 ${pendingMultiImages.length} 个独立作品</button>
              </div>
            </div>
          `
              : ''
          }

          <div class="works-upload-queue" id="worksUploadQueue"></div>
          <div id="worksStep2Extras"></div>
          <div id="worksExistingAssets"></div>
        </div>
      `;
      renderQueueOnly();
      renderStep2ExtrasOnly();
      renderAssetsListOnly();
      return;
    }

    // Step 3: 档案信息表单
    const summaryLen = Array.from(form.summary || '').length;
    body.innerHTML = `
      <form class="works-step3-form" id="worksMetaForm" autocomplete="off">
        <div class="form-field">
          <label for="pubTitle">作品标题 *</label>
          <input id="pubTitle" type="text" maxlength="120" required value="${escapeHtml(form.title)}" placeholder="输入醒目的作品标题…" />
        </div>

        <div class="form-field">
          <div class="works-field-label-row">
            <label for="pubSummary">作品简介（≤200 字）</label>
            <span class="works-char-counter" id="pubSummaryCount">${summaryLen} / 200</span>
          </div>
          <textarea id="pubSummary" rows="2" maxlength="200" placeholder="一句话介绍创作灵感、风格特点或幕后故事…">${escapeHtml(form.summary)}</textarea>
        </div>

        <div class="form-field">
          <label for="pubTagInput">标签（输入后按回车或 # 生成，最多 12 个）</label>
          <div class="works-pub-tag-wrap">
            <div class="works-pub-tag-chips" id="pubTagChips"></div>
            <input id="pubTagInput" type="text" maxlength="18" placeholder="#赛博朋克 回车添加…" />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="pubAiTool">AI 工具 / 创作软件</label>
            <input id="pubAiTool" type="text" maxlength="80" list="worksAiToolPresets" value="${escapeHtml(form.ai_tool)}" placeholder="选择或自由输入…" />
            <datalist id="worksAiToolPresets">
              ${AI_TOOL_PRESETS.map((t) => `<option value="${escapeHtml(t)}"></option>`).join('')}
            </datalist>
          </div>

          <div class="form-field">
            <label for="pubLicense">许可协议</label>
            <input id="pubLicense" type="text" maxlength="64" list="worksLicensePresets" value="${escapeHtml(form.license)}" />
            <datalist id="worksLicensePresets">
              ${LICENSE_PRESETS.map((l) => `<option value="${escapeHtml(l)}"></option>`).join('')}
            </datalist>
          </div>
        </div>

        <div class="form-field">
          <label>可见性</label>
          <div class="segmented-ctrl works-vis-seg" id="pubVisibilitySeg">
            <button class="seg-btn ${form.visibility === 'public' ? 'active' : ''}" data-pub-vis="public" type="button">🌐 公开</button>
            <button class="seg-btn ${form.visibility === 'unlisted' ? 'active' : ''}" data-pub-vis="unlisted" type="button">🔗 仅链接可见</button>
            <button class="seg-btn ${form.visibility === 'private' ? 'active' : ''}" data-pub-vis="private" type="button">🔒 私密草稿</button>
          </div>
        </div>

        <div class="works-pub-switches">
          <label class="works-check-line">
            <input id="pubIsAi" type="checkbox" ${form.is_ai_generated ? 'checked' : ''} />
            <span>AI 生成合成内容（公开显式标识）</span>
          </label>
          <label class="works-check-line">
            <input id="pubFeatured" type="checkbox" ${form.featured ? 'checked' : ''} />
            <span>设为精选（顶部 2×2 大卡展示）</span>
          </label>
          <label class="works-check-line">
            <input id="pubAllowDownload" type="checkbox" ${form.allow_download ? 'checked' : ''} />
            <span>允许访客下载源文件 / 附件</span>
          </label>
        </div>

        <div class="works-pub-divider">GENERATION META // 分类专属参数</div>
        ${renderKindGenMetaFields()}

        <div class="works-pub-divider">SPARK ORIGIN // 关联灵感来源（仅站长可见）</div>
        <div class="form-field">
          <div class="works-spark-search-row">
            <input id="pubSparkSearch" type="search" value="${escapeHtml(sparkSearchQuery)}" placeholder="搜索我的灵感记录并关联…" />
            ${
              form.source_spark_id
                ? `<button class="btn btn-sm btn-ghost" id="pubClearSparkBtn" type="button">清除 (#${form.source_spark_id})</button>`
                : ''
            }
          </div>
          <div class="works-spark-picker-list" id="pubSparkPickerList"></div>
        </div>
      </form>
    `;

    renderTagChipsOnly();
    loadSparksForPicker();
  }

  async function loadSparksForPicker() {
    if (Array.isArray(sparksCache)) {
      renderSparkPickerList();
      return;
    }
    try {
      const data = await api('/api/sparks');
      sparksCache = data.sparks || [];
    } catch {
      sparksCache = [];
    }
    renderSparkPickerList();
  }

  function addTagFromInput(raw) {
    const cleaned = String(raw || '').trim().replace(/^#+/, '').slice(0, 16);
    if (!cleaned) return;
    if (form.tags.includes(cleaned)) return;
    if (form.tags.length >= 12) {
      showToast('最多添加 12 个标签', 'err');
      return;
    }
    form.tags.push(cleaned);
    markDirty();
    renderTagChipsOnly();
  }

  async function submitForm(asDraft = false) {
    if (saving) return;
    const title = String(form.title || '').trim();
    if (!title) {
      showToast('请先填写作品标题', 'err');
      $('#pubTitle')?.focus();
      return;
    }

    saving = true;
    renderFooter();

    try {
      // 剧本若尚未生成封面且无封面资产，自动在浏览器端生成机密档案封面并上传
      if (form.kind === 'script' && !form.assets.some((a) => a.role === 'thumb' || a.role === 'poster') && !form.cover_url) {
        const dossierBlob = await generateScriptDossierCover(title, form.body_md);
        if (dossierBlob) {
          const thumbRes = await uploadBlobWithProgress(dossierBlob, {
            kind: 'script',
            role: 'thumb',
            originalName: `${title.slice(0, 24)}_dossier.webp`,
          });
          form.assets.unshift({
            role: 'thumb',
            storage_name: thumbRes.storageName,
            original_name: thumbRes.originalName,
            mime: thumbRes.mime,
            size_bytes: thumbRes.sizeBytes,
            width: 720,
            height: 960,
            sort_order: 0,
          });
        }
      }

      if (form.kind === 'script') {
        const st = computeScriptStats(form.body_md);
        form.stats = { ...form.stats, wordCount: st.wordCount, readingMinutes: st.readingMinutes };
      }

      // 将 thumb/poster 排在前面，确保后端自动 cover_url 优先绑定到缩略图/封面帧
      const orderedAssets = [...form.assets].sort((a, b) => {
        const prio = (r) => (r === 'poster' ? 0 : r === 'thumb' ? 1 : r === 'preview' ? 2 : r === 'main' ? 3 : 4);
        const pa = prio(a.role);
        const pb = prio(b.role);
        if (pa !== pb) return pa - pb;
        return (a.sort_order ?? 100) - (b.sort_order ?? 100);
      });

      const payload = {
        kind: form.kind,
        title,
        summary: form.summary,
        body_md: form.body_md,
        cover_url: form.cover_url,
        tags: form.tags,
        ai_tool: form.ai_tool,
        gen_meta: form.gen_meta,
        is_ai_generated: form.is_ai_generated,
        width: form.width,
        height: form.height,
        duration_sec: form.duration_sec,
        waveform_json: form.waveform_json,
        stats: form.stats,
        visibility: asDraft ? 'private' : form.visibility,
        featured: form.featured,
        allow_download: form.allow_download,
        license: form.license,
        source_spark_id: form.source_spark_id,
        assets: orderedAssets.map((a, idx) => ({
          role: a.role,
          storageName: a.storage_name || a.storageName,
          originalName: a.original_name || a.originalName,
          mime: a.mime,
          width: a.width || 0,
          height: a.height || 0,
          sort_order: idx,
        })),
      };

      const isEdit = Boolean(form.id);
      const url = isEdit ? `/api/works/${form.id}` : '/api/works';
      const method = isEdit ? 'PUT' : 'POST';
      await api(url, { method, body: JSON.stringify(payload) });

      showToast(
        asDraft ? '📝 已保存为私密草稿' : isEdit ? '✅ 造物档案已更新' : '🚀 造物已成功发布',
        'ok'
      );
      dirty = false;
      deps.onSaved?.();
      close(true);
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'err');
    } finally {
      saving = false;
      renderFooter();
    }
  }

  /* ==================== 事件绑定 ==================== */
  function bindEventsOnce() {
    if (bound) return;
    bound = true;

    const drawer = drawerEl();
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
      if (form.id && targetStep === 1) return; // 编辑模式禁止切回改 kind
      step = targetStep;
      renderCurrentStep();
    });

    // 底部按钮
    footEl()?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pub-act]');
      if (!btn) return;
      const act = btn.dataset.pubAct;
      if (act === 'cancel') close(false);
      else if (act === 'prev') {
        if (step === 2 && form.id) close(false);
        else {
          step = Math.max(1, step - 1);
          renderCurrentStep();
        }
      } else if (act === 'next') {
        step = Math.min(3, step + 1);
        renderCurrentStep();
      } else if (act === 'draft') {
        submitForm(true);
      } else if (act === 'publish') {
        submitForm(false);
      }
    });

    // 主体点击代理
    bodyEl()?.addEventListener('click', async (e) => {
      const kindBtn = e.target.closest('[data-select-kind]');
      if (kindBtn) {
        form.kind = kindBtn.dataset.selectKind;
        step = 2;
        markDirty();
        renderCurrentStep();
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
      if (multiModeBtn && pendingMultiImages?.length) {
        const files = pendingMultiImages;
        pendingMultiImages = null;
        if (multiModeBtn.dataset.multiImgMode === 'split') {
          await batchSplitImagesAsSeparateWorks(files);
        } else {
          renderCurrentStep();
          for (let i = 0; i < files.length; i += 1) {
            await handleImageUploadSingle(files[i], i === 0 ? 'main' : 'gallery', i === 0);
          }
        }
        return;
      }

      const cancelQ = e.target.closest('[data-q-cancel]');
      if (cancelQ) {
        const qItem = queue.find((q) => q.id === Number(cancelQ.dataset.qCancel));
        qItem?.abortCtrl?.abort();
        return;
      }

      const retryQ = e.target.closest('[data-q-retry]');
      if (retryQ) {
        const qItem = queue.find((q) => q.id === Number(retryQ.dataset.qRetry));
        qItem?.retryFn?.();
        return;
      }

      const rerenderBtn = e.target.closest('[data-rerender-model]');
      if (rerenderBtn && modelLocalFile) {
        modelCoverMode = rerenderBtn.dataset.rerenderModel;
        try {
          showToast(`正在按「${modelCoverMode === 'hologram' ? '全息' : '实体'}」模式重新渲染封面…`, 'ok');
          const parsed = await processModelFile(modelLocalFile, { renderMode: modelCoverMode });
          if (modelCoverPreviewUrl) URL.revokeObjectURL(modelCoverPreviewUrl);
          modelCoverPreviewUrl = URL.createObjectURL(parsed.thumbBlob);
          renderStep2ExtrasOnly();
          await uploadSinglePreparedBlob(parsed.thumbBlob, {
            kind: 'model',
            role: 'thumb',
            originalName: `${modelLocalFile.name.replace(/\.[^.]+$/, '')}_${modelCoverMode}.webp`,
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
        if (idx >= 0 && idx < form.assets.length) {
          form.assets.splice(idx, 1);
          if (form.cover_url?.startsWith('/media/works/')) form.cover_url = '';
          markDirty();
          renderAssetsListOnly();
        }
        return;
      }

      const rmTag = e.target.closest('[data-remove-pub-tag]');
      if (rmTag) {
        const t = rmTag.dataset.removePubTag;
        form.tags = form.tags.filter((x) => x !== t);
        markDirty();
        renderTagChipsOnly();
        return;
      }

      const visBtn = e.target.closest('[data-pub-vis]');
      if (visBtn) {
        form.visibility = visBtn.dataset.pubVis;
        markDirty();
        $$('#pubVisibilitySeg [data-pub-vis]').forEach((b) =>
          b.classList.toggle('active', b === visBtn)
        );
        return;
      }

      const scriptTabBtn = e.target.closest('[data-script-tab]');
      if (scriptTabBtn) {
        scriptTab = scriptTabBtn.dataset.scriptTab;
        const ta = $('#pubBodyMd');
        const pv = $('#pubBodyPreview');
        if (ta) ta.style.display = scriptTab === 'edit' ? 'block' : 'none';
        if (pv) {
          pv.style.display = scriptTab === 'preview' ? 'block' : 'none';
          if (scriptTab === 'preview') {
            pv.innerHTML = renderScriptMarkdown(form.body_md || '').html;
          }
        }
        $$('[data-script-tab]').forEach((b) => b.classList.toggle('active', b === scriptTabBtn));
        return;
      }

      const sparkPick = e.target.closest('[data-pick-spark-id]');
      if (sparkPick) {
        const sid = Number(sparkPick.dataset.pickSparkId);
        form.source_spark_id = form.source_spark_id === sid ? null : sid;
        markDirty();
        renderCurrentStep();
        return;
      }

      if (e.target.closest('#pubClearSparkBtn')) {
        form.source_spark_id = null;
        markDirty();
        renderCurrentStep();
      }
    });

    // 文件选择 / 表单输入变化
    bodyEl()?.addEventListener('change', async (e) => {
      if (e.target.id === 'worksMainFileInput') {
        await handleIncomingFiles(e.target.files);
        e.target.value = '';
        return;
      }

      if (e.target.id === 'worksModelSourceInput') {
        const f = e.target.files?.[0];
        if (f) {
          await uploadSinglePreparedBlob(f, {
            kind: 'model',
            role: 'source',
            originalName: f.name,
            replaceRole: false,
          }).catch(() => {});
        }
        e.target.value = '';
        return;
      }

      if (e.target.id === 'worksPosterRange' && videoSession) {
        const sec = Number(e.target.value) || 0;
        const lbl = $('#worksPosterTimeLabel');
        if (lbl) lbl.textContent = fmtSec(sec);
        try {
          const cap = await videoSession.captureAt(sec);
          if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
          videoPreviewUrl = URL.createObjectURL(cap.blob);
          const previewImg = $('#worksPosterPreviewImg');
          if (previewImg) previewImg.src = videoPreviewUrl;
          await uploadSinglePreparedBlob(cap.blob, {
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
        form.is_ai_generated = e.target.checked;
        markDirty();
      } else if (e.target.id === 'pubFeatured') {
        form.featured = e.target.checked;
        markDirty();
      } else if (e.target.id === 'pubAllowDownload') {
        form.allow_download = e.target.checked;
        markDirty();
      } else if (e.target.dataset?.metaBool) {
        form.gen_meta[e.target.dataset.metaBool] = e.target.checked;
        markDirty();
      } else if (e.target.dataset?.metaKey) {
        form.gen_meta[e.target.dataset.metaKey] = e.target.value;
        markDirty();
      }
    });

    bodyEl()?.addEventListener('input', (e) => {
      const id = e.target.id;
      if (id === 'pubTitle') {
        form.title = e.target.value;
        markDirty();
      } else if (id === 'pubSummary') {
        form.summary = e.target.value;
        const cnt = $('#pubSummaryCount');
        if (cnt) cnt.textContent = `${Array.from(form.summary).length} / 200`;
        markDirty();
      } else if (id === 'pubAiTool') {
        form.ai_tool = e.target.value;
        markDirty();
      } else if (id === 'pubLicense') {
        form.license = e.target.value;
        markDirty();
      } else if (id === 'pubBodyMd') {
        form.body_md = e.target.value;
        const st = computeScriptStats(form.body_md);
        const statEl = $('#pubScriptWordStat');
        if (statEl) statEl.textContent = `${st.wordCount.toLocaleString()} 字 · 约 ${st.readingMinutes} 分钟`;
        markDirty();
      } else if (id === 'pubSparkSearch') {
        sparkSearchQuery = e.target.value;
        renderSparkPickerList();
      } else if (id === 'worksPosterRange') {
        const lbl = $('#worksPosterTimeLabel');
        if (lbl) lbl.textContent = fmtSec(Number(e.target.value) || 0);
      } else if (e.target.dataset?.metaKey) {
        form.gen_meta[e.target.dataset.metaKey] = e.target.value;
        markDirty();
      }
    });

    bodyEl()?.addEventListener('keydown', (e) => {
      if (e.target.id === 'pubTagInput') {
        if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
          e.preventDefault();
          addTagFromInput(e.target.value);
          e.target.value = '';
        } else if (e.key === '#' && e.target.value.trim()) {
          e.preventDefault();
          addTagFromInput(e.target.value);
          e.target.value = '';
        }
      }
    });

    // 拖放文件上传 + gallery 附件拖拽排序
    bodyEl()?.addEventListener('dragover', (e) => {
      const dz = e.target.closest('#worksDropzone');
      if (dz) {
        e.preventDefault();
        dz.classList.add('is-dragover');
        return;
      }
      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (assetRow && dragAssetIdx !== null) {
        e.preventDefault();
        assetRow.classList.add('is-drop-target');
      }
    });

    bodyEl()?.addEventListener('dragleave', (e) => {
      e.target.closest('#worksDropzone')?.classList.remove('is-dragover');
      e.target.closest('.works-asset-item')?.classList.remove('is-drop-target');
    });

    bodyEl()?.addEventListener('drop', async (e) => {
      const dz = e.target.closest('#worksDropzone');
      if (dz) {
        e.preventDefault();
        dz.classList.remove('is-dragover');
        if (e.dataTransfer?.files?.length) {
          await handleIncomingFiles(e.dataTransfer.files);
        }
        return;
      }

      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (assetRow && dragAssetIdx !== null) {
        e.preventDefault();
        assetRow.classList.remove('is-drop-target');
        const targetIdx = Number(assetRow.dataset.assetIdx);
        if (targetIdx !== dragAssetIdx && targetIdx >= 0 && targetIdx < form.assets.length) {
          const [moved] = form.assets.splice(dragAssetIdx, 1);
          form.assets.splice(targetIdx, 0, moved);
          form.assets.forEach((a, i) => {
            a.sort_order = i;
          });
          markDirty();
          renderAssetsListOnly();
        }
        dragAssetIdx = null;
      }
    });

    bodyEl()?.addEventListener('dragstart', (e) => {
      const assetRow = e.target.closest('.works-asset-item.is-draggable');
      if (!assetRow) return;
      dragAssetIdx = Number(assetRow.dataset.assetIdx);
      e.dataTransfer?.setData('text/plain', String(dragAssetIdx));
    });

    bodyEl()?.addEventListener('dragend', () => {
      dragAssetIdx = null;
      $$('.works-asset-item.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    });

    // Ctrl+V 粘贴支持（抽屉打开且处于步骤 2 时接收图片和剧本文本）
    document.addEventListener('paste', async (e) => {
      if (!isOpen || step !== 2) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;

      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);

      if (imgFiles.length && form.kind === 'image') {
        e.preventDefault();
        await handleIncomingFiles(imgFiles);
        return;
      }

      const text = e.clipboardData?.getData('text/plain') || '';
      if (text.trim() && form.kind === 'script') {
        e.preventDefault();
        const blob = new File([text], `pasted_script_${Date.now()}.md`, { type: 'text/markdown' });
        await handleScriptUpload(blob);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) {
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
    cleanupLocalSessions();
    dirty = Boolean(title || summary || body_md || source_spark_id || (tags && tags.length));
    saving = false;
    scriptTab = 'edit';
    sparkSearchQuery = '';
    form = defaultFormState(kind || 'image');
    if (title) form.title = String(title).slice(0, 120);
    if (summary) form.summary = String(summary).slice(0, 200);
    if (body_md) {
      form.body_md = String(body_md);
      if (form.kind === 'script') {
        const st = computeScriptStats(form.body_md);
        form.stats = { wordCount: st.wordCount, readingMinutes: st.readingMinutes };
        if (!form.title && st.defaultTitle) form.title = st.defaultTitle;
      }
    }
    if (Array.isArray(tags) && tags.length) {
      form.tags = tags
        .map((t) => String(t).replace(/^#+/, '').trim().slice(0, 16))
        .filter(Boolean)
        .slice(0, 12);
    }
    if (ai_tool) form.ai_tool = String(ai_tool).slice(0, 80);
    if (source_spark_id) form.source_spark_id = Number(source_spark_id);

    step = presetStep ? Number(presetStep) : kind ? 2 : 1;

    if (titleEl()) titleEl().textContent = '发布造物 // NEW ARCHIVE ENTRY';
    drawerEl()?.classList.add('open');
    document.body.classList.add('works-drawer-open');
    isOpen = true;
    renderCurrentStep();
  }

  async function openForEdit(workId) {
    bindEventsOnce();
    cleanupLocalSessions();
    dirty = false;
    saving = false;
    scriptTab = 'edit';
    sparkSearchQuery = '';

    if (titleEl()) titleEl().textContent = `编辑造物 #${workId} // EDIT ENTRY`;
    drawerEl()?.classList.add('open');
    document.body.classList.add('works-drawer-open');
    isOpen = true;

    const body = bodyEl();
    if (body) body.innerHTML = '<div class="empty-hint">正在读取作品档案数据…</div>';

    try {
      const { work } = await api(`/api/works/${workId}`);
      form = {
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
      step = 3;
      renderCurrentStep();
    } catch (err) {
      showToast(`加载作品详情失败：${err.message}`, 'err');
      close(true);
    }
  }

  function close(force = false) {
    if (!isOpen) return;
    if (!force && dirty) {
      const ok = window.confirm('当前表单有未保存的改动，确定放弃修改吗？');
      if (!ok) return;
    }
    isOpen = false;
    dirty = false;
    cleanupLocalSessions();
    drawerEl()?.classList.remove('open');
    document.body.classList.remove('works-drawer-open');
  }

  return {
    openForCreate,
    openForEdit,
    close,
    isOpen: () => isOpen,
  };
}
