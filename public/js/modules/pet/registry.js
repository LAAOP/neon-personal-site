/**
 * NEON-NEKO // 赛博黑猫可扩展注册中心
 *
 * 扩展方式：
 * 1. 新增动作：直接向 BUILTIN_ACTIONS 追加对象，或在运行时调用 window.CyberPet.registerAction(id, config)
 * 2. 新增右键联动：直接向 createBuiltinCommands 追加对象，或调用 window.CyberPet.registerCommand(id, config)
 * 3. 新增皮肤：直接向 BUILTIN_SKINS 追加对象，或调用 window.CyberPet.registerSkin(id, config)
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
};

export function pickRouteGreeting(view, user) {
  const entry = ROUTE_GREETINGS[view];
  if (!entry) return '';
  if (Array.isArray(entry)) {
    return entry[Math.floor(Math.random() * entry.length)] || '';
  }
  const role = resolvePetAudience(user);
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
    lines: ['例行巡检屏幕边界，安全无异常～', '哒哒哒… 本喵巡街中 🐾', '检查一下角落有没有藏小鱼干…'],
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
    lines: ['喵呜！电力满格 ⚡', '抓到你啦！今天状态不错嘛～', '收到抚慰信号，心情 +100 ✨', '咻—— 霓虹充能完成！'],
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
    lines: ['戴上全息耳机，进入 Synthwave 律动模式 🎧', '动次打次！这节拍太上头了喵 ♪', '低音炮已同步猫尾摆频～'],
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
    lines: ['小红点别跑！！看我赛博飞扑！', '锁定光学目标，准备捕猎 🔴', '差一点就按住那个红点了喵！'],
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
    lines: ['擦亮全息胡须，保持赛博优雅 ✨', '洗把脸，待会继续干大事～', '舔舔爪爪，除除静电 🫧'],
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
    lines: ['嗯—— 伸个大懒腰！你也记得活动下肩膀喔～', '装甲关节校准完毕，好舒服喵…'],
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
    lines: ['呼噜呼噜… 摸头手法很专业嘛 💖', '好舒服… 再多摸两下不许停喵 >w<', '警告：亲密度溢出，处理器发热中！'],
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
    lines: ['喂喂喂！别戳那么快，本喵陀螺仪转晕了 💫', 'CPU 过载… 眼前全是小鱼干在转圈 @ @'],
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
    lines: ['喵？！放开本喵的后颈皮！', '正在进行反重力空运… 轻点放 🛸'],
  },
];

/**
 * 构建内置右键联动指令（依赖由主引擎注入，后期新增指令无需改动引擎）
 */
export function createBuiltinCommands(deps) {
  return [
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
          ctx.say(`🎵 已为你开启「${sceneLabel}」，跟着节拍摇起来喵！`, 3400, { force: true });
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
        const roll = Math.floor(Math.random() * 20) + 1;
        if (roll === 20) {
          ctx.playAction('jump', { silentLine: true, durationMs: 2600 });
          ctx.say('🎲 1d20 = 【20 · 大成功！】骰子女神亲自加持，今天诸事皆宜！✨', 4600, { force: true });
          deps.showToast?.('🎲 赛博黑猫为你掷出 1d20 = 20（大成功！）', 'ok');
        } else if (roll === 1) {
          ctx.playAction('dizzy', { silentLine: true, durationMs: 2800 });
          ctx.say('🎲 1d20 = 【1 · 大失败！】喵呜… 把厄运提前消耗掉也是好事！', 4600, { force: true });
          deps.showToast?.('🎲 赛博黑猫掷出 1d20 = 1（大失败）', 'err');
        } else if (roll >= 15) {
          ctx.playAction('jump', { silentLine: true, durationMs: 2000 });
          ctx.say(`🎲 1d20 = 【${roll}】高光检定！手气非常稳喵 ⚡`, 3800, { force: true });
        } else if (roll <= 6) {
          ctx.playAction('curious', { silentLine: true, durationMs: 2200 });
          ctx.say(`🎲 1d20 = 【${roll}】略低喔，摸摸猫头可以重置玄学运气～`, 3800, { force: true });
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
        const pick = RANDOM_SPARK_IDEAS[Math.floor(Math.random() * RANDOM_SPARK_IDEAS.length)];
        const user = deps.getUser?.();
        ctx.playAction('hack', { silentLine: true, durationMs: 3200 });
        if (!user) {
          ctx.say(`⚡ 随机脑洞：「${pick.content}」（登录后可自动存入灵感库喵）`, 5600, { force: true });
          deps.showToast?.('💡 未登录：已生成随机灵感气泡，登录后可一键入库', 'ok');
          return;
        }
        try {
          const created = await deps.api('/api/sparks', {
            method: 'POST',
            body: JSON.stringify({ content: pick.content, color: pick.color }),
          });
          ctx.say(
            `⚡ 已存入灵感库：「${pick.content.slice(0, 42)}${pick.content.length > 42 ? '…' : ''}」`,
            4800,
            { force: true }
          );
          if (window.location.hash.startsWith('#sparks')) {
            await deps.loadSparks?.(user);
          }
          if (created?.spark?.id && deps.showUndoToast) {
            deps.showUndoToast('⚡ 赛博黑猫已为你写入一条随机灵感', async () => {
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
        ctx.say(`🎨 已切换为「${next.label}」赛博涂装！好看吗喵？`, 3200, { force: true });
      },
    },
    {
      id: 'toggle-quiet',
      group: 'settings',
      icon: '🤫',
      label: (ctx) => (ctx.isQuietMode() ? '关闭安静模式（允许主动冒泡）' : '开启安静模式（仅悬停说话）'),
      run: (ctx) => {
        const quiet = ctx.toggleQuietMode();
        deps.showToast?.(
          quiet ? '🤫 已开启安静模式：黑猫不再主动冒泡，悬停或点击才说话' : '💬 已关闭安静模式：黑猫恢复主动问候',
          'ok'
        );
        if (!quiet) {
          ctx.say('喵～ 安静模式已解除，本喵恢复元气播报 ✨', 2800, { force: true });
        }
      },
    },
    {
      id: 'toggle-bubble',
      group: 'settings',
      icon: '💬',
      label: (ctx) => (ctx.isMuted() ? '开启猫猫台词气泡' : '静音猫猫台词气泡'),
      run: (ctx) => {
        const muted = ctx.toggleMute();
        deps.showToast?.(muted ? '🔇 已静音赛博黑猫气泡台词' : '💬 已开启赛博黑猫气泡台词', 'ok');
        if (!muted) {
          ctx.say('喵！语音全息气泡重新上线 ✨', 2800, { force: true });
        }
      },
    },
    {
      id: 'dock-pet',
      group: 'settings',
      icon: '🌙',
      label: '收起至屏幕边缘',
      run: (ctx) => {
        ctx.setDocked(true);
        deps.showToast?.('🐾 赛博黑猫已收折到屏幕边缘，随时点击猫耳胶囊唤出', 'ok');
      },
    },
    {
      id: 'hide-24h',
      group: 'settings',
      icon: '🙈',
      label: '隐藏 24 小时',
      run: (ctx) => {
        ctx.hideForHours(24);
        deps.showToast?.('🙈 赛博黑猫已隐藏 24 小时（随时可在控制台或次日自动恢复）', 'ok');
      },
    },
  ];
}
