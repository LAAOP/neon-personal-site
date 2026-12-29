/* ==========================================================================
   NEON RETRO POD // 前端状态、键位映射与协议常量
   ========================================================================== */

export const RETRO_KEYMAP_STORAGE_KEY = 'neon_retro_keymap_v1';
export const RETRO_GUEST_NICK_KEY = 'neon_arcade_guest_nick';
export const BUILTIN_DEMO_ROM_URL = '/vendor/jsnes/neon-pong-2p.nes';
export const BUILTIN_DEMO_ROM_NAME = '霓虹乒乓 2P (内置测试卡带)';

export const SYNC_MODE_LABELS = {
  stream: '📺 画面推流 (2P 免下卡带 · 永不同步)',
  lockstep: '⚡ 帧同步 (无损画质 · 仅 ~4 KB/s)',
};

export const INPUT_DELAY_OPTIONS = [2, 3, 4, 6];

export const NEOGEO_KNOWN_TITLES = {
  mslug: '合金弹头 1 (Metal Slug)',
  mslug2: '合金弹头 2 (Metal Slug 2)',
  mslug2t: '合金弹头 2 Turbo',
  mslugx: '合金弹头 X (Metal Slug X)',
  mslug3: '合金弹头 3 (Metal Slug 3)',
  mslug3h: '合金弹头 3',
  mslug4: '合金弹头 4 (Metal Slug 4)',
  mslug5: '合金弹头 5 (Metal Slug 5)',
  kof94: '拳皇 94 (KOF 94)',
  kof95: '拳皇 95 (KOF 95)',
  kof96: '拳皇 96 (KOF 96)',
  kof97: '拳皇 97 (KOF 97)',
  kof98: '拳皇 98 (KOF 98)',
  kof99: '拳皇 99 (KOF 99)',
  kof2000: '拳皇 2000 (KOF 2000)',
  kof2002: '拳皇 2002 (KOF 2002)',
  samsho: '侍魂 (Samurai Shodown)',
  samsho2: '真侍魂 (Samurai Shodown II)',
  garou: '饿狼传说: 狼之印记',
  rbffspec: '饿狼传说 特别版',
  wjammers: '飞盘大师 (Windjammers)',
  blazstar: '闪亮之星 (Blazing Star)',
  pulstar: '脉冲星 (Pulstar)',
  shocktro: '突击骑兵 (Shock Troopers)',
  shocktr2: '突击骑兵 2',
  sengoku3: '战国传承 3 (Sengoku 3)',
  pbobblen: '泡泡龙 (Puzzle Bobble)',
  spinmast: '强尼大冒险 (Spin Master)',
  lastblad: '月华剑士 (The Last Blade)',
  lastbld2: '月华剑士 2',
  turfmast: '高尔夫大师 (Neo Turf Masters)',
  sonicwi2: '音速战机 2 (Aero Fighters 2)',
  sonicwi3: '音速战机 3',
  aof: '龙虎之拳 (Art of Fighting)',
  twinspri: '梦幻小妖精 (Twinkle Star Sprites)',
};

// 8-bit 主按键位掩码（顺序严格对应 jsnes Controller.BUTTON_* 0..7）
export const BTN_A = 1 << 0;
export const BTN_B = 1 << 1;
export const BTN_SELECT = 1 << 2;
export const BTN_START = 1 << 3;
export const BTN_UP = 1 << 4;
export const BTN_DOWN = 1 << 5;
export const BTN_LEFT = 1 << 6;
export const BTN_RIGHT = 1 << 7;

// 2-bit 连发按键位掩码
export const TURBO_A = 1 << 0;
export const TURBO_B = 1 << 1;

export const NES_ACTION_LIST = [
  { id: 'up', label: '上 (UP)', neogeoLabel: '上 (UP)', bit: BTN_UP, turbo: false },
  { id: 'down', label: '下 (DOWN)', neogeoLabel: '下 (DOWN)', bit: BTN_DOWN, turbo: false },
  { id: 'left', label: '左 (LEFT)', neogeoLabel: '左 (LEFT)', bit: BTN_LEFT, turbo: false },
  { id: 'right', label: '右 (RIGHT)', neogeoLabel: '右 (RIGHT)', bit: BTN_RIGHT, turbo: false },
  { id: 'a', label: 'A 键 (跳/确认)', neogeoLabel: 'A 键 (射击/轻拳)', bit: BTN_A, turbo: false },
  { id: 'b', label: 'B 键 (攻/加速)', neogeoLabel: 'B 键 (跳跃/轻脚)', bit: BTN_B, turbo: false },
  { id: 'turboA', label: '连发 A (Turbo)', neogeoLabel: 'C 键 (手雷/重拳)', bit: TURBO_A, turbo: true },
  { id: 'turboB', label: '连发 B (Turbo)', neogeoLabel: 'D 键 (特殊/重脚)', bit: TURBO_B, turbo: true },
  { id: 'start', label: 'START (开始)', neogeoLabel: 'START (开始/1P/2P)', bit: BTN_START, turbo: false },
  { id: 'select', label: 'SELECT (选择)', neogeoLabel: 'COIN (投币)', bit: BTN_SELECT, turbo: false },
];

export const DEFAULT_KEYMAP = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  a: ['KeyJ', 'KeyX'],
  b: ['KeyK', 'KeyZ'],
  turboA: ['KeyU', 'KeyC'],
  turboB: ['KeyI', 'KeyV'],
  start: ['Enter'],
  select: ['ShiftRight', 'Backspace'],
};

// 本地双人同屏时 2P 专用副键位（单机同屏试玩用）
export const LOCAL_P2_KEYMAP = {
  up: ['ArrowUp'],
  down: ['ArrowDown'],
  left: ['ArrowLeft'],
  right: ['ArrowRight'],
  a: ['Numpad1', 'Period'],
  b: ['Numpad2', 'Slash'],
  turboA: ['Numpad4'],
  turboB: ['Numpad5'],
  start: ['NumpadEnter', 'BracketRight'],
  select: ['Numpad0', 'BracketLeft'],
};

export const STREAM_QUALITY_PRESETS = {
  smooth: { id: 'smooth', label: '流畅 (800k)', scale: 2, maxBitrate: 800_000 },
  standard: { id: 'standard', label: '标准 (1.5M)', scale: 2, maxBitrate: 1_500_000 },
  crisp: { id: 'crisp', label: '清晰 (2.5M)', scale: 3, maxBitrate: 2_500_000 },
};

export const RETRO_EMOTES = [
  { id: 'nice', label: '🔥 漂亮！' },
  { id: 'help', label: '🆘 救我！' },
  { id: 'life', label: '❤️ 借条命！' },
  { id: 'swap', label: '⇄ 换个 1P？' },
];

export function loadSavedKeymap() {
  const base = {};
  for (const [k, v] of Object.entries(DEFAULT_KEYMAP)) {
    base[k] = [...v];
  }
  try {
    const raw = localStorage.getItem(RETRO_KEYMAP_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    for (const action of NES_ACTION_LIST) {
      const list = parsed[action.id];
      if (Array.isArray(list) && list.length > 0 && list.every((c) => typeof c === 'string' && c.length <= 24)) {
        base[action.id] = list.slice(0, 2);
      }
    }
  } catch {
    // ignore storage errors
  }
  return base;
}

export function saveKeymap(map) {
  try {
    localStorage.setItem(RETRO_KEYMAP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function formatKeyCodeLabel(code) {
  if (!code) return '未绑定';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Enter: 'Enter',
    ShiftRight: 'R-Shift',
    ShiftLeft: 'L-Shift',
    Backspace: 'Back',
    Space: 'Space',
  };
  return map[code] || code;
}

export const rst = {
  initialized: false,
  hallEventsBound: false,
  open: false,
  getUserFn: () => null,
  depsRef: {},

  // 独立复古卡带馆大厅状态
  catalogItems: [],
  hallLiveRooms: [],
  hallPlatform: 'all', // 'all' | 'nes' | 'neogeo'
  hallFilter: 'all',
  hallLicense: '',
  hallSearch: '',
  previewCartId: '',
  activeCatalogItem: null,

  // 平台与联机同步模式（Phase 2 多机种 + 双联机模式 + Phase 2.5 四人 Four Score）
  platform: 'nes', // 'nes' | 'neogeo'
  syncMode: 'stream', // 'stream' | 'lockstep'
  inputDelay: 3,
  maxPlayers: 2, // 2 | 4 (4P 仅 FC/NES 支持，启用 NES Four Score 协议)
  fourScore: false,
  neogeoBiosReady: false,
  neogeoBiosName: '',

  // 模式：'solo'（本地插卡单人/同屏）| 'online'（房间联机）
  mode: 'solo',
  localCoop: false,
  roomCode: '',
  room: null,
  isHost: true,
  mySeat: 0,
  swappedPorts: false,
  qualityId: 'standard',
  infoCollapsed: false,
  muted: false,
  paused: false,
  gamepadHidden: false,
  rebindingAction: null,
  remoteRomName: '',

  keymap: loadSavedKeymap(),
  saveSlots: [null, null, null, null],

  // 引擎与网络实例（房主侧 rtcPeers 支持 1 对多星型拓扑：seat 1/2/3 -> RetroRtcTransport）
  engine: null,
  lockstep: null,
  inputCtrl: null,
  rtc: null,
  rtcPeers: new Map(),
  sse: null,
  sseReconnectTimer: null,
  sseDisconnected: false,

  // 诊断指标
  diag: {
    iceState: 'idle',
    candidateType: '',
    rttMs: null,
    fps: 0,
    bitrateKbps: 0,
    audioMode: 'pending',
    hasTurn: false,
    gamepadName: '',
    lockstepFrame: 0,
    lockstepStalls: 0,
    lockstepResyncs: 0,
    connectedPeers: 0,
  },
};
