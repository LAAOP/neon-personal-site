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
 * 路由切换彩蛋台词（低频触发，不刷屏）
 */
export const ROUTE_GREETINGS = {
  home: ['欢迎回到赛博中控台，喵～', '神经链接已稳定，今天也要摸鱼还是冲刺？'],
  works: ['陈列馆灯光已点亮，来看看你的得意造物！', '这批作品的赛博质感很顶喵 ✨'],
  oss: ['开源雷达扫描中… 发现高星宝藏项目！', '今天准备 Star 哪几个硬核开源库？'],
  arcade: ['街机投币口已就绪！进全屏玩时我会自动让位喔 🕹', '要来一局破纪录吗？我在角落给你加油！'],
  trpg: ['骰子女神正在注视这里… 愿你检定大成功 🎲', '剧本杀大幕拉开，小心身边的 AI NPC 喵～'],
  lounge: ['赛博聊天室频道已接入，礼貌发言勿刷屏喔 💬'],
  todos: ['待办清单就位！先消灭最轻松的那一条吧 📋', '开启番茄钟的话，我帮你守着时间～'],
  sparks: ['脑海里有火花就快记下来，Ctrl+Enter 秒存 ⚡', '随时右键我也可以给你投喂随机脑洞喔！'],
  chat: ['要和 AI 聊聊吗？记得还有 /todo /spark /roll 指令！'],
  today: ['今日驾驶舱巡检完毕，全系统绿灯 🧭'],
};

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
    lines: ['例行巡检屏幕边界，安全无异常～', '哒哒哒… 本喵巡街中 🐾', '检查一下左下角有没有藏小鱼干…'],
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
    lines: ['SCANNING… 检测到高浓度赛博灵感！', '视觉雷达启动：未发现 Bug（大概）📡', '正在扫描访客幸运值… 结果：SSR！'],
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
    lines: ['嗯？你在看什么好东西？', '歪头杀启动… 检测到屏幕前的高级人类 👀', '偷偷观察你写代码/逛网页中…'],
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
    lines: ['进入低功耗休眠模式… Zzz', '有点困了，先咪一小会儿，戳我就醒 💤'],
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
        return playing ? `暂停音乐 (${sceneName.replace(/^[^\s]+\s/, '')})` : `开启背景音乐 (${sceneName.replace(/^[^\s]+\s/, '')})`;
      },
      run: async (ctx) => {
        const nowPlaying = await deps.toggleAmbientPlay();
        const sceneLabel = AMBIENT_SCENE_LABELS[deps.getCurrentAmbientScene()] || '氛围音景';
        if (nowPlaying) {
          ctx.playAction('dance', {
            silentLine: true,
            durationMs: 4200,
          });
          ctx.say(`🎵 已为你开启「${sceneLabel}」，跟着节拍摇起来喵！`, 3400);
        } else {
          ctx.playAction('curious', { silentLine: true, durationMs: 2200 });
          ctx.say('🔇 背景氛围音景已暂停，世界安静下来了～', 2800);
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
        ctx.say(`📻 已切换频道 → ${sceneLabel}`, 3400);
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
          ctx.say('🎲 1d20 = 【20 · 大成功！】骰子女神亲自加持，今天诸事皆宜！✨', 4600);
          deps.showToast?.('🎲 赛博黑猫为你掷出 1d20 = 20（大成功！）', 'ok');
        } else if (roll === 1) {
          ctx.playAction('dizzy', { silentLine: true, durationMs: 2800 });
          ctx.say('🎲 1d20 = 【1 · 大失败！】喵呜… 把厄运提前消耗掉也是好事！', 4600);
          deps.showToast?.('🎲 赛博黑猫掷出 1d20 = 1（大失败）', 'err');
        } else if (roll >= 15) {
          ctx.playAction('jump', { silentLine: true, durationMs: 2000 });
          ctx.say(`🎲 1d20 = 【${roll}】高光检定！手气非常稳喵 ⚡`, 3800);
        } else if (roll <= 6) {
          ctx.playAction('curious', { silentLine: true, durationMs: 2200 });
          ctx.say(`🎲 1d20 = 【${roll}】略低喔，摸摸猫头可以重置玄学运气～`, 3800);
        } else {
          ctx.playAction('scan', { silentLine: true, durationMs: 2400 });
          ctx.say(`🎲 1d20 = 【${roll}】稳健发挥，继续推进！`, 3600);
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
          ctx.say(`⚡ 随机脑洞：「${pick.content}」（登录后可自动存入灵感库喵）`, 5600);
          deps.showToast?.('💡 未登录：已生成随机灵感气泡，登录后可一键入库', 'ok');
          return;
        }
        try {
          const created = await deps.api('/api/sparks', {
            method: 'POST',
            body: JSON.stringify({ content: pick.content, color: pick.color }),
          });
          ctx.say(`⚡ 已存入灵感库：「${pick.content.slice(0, 42)}${pick.content.length > 42 ? '…' : ''}」`, 4800);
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
          ctx.say(`⚡ 脑洞备忘：「${pick.content}」`, 4800);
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
        ctx.say('📮 收到！正在为你传送至首页留言板，留下一句足迹吧～', 3400);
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
        ctx.say('🤖 正在接通站内 AI 神经中枢…', 2800);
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
        ctx.say(`🎨 已切换为「${next.label}」赛博涂装！好看吗喵？`, 3200);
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
          ctx.say('喵！语音全息气泡重新上线 ✨', 2800);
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
  ];
}
