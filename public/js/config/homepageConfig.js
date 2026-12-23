/**
 * 个人主页（赛博朋克 2077 / 神经中控台）独立配置文件
 * 可随时在此修改系统代号、头像地址、六维能力雷达数值、滚动里程碑与终端文案
 */
export const HOMEPAGE_CONFIG = {
  // 1. 顶部 HUD 状态栏配置
  hud: {
    systemId: 'NEON // OS',
    overdriveSystemId: 'BLACKWALL',
    subStatus: 'NEON // OS · NETRUNNER_DECK ONLINE',
    overdriveStatus: 'BLACKWALL_BREACH // OVERDRIVE ACTIVE',
    spectrumBars: 10,
  },

  // 2. 左侧赛博角色义体 HUD 面板配置
  character: {
    callsign: 'LOOP',
    title: 'NEURAL ARCHITECT // 夜城构筑师',
    // 若填入自定义图片路径（如 '/images/avatar.png'）将优先渲染图片，留空则使用内置全息矢量赛博头像
    avatarUrl: '',
    badges: [
      { key: 'ID', value: 'LOOP' },
      { key: 'ROLE', value: 'ARCHITECT / KEEPER' },
      { key: 'MBTI', value: 'INTJ' },
    ],
    bio: '穿梭于全栈代码、暗夜长跑与克苏鲁跑团桌面之间，用神经终端连接现实效率与平行叙事。',
    // 交互式 SVG 六维能力雷达图（0-100）
    radar: [
      {
        key: 'INT',
        label: '算力 (INT)',
        value: 94,
        quip: '多线程全栈架构推演中，咖啡因 L1 缓存命中率 99.4%。',
      },
      {
        key: 'STA',
        label: '耐力 (STA)',
        value: 89,
        quip: '长距离夜跑巡航心率稳定，义体关节散热优良，续航无忧。',
      },
      {
        key: 'SAN',
        label: '理智 (SAN)',
        value: 86,
        quip: '直面过旧日支配者与凌晨三点的生产事故，理智仍在安全阈值。',
      },
      {
        key: 'CRE',
        label: '脑洞 (CRE)',
        value: 96,
        quip: '赛博世界观与剧本杀核心诡计引擎持续高负载并发输出。',
      },
      {
        key: 'WIL',
        label: '意志 (WIL)',
        value: 91,
        quip: '黑墙风暴与死线面前零退缩，任务队列不清空绝不休眠。',
      },
      {
        key: 'LUK',
        label: '灵感 (LUK)',
        value: 85,
        quip: '深夜灵光乍现概率 +35%，关键时刻总能骰出 1D100 金色大成功。',
      },
    ],
    // 霓虹滚动里程碑计数器
    milestones: [
      { id: 'run_km', label: '累计跑量', target: 10000, suffix: '+ KM' },
      { id: 'trpg_files', label: '跑团/剧本档案', target: 42, suffix: '' },
      { id: 'uptime_days', label: '系统运行天数', target: 1024, suffix: ' D' },
      { id: 'code_commits', label: '神经突触提交', target: 2077, suffix: '+' },
    ],
  },

  // 3. 右侧四大模块 Bento Grid 兜底 Mock 数据（无登录或空数据时自动启用，亦可本地交互）
  bentoFallback: {
    todos: [
      { id: 'mock-1', title: '重构赛博神经中控台 v2.6 视觉矩阵', priority: 'critical', status: 'todo' },
      { id: 'mock-2', title: '打磨周末克苏鲁新模组《黑墙回响》线索卡', priority: 'high', status: 'todo' },
      { id: 'mock-3', title: '夜跑 10KM 有氧巡航并校准配速基线', priority: 'high', status: 'todo' },
      { id: 'mock-4', title: '配置 SQLite WAL 自动热备份守护进程', priority: 'medium', status: 'done' },
    ],
    sparks: [
      '#赛博构想 把个人网站做成一台真正可敲命令、可掷骰、可超频的神经接入舱',
      '#剧本脑洞 如果记忆芯片能被伪造时间戳，不在场证明反而成了最大的破绽',
      '#极客笔记 真正流畅的 60fps 动效不是堆砌滤镜，而是克制的几何切角与精准光影',
      '#夜跑随想 雨夜霓虹倒映在积水路面上时，整座城市就像一块通电的印刷电路板',
      '#跑团语录 当调查员主动要求过灵感检定时，KP 的嘴角已经开始上扬了',
    ],
    trpg: {
      statusText: 'STATUS: KEEPER ONLINE',
      sanCurrent: 86,
      sanMax: 99,
    },
    chatQuickPrompts: [
      '帮我理清思路',
      '生成跑团随机事件',
      '制定今日专注行动清单',
    ],
  },

  // 4. 底部沉浸式黑客交互终端配置
  terminal: {
    promptNormal: 'root@loop-deck:~#',
    promptOverdrive: 'root@blackwall:~#',
    bootLines: [
      'NEURAL_OS v2.6.2077 [KERNEL: CYBER_DECK_X64] — LINK ESTABLISHED.',
      '输入 `help` 查看神经终端指令集，支持 ↑/↓ 历史翻阅与 Tab 自动补全。',
    ],
    asciiBanner: [
      ' ██╗      ██████╗  ██████╗ ██████╗     ██████╗  ██████╗ ███████╗███████╗',
      ' ██║     ██╔═══██╗██╔═══██╗██╔══██╗    ╚════██╗██╔═████╗╚════██║╚════██║',
      ' ██║     ██║   ██║██║   ██║██████╔╝     █████╔╝██║██╔██║    ██╔╝    ██╔╝',
      ' ██║     ██║   ██║██║   ██║██╔═══╝     ██╔═══╝ ████╔╝██║   ██╔╝    ██╔╝ ',
      ' ███████╗╚██████╔╝╚██████╔╝██║         ███████╗╚██████╔╝   ██║     ██║  ',
      ' ╚══════╝ ╚═════╝  ╚═════╝ ╚═╝         ╚══════╝ ╚═════╝    ╚═╝     ╚═╝  ',
    ],
    whoamiDossier: [
      '┌── CYBERNETIC DOSSIER // 赛博个体档案 ──────────────────────────┐',
      '│  CALLSIGN   : LOOP                                             │',
      '│  CLASS      : Full-Stack Netrunner / TRPG Keeper / Runner      │',
      '│  COGNITION  : INTJ // 架构思维 · 悬疑叙事 · 长期主义           │',
      '│  MODULES    : [01]待办矩阵 [02]灵感流 [03]跑团桌面 [04]AI助手  │',
      '│  MOTTO      : "Stay sharp in the data stream, choom."          │',
      '└────────────────────────────────────────────────────────────────┘',
    ],
    selfDestructJoke:
      'Nice try, choom. 荒坂黑墙 ICE 已拦截你的 `rm -rf /` 自毁请求——权限已锁定，不如先喝杯冰美式或敲个 `roll 1d100` 试试手气 ☕',
  },
};
