/**
 * works-processing.js — 零服务端依赖的浏览器端 5 类媒体预处理与流式上传工具
 * - 流式 XHR Blob 上传（支持上传进度与 AbortSignal 取消）
 * - 图像：原图直传 + Canvas WebP 640px 缩略图 / 1920px 中图 + PNG tEXt/iTXt (A1111/Forge & ComfyUI) AI 参数提取
 * - 视频：元数据读取 + 任意时间轴截帧导出 WebP poster + 不支持编码检测
 * - 3D 模型：离屏 Three.js 实例统计面数/顶点/材质/贴图/包围盒 + 3/4 俯视角实体/全息 1024×1024 封面渲染
 * - 音频：decodeAudioData 1000 桶峰值归一化(0–255) + 16:7 波形封面生成 + 解码失败降级
 * - 剧本：严格 UTF-8 读取 + 字数与 400 字/分阅读时长 + 首标题提取 + 3:4 机密档案封面生成
 */

/* ==================== 1. XHR 原始二进制流上传（带进度与取消） ==================== */
export function uploadBlobWithProgress(
  blob,
  { kind, role = 'main', originalName = 'file.bin', onProgress = null, signal = null } = {}
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('上传已取消', 'AbortError'));
      return;
    }

    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ kind, role }).toString();
    xhr.open('POST', `/api/works/upload?${qs}`, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(originalName || 'file.bin'));

    const onAbortSignal = () => {
      try {
        xhr.abort();
      } catch {
        // ignore
      }
      reject(new DOMException('上传已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbortSignal, { once: true });

    xhr.upload.onprogress = (e) => {
      if (!onProgress) return;
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)), e.loaded, e.total);
      } else {
        onProgress(0, e.loaded || 0, blob?.size || 0);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100, blob?.size || 0, blob?.size || 0);
        resolve(data);
      } else {
        reject(new Error(data.error || `上传失败 (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      reject(new Error('网络连接中断，请检查网络后点击重试'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      reject(new DOMException('上传已取消', 'AbortError'));
    };

    xhr.send(blob);
  });
}

/* ==================== 2. 图像：PNG AI 元数据提取 (A1111 / Forge & ComfyUI) ==================== */
function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function decodeLatin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * 解析 PNG tEXt / iTXt 块，返回 { keyword -> text } 字典
 */
export function extractPngTextChunks(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunks = {};
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return chunks;
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false });
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = readUint32BE(bytes, offset);
    const type = decodeLatin1(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;

    if (type === 'tEXt' && len > 0) {
      const payload = bytes.subarray(dataStart, dataEnd);
      const nul = payload.indexOf(0);
      if (nul > 0) {
        const key = decodeLatin1(payload.subarray(0, nul));
        const val = utf8.decode(payload.subarray(nul + 1));
        chunks[key] = val;
      }
    } else if (type === 'iTXt' && len > 0) {
      const payload = bytes.subarray(dataStart, dataEnd);
      const nul1 = payload.indexOf(0);
      if (nul1 > 0 && nul1 + 3 < payload.length) {
        const key = decodeLatin1(payload.subarray(0, nul1));
        const compFlag = payload[nul1 + 1];
        // compFlag === 0 为未压缩 UTF-8；忽略压缩块防止引入额外解压依赖
        if (compFlag === 0) {
          const nul2 = payload.indexOf(0, nul1 + 3);
          const nul3 = nul2 >= 0 ? payload.indexOf(0, nul2 + 1) : -1;
          if (nul3 >= 0) {
            chunks[key] = utf8.decode(payload.subarray(nul3 + 1));
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  return chunks;
}

export function parseA1111Parameters(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  const result = {};
  const lines = text.split(/\r?\n/);

  // 末行通常以 Steps: xx, Sampler: ... 开头
  let metaLineIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/\bSteps:\s*\d+/i.test(lines[i])) {
      metaLineIdx = i;
      break;
    }
  }

  const promptBlock = (metaLineIdx >= 0 ? lines.slice(0, metaLineIdx) : lines).join('\n').trim();
  const negSplit = promptBlock.split(/\nNegative prompt:\s*/i);
  if (negSplit[0]?.trim()) {
    result.prompt = negSplit[0].trim();
  }
  if (negSplit[1]?.trim()) {
    result.negative_prompt = negSplit[1].trim();
  }

  // 提取内联 <lora:name:weight>
  const loraMatches = [...(result.prompt || '').matchAll(/<lora:([^:>]+)(?::[^>]+)?>/gi)].map((m) =>
    m[1].trim()
  );
  if (loraMatches.length) {
    result.lora = [...new Set(loraMatches)].join(', ');
  }

  if (metaLineIdx >= 0) {
    const metaLine = lines.slice(metaLineIdx).join(', ');
    const extractField = (re) => {
      const m = re.exec(metaLine);
      return m ? m[1].trim() : '';
    };
    const steps = extractField(/\bSteps:\s*([^,]+)/i);
    const sampler = extractField(/\bSampler:\s*([^,]+)/i);
    const cfg = extractField(/\bCFG scale:\s*([^,]+)/i);
    const seed = extractField(/\bSeed:\s*([^,]+)/i);
    const model = extractField(/\bModel:\s*([^,]+)/i);
    const loraHashes = extractField(/\bLora hashes:\s*"([^"]+)"/i);

    if (steps) result.steps = steps;
    if (sampler) result.sampler = sampler;
    if (cfg) result.cfg = cfg;
    if (seed) result.seed = seed;
    if (model) result.model = model;
    if (!result.lora && loraHashes) {
      result.lora = loraHashes
        .split(',')
        .map((s) => s.split(':')[0]?.trim())
        .filter(Boolean)
        .join(', ');
    }
  }

  return Object.keys(result).length ? { ai_tool: 'Stable Diffusion', gen_meta: result } : null;
}

export function parseComfyUiMetadata(promptJsonStr, workflowJsonStr) {
  let promptObj = null;
  let workflowObj = null;
  try {
    if (promptJsonStr) promptObj = JSON.parse(promptJsonStr);
  } catch {
    promptObj = null;
  }
  try {
    if (workflowJsonStr) workflowObj = JSON.parse(workflowJsonStr);
  } catch {
    workflowObj = null;
  }

  const meta = {};
  const loras = [];

  if (promptObj && typeof promptObj === 'object' && !Array.isArray(promptObj)) {
    const nodes = promptObj;
    const positiveIds = new Set();
    const negativeIds = new Set();

    for (const node of Object.values(nodes)) {
      if (!node || typeof node !== 'object') continue;
      const cls = String(node.class_type || '');
      const inp = node.inputs || {};

      if (/KSampler|SamplerCustom/i.test(cls)) {
        if (inp.seed !== undefined && meta.seed === undefined) meta.seed = String(inp.seed);
        if (inp.noise_seed !== undefined && meta.seed === undefined) meta.seed = String(inp.noise_seed);
        if (inp.steps !== undefined && meta.steps === undefined) meta.steps = String(inp.steps);
        if (inp.cfg !== undefined && meta.cfg === undefined) meta.cfg = String(inp.cfg);
        if (inp.sampler_name && !meta.sampler) meta.sampler = String(inp.sampler_name);
        if (Array.isArray(inp.positive) && inp.positive[0] !== undefined) {
          positiveIds.add(String(inp.positive[0]));
        }
        if (Array.isArray(inp.negative) && inp.negative[0] !== undefined) {
          negativeIds.add(String(inp.negative[0]));
        }
      } else if (/CheckpointLoader|UNETLoader|DiffusionModelLoader/i.test(cls)) {
        const ckpt = inp.ckpt_name || inp.unet_name || inp.model_name;
        if (ckpt && !meta.model) meta.model = String(ckpt);
      } else if (/LoraLoader/i.test(cls)) {
        if (inp.lora_name) loras.push(String(inp.lora_name));
      }
    }

    const extractTextFromNodeId = (id, depth = 0) => {
      if (depth > 4 || !nodes[id]) return '';
      const n = nodes[id];
      const inp = n.inputs || {};
      if (typeof inp.text === 'string' && inp.text.trim()) return inp.text.trim();
      if (typeof inp.clip_l === 'string' && inp.clip_l.trim()) return inp.clip_l.trim();
      if (typeof inp.t5xxl === 'string' && inp.t5xxl.trim()) return inp.t5xxl.trim();
      if (typeof inp.string === 'string' && inp.string.trim()) return inp.string.trim();
      for (const v of Object.values(inp)) {
        if (Array.isArray(v) && v.length === 2 && nodes[String(v[0])]) {
          const nested = extractTextFromNodeId(String(v[0]), depth + 1);
          if (nested) return nested;
        }
      }
      return '';
    };

    for (const pid of positiveIds) {
      const t = extractTextFromNodeId(pid);
      if (t) {
        meta.prompt = meta.prompt ? `${meta.prompt}\n${t}` : t;
      }
    }
    for (const nid of negativeIds) {
      const t = extractTextFromNodeId(nid);
      if (t) {
        meta.negative_prompt = meta.negative_prompt ? `${meta.negative_prompt}\n${t}` : t;
      }
    }

    // 兜底：若未通过 Sampler 引脚追踪到，从 CLIPTextEncode 节点收集
    if (!meta.prompt) {
      const clipTexts = [];
      for (const node of Object.values(nodes)) {
        if (/CLIPTextEncode/i.test(String(node?.class_type || '')) && typeof node?.inputs?.text === 'string') {
          const t = node.inputs.text.trim();
          if (t) clipTexts.push(t);
        }
      }
      if (clipTexts[0]) meta.prompt = clipTexts[0];
      if (clipTexts[1] && !meta.negative_prompt) meta.negative_prompt = clipTexts[1];
    }
  }

  // 兜底：从 workflow.nodes 尝试补充正向文本
  if (!meta.prompt && Array.isArray(workflowObj?.nodes)) {
    const texts = [];
    for (const n of workflowObj.nodes) {
      if (/CLIPTextEncode/i.test(String(n?.type || '')) && Array.isArray(n.widgets_values)) {
        const t = String(n.widgets_values[0] || '').trim();
        if (t) texts.push(t);
      }
    }
    if (texts[0]) meta.prompt = texts[0];
    if (texts[1] && !meta.negative_prompt) meta.negative_prompt = texts[1];
  }

  if (loras.length) {
    meta.lora = [...new Set(loras)].join(', ');
  }

  if (!Object.keys(meta).length) return null;
  const aiTool = /flux/i.test(String(meta.model || '')) ? 'Flux' : 'Stable Diffusion';
  return { ai_tool: aiTool, gen_meta: meta };
}

export function extractAiMetadataFromPngBuffer(arrayBuffer) {
  const chunks = extractPngTextChunks(arrayBuffer);
  if (chunks.parameters) {
    return parseA1111Parameters(chunks.parameters);
  }
  if (chunks.prompt || chunks.workflow) {
    return parseComfyUiMetadata(chunks.prompt, chunks.workflow);
  }
  return null;
}

/* ==================== 3. 图像 Canvas 缩放（原图不压缩，单独生成 thumb 640 & preview 1920） ==================== */
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`无法解析图像文件：${file.name}`));
    };
    img.src = url;
  });
}

function renderResizedWebp(sourceEl, srcW, srcH, maxEdge, quality) {
  return new Promise((resolve, reject) => {
    const ratio = Math.min(1, maxEdge / Math.max(srcW, srcH, 1));
    const w = Math.max(1, Math.round(srcW * ratio));
    const h = Math.max(1, Math.round(srcH * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('无法创建 2D Canvas 上下文'));
      return;
    }
    ctx.drawImage(sourceEl, 0, 0, w, h);
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve({ blob, width: w, height: h });
        } else {
          canvas.toBlob(
            (fallbackBlob) => {
              if (fallbackBlob) resolve({ blob: fallbackBlob, width: w, height: h });
              else reject(new Error('生成缩略图失败'));
            },
            'image/jpeg',
            quality
          );
        }
      },
      'image/webp',
      quality
    );
  });
}

export async function processImageFile(file) {
  let extractedMeta = null;
  if (/\.png$/i.test(file.name) || file.type === 'image/png') {
    try {
      const buf = await file.arrayBuffer();
      extractedMeta = extractAiMetadataFromPngBuffer(buf);
    } catch {
      extractedMeta = null;
    }
  }

  const img = await loadImageFromFile(file);
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;

  const [thumb, preview] = await Promise.all([
    renderResizedWebp(img, width, height, 640, 0.82),
    renderResizedWebp(img, width, height, 1920, 0.88),
  ]);

  return {
    width,
    height,
    thumbBlob: thumb.blob,
    thumbWidth: thumb.width,
    thumbHeight: thumb.height,
    previewBlob: preview.blob,
    previewWidth: preview.width,
    previewHeight: preview.height,
    extractedMeta,
  };
}

/* ==================== 4. 视频：元数据探测 + 任意时间轴截帧导出 WebP poster ==================== */
export function inspectVideoFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    const cleanup = () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error('视频解码超时或编码不受当前浏览器支持，建议转码为 H.264 MP4 后再上传')
      );
    }, 15000);

    const captureAt = (sec) =>
      new Promise((resCap, rejCap) => {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const target = dur ? Math.min(Math.max(0, sec), Math.max(0, dur - 0.05)) : 0;

        const drawFrame = () => {
          const vw = video.videoWidth || 1280;
          const vh = video.videoHeight || 720;
          renderResizedWebp(video, vw, vh, 1280, 0.86)
            .then((out) => resCap(out))
            .catch(rejCap);
        };

        if (Math.abs((video.currentTime || 0) - target) < 0.04 && video.readyState >= 2) {
          drawFrame();
          return;
        }

        const onSeeked = () => {
          video.removeEventListener('seeked', onSeeked);
          drawFrame();
        };
        video.addEventListener('seeked', onSeeked, { once: true });
        try {
          video.currentTime = target;
        } catch (err) {
          video.removeEventListener('seeked', onSeeked);
          rejCap(err);
        }
      });

    video.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      cleanup();
      reject(
        new Error('当前浏览器无法解码该视频格式/编码，请将其转码为 H.264 MP4 后再上传')
      );
    };

    video.onloadedmetadata = async () => {
      if (settled) return;
      clearTimeout(timeout);
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration * 10) / 10 : 0;

      if (width === 0 || height === 0) {
        settled = true;
        cleanup();
        reject(
          new Error('检测到不支持的视频画面编码（如 HEVC/H.265），请转码为 H.264 MP4 后再上传')
        );
        return;
      }

      const defaultTime = duration >= 1.2 ? 1 : Math.max(0, duration * 0.25);
      try {
        const poster = await captureAt(defaultTime);
        settled = true;
        resolve({
          width,
          height,
          duration,
          defaultTime,
          posterBlob: poster.blob,
          posterWidth: poster.width,
          posterHeight: poster.height,
          captureAt,
          dispose: cleanup,
        });
      } catch {
        settled = true;
        cleanup();
        reject(new Error('视频首帧截取失败，请确认视频编码为 H.264 MP4 后重试'));
      }
    };

    video.src = url;
    video.load();
  });
}

/* ==================== 5. 3D 模型：离屏 Three.js 统计 + 3/4 俯视角 1024×1024 封面渲染 ==================== */
function readCssColorHex(varName, fallbackVar = '--c-primary') {
  const cs = getComputedStyle(document.documentElement);
  return cs.getPropertyValue(varName).trim() || cs.getPropertyValue(fallbackVar).trim();
}

export async function processModelFile(file, { renderMode = 'solid' } = {}) {
  const extMatch = /\.([a-z0-9]+)$/i.exec(file.name || '');
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  if (!['glb', 'gltf', 'stl', 'obj'].includes(ext)) {
    throw new Error('仅支持 .glb / .gltf / .stl / .obj 实时解析；.blend/.fbx 请添加到下方源文件上传位');
  }

  const [
    THREE,
    { GLTFLoader },
    { STLLoader },
    { OBJLoader },
    { RoomEnvironment },
    { createHologramMaterial, disposeMaterial },
  ] = await Promise.all([
    import('../../vendor/three/three.module.min.js'),
    import('../../vendor/three/addons/GLTFLoader.js'),
    import('../../vendor/three/addons/STLLoader.js'),
    import('../../vendor/three/addons/OBJLoader.js'),
    import('../../vendor/three/addons/RoomEnvironment.js'),
    import('./works-viewers/ModelViewer.js'),
  ]);

  const objectUrl = URL.createObjectURL(file);
  const sizePx = 1024;
  let renderer = null;
  let pmremGenerator = null;
  let envRT = null;
  let scene = null;
  let holoMat = null;
  let defaultMat = null;

  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(1);
    renderer.setSize(sizePx, sizePx, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    scene = new THREE.Scene();
    const bgCol = new THREE.Color();
    try {
      bgCol.setStyle(readCssColorHex('--bg-0'));
    } catch {
      bgCol.setHex(0x05050a);
    }
    scene.background = bgCol;

    pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    roomEnv.dispose();

    const primaryColor = new THREE.Color();
    try {
      primaryColor.setStyle(readCssColorHex('--c-primary'));
    } catch {
      primaryColor.setHex(0x00f3ff);
    }

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(4, 6, 4);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(primaryColor, 0.75);
    rimLight.position.set(-4, 3, -4);
    scene.add(rimLight);

    defaultMat = new THREE.MeshStandardMaterial({
      color: 0xd9e4ec,
      metalness: 0.35,
      roughness: 0.42,
    });

    const loadObject = () =>
      new Promise((resLoad, rejLoad) => {
        if (ext === 'glb' || ext === 'gltf') {
          new GLTFLoader().load(objectUrl, (gltf) => resLoad(gltf.scene), undefined, rejLoad);
        } else if (ext === 'stl') {
          new STLLoader().load(
            objectUrl,
            (geo) => {
              geo.computeVertexNormals();
              resLoad(new THREE.Mesh(geo, defaultMat));
            },
            undefined,
            rejLoad
          );
        } else {
          new OBJLoader().load(objectUrl, (group) => resLoad(group), undefined, rejLoad);
        }
      });

    const loaded = await loadObject();

    // 统计三角面、顶点、材质、贴图与原始包围盒
    const rawBox = new THREE.Box3().setFromObject(loaded);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    let triangles = 0;
    let vertices = 0;
    const matSet = new Set();
    const texSet = new Set();

    loaded.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      if (!obj.material) obj.material = defaultMat;
      const geo = obj.geometry;
      const pos = geo.attributes?.position;
      if (pos) vertices += pos.count;
      if (geo.index) triangles += Math.floor(geo.index.count / 3);
      else if (pos) triangles += Math.floor(pos.count / 3);

      const mList = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mList) {
        if (!m) continue;
        matSet.add(m);
        for (const val of Object.values(m)) {
          if (val && typeof val === 'object' && val.isTexture) texSet.add(val);
        }
      }
    });

    const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.0001);
    const scale = 2.0 / maxDim;
    const wrapper = new THREE.Group();
    loaded.position.sub(rawCenter);
    loaded.position.y += rawSize.y / 2;
    wrapper.scale.setScalar(scale);
    wrapper.add(loaded);
    scene.add(wrapper);

    // 地面霓虹参考环
    const ringGeo = new THREE.RingGeometry(1.15, 1.18, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: primaryColor,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    scene.add(new THREE.Mesh(ringGeo, ringMat));

    if (renderMode === 'hologram') {
      holoMat = createHologramMaterial(primaryColor);
      holoMat.uniforms.uTime.value = 1.25;
      wrapper.traverse((obj) => {
        if (obj.isMesh) obj.material = holoMat;
      });
    }

    // 3/4 俯视角构图
    const scaledH = rawSize.y * scale;
    const targetY = Math.max(0.35, scaledH * 0.45);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 100);
    camera.position.set(2.35, targetY + 1.45, 2.55);
    camera.lookAt(0, targetY, 0);
    renderer.render(scene, camera);

    const thumbBlob = await new Promise((resBlob, rejBlob) => {
      renderer.domElement.toBlob(
        (b) => {
          if (b) resBlob(b);
          else rejBlob(new Error('3D 模型封面渲染失败'));
        },
        'image/webp',
        0.9
      );
    });

    return {
      width: sizePx,
      height: sizePx,
      thumbBlob,
      stats: {
        triangles,
        vertices,
        materials: matSet.size,
        textures: texSet.size,
        boundingBox: {
          x: Number(rawSize.x.toFixed(2)),
          y: Number(rawSize.y.toFixed(2)),
          z: Number(rawSize.z.toFixed(2)),
        },
      },
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
    if (scene) {
      scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) disposeMaterial(obj.material);
      });
    }
    holoMat?.dispose?.();
    defaultMat?.dispose?.();
    envRT?.dispose?.();
    pmremGenerator?.dispose?.();
    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss?.();
    }
  }
}

/* ==================== 6. 音频：1000 桶峰值提取 (0–255) + 16:7 波形封面生成 ==================== */
function renderAudioWaveformCover(peaks255, title = '') {
  return new Promise((resolve) => {
    const w = 960;
    const h = 420;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve(null);
      return;
    }

    const cs = getComputedStyle(document.documentElement);
    const bg0 = cs.getPropertyValue('--bg-0').trim();
    const bg2 = cs.getPropertyValue('--bg-2').trim();
    const hi = cs.getPropertyValue('--c-highlight').trim();
    const pri = cs.getPropertyValue('--c-primary').trim();
    const fg2 = cs.getPropertyValue('--fg-2').trim();
    const border = cs.getPropertyValue('--border-subtle').trim();

    ctx.fillStyle = bg0;
    ctx.fillRect(0, 0, w, h);

    // 淡网格底纹
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // 中线
    ctx.strokeStyle = bg2;
    ctx.beginPath();
    ctx.moveTo(36, h / 2);
    ctx.lineTo(w - 36, h / 2);
    ctx.stroke();

    const bars = 96;
    const padX = 42;
    const usableW = w - padX * 2;
    const step = usableW / bars;
    const barW = Math.max(4, step * 0.62);
    const maxHalf = h * 0.36;

    for (let i = 0; i < bars; i += 1) {
      const srcIdx = peaks255.length
        ? Math.min(peaks255.length - 1, Math.floor((i / bars) * peaks255.length))
        : 0;
      const norm = peaks255.length
        ? Math.max(0.08, peaks255[srcIdx] / 255)
        : 0.2 + Math.sin((i / bars) * Math.PI) * 0.5;
      const amp = norm * maxHalf;
      ctx.fillStyle = i % 8 === 0 ? pri : hi;
      ctx.globalAlpha = 0.88;
      ctx.fillRect(padX + i * step, h / 2 - amp, barW, amp * 2);
    }
    ctx.globalAlpha = 1;

    if (title) {
      ctx.fillStyle = fg2;
      ctx.font = '600 18px monospace';
      ctx.fillText(`AUD // ${title.slice(0, 32)}`, 42, 42);
    }

    canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.86);
  });
}

function probeAudioDurationFallback(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (dur) => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(dur) ? Math.round(dur * 10) / 10 : 0);
    };
    audio.onloadedmetadata = () => done(audio.duration);
    audio.onerror = () => done(0);
    audio.src = url;
  });
}

export async function processAudioFile(file) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    const duration = await probeAudioDurationFallback(file);
    const thumbBlob = await renderAudioWaveformCover([], file.name);
    return { duration, waveformJson: '', thumbBlob, decodeFallback: true };
  }

  let ctx = null;
  try {
    const arrayBuf = await file.arrayBuffer();
    ctx = new AudioCtx();
    const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
    const duration = Math.round(audioBuf.duration * 10) / 10;

    const buckets = 1000;
    const totalSamples = audioBuf.length;
    const channels = audioBuf.numberOfChannels;
    const rawPeaks = new Float32Array(buckets);
    let globalMax = 0;

    for (let ch = 0; ch < channels; ch += 1) {
      const data = audioBuf.getChannelData(ch);
      const samplesPerBucket = Math.max(1, Math.floor(totalSamples / buckets));
      for (let b = 0; b < buckets; b += 1) {
        const start = b * samplesPerBucket;
        const end = b === buckets - 1 ? totalSamples : Math.min(totalSamples, start + samplesPerBucket);
        let peak = rawPeaks[b];
        for (let s = start; s < end; s += 1) {
          const abs = Math.abs(data[s]);
          if (abs > peak) peak = abs;
        }
        rawPeaks[b] = peak;
        if (peak > globalMax) globalMax = peak;
      }
    }

    const scale = globalMax > 0.0001 ? 255 / globalMax : 0;
    const peaks255 = Array.from(rawPeaks, (v) => Math.min(255, Math.max(0, Math.round(v * scale))));
    const waveformJson = JSON.stringify(peaks255);
    const thumbBlob = await renderAudioWaveformCover(peaks255, file.name.replace(/\.[^.]+$/, ''));

    return { duration, waveformJson, thumbBlob, decodeFallback: false };
  } catch {
    const duration = await probeAudioDurationFallback(file);
    const thumbBlob = await renderAudioWaveformCover([], file.name.replace(/\.[^.]+$/, ''));
    return { duration, waveformJson: '', thumbBlob, decodeFallback: true };
  } finally {
    if (ctx && ctx.state !== 'closed') {
      ctx.close().catch(() => {});
    }
  }
}

/* ==================== 7. 剧本：UTF-8 统计 + 首标题提取 + 3:4 机密档案封面 ==================== */
export function computeScriptStats(text) {
  const str = String(text || '');
  const cjkCount = (str.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latinWords = (str.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length;
  const wordCount = cjkCount + latinWords;
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 400));

  let defaultTitle = '';
  const m = /^\s*#\s+(.+)$/m.exec(str);
  if (m) {
    defaultTitle = m[1].replace(/[#*_`]/g, '').trim().slice(0, 80);
  }
  return { wordCount, readingMinutes, defaultTitle };
}

export function generateScriptDossierCover(title, bodyMd = '') {
  return new Promise((resolve) => {
    const w = 720;
    const h = 960;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve(null);
      return;
    }

    const cs = getComputedStyle(document.documentElement);
    const bg0 = cs.getPropertyValue('--bg-0').trim();
    const bg1 = cs.getPropertyValue('--bg-1').trim();
    const fg1 = cs.getPropertyValue('--fg-1').trim();
    const fg2 = cs.getPropertyValue('--fg-2').trim();
    const pri = cs.getPropertyValue('--c-private').trim() || cs.getPropertyValue('--c-primary').trim();
    const danger = cs.getPropertyValue('--c-danger').trim() || cs.getPropertyValue('--c-accent').trim();
    const border = cs.getPropertyValue('--border').trim();

    ctx.fillStyle = bg0;
    ctx.fillRect(0, 0, w, h);

    // 档案边框
    ctx.fillStyle = bg1;
    ctx.fillRect(36, 36, w - 72, h - 72);
    ctx.strokeStyle = border;
    ctx.lineWidth = 2;
    ctx.strokeRect(36, 36, w - 72, h - 72);

    // 页眉
    ctx.fillStyle = pri;
    ctx.font = '700 20px monospace';
    ctx.fillText('ARCHIVE // CLASSIFIED SCRIPT FILE', 68, 94);
    ctx.strokeStyle = pri;
    ctx.beginPath();
    ctx.moveTo(68, 114);
    ctx.lineTo(w - 68, 114);
    ctx.stroke();

    // CLASSIFIED 斜角红章
    ctx.save();
    ctx.translate(w - 175, 195);
    ctx.rotate(-0.18);
    ctx.strokeStyle = danger;
    ctx.lineWidth = 4;
    ctx.strokeRect(-105, -28, 210, 56);
    ctx.fillStyle = danger;
    ctx.font = '800 26px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('CLASSIFIED', 0, 9);
    ctx.restore();

    // 标题自动换行
    const safeTitle = String(title || '未命名神经剧本').trim();
    ctx.fillStyle = fg1;
    ctx.font = '700 40px sans-serif';
    const titleLines = [];
    let cur = '';
    for (const ch of Array.from(safeTitle)) {
      if (ctx.measureText(cur + ch).width > w - 150) {
        titleLines.push(cur);
        cur = ch;
        if (titleLines.length >= 3) break;
      } else {
        cur += ch;
      }
    }
    if (cur && titleLines.length < 3) titleLines.push(cur);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, 68, 250 + idx * 56);
    });

    // 正文摘要 + 涂黑条
    const plain = String(bodyMd || '')
      .replace(/[#>*_`~[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);

    ctx.fillStyle = fg2;
    ctx.font = '400 22px monospace';
    let y = 460;
    let lineText = '';
    let lineIdx = 0;
    for (const ch of Array.from(plain || '神经剧本正文已归档至受限通道，点击打开阅读终端。')) {
      if (ctx.measureText(lineText + ch).width > w - 150) {
        ctx.fillText(lineText, 68, y);
        if (lineIdx % 2 === 1) {
          ctx.fillStyle = fg1;
          ctx.fillRect(68 + 130, y - 20, 140, 24);
          ctx.fillStyle = fg2;
        }
        lineText = ch;
        y += 42;
        lineIdx += 1;
        if (y > h - 150) break;
      } else {
        lineText += ch;
      }
    }
    if (lineText && y <= h - 150) {
      ctx.fillText(lineText, 68, y);
    }

    // 底部印记
    ctx.fillStyle = pri;
    ctx.font = '600 18px monospace';
    ctx.fillText('CLEARANCE // WORKS_ARCHIVE_NODE', 68, h - 76);

    canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.88);
  });
}

export async function processScriptFile(file) {
  const buf = await file.arrayBuffer();
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error('剧本文本必须为合法的 UTF-8 编码文件');
  }
  const stats = computeScriptStats(text);
  const title = stats.defaultTitle || file.name.replace(/\.[^.]+$/, '');
  const thumbBlob = await generateScriptDossierCover(title, text);
  return {
    text,
    ...stats,
    thumbBlob,
  };
}
