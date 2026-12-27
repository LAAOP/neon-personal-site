import { $, api, showToast } from '../../api.js';
import {
  computeScriptStats,
  generateScriptDossierCover,
  inspectVideoFile,
  processAudioFile,
  processImageFile,
  processModelFile,
  processScriptFile,
  uploadBlobWithProgress,
} from '../works-processing.js';
import { fmtBytes, fmtSec } from './state.js';

export function createPublishApi(ctx, render) {
  let onCloseDrawer = () => {};
  const actions = {
    bindClose(fn) { onCloseDrawer = fn; },
  };

  async function uploadSinglePreparedBlob(blob, { kind, role, originalName, width = 0, height = 0, replaceRole = false }) {
    const entry = ctx.addQueueEntry({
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
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const res = await uploadBlobWithProgress(blob, {
          kind,
          role,
          originalName,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = pct;
            render.renderQueueOnly();
          },
        });
        entry.status = 'done';
        entry.pct = 100;
        ctx.upsertAsset(
          {
            role,
            storage_name: res.storageName,
            original_name: res.originalName || originalName,
            mime: res.mime,
            size_bytes: res.sizeBytes,
            width: res.width || width,
            height: res.height || height,
            sort_order: ctx.form.assets.length,
          },
          replaceRole
        );
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
        return res;
      } catch (err) {
        if (err?.name === 'AbortError') {
          entry.status = 'canceled';
          entry.error = '已取消';
        } else {
          entry.status = 'error';
          entry.error = err?.message || '上传失败';
        }
        render.renderQueueOnly();
        render.renderFooter();
        throw err;
      }
    };

    entry.retryFn = run;
    return run();
  }

  /* ==================== 五类文件处理与上传流水线 ==================== */
  async function handleImageUploadSingle(file, role = 'main', isFirst = true) {
    const entry = ctx.addQueueEntry({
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
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const parsed = await processImageFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        if (isFirst) {
          ctx.form.width = parsed.width;
          ctx.form.height = parsed.height;
          if (!ctx.form.title) {
            ctx.form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
          }
          if (parsed.extractedMeta) {
            if (parsed.extractedMeta.ai_tool && !ctx.form.ai_tool) {
              ctx.form.ai_tool = parsed.extractedMeta.ai_tool;
            }
            ctx.form.gen_meta = { ...parsed.extractedMeta.gen_meta, ...form.gen_meta };
            showToast('✨ 已从 PNG 元数据自动提取 AI 生成参数并预填', 'ok');
          }
        }

        // 先上传原图（main 或 gallery，保持原始画质不压缩）
        entry.status = 'uploading';
        render.renderQueueOnly();

        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'image',
          role,
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.78);
            render.renderQueueOnly();
          },
        });

        ctx.upsertAsset(
          {
            role,
            storage_name: mainRes.storageName,
            original_name: mainRes.originalName || file.name,
            mime: mainRes.mime,
            size_bytes: mainRes.sizeBytes,
            width: parsed.width,
            height: parsed.height,
            sort_order: ctx.form.assets.length,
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
              render.renderQueueOnly();
            },
          });
          ctx.upsertAsset(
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
              render.renderQueueOnly();
            },
          });
          ctx.upsertAsset(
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
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
      } catch (err) {
        if (err?.name === 'AbortError') {
          entry.status = 'canceled';
          entry.error = '已取消';
        } else {
          entry.status = 'error';
          entry.error = err?.message || '上传失败';
        }
        render.renderQueueOnly();
        render.renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function batchSplitImagesAsSeparateWorks(files) {
    ctx.pendingMultiImages = null;
    render.renderCurrentStep();
    let createdCount = 0;

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const entry = ctx.addQueueEntry({
        name: file.name,
        size: file.size,
        role: 'main',
        retryFn: null,
      });

      try {
        entry.status = 'parsing';
        render.renderQueueOnly();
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
            render.renderQueueOnly();
          },
        });
        const thumbRes = await uploadBlobWithProgress(parsed.thumbBlob, {
          kind: 'image',
          role: 'thumb',
          originalName: `${baseName}_thumb.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 70 + Math.round(pct * 0.15);
            render.renderQueueOnly();
          },
        });
        const prevRes = await uploadBlobWithProgress(parsed.previewBlob, {
          kind: 'image',
          role: 'preview',
          originalName: `${baseName}_preview.webp`,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = 85 + Math.round(pct * 0.15);
            render.renderQueueOnly();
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
        render.renderQueueOnly();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '批量发布失败';
        render.renderQueueOnly();
      }
    }

    if (createdCount > 0) {
      showToast(`✅ 已拆分并发布 ${createdCount} 件独立图像造物`, 'ok');
      ctx.dirty = false;
      ctx.deps.onSaved?.();
      close(true);
    }
  }

  async function handleVideoUpload(file) {
    if (ctx.videoSession) {
      ctx.videoSession.dispose?.();
      ctx.videoSession = null;
    }
    const entry = ctx.addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const info = await inspectVideoFile(file);
        if (entry.abortCtrl.signal.aborted) {
          info.dispose();
          throw new DOMException('已取消', 'AbortError');
        }
        ctx.videoSession = info;
        ctx.form.width = info.width;
        ctx.form.height = info.height;
        ctx.form.duration_sec = info.duration;
        ctx.form.gen_meta = {
          ...form.gen_meta,
          duration: `${info.duration}s`,
          resolution: `${info.width}×${info.height}`,
        };
        if (!ctx.form.title) ctx.form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        if (ctx.videoPreviewUrl) URL.revokeObjectURL(ctx.videoPreviewUrl);
        ctx.videoPreviewUrl = URL.createObjectURL(info.posterBlob);
        render.renderStep2ExtrasOnly();

        entry.status = 'uploading';
        render.renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'video',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.9);
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '视频处理失败';
        render.renderQueueOnly();
        render.renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleModelUpload(file) {
    ctx.modelLocalFile = file;
    const entry = ctx.addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const parsed = await processModelFile(file, { renderMode: ctx.modelCoverMode });
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        ctx.form.stats = parsed.stats;
        ctx.form.width = parsed.width;
        ctx.form.height = parsed.height;
        if (!ctx.form.title) ctx.form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        if (ctx.modelCoverPreviewUrl) URL.revokeObjectURL(ctx.modelCoverPreviewUrl);
        ctx.modelCoverPreviewUrl = URL.createObjectURL(parsed.thumbBlob);
        render.renderStep2ExtrasOnly();

        entry.status = 'uploading';
        render.renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'model',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.85);
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '3D 模型处理失败';
        render.renderQueueOnly();
        render.renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleAudioUpload(file) {
    const entry = ctx.addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const parsed = await processAudioFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        ctx.form.duration_sec = parsed.duration;
        ctx.form.waveform_json = parsed.waveformJson;
        if (!ctx.form.title) ctx.form.title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        if (parsed.decodeFallback) {
          showToast('音频波形解码受限，已降级为仅记录时长', 'ok');
        }

        entry.status = 'uploading';
        render.renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'audio',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.88);
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
              render.renderQueueOnly();
            },
          });
          ctx.upsertAsset(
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
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '音频处理失败';
        render.renderQueueOnly();
        render.renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleScriptUpload(file) {
    const entry = ctx.addQueueEntry({ name: file.name, size: file.size, role: 'main', retryFn: null });

    const run = async () => {
      entry.abortCtrl = new AbortController();
      entry.status = 'parsing';
      entry.pct = 0;
      entry.error = '';
      render.renderQueueOnly();
      render.renderFooter();

      try {
        const parsed = await processScriptFile(file);
        if (entry.abortCtrl.signal.aborted) throw new DOMException('已取消', 'AbortError');

        ctx.form.body_md = parsed.text;
        ctx.form.stats = { wordCount: parsed.wordCount, readingMinutes: parsed.readingMinutes };
        if (!ctx.form.title) ctx.form.title = parsed.defaultTitle || file.name.replace(/\.[^.]+$/, '').slice(0, 80);

        entry.status = 'uploading';
        render.renderQueueOnly();
        const mainRes = await uploadBlobWithProgress(file, {
          kind: 'script',
          role: 'main',
          originalName: file.name,
          signal: entry.abortCtrl.signal,
          onProgress: (pct) => {
            entry.pct = Math.round(pct * 0.7);
            render.renderQueueOnly();
          },
        });
        ctx.upsertAsset(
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
              render.renderQueueOnly();
            },
          });
          ctx.upsertAsset(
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
        render.renderQueueOnly();
        render.renderAssetsListOnly();
        render.renderFooter();
        showToast(`📜 已解析剧本：${parsed.wordCount.toLocaleString()} 字 · 预计阅读 ${parsed.readingMinutes} 分钟`, 'ok');
      } catch (err) {
        entry.status = err?.name === 'AbortError' ? 'canceled' : 'error';
        entry.error = err?.message || '剧本解析失败';
        render.renderQueueOnly();
        render.renderFooter();
      }
    };

    entry.retryFn = run;
    await run();
  }

  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    ctx.markDirty();

    if (ctx.form.kind === 'image') {
      const hasMainAlready = ctx.form.assets.some((a) => a.role === 'main');
      if (files.length >= 2 && !ctx.form.id && !hasMainAlready) {
        ctx.pendingMultiImages = files;
        render.renderCurrentStep();
        return;
      }
      for (let i = 0; i < files.length; i += 1) {
        const role = !ctx.form.assets.some((a) => a.role === 'main') && i === 0 ? 'main' : 'gallery';
        await handleImageUploadSingle(files[i], role, role === 'main');
      }
      return;
    }

    if (ctx.form.kind === 'video') {
      await handleVideoUpload(files[0]);
    } else if (ctx.form.kind === 'model') {
      await handleModelUpload(files[0]);
    } else if (ctx.form.kind === 'audio') {
      await handleAudioUpload(files[0]);
    } else if (ctx.form.kind === 'script') {
      await handleScriptUpload(files[0]);
    }
  }

  async function loadSparksForPicker() {
    if (Array.isArray(ctx.sparksCache)) {
      render.renderSparkPickerList();
      return;
    }
    try {
      const data = await api('/api/sparks');
      ctx.sparksCache = data.sparks || [];
    } catch {
      ctx.sparksCache = [];
    }
    render.renderSparkPickerList();
  }

  async function submitForm(asDraft = false) {
    if (ctx.saving) return;
    const title = String(ctx.form.title || '').trim();
    if (!title) {
      showToast('请先填写作品标题', 'err');
      $('#pubTitle')?.focus();
      return;
    }

    ctx.saving = true;
    render.renderFooter();

    try {
      // 剧本若尚未生成封面且无封面资产，自动在浏览器端生成机密档案封面并上传
      if (ctx.form.kind === 'script' && !ctx.form.assets.some((a) => a.role === 'thumb' || a.role === 'poster') && !ctx.form.cover_url) {
        const dossierBlob = await generateScriptDossierCover(title, ctx.form.body_md);
        if (dossierBlob) {
          const thumbRes = await uploadBlobWithProgress(dossierBlob, {
            kind: 'script',
            role: 'thumb',
            originalName: `${title.slice(0, 24)}_dossier.webp`,
          });
          ctx.form.assets.unshift({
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

      if (ctx.form.kind === 'script') {
        const st = computeScriptStats(ctx.form.body_md);
        ctx.form.stats = { ...form.stats, wordCount: st.wordCount, readingMinutes: st.readingMinutes };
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
        kind: ctx.form.kind,
        title,
        summary: ctx.form.summary,
        body_md: ctx.form.body_md,
        cover_url: ctx.form.cover_url,
        tags: ctx.form.tags,
        ai_tool: ctx.form.ai_tool,
        gen_meta: ctx.form.gen_meta,
        is_ai_generated: ctx.form.is_ai_generated,
        width: ctx.form.width,
        height: ctx.form.height,
        duration_sec: ctx.form.duration_sec,
        waveform_json: ctx.form.waveform_json,
        stats: ctx.form.stats,
        visibility: asDraft ? 'private' : ctx.form.visibility,
        featured: ctx.form.featured,
        allow_download: ctx.form.allow_download,
        license: ctx.form.license,
        source_spark_id: ctx.form.source_spark_id,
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

      const isEdit = Boolean(ctx.form.id);
      const url = isEdit ? `/api/works/${ctx.form.id}` : '/api/works';
      const method = isEdit ? 'PUT' : 'POST';
      await api(url, { method, body: JSON.stringify(payload) });

      showToast(
        asDraft ? '📝 已保存为私密草稿' : isEdit ? '✅ 造物档案已更新' : '🚀 造物已成功发布',
        'ok'
      );
      ctx.dirty = false;
      ctx.deps.onSaved?.();
      onCloseDrawer(true);
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'err');
    } finally {
      ctx.saving = false;
      render.renderFooter();
    }
  }

  Object.assign(actions, {
    uploadSinglePreparedBlob,
    handleImageUploadSingle,
    batchSplitImagesAsSeparateWorks,
    handleVideoUpload,
    handleModelUpload,
    handleAudioUpload,
    handleScriptUpload,
    handleIncomingFiles,
    loadSparksForPicker,
    submitForm,
  });
  return actions;
}
