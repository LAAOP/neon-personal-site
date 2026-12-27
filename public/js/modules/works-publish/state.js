import { $, showToast } from '../../api.js';

export const KIND_CARDS = [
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

export const AI_TOOL_PRESETS = [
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

export const LICENSE_PRESETS = [
  'CC BY-NC 4.0',
  'CC BY 4.0',
  'CC BY-NC-SA 4.0',
  'CC0 1.0 (公有领域)',
  'All Rights Reserved (保留所有权利)',
];

export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function fmtSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${rem}`;
}

export function defaultFormState(kind = 'image') {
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

export function createPublishContext(deps = {}) {
  const ctx = {
    deps,
    isOpen: false,
    step: 1,
    dirty: false,
    saving: false,
    form: defaultFormState('image'),
    queue: [],
    pendingMultiImages: null,
    videoSession: null,
    videoPreviewUrl: '',
    modelLocalFile: null,
    modelCoverMode: 'solid',
    modelCoverPreviewUrl: '',
    sparksCache: null,
    sparkSearchQuery: '',
    scriptTab: 'edit',
    dragAssetIdx: null,
    bound: false,
    seqId: 0,
    drawerEl: () => $('#worksPublishDrawer'),
    bodyEl: () => $('#worksPublishBody'),
    footEl: () => $('#worksPublishFoot'),
    titleEl: () => $('#worksPublishHeading'),
  };

  let render = {};
  ctx.bindRenderer = (r) => { render = r; };

  function markDirty() {
    ctx.dirty = true;
  }

  function cleanupLocalSessions() {
    for (const item of ctx.queue) {
      if (item.abortCtrl && (item.status === 'uploading' || item.status === 'parsing')) {
        item.abortCtrl.abort();
      }
    }
    ctx.queue = [];
    ctx.pendingMultiImages = null;
    if (ctx.videoSession) {
      ctx.videoSession.dispose?.();
      ctx.videoSession = null;
    }
    if (ctx.videoPreviewUrl) {
      URL.revokeObjectURL(ctx.videoPreviewUrl);
      ctx.videoPreviewUrl = '';
    }
    if (ctx.modelCoverPreviewUrl) {
      URL.revokeObjectURL(ctx.modelCoverPreviewUrl);
      ctx.modelCoverPreviewUrl = '';
    }
    ctx.modelLocalFile = null;
  }

  function addQueueEntry({ name, size, role, retryFn }) {
    const id = ++ctx.seqId;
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
    ctx.queue.push(entry);
    render.renderQueueOnly();
    render.renderFooter();
    return entry;
  }

  function upsertAsset(newAsset, replaceSingleRole = false) {
    if (replaceSingleRole) {
      ctx.form.assets = ctx.form.assets.filter((a) => a.role !== newAsset.role);
    }
    ctx.form.assets.push(newAsset);
    // 封面/主图被替换时，清空旧站内 cover_url，让服务端按最新 asset 自动绑定
    if (
      ['thumb', 'poster', 'main'].includes(newAsset.role) &&
      (!ctx.form.cover_url || ctx.form.cover_url.startsWith('/media/works/'))
    ) {
      ctx.form.cover_url = '';
    }
    ctx.markDirty();
  }

  function addTagFromInput(raw) {
    const cleaned = String(raw || '').trim().replace(/^#+/, '').slice(0, 16);
    if (!cleaned) return;
    if (ctx.form.tags.includes(cleaned)) return;
    if (ctx.form.tags.length >= 12) {
      showToast('最多添加 12 个标签', 'err');
      return;
    }
    ctx.form.tags.push(cleaned);
    ctx.markDirty();
    render.renderTagChipsOnly();
  }

  ctx.markDirty = markDirty;
  ctx.cleanupLocalSessions = cleanupLocalSessions;
  ctx.addQueueEntry = addQueueEntry;
  ctx.upsertAsset = upsertAsset;
  ctx.addTagFromInput = addTagFromInput;
  return ctx;
}
