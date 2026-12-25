/**
 * 赛博人物面板 8 套风格迥异预设模板注册表（可扩展）
 * - 每套模板拥有独立的外观壳样式、头像框几何形态、配色体系、六维雷达维度与专属微组件
 * - 新注册且未自定义资料的用户会自动按账号种子随机匹配不重样模板，也可一键「🎲 随机换装」随时切换
 */

export const CHARACTER_TEMPLATES = [
  {
    id: 'arcade-ace',
    name: '街机王牌',
    shortName: '街机',
    icon: '🕹',
    code: 'RIG_01 // ARCADE_ACE',
    shellClass: 'char-shell-arcade-ace',
    avatarFrame: 'crt',
    accent: '#ff2a6d',
    accent2: '#fcee0a',
    defaultTitle: 'ARCADE ACE // 霓虹街机破纪录者',
    defaultBio: '投币即开战！常驻霓虹街机大厅刷榜、联机开黑与挑战极限微操。',
    guestNames: ['PIXEL_ACE', 'COIN_HUNTER', 'NEON_PLAYER1', 'TURBO_KID'],
    tags: [
      { key: 'CLASS', value: 'ARCADE ACE' },
      { key: 'MODE', value: 'CO-OP / SOLO' },
    ],
    widgetType: 'arcade',
    radar: [
      { key: 'REF', label: '反应 (REF)', base: 92, quip: '像素级闪避窗口已锁死，CRT 延迟 0.8ms。' },
      { key: 'CMB', label: '连击 (CMB)', base: 88, quip: '手速与节拍高度同步，Combo 永不断档。' },
      { key: 'TAC', label: '战术 (TAC)', base: 82, quip: '双人联机心理博弈常胜将军，局势尽在掌握。' },
      { key: 'LUK', label: '手气 (LUK)', base: 85, quip: '关键回合总能抽到翻盘神牌或刷出暴击。' },
      { key: 'STA', label: '耐力 (STA)', base: 80, quip: '通宵冲榜精神依旧在线，霓虹能量充沛。' },
      { key: 'STY', label: '华丽 (STY)', base: 94, quip: '赢不难，难的是以最帅的走位拿下 S 评价。' },
    ],
  },
  {
    id: 'netrunner',
    name: '霓虹黑客',
    shortName: '黑客',
    icon: '⚡',
    code: 'RIG_02 // NETRUNNER',
    shellClass: 'char-shell-netrunner',
    avatarFrame: 'hex',
    accent: '#00f0ff',
    accent2: '#38bdf8',
    defaultTitle: 'NEURAL ARCHITECT // 夜城构筑师',
    defaultBio: '穿梭于全栈代码、数据流与高效工作台之间，用终端指令重构个人赛博空间。',
    guestNames: ['ZERO_COOL', 'CIPHER_9', 'GHOST_NODE', 'SYNAPSE'],
    tags: [
      { key: 'CLASS', value: 'NETRUNNER' },
      { key: 'LINK', value: 'DIRECT_ICE' },
    ],
    widgetType: 'netrunner',
    radar: [
      { key: 'INT', label: '算力 (INT)', base: 94, quip: '多线程全栈架构推演中，咖啡因 L1 缓存命中率 99%。' },
      { key: 'FOC', label: '专注 (FOC)', base: 89, quip: '番茄钟启动后屏蔽一切杂讯，进入心流深潜。' },
      { key: 'CRE', label: '构想 (CRE)', base: 91, quip: '灵感流持续捕获新点子，随时孵化成真实项目。' },
      { key: 'SEC', label: '隐匿 (SEC)', base: 86, quip: '黑墙防火墙全天候值守，代码零泄漏。' },
      { key: 'WIL', label: '意志 (WIL)', base: 90, quip: '死线与 Bug 风暴面前绝不回滚，稳步推进。' },
      { key: 'SYN', label: '协同 (SYN)', base: 84, quip: '与 AI 副驾高频共振，人机效率翻倍。' },
    ],
  },
  {
    id: 'keeper',
    name: '深渊守秘',
    shortName: '守秘',
    icon: '🎲',
    code: 'RIG_03 // TRPG_KEEPER',
    shellClass: 'char-shell-keeper',
    avatarFrame: 'compass',
    accent: '#b26bff',
    accent2: '#ff4fd8',
    defaultTitle: 'MYTHOS KEEPER // 帷幕后守秘人',
    defaultBio: '执掌多幕悬疑诡计与秘密纸条，在掷骰声中编织不可逆的平行命运。',
    guestNames: ['INVESTIGATOR', 'ARKHAM_GUEST', 'D20_SEER', 'VEIL_WALKER'],
    tags: [
      { key: 'CLASS', value: 'KEEPER / PL' },
      { key: 'DICE', value: '1D100 READY' },
    ],
    widgetType: 'keeper',
    radar: [
      { key: 'SAN', label: '理智 (SAN)', base: 86, quip: '直面过不可名状的低语，理智仍在安全线之上。' },
      { key: 'DED', label: '推理 (DED)', base: 93, quip: '从零碎证物与时间线缝隙中精准锁定真凶。' },
      { key: 'ACT', label: '演技 (ACT)', base: 90, quip: '面对质疑面不改色，秘密底牌藏得滴水不漏。' },
      { key: 'NAR', label: '叙事 (NAR)', base: 95, quip: '一句开场白就能把全桌拉进雨夜案发现场。' },
      { key: 'PER', label: '侦查 (PER)', base: 88, quip: '暗门、密档与隐藏线索逃不过你的眼睛。' },
      { key: 'LUK', label: '幸运 (LUK)', base: 81, quip: '关键时刻总能用命运点化险为夷（大概）。' },
    ],
  },
  {
    id: 'atelier',
    name: '造物策展',
    shortName: '造物',
    icon: '🎨',
    code: 'RIG_04 // ATELIER',
    shellClass: 'char-shell-atelier',
    avatarFrame: 'gallery',
    accent: '#f5b841',
    accent2: '#ff7b54',
    defaultTitle: 'CYBER CURATOR // 数字美术馆策展人',
    defaultBio: '收藏 AI 影像、3D 圣物、合成器原声与原创剧本，把脑海画面铸成永恒展品。',
    guestNames: ['CURATOR_X', 'MUSE_NODE', 'VOXEL_ART', 'PRISM_04'],
    tags: [
      { key: 'CLASS', value: 'CREATOR' },
      { key: 'MEDIA', value: '5-FORMAT' },
    ],
    widgetType: 'atelier',
    radar: [
      { key: 'AES', label: '审美 (AES)', base: 95, quip: '光影、留白与色彩对比度拿捏得恰到好处。' },
      { key: 'IMG', label: '影像 (IMG)', base: 90, quip: '擅长用提示词与构图雕琢电影级赛博画面。' },
      { key: 'MOD', label: '空间 (3D)', base: 85, quip: '多边形拓扑与 PBR 材质反射质感拉满。' },
      { key: 'AUD', label: '声景 (AUD)', base: 84, quip: '合成器旋律与雨夜白噪交织出沉浸氛围。' },
      { key: 'DOC', label: '编剧 (DOC)', base: 89, quip: '世界观设定严谨，每个伏笔都能闭环回收。' },
      { key: 'EXP', label: '实验 (EXP)', base: 92, quip: '乐于跨媒介混搭，让创意突破既定边界。' },
    ],
  },
  {
    id: 'mecha-pilot',
    name: '机甲驾驶',
    shortName: '机甲',
    icon: '🤖',
    code: 'RIG_05 // MECHA_UNIT',
    shellClass: 'char-shell-mecha-pilot',
    avatarFrame: 'crosshair',
    accent: '#fcee0a',
    accent2: '#fb923c',
    defaultTitle: 'UNIT-09 PILOT // 重装神经驾驶员',
    defaultBio: '神经接驳同步率稳定上升，全装甲推进器已预热，随时准备突入高难副本。',
    guestNames: ['PILOT_09', 'TITAN_V', 'MECH_STRIKER', 'CORE_SYNC'],
    tags: [
      { key: 'UNIT', value: 'MK-IX' },
      { key: 'SYNC', value: '94.2%' },
    ],
    widgetType: 'mecha',
    radar: [
      { key: 'SYN', label: '同步 (SYN)', base: 94, quip: '神经连接响应时间低于 4ms，人机合一。' },
      { key: 'PWR', label: '火力 (PWR)', base: 91, quip: '过载输出模式随时待命，正面突破一切障碍。' },
      { key: 'ARM', label: '装甲 (ARM)', base: 87, quip: '高耐久外骨骼防护，扛压能力拉满。' },
      { key: 'MOB', label: '机动 (MOB)', base: 86, quip: '推进矢量精准喷射，高速闪避弹幕。' },
      { key: 'RAD', label: '索敌 (RAD)', base: 89, quip: '全向雷达锁定目标，盲区自动预警。' },
      { key: 'ENG', label: '供能 (ENG)', base: 88, quip: '核心反应堆稳定输出，持久作战无忧。' },
    ],
  },
  {
    id: 'synth-dj',
    name: '合成乐手',
    shortName: '音景',
    icon: '🎧',
    code: 'RIG_06 // SYNTHWAVE_DJ',
    shellClass: 'char-shell-synth-dj',
    avatarFrame: 'vinyl',
    accent: '#ff4fd8',
    accent2: '#00f0ff',
    defaultTitle: 'NIGHTWAVE DJ // 午夜频率调音师',
    defaultBio: '戴上全息监听耳机，把雨夜电台、复古合成器与霓虹脉冲混音进每一段专注时光。',
    guestNames: ['FM_2089', 'VINYL_ECHO', 'SYNTH_KID', 'LOFI_CAT'],
    tags: [
      { key: 'FREQ', value: '108.9 MHz' },
      { key: 'BPM', value: '118 SYNC' },
    ],
    widgetType: 'synth',
    radar: [
      { key: 'GRO', label: '律动 (GRO)', base: 95, quip: '低音鼓点踩在心跳上，全站跟着一起摇。' },
      { key: 'MIX', label: '混音 (MIX)', base: 89, quip: 'Web Audio 滤波扫频如丝般顺滑。' },
      { key: 'VIB', label: '氛围 (VIB)', base: 94, quip: '一秒把枯燥桌面变成霓虹雨夜深夜电台。' },
      { key: 'EAR', label: '听感 (EAR)', base: 88, quip: '能听出 0.5Hz 细微失谐的黄金双耳。' },
      { key: 'FLW', label: '心流 (FLW)', base: 91, quip: 'Lo-Fi 节拍加持下，灵感与产出源源不断。' },
      { key: 'CHR', label: '魅力 (CHR)', base: 87, quip: '全频道最受欢迎的赛博驻场 DJ。' },
    ],
  },
  {
    id: 'star-drifter',
    name: '深空漫游',
    shortName: '深空',
    icon: '🌌',
    code: 'RIG_07 // ORBIT_DRIFTER',
    shellClass: 'char-shell-star-drifter',
    avatarFrame: 'visor',
    accent: '#38bdf8',
    accent2: '#818cf8',
    defaultTitle: 'STAR DRIFTER // 近地轨道漫游者',
    defaultBio: '沿着星图坐标在代码、开源星海与虚拟世界间自由巡航，收藏每一颗发光节点。',
    guestNames: ['ORBIT_7', 'NOVA_WALKER', 'COSMO_DEV', 'DRIFTER_X'],
    tags: [
      { key: 'SECTOR', value: 'SOL-09' },
      { key: 'ORBIT', value: 'STABLE' },
    ],
    widgetType: 'orbit',
    radar: [
      { key: 'NAV', label: '领航 (NAV)', base: 92, quip: '在庞大信息星海里总能一眼找到最亮坐标。' },
      { key: 'CUR', label: '好奇 (CUR)', base: 95, quip: '对一切前沿开源技术与奇思妙想保持热忱。' },
      { key: 'CAL', label: '沉静 (CAL)', base: 90, quip: '深空失重环境下依然保持绝对冷静。' },
      { key: 'RNG', label: '航程 (RNG)', base: 88, quip: '长期主义远航引擎，稳步跨越光年。' },
      { key: 'SIG', label: '通信 (SIG)', base: 84, quip: '跨星域信号清晰送达留言板与聊天室。' },
      { key: 'DIS', label: '发现 (DIS)', base: 91, quip: '擅长发掘冷门宝藏游戏与高星开源神器。' },
    ],
  },
  {
    id: 'ghost-blade',
    name: '赛博浪客',
    shortName: '浪客',
    icon: '⚔️',
    code: 'RIG_08 // CYBER_RONIN',
    shellClass: 'char-shell-ghost-blade',
    avatarFrame: 'blade',
    accent: '#ff3355',
    accent2: '#f59e0b',
    defaultTitle: 'CYBER RONIN // 黑墙锋刃浪客',
    defaultBio: '极简出鞘、一击破局。以锋利决断斩断拖延，在赛博竞技场留下凌厉残影。',
    guestNames: ['KAZE_2077', 'RONIN_ZERO', 'BLADE_RUN', 'CRIMSON_X'],
    tags: [
      { key: 'BLADE', value: 'THERMAL' },
      { key: 'RANK', value: 'S-TIER' },
    ],
    widgetType: 'ronin',
    radar: [
      { key: 'ATK', label: '决断 (ATK)', base: 96, quip: '目标确认后零犹豫，出手即直击要害。' },
      { key: 'SPD', label: '疾风 (SPD)', base: 93, quip: '瞬时切入战场，留下霓虹残影。' },
      { key: 'WIL', label: '刃心 (WIL)', base: 91, quip: '逆风翻盘时的专注度反而飙升至顶峰。' },
      { key: 'CRI', label: '暴击 (CRI)', base: 90, quip: '高风险高回报打法，一击定胜负。' },
      { key: 'EVD', label: '身法 (EVD)', base: 88, quip: '在密集弹幕与复杂需求间游刃有余。' },
      { key: 'HON', label: '准则 (HON)', base: 86, quip: '言出必行，立下的 Flag 亲手一一兑现。' },
    ],
  },
];

export function getCharacterTemplateById(id) {
  return CHARACTER_TEMPLATES.find((t) => t.id === id) || CHARACTER_TEMPLATES[0];
}

/**
 * 基于用户 ID / 字符串做确定性哈希，确保每个新注册且未自定义的用户
 * 自动获得一个独特且稳定的初始预设模板（不同用户几乎不会撞脸）
 */
export function hashSeed(raw) {
  const str = String(raw || 'guest');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pickTemplateBySeed(seed) {
  const h = hashSeed(seed);
  return CHARACTER_TEMPLATES[h % CHARACTER_TEMPLATES.length];
}

export function pickRandomTemplate(excludeId = '') {
  const pool = CHARACTER_TEMPLATES.filter((t) => t.id !== excludeId);
  return pool[Math.floor(Math.random() * pool.length)] || CHARACTER_TEMPLATES[0];
}

/**
 * 根据用户真实站内活跃数据动态判定专属赛博段位与称号
 */
export function computeMemberRankAndTitle(member, template) {
  const s = member?.stats || {};
  const xp =
    (s.todosDone || 0) * 18 +
    (s.sparksCount || 0) * 15 +
    (s.trpgRooms || 0) * 45 +
    (s.arcadeScores || 0) * 24 +
    (s.loungeMessages || 0) * 6;
  const level = Math.max(1, Math.min(99, 1 + Math.floor(xp / 60)));

  let autoTitle = template.defaultTitle;
  if (member?.role === 'admin') {
    autoTitle = `ROOT ARCHITECT // ${template.name}`;
  } else if ((s.arcadeScores || 0) >= 3 && (s.arcadeScores || 0) >= (s.trpgRooms || 0)) {
    autoTitle = `LV.${String(level).padStart(2, '0')} · 霓虹街机破纪录者`;
  } else if ((s.trpgRooms || 0) >= 1) {
    autoTitle = `LV.${String(level).padStart(2, '0')} · 平行叙事调查员`;
  } else if ((s.sparksCount || 0) >= 3) {
    autoTitle = `LV.${String(level).padStart(2, '0')} · 深夜灵感捕手`;
  } else if ((s.todosDone || 0) >= 3) {
    autoTitle = `LV.${String(level).padStart(2, '0')} · 神经效率极客`;
  } else {
    autoTitle = `LV.${String(level).padStart(2, '0')} · ${template.name}新星`;
  }

  return { level, xp, autoTitle };
}
