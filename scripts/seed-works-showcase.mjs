#!/usr/bin/env node
/**
 * 成果展示（3D 模型 / 视频 / 概念原画 / 算法生成艺术）样板展品一键幂等入库脚本
 *
 * 用法（需 Node.js 24+）：
 *   node scripts/seed-works-showcase.mjs           # 幂等导入：已存在同名同类型作品则跳过，保留 views/likes
 *   node scripts/seed-works-showcase.mjs --update  # 强制刷新元数据与文件资产，仍保留 views/likes
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT_DIR } from '../src/config.js';
import { initDatabase } from '../src/db/init.js';
import { closeDb, getDb } from '../src/db/index.js';
import { buildMediaUrl } from '../src/routes/works.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SEED_DIR = path.join(__dirname, 'works-seed-data');
const WORKS_DATA_DIR = process.env.WORKS_DATA_DIR
  ? path.resolve(process.env.WORKS_DATA_DIR)
  : path.join(ROOT_DIR, 'data', 'works');
const forceUpdate = process.argv.includes('--update');

const CURATED_MODELS_META = JSON.parse(
  fs.readFileSync(path.join(SEED_DIR, 'curated-models-meta.json'), 'utf8')
);
const CURATED_AUDIO_META = JSON.parse(
  fs.readFileSync(path.join(SEED_DIR, 'curated-audio-meta.json'), 'utf8')
);
const curatedModelBySlug = Object.fromEntries(
  (CURATED_MODELS_META.models || []).map((m) => [m.slug, m])
);
const curatedAudioBySlug = Object.fromEntries(
  (CURATED_AUDIO_META.tracks || []).map((t) => [t.slug, t])
);

function readPngSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return { width: 1280, height: 720 };
}

function readJpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return { width: 1408, height: 768 };
}

function detectImageDims(filePath, mime) {
  const buf = fs.readFileSync(filePath);
  if (mime === 'image/png') return readPngSize(buf);
  if (mime === 'image/jpeg') return readJpegSize(buf);
  return { width: 1280, height: 720 };
}

const SHOWCASE_ITEMS = [
  {
    kind: 'model',
    title: '轨道量子中继站 // ORBITAL RELAY',
    subtitle_en: 'ORBITAL QUANTUM RELAY MK-I',
    summary: '零依赖程序化生成的 PBR 赛博空间站 3D 模型：多层反向旋转陀螺仪云台、钛合金太阳能桁架、自发光量子晶体核与通讯抛物面天线，支持 360° 交互检视、线框拓扑与全息扫描模式。',
    tags: ['3D模型', 'GLB', 'PBR材质', '赛博空间站', '程序化建模'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Three.js PBR',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: '4 PBR (Dark Titanium / Quantum Cyan Emissive / Magenta Beacon / Gold Alloy)',
      animation: 'Embedded 12s dual-axis counter-rotating gimbal loop',
      viewer_tip: '点击工具栏可切换全息扫描、线框拓扑与自动旋转',
    },
    stats_json: { triangles: 13312, vertices: 10005, materials: 4, textures: 0, animations: 1 },
    duration_sec: 0,
    sort_order: 20,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'orbital-relay.glb',
        storage_name: '2026/12/a10100000000000001.glb',
        original_name: 'orbital-relay.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'orbital-relay-poster.png',
        storage_name: '2026/12/a10100000000000002.png',
        original_name: 'orbital-relay-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'video',
    title: '黑墙奇点 · 引力透镜演算 // BLACKWALL SINGULARITY',
    subtitle_en: 'BLACKWALL SINGULARITY // GRAVITATIONAL LENSING',
    summary: '12 秒无缝闭环的赛博黑洞动态视觉短片：光子环脉冲、倾斜相对论吸积盘、引力透镜星野弯折与 FUI 战术遥测界面，并附带程序化合成的低频脉冲电子配乐。',
    tags: ['动态视觉', '赛博黑洞', '引力透镜', 'FUI设计', '程序化影像'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Canvas2D / WebAudio',
    gen_meta: {
      resolution: '1280x720 (16:9)',
      codec: 'VP9 + Opus (WebM)',
      duration: '12.0s seamless closed loop',
      audio: 'Procedural WebAudio sub-bass pulse + shimmering synth arpeggio',
    },
    stats_json: { fps: 30, loop: true, codec: 'vp9+opus' },
    duration_sec: 12,
    sort_order: 21,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'blackwall-singularity.webm',
        storage_name: '2026/12/a10200000000000001.webm',
        original_name: 'blackwall-singularity.webm',
        mime: 'video/webm',
      },
      {
        role: 'poster',
        srcFile: 'blackwall-singularity-poster.png',
        storage_name: '2026/12/a10200000000000002.png',
        original_name: 'blackwall-singularity-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'image',
    title: '雨夜九龙 · 霓虹高架 // RAINY KOWLOON VIADUCT',
    subtitle_en: 'CYBER KOWLOON ELEVATED MAGLEV IN RAIN',
    summary: '电影级赛博朋克立体都市概念原画：倾盆大雨中穿梭于粗野主义高密度塔楼之间的青品红磁浮列车，全息几何光牌与湿润街道琥珀倒影交织出深邃纵深。',
    tags: ['概念原画', '赛博朋克', '雨夜都市', '磁浮高架', '电影光影'],
    ai_tool: 'Antigravity (Nano Banana)',
    gen_meta: {
      prompt: '16:9 widescreen cinematic cyberpunk concept art: curved wet elevated maglev viaduct cutting through towering cyber-Kowloon brutalist skyscrapers in pouring rain, cyan-magenta hovering tram light trails, volumetric rain mist, abstract neon glyphs, warm amber street reflections, filmic lighting',
      aspect: '16:9',
      style: 'Cinematic Cyberpunk Concept Art',
    },
    stats_json: { style: 'concept-art' },
    duration_sec: 0,
    sort_order: 22,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'rainy-kowloon-viaduct.jpg',
        storage_name: '2026/12/a10300000000000001.jpg',
        original_name: 'rainy-kowloon-viaduct.jpg',
        mime: 'image/jpeg',
      },
    ],
  },
  {
    kind: 'image',
    title: '奇异吸引子 · 洛伦兹霓虹场 // LORENZ NEON FIELD',
    subtitle_en: '3M-SAMPLE RK4 CHAOS ATTRACTOR GENERATIVE PRINT',
    summary: '纯算法零依赖渲染的 1920×1080 无损生成艺术：基于 300 万次四阶龙格-库塔（RK4）混沌动力学积分采样，经 HDR 浮点密度累积、高斯泛光与 ACES 电影色调映射呈现出青粉双翼电磁蝴蝶。',
    tags: ['生成艺术', '奇异吸引子', '混沌数学', '算法出图', 'HDR渲染'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Node.js 24 HDR Renderer',
    gen_meta: {
      equations: 'dx/dt = 10(y-x), dy/dt = x(28-z)-y, dz/dt = xy-(8/3)z',
      integrator: 'RK4 · dt=0.0025 · 5 trajectories · 3,000,000 samples',
      tonemap: 'Logarithmic ACES Filmic + separable bloom + gamma 2.2',
      resolution: '1920x1080 Lossless 24-bit PNG',
    },
    stats_json: { samples: 3000000, integrator: 'RK4' },
    duration_sec: 0,
    sort_order: 23,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'lorenz-neon-field.png',
        storage_name: '2026/12/a10400000000000001.png',
        original_name: 'lorenz-neon-field.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'model',
    title: '赛博武士义体头盔 // RONIN MK-IV',
    summary: '程序化构建的硬表面机甲兜鍪 3D 模型：多层曲面战盔、三阶护颈甲片、发光青色战术目镜、锻金双角前立与侧翼品红散热鳍片，切至全息扫描或线框拓扑模式细节炸裂。',
    tags: ['3D模型', 'GLB', '赛博武士', '硬表面机甲', 'PBR材质'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Three.js PBR',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: '4 PBR (Obsidian Carbon / Tactical Cyan Emissive / Forged Gold / Crimson Sensor)',
      animation: 'Embedded 12s smooth turntable inspection loop',
    },
    stats_json: { triangles: 13800, vertices: 7328, materials: 4, textures: 0, animations: 1 },
    duration_sec: 0,
    sort_order: 24,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'ronin-helmet.glb',
        storage_name: '2026/12/a10500000000000001.glb',
        original_name: 'ronin-helmet.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'ronin-helmet-poster.png',
        storage_name: '2026/12/a10500000000000002.png',
        original_name: 'ronin-helmet-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'model',
    title: '黑墙数据方尖碑 // MONOLITH ARCHIVE',
    summary: '悬浮分裂的赛博纪念碑建筑雕塑 3D 模型：阶梯八边形黑曜石底座、四段悬空方尖碑体、贯穿青色核心能量柱与双层反向公转黄金/品红信标环。',
    tags: ['3D模型', 'GLB', '科幻雕塑', '黑墙建筑', '程序化建模'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Three.js PBR',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: '4 PBR (Obsidian Basalt / Cyan Core / Magenta Halo / Gold Trim)',
      animation: 'Embedded 12s hover + dual counter-rotating orbital rings',
    },
    stats_json: { triangles: 16484, vertices: 11368, materials: 4, textures: 0, animations: 1 },
    duration_sec: 0,
    sort_order: 25,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'monolith-archive.glb',
        storage_name: '2026/12/a10600000000000001.glb',
        original_name: 'monolith-archive.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'monolith-archive-poster.png',
        storage_name: '2026/12/a10600000000000002.png',
        original_name: 'monolith-archive-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'video',
    title: '2099 雨夜高架 · 霓虹列车 // RAINLINE 2099',
    summary: '15 秒无缝循环的赛博磁浮列车窗景氛围短片：三层高速视差雨夜天际线、掠过的高架桥墩、车窗雨滴折射霓虹光斑，配以程序化雨声与 Synthwave 合成低音。',
    tags: ['动态视觉', '赛博雨夜', '霓虹列车', '合成波', '氛围循环'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Canvas2D / WebAudio',
    gen_meta: {
      resolution: '1280x720 (16:9)',
      codec: 'VP9 + Opus (WebM)',
      duration: '15.0s seamless closed loop',
      audio: 'Procedural rain noise + Synthwave sawtooth bass + pentatonic pad',
    },
    stats_json: { fps: 30, loop: true, codec: 'vp9+opus' },
    duration_sec: 15,
    sort_order: 26,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'cyber-rain-train.webm',
        storage_name: '2026/12/a10700000000000001.webm',
        original_name: 'cyber-rain-train.webm',
        mime: 'video/webm',
      },
      {
        role: 'poster',
        srcFile: 'cyber-rain-train-poster.png',
        storage_name: '2026/12/a10700000000000002.png',
        original_name: 'cyber-rain-train-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'video',
    title: '神经协议启动 · HUD 战术片头 // NEURAL PROTOCOL',
    summary: '10 秒高燃 FUI 科幻战术终端启动片头：3D 测地线全息神经球旋转展开、实时 FFT 频谱与加密十六进制流、神经星图拓扑与故障艺术切镜，同步程序化电子声呐配乐。',
    tags: ['FUI设计', '动态片头', '全息HUD', '故障艺术', '赛博终端'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Canvas2D / WebAudio',
    gen_meta: {
      resolution: '1280x720 (16:9)',
      codec: 'VP9 + Opus (WebM)',
      duration: '10.0s seamless closed loop',
      audio: 'Procedural cyber arpeggio + sub-bass riser + sonar pings',
    },
    stats_json: { fps: 30, loop: true, codec: 'vp9+opus' },
    duration_sec: 10,
    sort_order: 27,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'neural-hud-boot.webm',
        storage_name: '2026/12/a10800000000000001.webm',
        original_name: 'neural-hud-boot.webm',
        mime: 'video/webm',
      },
      {
        role: 'poster',
        srcFile: 'neural-hud-boot-poster.png',
        storage_name: '2026/12/a10800000000000002.png',
        original_name: 'neural-hud-boot-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'image',
    title: '深空观测站 · 双星云舰港 // TWIN NEBULA PORT',
    summary: '硬科幻巨构概念原画：透过轨道空间站全景装甲观测甲板远眺青品红双星云，巨型旋转船坞与金箔太阳帆舰队在星尘光束中静默巡航。',
    tags: ['概念原画', '硬科幻', '深空星云', '轨道舰港', '巨构美学'],
    ai_tool: 'Antigravity (Nano Banana)',
    gen_meta: {
      prompt: '16:9 widescreen hard sci-fi concept art: panoramic armored orbital observation deck overlooking luminous cyan, magenta, and gold twin cosmic nebulae with solar-sail starships and modular orbital ring docks',
      aspect: '16:9',
      style: 'Hard Sci-Fi Cinematic Concept Art',
    },
    stats_json: { style: 'hard-scifi' },
    duration_sec: 0,
    sort_order: 28,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'deep-space-nebula-port.jpg',
        storage_name: '2026/12/a10900000000000001.jpg',
        original_name: 'deep-space-nebula-port.jpg',
        mime: 'image/jpeg',
      },
    ],
  },
  {
    kind: 'image',
    title: '黑墙等高线 · 战术拓扑图 // BLACKWALL TOPOGRAPHY',
    summary: '纯算法直出的 1920×1080 无损分形战术地形海报：五阶 fBm 噪声高程场结合抗锯齿梯度等高线着色，青金主峰雷达圈与品红裂谷火山口构筑冷峻极客地图美学。',
    tags: ['生成艺术', '等高线地图', '分形噪声', '战术拓扑', '算法出图'],
    ai_tool: 'AI Dispatch Hub (Kimi HighSpeed) + Node.js 24 Renderer',
    gen_meta: {
      algorithm: '5-octave value-noise fBm + dual Gaussian peak elevation field',
      isolines: '26 anti-aliased gradient-normalized topographic contour levels',
      resolution: '1920x1080 Lossless 24-bit PNG',
    },
    stats_json: { levels: 26, octaves: 5 },
    duration_sec: 0,
    sort_order: 29,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'blackwall-topo-map.png',
        storage_name: '2026/12/a11000000000000001.png',
        original_name: 'blackwall-topo-map.png',
        mime: 'image/png',
      },
    ],
  },

  /* ==================== Cyber Atelier 跨模态策展季：4 件程序化 3D 雕塑 ==================== */
  {
    kind: 'model',
    title: '赛博义眼核心 // OPTIC MATRIX K-09',
    summary: '精密程序化硬表面 3D 义眼装置：多层交错光学快门叶片、自发光青色虹膜光栅、双层反向旋转玫瑰金校准陀螺仪与后部 16 束神经光纤线缆，支持全息着色与线框拓扑检视。',
    tags: ['3D模型', 'GLB', '赛博义眼', 'PBR材质', '策展季'],
    ai_tool: 'Antigravity + Procedural glTF 2.0 Generator',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: (curatedModelBySlug['cyber-eye-core']?.material_names || []).join(' / '),
      animation: 'Embedded 12s dual-gimbal counter-rotation loop',
      poster_renderer: '2x2 SSAA PBR Software Rasterizer + Multi-Scale Bloom',
    },
    stats_json: {
      triangles: curatedModelBySlug['cyber-eye-core']?.triangles || 23376,
      vertices: curatedModelBySlug['cyber-eye-core']?.vertices || 17443,
      materials: curatedModelBySlug['cyber-eye-core']?.materials || 5,
      textures: 0,
      animations: 1,
    },
    duration_sec: 0,
    sort_order: 30,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'cyber-eye-core.glb',
        storage_name: '2026/12/a11100000000000001.glb',
        original_name: 'cyber-eye-core.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'cyber-eye-core-poster.png',
        storage_name: '2026/12/a11100000000000002.png',
        original_name: 'cyber-eye-core-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'model',
    title: '神经双螺旋 // QUANTUM SYNAPSE',
    summary: '高密度量子基因双螺旋雕塑 3D 模型：碳纤生物装甲主链、20 组青/品红发光碱基桥、金色氢键耦合核、28 颗悬空突触晶格与三道倾角数据扫描轨道环。',
    tags: ['3D模型', 'GLB', '双螺旋', '赛博生物', '策展季'],
    ai_tool: 'Antigravity + Procedural glTF 2.0 Generator',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: (curatedModelBySlug['neural-helix']?.material_names || []).join(' / '),
      animation: 'Embedded 12s helical rotation + orbital ring sweep',
      poster_renderer: '2x2 SSAA PBR Software Rasterizer + Multi-Scale Bloom',
    },
    stats_json: {
      triangles: curatedModelBySlug['neural-helix']?.triangles || 33708,
      vertices: curatedModelBySlug['neural-helix']?.vertices || 21552,
      materials: curatedModelBySlug['neural-helix']?.materials || 5,
      textures: 0,
      animations: 1,
    },
    duration_sec: 0,
    sort_order: 31,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'neural-helix.glb',
        storage_name: '2026/12/a11200000000000001.glb',
        original_name: 'neural-helix.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'neural-helix-poster.png',
        storage_name: '2026/12/a11200000000000002.png',
        original_name: 'neural-helix-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'model',
    title: '维度超立方体 // HYPERCUBE ARCHIVE',
    summary: '嵌套双层 4D 超立方体几何奇观 3D 模型：外层深空黑曜石桁架、8 组金色约束斜拉光束、中央悬空品红奇点八面体与反向旋转内晶格，在全息模式下极具空间折叠冲击力。',
    tags: ['3D模型', 'GLB', '超立方体', '几何雕塑', '策展季'],
    ai_tool: 'Antigravity + Procedural glTF 2.0 Generator',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: (curatedModelBySlug['holo-tesseract']?.material_names || []).join(' / '),
      animation: 'Embedded 12s dual-axis counter-rotating inner/outer cube',
      poster_renderer: '2x2 SSAA PBR Software Rasterizer + Multi-Scale Bloom',
    },
    stats_json: {
      triangles: curatedModelBySlug['holo-tesseract']?.triangles || 17056,
      vertices: curatedModelBySlug['holo-tesseract']?.vertices || 12000,
      materials: curatedModelBySlug['holo-tesseract']?.materials || 5,
      textures: 0,
      animations: 1,
    },
    duration_sec: 0,
    sort_order: 32,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'holo-tesseract.glb',
        storage_name: '2026/12/a11300000000000001.glb',
        original_name: 'holo-tesseract.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'holo-tesseract-poster.png',
        storage_name: '2026/12/a11300000000000002.png',
        original_name: 'holo-tesseract-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'model',
    title: '赤霄聚变炉 // MECHA CORE MK-IX',
    summary: '重装机甲能源核心 3D 雕塑：六边形钨钢约束装甲舱、双层三叶高速反向旋转等离子涡轮、赤红过载核心能量柱、熔金螺旋线圈与 6 组百叶散热鳍片。',
    tags: ['3D模型', 'GLB', '机甲核心', '聚变炉', '策展季'],
    ai_tool: 'Antigravity + Procedural glTF 2.0 Generator',
    gen_meta: {
      pipeline: 'Procedural glTF 2.0 Binary Generator (Node.js 24 ESM)',
      materials: (curatedModelBySlug['mecha-reactor']?.material_names || []).join(' / '),
      animation: 'Embedded 12s counter-spinning twin plasma turbines',
      poster_renderer: '2x2 SSAA PBR Software Rasterizer + Multi-Scale Bloom',
    },
    stats_json: {
      triangles: curatedModelBySlug['mecha-reactor']?.triangles || 18368,
      vertices: curatedModelBySlug['mecha-reactor']?.vertices || 11680,
      materials: curatedModelBySlug['mecha-reactor']?.materials || 5,
      textures: 0,
      animations: 1,
    },
    duration_sec: 0,
    sort_order: 33,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'mecha-reactor.glb',
        storage_name: '2026/12/a11400000000000001.glb',
        original_name: 'mecha-reactor.glb',
        mime: 'model/gltf-binary',
      },
      {
        role: 'poster',
        srcFile: 'mecha-reactor-poster.png',
        storage_name: '2026/12/a11400000000000002.png',
        original_name: 'mecha-reactor-poster.png',
        mime: 'image/png',
      },
    ],
  },

  /* ==================== Cyber Atelier 跨模态策展季：5 首原创赛博黑胶音乐 ==================== */
  {
    kind: 'audio',
    title: '霓虹雨夜序曲 // NEON RAIN OVERTURE',
    summary: '离线多轨波表合成器打造的 108 BPM Synthwave 原创纯音乐：温暖失谐锯齿波铺底、A 小调复古琶音与细腻雨声白噪滤波，搭配 1024×1024 密纹赛博黑胶封面，支持挂入跨页不断音 HUD 播放器循环聆听。',
    tags: ['赛博音乐', 'Synthwave', '黑胶专辑', '程序化音频', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 Multi-Track PCM Synth',
    gen_meta: {
      genre: 'Synthwave',
      bpm: curatedAudioBySlug['neon-rain-overture']?.bpm || 108,
      key: curatedAudioBySlug['neon-rain-overture']?.key || 'A Minor',
      format: '16-bit Signed PCM Stereo WAV · 22050 Hz · Ping-Pong Delay + Schroeder Reverb',
      rms_dbfs: curatedAudioBySlug['neon-rain-overture']?.rms_dbfs ?? -14.2,
    },
    waveform_json: JSON.stringify(curatedAudioBySlug['neon-rain-overture']?.waveform || []),
    stats_json: { bpm: 108, key: 'A Minor', genre: 'Synthwave', sampleRate: 22050, channels: 2 },
    duration_sec: Math.round(curatedAudioBySlug['neon-rain-overture']?.duration_sec || 20),
    sort_order: 34,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'neon-rain-overture.wav',
        storage_name: '2026/12/a11500000000000001.wav',
        original_name: 'neon-rain-overture.wav',
        mime: 'audio/wav',
      },
      {
        role: 'poster',
        srcFile: 'neon-rain-overture-poster.png',
        storage_name: '2026/12/a11500000000000002.png',
        original_name: 'neon-rain-overture-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'audio',
    title: '午夜黑客电台 // MIDNIGHT NETRUNNER',
    summary: '86 BPM Cyber Lo-fi 深夜专注纯音乐：温润电钢琴 D 小调七和弦、慵懒切分鼓点与细腻复古黑胶底噪，专为深夜敲代码与刷灵感打造。',
    tags: ['赛博音乐', 'Lo-fi', '黑胶专辑', '专注BGM', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 Multi-Track PCM Synth',
    gen_meta: {
      genre: 'Cyber Lo-fi',
      bpm: curatedAudioBySlug['midnight-netrunner']?.bpm || 86,
      key: curatedAudioBySlug['midnight-netrunner']?.key || 'D Minor',
      format: '16-bit Signed PCM Stereo WAV · 22050 Hz · Warm EP + Vinyl Crackle',
      rms_dbfs: curatedAudioBySlug['midnight-netrunner']?.rms_dbfs ?? -13.5,
    },
    waveform_json: JSON.stringify(curatedAudioBySlug['midnight-netrunner']?.waveform || []),
    stats_json: { bpm: 86, key: 'D Minor', genre: 'Cyber Lo-fi', sampleRate: 22050, channels: 2 },
    duration_sec: Math.round(curatedAudioBySlug['midnight-netrunner']?.duration_sec || 20),
    sort_order: 35,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'midnight-netrunner.wav',
        storage_name: '2026/12/a11600000000000001.wav',
        original_name: 'midnight-netrunner.wav',
        mime: 'audio/wav',
      },
      {
        role: 'poster',
        srcFile: 'midnight-netrunner-poster.png',
        storage_name: '2026/12/a11600000000000002.png',
        original_name: 'midnight-netrunner-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'audio',
    title: '黑墙深空脉冲 // BLACKWALL PULSE',
    summary: '72 BPM Dark Ambient 暗黑科幻音景：深沉次低音无人机铺底、冷峻金属声呐回响与缓慢呼吸的低通滤波扫频，还原黑墙边界的压迫与静谧。',
    tags: ['赛博音乐', 'Dark Ambient', '黑胶专辑', '氛围音景', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 Multi-Track PCM Synth',
    gen_meta: {
      genre: 'Dark Ambient',
      bpm: curatedAudioBySlug['blackwall-pulse']?.bpm || 72,
      key: curatedAudioBySlug['blackwall-pulse']?.key || 'F# Minor',
      format: '16-bit Signed PCM Stereo WAV · 22050 Hz · Sub-Drone + Metallic Sonar',
      rms_dbfs: curatedAudioBySlug['blackwall-pulse']?.rms_dbfs ?? -13.4,
    },
    waveform_json: JSON.stringify(curatedAudioBySlug['blackwall-pulse']?.waveform || []),
    stats_json: { bpm: 72, key: 'F# Minor', genre: 'Dark Ambient', sampleRate: 22050, channels: 2 },
    duration_sec: Math.round(curatedAudioBySlug['blackwall-pulse']?.duration_sec || 20),
    sort_order: 36,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'blackwall-pulse.wav',
        storage_name: '2026/12/a11700000000000001.wav',
        original_name: 'blackwall-pulse.wav',
        mime: 'audio/wav',
      },
      {
        role: 'poster',
        srcFile: 'blackwall-pulse-poster.png',
        storage_name: '2026/12/a11700000000000002.png',
        original_name: 'blackwall-pulse-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'audio',
    title: '过载追缉令 // OVERDRIVE CHASE',
    summary: '132 BPM 高能 Cyberpunk Bass 战斗原声：饱和失真脉冲低音、疾驰十六分音符合成音序与硬核四拍底鼓，切入 OVERDRIVE 荒坂红主题时的最佳战歌。',
    tags: ['赛博音乐', 'Cyberpunk Bass', '黑胶专辑', '高能战歌', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 Multi-Track PCM Synth',
    gen_meta: {
      genre: 'Cyberpunk Bass',
      bpm: curatedAudioBySlug['overdrive-chase']?.bpm || 132,
      key: curatedAudioBySlug['overdrive-chase']?.key || 'E Minor',
      format: '16-bit Signed PCM Stereo WAV · 22050 Hz · Driven Acid Bass + 16th Arp',
      rms_dbfs: curatedAudioBySlug['overdrive-chase']?.rms_dbfs ?? -13.6,
    },
    waveform_json: JSON.stringify(curatedAudioBySlug['overdrive-chase']?.waveform || []),
    stats_json: { bpm: 132, key: 'E Minor', genre: 'Cyberpunk Bass', sampleRate: 22050, channels: 2 },
    duration_sec: Math.round(curatedAudioBySlug['overdrive-chase']?.duration_sec || 22),
    sort_order: 37,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'overdrive-chase.wav',
        storage_name: '2026/12/a11800000000000001.wav',
        original_name: 'overdrive-chase.wav',
        mime: 'audio/wav',
      },
      {
        role: 'poster',
        srcFile: 'overdrive-chase-poster.png',
        storage_name: '2026/12/a11800000000000002.png',
        original_name: 'overdrive-chase-poster.png',
        mime: 'image/png',
      },
    ],
  },
  {
    kind: 'audio',
    title: '轨道休眠舱摇篮曲 // ORBITAL LULLABY',
    summary: '92 BPM Space Synth 太空治愈系纯音乐：清澈 FM 晶体钟琴旋律与漂浮星云垫音层层交织，带你在失重轨道舱里彻底放松。',
    tags: ['赛博音乐', 'Space Synth', '黑胶专辑', '治愈星海', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 Multi-Track PCM Synth',
    gen_meta: {
      genre: 'Space Synth',
      bpm: curatedAudioBySlug['orbital-lullaby']?.bpm || 92,
      key: curatedAudioBySlug['orbital-lullaby']?.key || 'C Major',
      format: '16-bit Signed PCM Stereo WAV · 22050 Hz · FM Crystal Bell + Nebula Pad',
      rms_dbfs: curatedAudioBySlug['orbital-lullaby']?.rms_dbfs ?? -12.8,
    },
    waveform_json: JSON.stringify(curatedAudioBySlug['orbital-lullaby']?.waveform || []),
    stats_json: { bpm: 92, key: 'C Major', genre: 'Space Synth', sampleRate: 22050, channels: 2 },
    duration_sec: Math.round(curatedAudioBySlug['orbital-lullaby']?.duration_sec || 21),
    sort_order: 38,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'orbital-lullaby.wav',
        storage_name: '2026/12/a11900000000000001.wav',
        original_name: 'orbital-lullaby.wav',
        mime: 'audio/wav',
      },
      {
        role: 'poster',
        srcFile: 'orbital-lullaby-poster.png',
        storage_name: '2026/12/a11900000000000002.png',
        original_name: 'orbital-lullaby-poster.png',
        mime: 'image/png',
      },
    ],
  },

  /* ==================== Cyber Atelier 跨模态策展季：4 幅同世界观概念视觉画册 ==================== */
  {
    kind: 'image',
    title: '九龙暗网夜市 · 霓虹摊位 // CYBER KOWLOON MARKET',
    summary: '同世界观赛博概念画册 No.01：午夜骤雨后的立体地下夜市，温暖琥珀全息小吃摊与义体小铺沿着层叠湿滑石巷向深处延伸，青与品红几何霓虹在雨雾中泛出电影级景深。',
    tags: ['概念画册', '赛博朋克', '九龙夜市', '电影光影', '策展季'],
    ai_tool: 'Antigravity (Nano Banana)',
    gen_meta: {
      prompt: '16:9 widescreen cinematic cyberpunk concept art: rain-slicked neon cyber-Kowloon underground night market alley at midnight, warm hologram food and cybernetics stalls, glowing cyan/amber/magenta geometric neon signage, rising steam, wet cobblestone reflections',
      aspect: '16:9',
      series: 'NEON WORLD ATLAS · 01',
    },
    stats_json: { style: 'concept-art', series: 'NEON WORLD ATLAS' },
    duration_sec: 0,
    sort_order: 39,
    featured: 1,
    assets: [
      {
        role: 'main',
        srcFile: 'cyber-market-alley.jpg',
        storage_name: '2026/12/a12000000000000001.jpg',
        original_name: 'cyber-market-alley.jpg',
        mime: 'image/jpeg',
      },
    ],
  },
  {
    kind: 'image',
    title: '神经造物工坊 · 义体雕塑室 // CYBER ATELIER STUDIO',
    summary: '同世界观赛博概念画册 No.02：俯瞰雨夜摩天霓虹天际线的全景落地窗数字工坊，青金全息雕塑悬浮于精密光学镜片与合成器工作台之上，映照出站长的造物美学。',
    tags: ['概念画册', '造物工坊', '赛博室内', '全息雕塑', '策展季'],
    ai_tool: 'Antigravity (Nano Banana)',
    gen_meta: {
      prompt: '16:9 widescreen cinematic cyberpunk concept art: high-tech Cyber Atelier artist studio overlooking a rainy neon megacity skyline through panoramic glass, levitating cyan-and-gold holographic sculpture over dark workbench with optical lenses and synth modules',
      aspect: '16:9',
      series: 'NEON WORLD ATLAS · 02',
    },
    stats_json: { style: 'concept-art', series: 'NEON WORLD ATLAS' },
    duration_sec: 0,
    sort_order: 40,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'cyber-atelier-studio.jpg',
        storage_name: '2026/12/a12100000000000001.jpg',
        original_name: 'cyber-atelier-studio.jpg',
        mime: 'image/jpeg',
      },
    ],
  },
  {
    kind: 'image',
    title: '天穹轨道电梯 · 晨曦发射台 // ORBITAL ELEVATOR DAWN',
    summary: '同世界观赛博概念画册 No.03：矗立在远洋锚泊平台上的巨型白钛轨道天梯刺破平流层云海，青色磁悬浮爬升导轨与金青破晓丁达尔光束交织出硬科幻巨构浪漫。',
    tags: ['概念画册', '硬科幻', '轨道电梯', '巨构美学', '策展季'],
    ai_tool: 'Antigravity (Nano Banana)',
    gen_meta: {
      prompt: '16:9 widescreen hard sci-fi concept art: immense white-and-titanium orbital space elevator launch complex rising from an ocean platform into stratosphere at golden-cyan dawn with glowing cyan magnetic climb rails and subtle magenta beacons',
      aspect: '16:9',
      series: 'NEON WORLD ATLAS · 03',
    },
    stats_json: { style: 'hard-scifi', series: 'NEON WORLD ATLAS' },
    duration_sec: 0,
    sort_order: 41,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'orbital-elevator.jpg',
        storage_name: '2026/12/a12200000000000001.jpg',
        original_name: 'orbital-elevator.jpg',
        mime: 'image/jpeg',
      },
    ],
  },
  {
    kind: 'image',
    title: '黑墙巨门 · 数据边界 // BLACKWALL DATA GATE',
    summary: '同世界观赛博概念画册 No.04：零依赖 Node.js 24 HDR 浮点渲染器直出的 1920×1080 巨构算法海报——黑曜石巨门封锁着赤红电弧翻涌的数据深渊，三架侦察无人机在镜像赛博网格前静默巡航。',
    tags: ['概念画册', '生成艺术', '黑墙巨门', 'HDR渲染', '策展季'],
    ai_tool: 'Antigravity + Node.js 24 HDR Procedural Renderer',
    gen_meta: {
      algorithm: '5-octave fBm storm sky + procedural monolith SDF + perspective grid + plasma arcs + ACES Filmic',
      resolution: '1920x1080 Lossless 24-bit PNG',
      series: 'NEON WORLD ATLAS · 04',
    },
    stats_json: { style: 'procedural-hdr', series: 'NEON WORLD ATLAS' },
    duration_sec: 0,
    sort_order: 42,
    featured: 0,
    assets: [
      {
        role: 'main',
        srcFile: 'blackwall-gate.png',
        storage_name: '2026/12/a12300000000000001.png',
        original_name: 'blackwall-gate.png',
        mime: 'image/png',
      },
    ],
  },
];

function copyAssetToStorage(asset) {
  const src = path.join(SEED_DIR, asset.srcFile);
  if (!fs.existsSync(src)) {
    throw new Error(`缺少展品源素材：${src}`);
  }
  const dest = path.join(WORKS_DATA_DIR, asset.storage_name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  const stat = fs.statSync(dest);
  let width = 0;
  let height = 0;
  if (asset.mime.startsWith('image/')) {
    const dims = detectImageDims(dest, asset.mime);
    width = dims.width;
    height = dims.height;
  } else if (asset.mime.startsWith('video/')) {
    width = 1280;
    height = 720;
  }
  return { size_bytes: stat.size, width, height };
}

initDatabase();
const db = getDb();

const findWorkStmt = db.prepare(
  'SELECT id, views, likes FROM works WHERE kind = ? AND title = ? AND deleted_at IS NULL LIMIT 1'
);
const insertWorkStmt = db.prepare(
  `INSERT INTO works (
     kind, title, summary, body_md, cover_url, tags,
     ai_tool, gen_meta, is_ai_generated,
     width, height, duration_sec, waveform_json, stats_json,
     visibility, featured, allow_download, license, sort_order, views, likes
   ) VALUES (
     ?, ?, ?, '', '', ?,
     ?, ?, 1,
     ?, ?, ?, ?, ?,
     'public', ?, 1, 'CC BY-NC 4.0', ?, 0, 0
   )`
);
const updateWorkStmt = db.prepare(
  `UPDATE works
   SET summary = ?, tags = ?, ai_tool = ?, gen_meta = ?,
       width = ?, height = ?, duration_sec = ?, waveform_json = ?, stats_json = ?,
       featured = ?, sort_order = ?, updated_at = datetime('now', '+8 hours')
   WHERE id = ?`
);
const setCoverStmt = db.prepare('UPDATE works SET cover_url = ? WHERE id = ?');
const findAssetStmt = db.prepare(
  'SELECT id, storage_name, original_name FROM work_assets WHERE work_id = ? AND role = ? LIMIT 1'
);
const insertAssetStmt = db.prepare(
  `INSERT INTO work_assets (work_id, role, storage_name, original_name, mime, size_bytes, width, height, sort_order)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const updateAssetStmt = db.prepare(
  `UPDATE work_assets
   SET storage_name = ?, original_name = ?, mime = ?, size_bytes = ?, width = ?, height = ?, sort_order = ?
   WHERE id = ?`
);

let inserted = 0;
let updated = 0;
let skipped = 0;

db.exec('BEGIN');
try {
  for (const item of SHOWCASE_ITEMS) {
    const assetMetaList = item.assets.map((a, idx) => ({
      ...a,
      sort_order: idx,
      ...copyAssetToStorage(a),
    }));
    const posterOrImg = assetMetaList.find((a) => a.role === 'poster') || assetMetaList.find((a) => a.mime.startsWith('image/')) || assetMetaList[0];
    const workW = posterOrImg.width || 1280;
    const workH = posterOrImg.height || 720;

    const waveformJson = typeof item.waveform_json === 'string' ? item.waveform_json : '';

    const existing = findWorkStmt.get(item.kind, item.title);
    let workId;
    if (!existing) {
      const info = insertWorkStmt.run(
        item.kind,
        item.title,
        item.summary,
        JSON.stringify(item.tags),
        item.ai_tool,
        JSON.stringify(item.gen_meta),
        workW,
        workH,
        item.duration_sec,
        waveformJson,
        JSON.stringify(item.stats_json),
        item.featured,
        item.sort_order
      );
      workId = Number(info.lastInsertRowid);
      inserted += 1;
    } else {
      workId = existing.id;
      if (forceUpdate) {
        updateWorkStmt.run(
          item.summary,
          JSON.stringify(item.tags),
          item.ai_tool,
          JSON.stringify(item.gen_meta),
          workW,
          workH,
          item.duration_sec,
          waveformJson,
          JSON.stringify(item.stats_json),
          item.featured,
          item.sort_order,
          workId
        );
        updated += 1;
      } else {
        skipped += 1;
      }
    }

    let coverAssetRow = null;
    for (const a of assetMetaList) {
      const exAsset = findAssetStmt.get(workId, a.role);
      let assetId;
      if (!exAsset) {
        const res = insertAssetStmt.run(
          workId,
          a.role,
          a.storage_name,
          a.original_name,
          a.mime,
          a.size_bytes,
          a.width,
          a.height,
          a.sort_order
        );
        assetId = Number(res.lastInsertRowid);
      } else {
        assetId = exAsset.id;
        if (forceUpdate) {
          updateAssetStmt.run(
            a.storage_name,
            a.original_name,
            a.mime,
            a.size_bytes,
            a.width,
            a.height,
            a.sort_order,
            assetId
          );
        }
      }
      if (a.role === 'poster' || (!coverAssetRow && a.mime.startsWith('image/'))) {
        coverAssetRow = { id: assetId, original_name: a.original_name, storage_name: a.storage_name };
      }
    }
    if (coverAssetRow) {
      setCoverStmt.run(buildMediaUrl(coverAssetRow), workId);
    }
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  closeDb();
  throw err;
}

const counts = db
  .prepare("SELECT kind, COUNT(*) AS c FROM works WHERE deleted_at IS NULL GROUP BY kind")
  .all();
closeDb();
console.log(
  `[seed-works-showcase] 完成：新增 ${inserted}，更新 ${updated}，跳过 ${skipped}；库内分布：${counts.map((r) => `${r.kind}=${r.c}`).join(', ')}`
);
