/**
 * MEGASTRUCTURE // 巨构场景注册表与插件协议校验器
 * - 纯元数据 + 按需懒加载 loader，零 Three.js 首屏开销
 * - 既供前端大厅、Ctrl+K 命令面板使用，也供 scripts/test-mega.mjs 协议校验直接导入
 */

export const MEGA_VALID_STATUSES = new Set(['online', 'blueprint']);
export const MEGA_VALID_QUALITIES = new Set(['high', 'medium', 'low']);
export const MEGA_VALID_CONTROL_TYPES = new Set(['range', 'toggle', 'select', 'action']);

export const MEGA_SCENES = [
  {
    id: 'iso-console',
    code: '01',
    title: '等距赛博控制台',
    subtitleEn: 'ISOMETRIC CYBER CONSOLE',
    summary: '低畸变等距视角下的全息核心控制台：程序化分层底座、三层 GLSL 扫描霓虹指标环、脉冲数据光柱与实时玻璃态遥测浮层。',
    highlights: [
      '正交等距相机 + 阻尼轨道交互，内置总览 / 核心特写 / 顶视蓝图三档预设',
      '3 层自定义 GLSL 旋转扫描霓虹指标环，实时响应 NETRUNNER / OVERDRIVE 双主题变色',
      '全场景能量冲击波脉冲与玻璃态站点实时遥测浮层（离线无缝回退仿真数据）',
      '验证插槽式引擎底座的画质切换、4Hz 遥测、H 键纯净模式、PNG 截图与零泄漏销毁',
    ],
    category: 'architecture',
    status: 'online',
    featured: true,
    tags: ['Three.js', 'Isometric', 'Neon Rings', 'Glass HUD'],
    defaultQuality: 'high',
    supportsAudio: false,
    controls: [
      {
        key: 'orbitSpeed',
        label: '核心转速',
        type: 'range',
        min: 0,
        max: 2.5,
        step: 0.05,
        default: 1.0,
        unit: '×',
      },
      {
        key: 'ringGlow',
        label: '霓虹指标环亮度',
        type: 'range',
        min: 0.4,
        max: 2.0,
        step: 0.05,
        default: 1.15,
        unit: '',
      },
      {
        key: 'autoRotate',
        label: '自动环绕巡航',
        type: 'toggle',
        default: true,
      },
      {
        key: 'cameraPreset',
        label: '视角预设',
        type: 'select',
        default: 'iso',
        options: [
          { value: 'iso', label: '等距总览' },
          { value: 'core', label: '核心特写' },
          { value: 'top', label: '顶视蓝图' },
        ],
      },
      {
        key: 'pulseAction',
        label: '全局能量脉冲',
        type: 'action',
        buttonText: '⚡ 触发一次全局能量脉冲',
      },
    ],
    loader: () => import('./scenes/iso-console.js'),
  },
  {
    id: 'neon-city',
    code: '02',
    title: '3D 霓虹巨城',
    subtitleEn: 'MEGALOPOLIS SKYLINE',
    summary: 'InstancedMesh 千幢赛博摩天楼群、空中流光车轨、体素全息广告塔与雨雾地平线飞行巡航实验舱。',
    highlights: [
      '单 DrawCall InstancedMesh 建筑群 + 程序化霓虹窗格着色器',
      '高空轨道摄影机漫游与雨夜体积雾双主题光照联动',
      '计划支持飞行高度、霓虹密度与车流速度实时调节',
    ],
    category: 'architecture',
    status: 'blueprint',
    featured: false,
    tags: ['Three.js', 'InstancedMesh', 'Cityscape', 'Volumetric'],
    defaultQuality: 'high',
    supportsAudio: false,
    controls: [],
    loader: null,
  },
  {
    id: 'audio-matrix',
    code: '03',
    title: '神经音屏矩阵',
    subtitleEn: 'NEURAL AUDIO MATRIX',
    summary: '直连站内 Web Audio 氛围音景与本地音频离线解码的 3D 频谱柱体矩阵与声波干涉曲面。',
    highlights: [
      '复用宿主音频桥 getAudioSpectrum()（零麦克风权限），一键联动站内氛围音景',
      '支持拖入本地音频文件离线解码生成高频 3D 频谱拓扑',
      '低频重拍脉冲驱动场景光环与色散波动',
    ],
    category: 'audio',
    status: 'blueprint',
    featured: false,
    tags: ['Web Audio', 'FFT Spectrum', 'Three.js', 'Audio Reactive'],
    defaultQuality: 'high',
    supportsAudio: true,
    controls: [],
    loader: null,
  },
  {
    id: 'particle-galaxy',
    code: '04',
    title: '深空粒子星系',
    subtitleEn: 'DEEP SPACE PARTICLE GALAXY',
    summary: '万级 GPU Shader 粒子旋臂、鼠标引力井扰动、星核吸积盘与轨道摄影机深空漫游。',
    highlights: [
      '顶点着色器驱动旋臂差分自转与色彩温度渐变，稳控 60fps',
      '指针引力吸附 / 斥力冲击波实时交互',
      '按画质档位自动缩放粒子规模（高 40K / 中 20K / 低 8K）',
    ],
    category: 'particle',
    status: 'blueprint',
    featured: false,
    tags: ['GPU Shader', 'Points', 'Gravity', 'GLSL'],
    defaultQuality: 'high',
    supportsAudio: true,
    controls: [],
    loader: null,
  },
  {
    id: 'glitch-rift',
    code: '05',
    title: '故障光迹裂隙',
    subtitleEn: 'CHROMATIC GLITCH RIFT',
    summary: '全屏 GLSL Fragment Shader 空间裂隙实验：色散折射、赛博黑墙扫描波与非欧几何光线步进。',
    highlights: [
      '纯全屏片元着色器管线，极低 DrawCall 呈现高密度光影细节',
      '实时调节色散偏移、扫描频率与裂隙扭曲强度',
      'OVERDRIVE 模式下切换黑墙警戒红脉冲美学',
    ],
    category: 'shader',
    status: 'blueprint',
    featured: false,
    tags: ['GLSL Shader', 'Chromatic', 'Raymarching', 'PostFX'],
    defaultQuality: 'medium',
    supportsAudio: false,
    controls: [],
    loader: null,
  },
];

export function getMegaSceneById(id) {
  const clean = String(id || '').trim().toLowerCase();
  if (!clean) return null;
  return MEGA_SCENES.find((s) => s.id === clean) || null;
}

export function getOnlineMegaScenes() {
  return MEGA_SCENES.filter((s) => s.status === 'online');
}

export function getFeaturedMegaScene() {
  return (
    MEGA_SCENES.find((s) => s.featured && s.status === 'online') ||
    getOnlineMegaScenes()[0] ||
    MEGA_SCENES[0] ||
    null
  );
}

export function getDefaultParamsForScene(entry) {
  const out = {};
  for (const ctrl of entry?.controls || []) {
    if (ctrl.type !== 'action' && ctrl.key) {
      out[ctrl.key] = ctrl.default;
    }
  }
  return out;
}

export function validateMegaEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object') {
    return ['场景条目必须为对象'];
  }
  if (!/^[a-z0-9-]{2,40}$/.test(String(entry.id || ''))) {
    errors.push(`非法 id: ${entry.id}`);
  }
  if (!/^\d{2}$/.test(String(entry.code || ''))) {
    errors.push(`非法 code: ${entry.code}`);
  }
  if (!String(entry.title || '').trim()) {
    errors.push(`${entry.id}: 缺少 title`);
  }
  if (!String(entry.subtitleEn || '').trim()) {
    errors.push(`${entry.id}: 缺少 subtitleEn`);
  }
  if (!String(entry.summary || '').trim()) {
    errors.push(`${entry.id}: 缺少 summary`);
  }
  if (!MEGA_VALID_STATUSES.has(entry.status)) {
    errors.push(`${entry.id}: 非法 status (${entry.status})`);
  }
  if (!MEGA_VALID_QUALITIES.has(entry.defaultQuality)) {
    errors.push(`${entry.id}: 非法 defaultQuality (${entry.defaultQuality})`);
  }
  if (!Array.isArray(entry.tags) || entry.tags.length === 0) {
    errors.push(`${entry.id}: tags 必须为非空数组`);
  }
  if (typeof entry.supportsAudio !== 'boolean') {
    errors.push(`${entry.id}: supportsAudio 必须为布尔值`);
  }
  if (!Array.isArray(entry.controls)) {
    errors.push(`${entry.id}: controls 必须为数组`);
  } else {
    const keys = new Set();
    for (const c of entry.controls) {
      if (!c || typeof c !== 'object' || !String(c.key || '').trim()) {
        errors.push(`${entry.id}: control 缺少 key`);
        continue;
      }
      if (keys.has(c.key)) {
        errors.push(`${entry.id}: control key 重复 (${c.key})`);
      }
      keys.add(c.key);
      if (!MEGA_VALID_CONTROL_TYPES.has(c.type)) {
        errors.push(`${entry.id}: control ${c.key} 类型非法 (${c.type})`);
      }
      if (!String(c.label || '').trim()) {
        errors.push(`${entry.id}: control ${c.key} 缺少 label`);
      }
      if (c.type === 'select' && (!Array.isArray(c.options) || c.options.length === 0)) {
        errors.push(`${entry.id}: select control ${c.key} 缺少 options`);
      }
    }
  }
  if (entry.status === 'online' && typeof entry.loader !== 'function') {
    errors.push(`${entry.id}: online 场景必须提供 loader 函数`);
  }
  if (entry.status === 'blueprint' && entry.loader !== null && typeof entry.loader !== 'function') {
    errors.push(`${entry.id}: blueprint 场景 loader 必须为 null 或函数`);
  }
  return errors;
}

export function validateMegaRegistry(list = MEGA_SCENES) {
  const errors = [];
  const ids = new Set();
  for (const item of list) {
    if (ids.has(item?.id)) {
      errors.push(`重复的场景 id: ${item.id}`);
    }
    ids.add(item?.id);
    errors.push(...validateMegaEntry(item));
  }
  return { ok: errors.length === 0, errors };
}
