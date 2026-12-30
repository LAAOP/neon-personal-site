/**
 * NEON-NEKO // 多伙伴与羁绊养成可扩展注册中心
 *
 * 扩展方式：
 * 1. 新增伙伴形态：向 BUILTIN_CHARACTERS 追加配置并配套 svg.js 骨架
 * 2. 新增羁绊配饰：向 BOND_ACCESSORIES 追加解锁等级与 svg.js 配饰层
 * 3. 新增动作：向 BUILTIN_ACTIONS 追加对象，或运行时调用 window.CyberPet.registerAction(id, config)
 * 4. 新增右键联动：向 createBuiltinCommands 追加对象，或调用 window.CyberPet.registerCommand(id, config)
 * 5. 新增皮肤：向 BUILTIN_SKINS 追加对象，或调用 window.CyberPet.registerSkin(id, config)
 */

export const AMBIENT_SCENE_LABELS = {
  rain: '🌧 霓虹雨夜',
  synth: '🎹 赛博合成器',
  lofi: '📻 深夜电台',
  orbit: '🌌 深空脉冲',
};

export const BUILTIN_SKINS = [
  {
    id: 'theme',
    label: '跟随站点主题',
    accent: 'var(--c-primary)',
    accent2: 'var(--c-accent)',
    collar: 'var(--c-highlight)',
  },
  {
    id: 'neon-cyan',
    label: '脉冲青蓝',
    accent: '#00f0ff',
    accent2: '#ff2a6d',
    collar: '#fcee0a',
  },
  {
    id: 'sakura-glitch',
    label: '故障樱花粉',
    accent: '#ff4fd8',
    accent2: '#b26bff',
    collar: '#00f0ff',
  },
  {
    id: 'gold-overdrive',
    label: '过载赤金',
    accent: '#ffae00',
    accent2: '#ff3355',
    collar: '#00ff9d',
  },
  {
    id: 'matrix-emerald',
    label: '矩阵翠绿',
    accent: '#00ff9d',
    accent2: '#00f0ff',
    collar: '#fcee0a',
  },
];

/**
 * 10 级羁绊体系（Lv.1「初次神经握手」→ Lv.10「黑墙灵魂共振搭档」）
 */
export const BOND_LEVELS = [
  { level: 1, minXp: 0, title: '初次神经握手', unlockAccessory: 'none' },
  { level: 2, minXp: 40, title: '低频信号同步', unlockAccessory: 'goggles' },
  { level: 3, minXp: 100, title: '霓虹街区巡伴', unlockAccessory: null },
  { level: 4, minXp: 180, title: '双工神经搭档', unlockAccessory: 'halo' },
  { level: 5, minXp: 280, title: '全息暗网护航', unlockAccessory: null },
  { level: 6, minXp: 400, title: '超频战术拍档', unlockAccessory: 'crown' },
  { level: 7, minXp: 550, title: '深空量子共鸣', unlockAccessory: null },
  { level: 8, minXp: 730, title: '过载光翼盟友', unlockAccessory: 'wings' },
  { level: 9, minXp: 950, title: '零延迟灵犀体', unlockAccessory: null },
  { level: 10, minXp: 1200, title: '黑墙灵魂共振搭档', unlockAccessory: null },
];

/**
 * 4 款随羁绊解锁的可佩戴赛博配饰（含 none 素体）
 */
export const BOND_ACCESSORIES = [
  { id: 'none', label: '无配饰', shortLabel: '素体', icon: '▫️', unlockLevel: 1, desc: '原始赛博形态' },
  { id: 'goggles', label: '赛博护目镜', shortLabel: '护目镜', icon: '🥽', unlockLevel: 2, desc: 'Lv.2 解锁 · 双镜增强滤镜' },
  { id: 'halo', label: '全息数据光环', shortLabel: '光环', icon: '😇', unlockLevel: 4, desc: 'Lv.4 解锁 · 浮空逻辑校验环' },
  { id: 'crown', label: '像素霓虹皇冠', shortLabel: '皇冠', icon: '👑', unlockLevel: 6, desc: 'Lv.6 解锁 · 街机王座徽章' },
  { id: 'wings', label: '过载光翼', shortLabel: '光翼', icon: '🪽', unlockLevel: 8, desc: 'Lv.8 解锁 · 量子溢能羽翼' },
];

/**
 * 纯函数：根据累计羁绊 XP 计算当前等级、称号与本级进度
 */
export function computeBondProgress(xp) {
  const num = Number(xp);
  const safeXp = Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;

  let current = BOND_LEVELS[0];
  let next = BOND_LEVELS[1] || null;
  for (let i = 0; i < BOND_LEVELS.length; i += 1) {
    if (safeXp >= BOND_LEVELS[i].minXp) {
      current = BOND_LEVELS[i];
      next = BOND_LEVELS[i + 1] || null;
    } else {
      break;
    }
  }

  if (!next) {
    return {
      xp: safeXp,
      level: current.level,
      title: current.title,
      isMaxLevel: true,
      currentLevelMinXp: current.minXp,
      nextLevelMinXp: current.minXp,
      xpInLevel: 0,
      xpNeededForNext: 0,
      xpToNext: 0,
      percent: 100,
    };
  }

  const span = Math.max(1, next.minXp - current.minXp);
  const xpInLevel = Math.max(0, safeXp - current.minXp);
  const xpToNext = Math.max(0, next.minXp - safeXp);
  const percent = Math.max(0, Math.min(100, Math.round((xpInLevel / span) * 100)));

  return {
    xp: safeXp,
    level: current.level,
    title: current.title,
    isMaxLevel: false,
    currentLevelMinXp: current.minXp,
    nextLevelMinXp: next.minXp,
    xpInLevel,
    xpNeededForNext: span,
    xpToNext,
    percent,
  };
}

export function getAccessoryById(accessoryId) {
  return BOND_ACCESSORIES.find((a) => a.id === accessoryId) || BOND_ACCESSORIES[0];
}

export function isAccessoryUnlocked(accessoryId, level) {
  const acc = BOND_ACCESSORIES.find((a) => a.id === accessoryId);
  if (!acc) return false;
  const lv = Number.isFinite(Number(level)) ? Math.floor(Number(level)) : 1;
  return lv >= acc.unlockLevel;
}

export function getUnlockedAccessories(level) {
  return BOND_ACCESSORIES.filter((a) => isAccessoryUnlocked(a.id, level));
}

/**
 * 站内联动自动掉落配置（防刷冷却 + 稳定奖励）
 */
export const PET_REWARD_PRESETS = {
  achievement: { xp: 25, snacks: 2, label: '解锁游戏成就', cooldownMs: 1200 },
  pomodoro: { xp: 25, snacks: 2, label: '完成番茄钟专注', cooldownMs: 5000 },
  todo: { xp: 15, snacks: 1, label: '完成待办任务', cooldownMs: 1200 },
  spark: { xp: 12, snacks: 1, label: '记录一条新灵感', cooldownMs: 1200 },
  daily: { xp: 15, snacks: 3, label: '每日签到补给', cooldownMs: 0 },
  feed: { xp: 25, snacks: 0, label: '投喂算力零食', cooldownMs: 0 },
  tap: { xp: 4, snacks: 0, label: '互动轻拍', cooldownMs: 12000 },
  purr: { xp: 8, snacks: 0, label: '摸头呼噜', cooldownMs: 18000 },
  laser: { xp: 12, snacks: 1, label: '追逐激光挑战', cooldownMs: 0 },
};

/**
 * 5 位可切换赛博伙伴形态
 */
export const BUILTIN_CHARACTERS = [
  {
    id: 'neko',
    code: 'NEON-NEKO',
    shortCode: 'NEKO',
    name: '赛博黑猫',
    shortName: '黑猫',
    icon: '🐱',
    snackName: '算力小鱼干',
    tagline: '全能神经黑猫 · 傲娇元气守夜伴侣',
    voice: {
      switched: '喵～ NEON-NEKO 赛博黑猫已切回主频，继续陪你巡航 ✨',
      feed: ['咔嚓咔嚓！算力小鱼干超香，好感度飙升喵 💖', '收到高纯度能量小鱼干，尾巴充能 100% ⚡'],
      daily: '每日补给签收成功！+3 算力零食 +15 XP，今天也要元气满满喵 🎁',
      hungry: '零食袋见底啦… 每日签到、完成待办/番茄钟/灵感或玩追逐激光都能补货喵！',
      land: '安全着陆！这个观景位视野不错喵 🐾',
      wake: '唔… 被你戳醒啦，伸个懒腰继续营业 🐾',
      laserStart: '小红点出现了？！本喵进入全速捕猎状态 🔴',
      laserHit: ['抓到了喵！⚡', '精准飞扑 🎯', '休想逃出猫爪！', '连击手感拉满 ✨'],
    },
  },
  {
    id: 'shiba',
    code: 'HOLO-SHIBA',
    shortCode: 'SHIBA',
    name: '全息赛博柴犬',
    shortName: '柴犬',
    icon: '🐕',
    snackName: '全息能量骨',
    tagline: '立耳卷尾忠犬 · 元气满格全天候护驾',
    voice: {
      switched: '汪！HOLO-SHIBA 全息柴犬报到！卷尾涡轮已预热，随时听候差遣 🐕',
      feed: ['嗷呜一口吞掉全息能量骨！尾巴摇成螺旋桨啦 💛', '超好吃汪！忠诚度与算力双双拉满 ✨'],
      daily: '汪汪！每日补给箱已叼来：+3 算力零食 +15 XP，今天一起冲刺 🎁',
      hungry: '零食罐空了汪… 点每日签到或去消灭待办、刷成就能赚新能量骨喔！',
      land: '四爪稳稳着陆！本柴继续守护这片屏幕领地 🐕',
      wake: '汪！谁叫我？精神百倍立刻上线！',
      laserStart: '发现高速移动红点！忠犬冲锋模式全开，汪！🔴',
      laserHit: ['扑中啦汪！🎯', '咬住红点啦 ⚡', '好快！再来一次！', '完美拦截 🐕'],
    },
    routeGreetings: {
      home: {
        guest: ['汪！欢迎光临赛博空间，快去试试街机机台吧 ✨', '全息柴犬为您带路，点上方导航就能探索各板块汪！'],
        user: ['欢迎回来汪！尾巴摇个不停，今天一起推进目标吧 🐕', '神经过载正常，随时陪你打卡、记灵感或开黑汪！'],
        admin: ['报告站长！全站巡逻一圈零异常，今天也由本柴护驾汪 ⚡', '站长上线啦！尾巴高频摇摆中，中控台全绿待命 🐕'],
      },
      works: {
        guest: ['汪！这里是站长的赛博造物陈列馆，每件作品都很酷 ✨', '欢迎参观站长的作品集！喜欢的造物别忘了点个赞汪～'],
        user: ['来看看站长的得意造物，支持 3D 旋转与全屏无损检视汪 ✨', '本柴最爱巡逻陈列馆了，作品细节拉满！'],
        admin: ['站长的造物陈列馆灯光全开，今天要展示什么新宝贝汪 ✨'],
      },
      arcade: {
        guest: ['街机厅开张啦汪！免登录直接投币开玩，全屏时我会自动缩边让位 🕹'],
        user: ['来一局冲榜吗汪？我蹲在角落摇尾巴为你加油 🕹'],
        admin: ['报告站长，街机大厅全机台运转正常，随时可以上新机台 🕹'],
      },
      lounge: {
        guest: ['汪！赛博聊天室目前处于门禁锁定状态，注册正式账号才能入场发言 🔒'],
        user: ['赛博聊天室频道通畅汪！快去和大家打个招呼吧 💬'],
        admin: ['站长驾到！聊天室风控护盾全开，频道秩序良好 🛡'],
      },
      todos: {
        guest: ['日常待办属于个人任务舱，登录后即可解锁专属清单 🔒'],
        user: ['待办清单就位汪！消灭一条待办就能给我掉落零食喔 📋'],
        admin: ['站长今天准备先攻克哪条高优待办？本柴陪你守着番茄钟 🍅'],
      },
      sparks: {
        guest: ['灵感一闪属于个人微笔记库，登录后即可随时记录 🔒'],
        user: ['有新点子就立刻记下来汪！每保存一条灵感都会增进羁绊 ⚡'],
        admin: ['站长的脑洞引擎已预热，Ctrl+Enter 秒存还能孵化作品汪 ⚡'],
      },
    },
  },
  {
    id: 'drone',
    code: 'TAC-DRONE',
    shortCode: 'DRONE',
    name: '悬浮战术无人机',
    shortName: '无人机',
    icon: '🛸',
    snackName: '高密聚变电芯',
    tagline: '双侧矢量翼 · 硬核战术遥测护航单元',
    voice: {
      switched: '指令确认。TAC-DRONE 悬浮战术无人机已切入巡航轨道 🛸',
      feed: ['聚变电芯装载完毕，核心出力 +25%，战术链路同步率提升 ⚡', '补给确认。能源储备充裕，已记录羁绊遥测数据 📡'],
      daily: '每日空投补给已签收：+3 算力零食，+15 羁绊 XP。系统全绿 🎁',
      hungry: '能源舱读数为零。建议执行每日签到、完成待办或解锁游戏成就获取补给。',
      land: '悬停坐标锁定完毕，矢量推进器进入低噪待机状态 🛸',
      wake: '休眠态解除。光学传感器重新上线，待命中 📡',
      laserStart: '检测到高机动光学信标，火控跟踪已锁定，启动 15 秒拦截演习 🔴',
      laserHit: ['目标命中 🎯', '拦截确认 ⚡', '轨迹预判成功', '锁定精度 99.8%'],
    },
    routeGreetings: {
      home: {
        guest: ['识别到访客信号。赛博空间中控台已开放浏览，欢迎体验各功能模块 🛸', '战术遥测在线：建议从霓虹游戏厅或造物陈列馆开始探索。'],
        user: ['神经链路握手中… 成员档案已同步，今日任务面板待命 🛸', '矢量推进稳定，随时响应你的指令。'],
        admin: ['站长权限核验通过。全站节点运行绿灯，TAC-DRONE 持续护航 ⚡', '战术态势感知全开，站长可随时巡检站点数据。'],
      },
      works: {
        guest: ['已进入站长造物陈列区。全息展台已就绪，支持高清无损检视 📡', '正在扫描站长的精品项目档案，请随意浏览。'],
        user: ['已切入站长作品陈列馆，高帧率检视舱随时待命 ✨'],
        admin: ['站长，造物展示舱传感器正常，随时可发布新成果。'],
      },
      arcade: {
        guest: ['街机沙箱隔离协议运行中，访客可直接开玩，全屏时我将自动退边让位 🕹'],
        user: ['街机测试场就位。建议挑战每日赛道刷新榜单 🕹'],
        admin: ['全部街机机台状态绿灯，站长可在游戏仓库执行构建与检视 🕹'],
      },
      lounge: {
        guest: ['门禁提示：赛博聊天室频道已锁定，需注册正式账号方可接入 🔒'],
        user: ['加密通信频道已建立，请遵守频道礼仪 💬'],
        admin: ['聊天室风控雷达全频开启，异常消息自动拦截中 🛡'],
      },
      todos: {
        guest: ['个人待办终端已加密锁定，登录账号后解锁 🔒'],
        user: ['任务矩阵上线。启动番茄钟将自动切换低干扰模式 📋'],
        admin: ['站长待办队列同步完成，建议优先清理高优先级节点 📋'],
      },
      sparks: {
        guest: ['灵感数据库需要登录后访问 🔒'],
        user: ['神经速记通道已开启，Ctrl+Enter 即可完成毫秒级归档 ⚡'],
        admin: ['站长灵感库待命，支持离线队列与一键孵化造物 ⚡'],
      },
    },
  },
  {
    id: 'ghost',
    code: 'GLITCH-GHOST',
    shortCode: 'GHOST',
    name: '像素故障幽灵',
    shortName: '幽灵',
    icon: '👻',
    snackName: '加密数据包',
    tagline: '锯齿赛博斗篷 · 古灵精怪的暗网黑客小鬼',
    voice: {
      switched: '嘿嘿～ GLITCH-GHOST 从防火墙缝隙钻出来啦！准备搞点合法恶作剧 👻',
      feed: ['咕噜～ 这包加密数据零食味道带点电流感，好上头嘿嘿 ⚡', '0xFF 亲密度溢出！谢谢投喂，今天绝不偷藏你的光标 👻'],
      daily: '黑进每日补给仓成功！顺来 +3 算力零食 +15 XP，快收好 🎁',
      hungry: '数据胃空空如也… 去每日签到、刷成就或者写灵感给我投喂数据包嘛 👻',
      land: '咻—— 穿墙着陆完成！这个像素坐标很适合蹲点 👻',
      wake: '哇！被你从缓存区捞出来了，差一点就睡过头啦～',
      laserStart: '抓红点？本幽灵可是靠延迟瞬移吃饭的，接招吧 🔴',
      laserHit: ['抓包成功 0x01 🎯', '嘿嘿抓到你啦 👻', '红点已被注入标记 ⚡', '幽灵闪现命中！'],
    },
    routeGreetings: {
      home: {
        guest: ['嘿嘿，发现一位新访客！随便逛逛，别怕这里的霓虹像素幽灵 👻', '赛博空间主页已就绪，偷偷推荐你去街机厅玩两把 ✨'],
        user: ['老熟人上线啦～ 今天准备在哪个板块制造一点赛博奇迹？👻', '我把缓存擦得锃亮了，随时陪你四处溜达！'],
        admin: ['哟，站长大人回来巡场啦！我发誓刚才没乱动服务器配置 👻', '全站路由丝滑如初，站长随时可以发号施令 ⚡'],
      },
      works: {
        guest: ['欢迎潜入站长的赛博造物陈列馆，每件藏品都暗藏巧思 👻', '快看看站长的作品集，点开还能 3D 检视喔 ✨'],
        user: ['站长的陈列馆真好玩，像素细节连本幽灵都挑不出毛病 ✨'],
        admin: ['站长的得意展品都在这儿闪闪发光呢，要不要再加件新宝藏 👻'],
      },
      arcade: {
        guest: ['街机厅免登录直玩！开全屏时我会自动隐身缩边，绝不挡视野 🕹'],
        user: ['开一局刷刷榜呗，解锁成就还能给我爆零食喔 🕹'],
        admin: ['站长的街机宝库状态满格，今天试玩哪台机子 🕹'],
      },
      lounge: {
        guest: ['嘘～ 赛博聊天室开了门禁锁定，注册正式账号才能混进频道发言 🔒'],
        user: ['加密频道已接通！快去和大家聊聊今晚的夜之城 💬'],
        admin: ['站长来了，风控盾牌稳如磐石，本幽灵帮你盯着异常信号 🛡'],
      },
      todos: {
        guest: ['待办矩阵只对登录成员开放，先去登录或逛逛别处吧 🔒'],
        user: ['嘿嘿，每勾掉一条待办都会给我掉算力零食，快干活吧 📋'],
        admin: ['站长，今天先划掉哪条待办？开启番茄钟我陪你静音摸黑冲刺 📋'],
      },
      sparks: {
        guest: ['灵感碎片库需要登录后解锁，别让好点子溜走啦 🔒'],
        user: ['脑子里刚闪过什么奇怪点子？Ctrl+Enter 扔进灵感想象仓 ⚡'],
        admin: ['站长又有神级脑洞了吗？记下来还能直接孵化成新作品 👻'],
      },
    },
  },
  {
    id: 'panda',
    code: 'MECHA-PANDA',
    shortCode: 'PANDA',
    name: '机械红熊猫',
    shortName: '红熊猫',
    icon: '🦊',
    snackName: '霓虹脆竹片',
    tagline: '霓虹环纹大尾 · 反差萌摸鱼充能小搭档',
    voice: {
      switched: '咔哒～ MECHA-PANDA 机械红熊猫已展开霓虹大尾巴，干活摸鱼两手抓 🦊',
      feed: ['嘎嘣脆！霓虹脆竹片太顶了，大尾巴毛茸茸发光中 💖', '吃饱才有力气认真工作（和顺便摸鱼）！好感 UP ⚡'],
      daily: '每日补给领到手啦！+3 算力零食 +15 XP，今天节奏刚刚好 🎁',
      hungry: '竹片罐空了呀… 签到、记灵感、打待办或者追激光点都能补充零食喔 🦊',
      land: '稳稳落地！大尾巴缓冲减震满分 🦊',
      wake: '呼啊… 刚在暖机打盹就被戳醒了，好吧陪你继续营业！',
      laserStart: '虽然平时爱摸鱼，但追小红点本红熊猫绝对认真！冲呀 🔴',
      laserHit: ['大尾巴拍中啦 🎯', '嘎嘣！抓到红点 ⚡', '反差萌全速命中 🦊', '手感滚烫 ✨'],
    },
    routeGreetings: {
      home: {
        guest: ['嗨呀欢迎来逛！机械红熊猫举着大尾巴迎接你，去街机厅放松一下吧 🦊', '慢慢逛不着急，顶部导航每个板块都有好玩的 ✨'],
        user: ['欢迎回窝～ 今天是高效输出日还是优雅摸鱼日？🦊', '大尾巴无线信号满格，随时陪你推进小目标！'],
        admin: ['站长辛苦啦！系统指标一切绿灯，忙完记得顺手摸两下红熊猫 🦊', '站长中控台已就绪，先喝口水再开启今天的迭代吧 ⚡'],
      },
      works: {
        guest: ['欢迎参观站长的赛博造物馆！每一件作品都打磨得超用心 ✨', '快来看看站长的精选作品，喜欢的话点个赞支持一下呀 🦊'],
        user: ['逛逛站长的造物陈列馆，说不定能触发你的下一个好灵感 ✨'],
        admin: ['站长的作品馆质感真好，累了就看看自己的成果回回血 🦊'],
      },
      arcade: {
        guest: ['劳逸结合很重要！免登录直接开一局街机，全屏时我自动缩边不挡屏 🕹'],
        user: ['摸鱼时间到？来街机厅刷新个高分顺便解锁成就吧 🕹'],
        admin: ['站长的街机大厅营业中，要亲自上场验收哪一款机台吗 🕹'],
      },
      lounge: {
        guest: ['赛博聊天室目前处于门禁锁定状态，注册正式账号就可以进来聊天啦 🔒'],
        user: ['聊天室很热闹喔，来频道里打个招呼放松一下 💬'],
        admin: ['站长来巡查聊天室啦，秩序井然无需操心 🛡'],
      },
      todos: {
        guest: ['待办工作台属于个人私密空间，登录后就能解锁管理啦 🔒'],
        user: ['把大任务拆成小小一步，完成一条就能给我投喂零食喔 📋'],
        admin: ['站长的待办列表准备好了，开个 25 分钟番茄钟然后休息 5 分钟刚刚好 🍅'],
      },
      sparks: {
        guest: ['灵感一闪需要登录后使用，留住每个转瞬即逝的火花 🔒'],
        user: ['突然冒出的小念头最珍贵，Ctrl+Enter 存下来再继续摸鱼 ⚡'],
        admin: ['站长的灵感宝库在线，随时记录随时孵化新项目 🦊'],
      },
    },
  },
];

export function getCharacterById(characterId) {
  return BUILTIN_CHARACTERS.find((c) => c.id === characterId) || BUILTIN_CHARACTERS[0];
}

/**
 * 随机灵感池（右键「随机加灵感」时抽取；已登录自动写入 /api/sparks，未登录展示脑洞气泡）
 */
export const RANDOM_SPARK_IDEAS = [
  { content: '如果雨夜霓虹街的每一块广告牌都在偷偷记录路人的梦境，会发生什么？ #脑洞 #赛博故事', color: 'magenta' },
  { content: '给下一个小游戏加一个「反向重力 10 秒」的随机事件，一定很上头！ #游戏点子', color: 'cyan' },
  { content: '把今天做完的一件小事写进日志，哪怕只有三句话，也是对抗遗忘的锚点。 #随想', color: 'purple' },
  { content: '试着把一个复杂页面删掉 30% 的装饰，只留下最想让访客看清的那一块。 #设计灵感', color: 'cyan' },
  { content: '跑团剧本点子：一列永远停在午夜 23:59 的地下磁悬浮列车，乘客必须在车门打开前找出时间小偷。 #剧本杀 #跑团', color: 'magenta' },
  { content: '做一个极简命令行工具：输入一句模糊念头，自动拆成 3 个 15 分钟内能开始的微步骤。 #代码 #工具', color: 'green' },
  { content: '收集 5 种不同年代的终端字体与配色，给作品集做一套「复古硬件档案」皮肤。 #视觉 #灵感', color: 'yellow' },
  { content: '如果网站里的赛博黑猫能记住访客上次来听的氛围音景，下次进站直接续播会不会很酷？ #网站迭代', color: 'green' },
  { content: '读完一篇文章后，强迫自己用「如果讲给十年前的自己听」重写成 100 字卡片。 #阅读 #方法论', color: 'yellow' },
  { content: '深夜电台 + 番茄钟 25 分钟：只专注解决眼前最小的一个卡点，不切标签页。 #专注', color: 'purple' },
  { content: '做一个双人默契小游戏：双方只能通过表情符号和节拍提示完成密室拆弹！ #联机游戏', color: 'cyan' },
  { content: '把 AI 生成废稿也留一个「故障博物馆」角落，有时候最怪的瑕疵反而最迷人。 #AI创作', color: 'magenta' },
];

/**
 * 判断当前访客身份：'admin'（站长） | 'user'（已登录成员） | 'guest'（未登录访客或游客）
 */
export function resolvePetAudience(user) {
  if (!user) return 'guest';
  if (user.role === 'admin') return 'admin';
  if (Number(user.is_guest) === 1) return 'guest';
  return 'user';
}

/**
 * 路由切换与悬停问候台词（严格区分访客 / 登录用户 / 站长三种口吻）
 */
export const ROUTE_GREETINGS = {
  home: {
    guest: ['欢迎来访赛博空间，随便逛逛玩两局街机吧喵～', '神经中控台已向访客开放，点顶部导航探索更多板块 ✨'],
    user: ['欢迎回到赛博空间，今天准备打榜还是记点灵感？', '神经链接已稳定，你的专属义体档案已同步喵～'],
    admin: ['欢迎回到你的赛博中控台，站长！今天冲刺还是摸鱼？', '全站节点运行绿灯，站长随时可以巡检数据喵 ⚡'],
  },
  works: {
    guest: ['陈列馆灯光已点亮，来看看站长的得意造物 ✨', '欢迎参观站长的赛博作品集，喜欢的作品记得点亮点赞！'],
    user: ['来看看站长的得意造物，点开卡片还能体验 3D 与全屏检视 ✨', '这批作品的赛博质感很顶喵，支持全屏无损检视～'],
    admin: ['陈列馆灯光已点亮，来看看你的得意造物！', '站长又准备上架什么硬核新造物了吗喵 ✨'],
  },
  oss: {
    guest: ['开源雷达扫描中… 来看看站长精选的高星宝藏项目！', '这里收录了站长私藏的开源兵器库，点开可直达仓库喵'],
    user: ['开源雷达扫描中… 今天准备 Star 哪几个硬核开源库？', '看到好用的开源工具记得点个赞收藏一下喵 ⚡'],
    admin: ['开源雷达在线，站长随时可以一键抓取新的 GitHub 宝藏项目！', '你的开源兵器库状态良好，全链路防 SSRF 护航中 📡'],
  },
  arcade: {
    guest: ['街机投币口已就绪！免登录也能直接开玩喔 🕹', '进入全屏游戏舱时我会自动缩到边缘让位，放心畅玩！'],
    user: ['要来一局刷新排行榜纪录吗？我在角落给你加油 🕹', '支持单机刷榜与好友联机房，全屏时我会自动退边让位～'],
    admin: ['街机大厅全部机台在线！站长可在游戏仓库继续接入新机台 🕹', '全屏试玩时我会自动让位，祝站长调试顺利！'],
  },
  trpg: {
    guest: ['骰子女神正在注视这里… 精选剧本免注册也能一键入座或旁观 🎲', '剧本杀剧场已就位，快挑一部剧目和 AI NPC 飙戏喵～'],
    user: ['骰子女神正在注视这里… 愿你今晚检定大成功 🎲', '剧本杀大幕拉开，小心身边的 AI NPC 藏着秘密喵～'],
    admin: ['剧场总控台已就位，站长可随时开桌或调教 AI KP 与剧本大纲 🎲', '全房防共振调度器护航中，愿今晚跑团戏味拉满！'],
  },
  lounge: {
    guest: ['频道已锁定，注册正式账号后才能接入赛博聊天室 🔒', '当前处于门禁状态：游客无法发言，注册正式账号即可进入频道喵 🔒'],
    user: ['赛博聊天室频道已接入，礼貌发言勿刷屏喔 💬', '实时加密频道在线，去和大家打个招呼吧 💬'],
    admin: ['赛博聊天室已接入，站长风控审计与敏感词盾牌全开中 🛡', '频道运行平稳，站长随时可在控制台查看风控日志 💬'],
  },
  todos: {
    guest: ['日常待办属于个人工作台，登录账号后即可解锁专属任务矩阵 🔒'],
    user: ['待办清单就位！先消灭最轻松的那一条吧 📋', '开启番茄钟的话，我帮你守着专注时间～'],
    admin: ['站长的待办矩阵已就位！先推进优先级最高的那项吧 📋', '开启番茄钟联动低霓虹专注，效率拉满 ⚡'],
  },
  sparks: {
    guest: ['灵感一闪属于个人微笔记空间，登录后即可随时记录与同步待办 🔒'],
    user: ['脑海里有火花就快记下来，Ctrl+Enter 秒存 ⚡', '随时右键我也可以给你投喂随机脑洞喔！'],
    admin: ['站长有新点子就快记下来，还能一键发展成作品集项目 ⚡', '右键我也能随时投喂随机脑洞灵感喔！'],
  },
  chat: {
    guest: ['AI 助手属于个人工作台，登录后可使用站内上下文感知与斜杠指令 🔒'],
    user: ['要和 AI 聊聊吗？记得还有 /todo /spark /roll 指令！'],
    admin: ['站长专属神经助手已上线，支持 /review week 与 /newroom 快捷指令 🤖'],
  },
  today: {
    guest: ['今日驾驶舱需要登录后解锁，先逛逛首页或游戏厅吧 🧭'],
    user: ['今日驾驶舱巡检完毕，全系统绿灯 🧭'],
    admin: ['站长今日驾驶舱巡检完毕，全部指标绿灯在线 🧭'],
  },
  mega: {
    guest: ['欢迎来到巨构实验室！点开实验舱看 3D 赛博光效时，我会自动缩边让出整块舞台 🏛'],
    user: ['巨构实验舱已待命！支持双主题实时变色与纯净模式，祝你沉浸漫游 🏛'],
    admin: ['站长的 WebGL 巨构底座在线！随时可以插入更多 3D 场景与着色器实验 🏛'],
  },
};

export function pickRouteGreeting(view, user, characterId = 'neko') {
  const role = resolvePetAudience(user);
  const char = characterId && characterId !== 'neko' ? getCharacterById(characterId) : null;
  const charEntry = char?.routeGreetings?.[view];
  if (charEntry) {
    const charPool = Array.isArray(charEntry)
      ? charEntry
      : charEntry[role] || charEntry.guest || charEntry.user || [];
    if (charPool.length) {
      return charPool[Math.floor(Math.random() * charPool.length)];
    }
  }

  const entry = ROUTE_GREETINGS[view];
  if (!entry) return '';
  if (Array.isArray(entry)) {
    return entry[Math.floor(Math.random() * entry.length)] || '';
  }
  const pool = entry[role] || entry.guest || entry.user || [];
  if (!pool.length) return '';
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * 内置动作清单（共 14 种状态/动作，支持待机轮播 + 右键点播 + 事件触发）
 */
export const BUILTIN_ACTIONS = [
  {
    id: 'idle',
    label: '待机观察',
    icon: '🐾',
    durationMs: 0,
    expression: 'normal',
    bodyClass: 'act-idle',
    accessory: 'none',
    idleWeight: 0,
    showInMenu: false,
    particles: 'none',
    lines: [],
  },
  {
    id: 'patrol',
    label: '边缘巡逻',
    icon: '🚶',
    durationMs: 5600,
    expression: 'normal',
    bodyClass: 'act-patrol',
    accessory: 'none',
    idleWeight: 3,
    showInMenu: true,
    particles: 'none',
    lines: ['例行巡检屏幕边界，安全无异常～', '哒哒哒… 巡街巡逻中 🐾', '检查一下角落有没有藏算力零食…'],
  },
  {
    id: 'jump',
    label: '开心弹跳',
    icon: '✨',
    durationMs: 1700,
    expression: 'star',
    bodyClass: 'act-jump',
    accessory: 'hearts',
    idleWeight: 1,
    showInMenu: true,
    particles: 'hearts',
    lines: ['电力满格 ⚡', '抓到你啦！今天状态不错嘛～', '收到抚慰信号，心情 +100 ✨', '咻—— 霓虹充能完成！'],
  },
  {
    id: 'dance',
    label: '赛博蹦迪',
    icon: '🎧',
    durationMs: 5200,
    expression: 'happy',
    bodyClass: 'act-dance',
    accessory: 'headphones',
    idleWeight: 2,
    showInMenu: true,
    particles: 'notes',
    lines: ['戴上全息耳机，进入 Synthwave 律动模式 🎧', '动次打次！这节拍太上头了 ♪', '低音炮已同步全身摆频～'],
  },
  {
    id: 'scan',
    label: '全息扫描',
    icon: '📡',
    durationMs: 3600,
    expression: 'scan',
    bodyClass: 'act-scan',
    accessory: 'scanbeam',
    idleWeight: 2,
    showInMenu: true,
    particles: 'spark',
    lines: ['SCANNING… 检测到高浓度赛博灵感！', '视觉雷达启动：未发现 Bug（大概）📡', '正在扫描今日幸运值… 结果：SSR！'],
  },
  {
    id: 'laser',
    label: '追激光点',
    icon: '🔴',
    durationMs: 4200,
    expression: 'star',
    bodyClass: 'act-laser',
    accessory: 'laser',
    idleWeight: 2,
    showInMenu: true,
    particles: 'spark',
    lines: ['小红点别跑！！看我赛博飞扑！', '锁定光学目标，准备捕猎 🔴', '差一点就按住那个红点了！'],
  },
  {
    id: 'hack',
    label: '赛博敲代码',
    icon: '💻',
    durationMs: 4600,
    expression: 'focus',
    bodyClass: 'act-hack',
    accessory: 'terminal',
    idleWeight: 2,
    showInMenu: true,
    particles: 'code',
    lines: ['sudo apt-get install catnip ⌨️', '正在帮站长热修一个看不见的 Bug…', '01001101 01000101 01001111 01010111 💻'],
  },
  {
    id: 'groom',
    label: '舔爪洗脸',
    icon: '🫧',
    durationMs: 3600,
    expression: 'happy',
    bodyClass: 'act-groom',
    accessory: 'none',
    idleWeight: 3,
    showInMenu: true,
    particles: 'none',
    lines: ['擦亮光学面罩，保持赛博优雅 ✨', '洗把脸，待会继续干大事～', '顺顺毛、除除静电 🫧'],
  },
  {
    id: 'stretch',
    label: '伸个懒腰',
    icon: '🌙',
    durationMs: 3000,
    expression: 'sleepy',
    bodyClass: 'act-stretch',
    accessory: 'none',
    idleWeight: 2,
    showInMenu: true,
    particles: 'none',
    lines: ['嗯—— 伸个大懒腰！你也记得活动下肩膀喔～', '装甲关节校准完毕，好舒服…'],
  },
  {
    id: 'curious',
    label: '歪头观察',
    icon: '👀',
    durationMs: 3200,
    expression: 'smug',
    bodyClass: 'act-curious',
    accessory: 'none',
    idleWeight: 3,
    showInMenu: true,
    particles: 'none',
    lines: ['嗯？你在看什么好东西？', '歪头杀启动… 检测到屏幕前的高级人类 👀', '偷偷观察你逛站中…'],
  },
  {
    id: 'sleep',
    label: '趴下打盹',
    icon: '💤',
    durationMs: 12000,
    expression: 'sleepy',
    bodyClass: 'act-sleep',
    accessory: 'zzz',
    idleWeight: 2,
    showInMenu: true,
    particles: 'zzz',
    lines: ['进入低功耗休眠模式… Zzz', '有点困了，先眯一小会儿，戳我就醒 💤'],
  },
  {
    id: 'purr',
    label: '摸头呼噜',
    icon: '💖',
    durationMs: 3200,
    expression: 'purr',
    bodyClass: 'act-purr',
    accessory: 'hearts',
    idleWeight: 0,
    showInMenu: false,
    particles: 'hearts',
    lines: ['呼噜呼噜… 摸头手法很专业嘛 💖', '好舒服… 再多摸两下不许停 >w<', '警告：亲密度溢出，处理器发热中！'],
  },
  {
    id: 'dizzy',
    label: '连点晕眩',
    icon: '💫',
    durationMs: 3200,
    expression: 'dizzy',
    bodyClass: 'act-dizzy',
    accessory: 'stars',
    idleWeight: 0,
    showInMenu: false,
    particles: 'stars',
    lines: ['喂喂喂！别戳那么快，陀螺仪转晕了 💫', 'CPU 过载… 眼前全是算力零食在转圈 @ @'],
  },
  {
    id: 'drag',
    label: '拎起悬空',
    icon: '🛸',
    durationMs: 0,
    expression: 'panic',
    bodyClass: 'act-drag',
    accessory: 'none',
    idleWeight: 0,
    showInMenu: false,
    particles: 'none',
    lines: ['哇？！放开我的后颈装甲！', '正在进行反重力空运… 轻点放 🛸'],
  },
];

/**
 * 构建内置右键联动指令（依赖由主引擎注入，后期新增指令无需改动引擎）
 */
export function createBuiltinCommands(deps) {
  return [
    {
      id: 'laser-game',
      group: 'game',
      icon: '🔴',
      label: (ctx) => `启动追逐激光点（15秒挑战 · 最高 ${ctx.getLaserBestScore?.() ?? 0}）`,
      run: (ctx) => {
        ctx.startLaserGame?.();
      },
    },
    {
      id: 'music-toggle',
      group: 'link',
      icon: '🎵',
      label: () => {
        const playing = deps.isAmbientPlaying();
        const sceneName = AMBIENT_SCENE_LABELS[deps.getCurrentAmbientScene()] || '氛围音景';
        return playing
          ? `暂停音乐 (${sceneName.replace(/^[^\s]+\s/, '')})`
          : `开启背景音乐 (${sceneName.replace(/^[^\s]+\s/, '')})`;
      },
      run: async (ctx) => {
        const nowPlaying = await deps.toggleAmbientPlay();
        const sceneLabel = AMBIENT_SCENE_LABELS[deps.getCurrentAmbientScene()] || '氛围音景';
        if (nowPlaying) {
          ctx.playAction('dance', { silentLine: true, durationMs: 4200 });
          ctx.say(`🎵 已为你开启「${sceneLabel}」，跟着节拍摇起来！`, 3400, { force: true });
        } else {
          ctx.playAction('curious', { silentLine: true, durationMs: 2200 });
          ctx.say('🔇 背景氛围音景已暂停，世界安静下来了～', 2800, { force: true });
        }
      },
    },
    {
      id: 'music-next',
      group: 'link',
      icon: '📻',
      label: '切换下一首背景音乐',
      run: async (ctx) => {
        const nextScene = await deps.cycleAmbientScene();
        const sceneLabel = AMBIENT_SCENE_LABELS[nextScene] || nextScene;
        ctx.playAction('dance', { silentLine: true, durationMs: 4200 });
        ctx.say(`📻 已切换频道 → ${sceneLabel}`, 3400, { force: true });
      },
    },
    {
      id: 'roll-dice',
      group: 'link',
      icon: '🎲',
      label: '投掷幸运骰子 (1d20)',
      run: (ctx) => {
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        const roll = Math.floor(Math.random() * 20) + 1;
        if (roll === 20) {
          ctx.playAction('jump', { silentLine: true, durationMs: 2600 });
          ctx.say('🎲 1d20 = 【20 · 大成功！】骰子女神亲自加持，今天诸事皆宜！✨', 4600, { force: true });
          deps.showToast?.(`🎲 ${charName}为你掷出 1d20 = 20（大成功！）`, 'ok');
        } else if (roll === 1) {
          ctx.playAction('dizzy', { silentLine: true, durationMs: 2800 });
          ctx.say('🎲 1d20 = 【1 · 大失败！】把厄运提前消耗掉也是好事！', 4600, { force: true });
          deps.showToast?.(`🎲 ${charName}掷出 1d20 = 1（大失败）`, 'err');
        } else if (roll >= 15) {
          ctx.playAction('jump', { silentLine: true, durationMs: 2000 });
          ctx.say(`🎲 1d20 = 【${roll}】高光检定！手气非常稳 ⚡`, 3800, { force: true });
        } else if (roll <= 6) {
          ctx.playAction('curious', { silentLine: true, durationMs: 2200 });
          ctx.say(`🎲 1d20 = 【${roll}】略低喔，摸摸头可以重置玄学运气～`, 3800, { force: true });
        } else {
          ctx.playAction('scan', { silentLine: true, durationMs: 2400 });
          ctx.say(`🎲 1d20 = 【${roll}】稳健发挥，继续推进！`, 3600, { force: true });
        }
      },
    },
    {
      id: 'random-spark',
      group: 'link',
      icon: '⚡',
      label: '随机加一条灵感',
      run: async (ctx) => {
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        const pick = RANDOM_SPARK_IDEAS[Math.floor(Math.random() * RANDOM_SPARK_IDEAS.length)];
        const user = deps.getUser?.();
        ctx.playAction('hack', { silentLine: true, durationMs: 3200 });
        if (!user) {
          ctx.say(`⚡ 随机脑洞：「${pick.content}」（登录后可自动存入灵感库）`, 5600, { force: true });
          deps.showToast?.('💡 未登录：已生成随机灵感气泡，登录后可一键入库', 'ok');
          return;
        }
        try {
          const created = await deps.api('/api/sparks', {
            method: 'POST',
            body: JSON.stringify({ content: pick.content, color: pick.color }),
          });
          ctx.awardBond?.('随机灵感入库', 12, 1, { eventType: 'spark', silentBubble: true });
          ctx.say(
            `⚡ 已存入灵感库：「${pick.content.slice(0, 42)}${pick.content.length > 42 ? '…' : ''}」`,
            4800,
            { force: true }
          );
          if (window.location.hash.startsWith('#sparks')) {
            await deps.loadSparks?.(user);
          }
          if (created?.spark?.id && deps.showUndoToast) {
            deps.showUndoToast(`⚡ ${charName}已为你写入一条随机灵感`, async () => {
              await deps.api(`/api/sparks/${created.spark.id}`, { method: 'DELETE' });
              if (window.location.hash.startsWith('#sparks')) {
                await deps.loadSparks?.(user);
              }
            });
          } else {
            deps.showToast?.('⚡ 已随机存入一条新灵感！', 'ok');
          }
        } catch (err) {
          ctx.say(`⚡ 脑洞备忘：「${pick.content}」`, 4800, { force: true });
          deps.showToast?.(`写入灵感失败：${err.message}`, 'err');
        }
      },
    },
    {
      id: 'summon-guestbook',
      group: 'link',
      icon: '📮',
      label: '召唤留言板',
      run: (ctx) => {
        ctx.playAction('jump', { silentLine: true, durationMs: 1800 });
        ctx.say('📮 收到！正在为你传送至首页留言板，留下一句足迹吧～', 3400, { force: true });
        deps.summonGuestbook?.();
      },
    },
    {
      id: 'summon-chat',
      group: 'link',
      icon: '🤖',
      label: '前往 AI 助手',
      run: (ctx) => {
        ctx.playAction('scan', { silentLine: true, durationMs: 2000 });
        ctx.say('🤖 正在接通站内 AI 神经中枢…', 2800, { force: true });
        deps.switchView?.('chat');
      },
    },
    {
      id: 'cycle-skin',
      group: 'settings',
      icon: '🎨',
      label: (ctx) => `切换霓虹配色 (${ctx.getCurrentSkin().label})`,
      run: (ctx) => {
        const next = ctx.cycleSkin();
        ctx.playAction('jump', { silentLine: true, durationMs: 1600 });
        ctx.say(`🎨 已切换为「${next.label}」赛博涂装！好看吗？`, 3200, { force: true });
      },
    },
    {
      id: 'toggle-quiet',
      group: 'settings',
      icon: '🤫',
      label: (ctx) => (ctx.isQuietMode() ? '关闭安静模式（允许主动冒泡）' : '开启安静模式（仅悬停说话）'),
      run: (ctx) => {
        const quiet = ctx.toggleQuietMode();
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        deps.showToast?.(
          quiet ? `🤫 已开启安静模式：${charName}不再主动冒泡，悬停或点击才说话` : `💬 已关闭安静模式：${charName}恢复主动问候`,
          'ok'
        );
        if (!quiet) {
          ctx.say('安静模式已解除，元气播报重新上线 ✨', 2800, { force: true });
        }
      },
    },
    {
      id: 'toggle-bubble',
      group: 'settings',
      icon: '💬',
      label: (ctx) => (ctx.isMuted() ? '开启伙伴台词气泡' : '静音伙伴台词气泡'),
      run: (ctx) => {
        const muted = ctx.toggleMute();
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        deps.showToast?.(muted ? `🔇 已静音${charName}气泡台词` : `💬 已开启${charName}气泡台词`, 'ok');
        if (!muted) {
          ctx.say('语音全息气泡重新上线 ✨', 2800, { force: true });
        }
      },
    },
    {
      id: 'dock-pet',
      group: 'settings',
      icon: '🌙',
      label: '收起至屏幕边缘',
      run: (ctx) => {
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        ctx.setDocked(true);
        deps.showToast?.(`🐾 ${charName}已收折到屏幕边缘，随时点击胶囊唤出`, 'ok');
      },
    },
    {
      id: 'hide-24h',
      group: 'settings',
      icon: '🙈',
      label: '隐藏 24 小时',
      run: (ctx) => {
        const charName = ctx.getCurrentCharacter?.()?.name || '赛博伙伴';
        ctx.hideForHours(24);
        deps.showToast?.(`🙈 ${charName}已隐藏 24 小时（随时可在控制台或次日自动恢复）`, 'ok');
      },
    },
  ];
}
