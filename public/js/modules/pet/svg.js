/**
 * NEON-NEKO // 多伙伴原生矢量赛博骨架与配饰渲染器
 * - 支持 5 位赛博伙伴形态：neko / shiba / drone / ghost / panda
 * - 统一 viewBox="0 0 140 132"、共用 .pet-rig / .pet-head-group / 10 套 .pet-face 表情层与 .pet-acc 动作道具层
 * - 支持 4 款羁绊解锁可佩戴配饰：goggles / halo / crown / wings（plus none）
 * - 颜色全面由 --pet-accent / --pet-accent2 / --pet-collar CSS 变量驱动，原生兼容双主题与涂装皮肤
 */

const VALID_CHARACTER_IDS = new Set(['neko', 'shiba', 'drone', 'ghost', 'panda']);
const VALID_ACCESSORY_IDS = new Set(['none', 'goggles', 'halo', 'crown', 'wings']);

export function normalizeCharacterId(characterId) {
  return VALID_CHARACTER_IDS.has(characterId) ? characterId : 'neko';
}

export function normalizeAccessoryId(accessoryId) {
  return VALID_ACCESSORY_IDS.has(accessoryId) ? accessoryId : 'none';
}

function buildSharedDefs() {
  return `
      <defs>
        <linearGradient id="petBodyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#222838" />
          <stop offset="55%" stop-color="#121622" />
          <stop offset="100%" stop-color="#090b12" />
        </linearGradient>
        <linearGradient id="petShibaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4d3426" />
          <stop offset="58%" stop-color="#2e1f1c" />
          <stop offset="100%" stop-color="#161014" />
        </linearGradient>
        <linearGradient id="petDroneGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#2d3a4f" />
          <stop offset="55%" stop-color="#172030" />
          <stop offset="100%" stop-color="#0b101a" />
        </linearGradient>
        <linearGradient id="petGhostGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2b2152" stop-opacity="0.94" />
          <stop offset="65%" stop-color="#161436" stop-opacity="0.84" />
          <stop offset="100%" stop-color="#0c0d24" stop-opacity="0.62" />
        </linearGradient>
        <linearGradient id="petPandaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4d2628" />
          <stop offset="58%" stop-color="#2c161d" />
          <stop offset="100%" stop-color="#140c12" />
        </linearGradient>
        <linearGradient id="petVisorGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0c1322" />
          <stop offset="100%" stop-color="#050811" />
        </linearGradient>
        <linearGradient id="petScanBeamGrad" x1="0" y1="0.5" x2="1" y2="0.5">
          <stop offset="0%" stop-color="var(--pet-accent)" stop-opacity="0.72" />
          <stop offset="100%" stop-color="var(--pet-accent)" stop-opacity="0" />
        </linearGradient>
        <linearGradient id="petWingGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--pet-accent)" stop-opacity="0.56" />
          <stop offset="100%" stop-color="var(--pet-accent2)" stop-opacity="0.14" />
        </linearGradient>
        <filter id="petNeonGlow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.1" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>`;
}

function buildSharedFacesAndProps() {
  return `
          <!-- 脸颊微红（摸头/开心显现） -->
          <ellipse class="pet-blush" cx="50" cy="61" rx="4.5" ry="2.2" fill="var(--pet-accent2)" />
          <ellipse class="pet-blush" cx="90" cy="61" rx="4.5" ry="2.2" fill="var(--pet-accent2)" />

          <!-- 表情层 1：标准眼（支持眼球追踪鼠标 + 自动眨眼） -->
          <g class="pet-face face-normal">
            <g class="pet-eye-track">
              <ellipse class="pet-eye-sclera" cx="58" cy="54" rx="5.5" ry="6.2" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
              <ellipse class="pet-eye-pupil" cx="58.5" cy="54" rx="2.1" ry="4.4" fill="#060911" />
              <circle cx="56.5" cy="51.5" r="1.4" fill="#ffffff" />

              <ellipse class="pet-eye-sclera" cx="82" cy="54" rx="5.5" ry="6.2" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
              <ellipse class="pet-eye-pupil" cx="82.5" cy="54" rx="2.1" ry="4.4" fill="#060911" />
              <circle cx="80.5" cy="51.5" r="1.4" fill="#ffffff" />
            </g>
            <path d="M 66.5 61.5 Q 70 64.5 70 61.5 Q 70 64.5 73.5 61.5" fill="none" stroke="var(--pet-accent)" stroke-width="1.5" stroke-linecap="round" />
          </g>

          <!-- 表情层 2：开心/洗脸/蹦迪 (^ ^) -->
          <g class="pet-face face-happy">
            <path d="M 52 56 Q 58 49 64 56" fill="none" stroke="var(--pet-accent)" stroke-width="2.4" stroke-linecap="round" filter="url(#petNeonGlow)" />
            <path d="M 76 56 Q 82 49 88 56" fill="none" stroke="var(--pet-accent)" stroke-width="2.4" stroke-linecap="round" filter="url(#petNeonGlow)" />
            <path d="M 66 61.5 Q 70 65.5 74 61.5" fill="none" stroke="var(--pet-accent2)" stroke-width="1.8" stroke-linecap="round" />
          </g>

          <!-- 表情层 3：星星眼（跳跃/大成功/追激光） -->
          <g class="pet-face face-star">
            <polygon points="58,47 60,52 65,53 61,56 62,61 58,58 54,61 55,56 51,53 56,52" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
            <polygon points="82,47 84,52 89,53 85,56 86,61 82,58 78,61 79,56 75,53 80,52" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
            <path d="M 66 61 Q 70 66 74 61" fill="none" stroke="var(--pet-accent)" stroke-width="1.8" stroke-linecap="round" />
          </g>

          <!-- 表情层 4：打盹/伸懒腰 (u_u) -->
          <g class="pet-face face-sleepy">
            <path d="M 52 55 Q 58 59 64 55" fill="none" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" opacity="0.85" />
            <path d="M 76 55 Q 82 59 88 55" fill="none" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" opacity="0.85" />
            <circle cx="70" cy="62" r="2.2" fill="none" stroke="var(--pet-accent)" stroke-width="1.3" opacity="0.7" />
          </g>

          <!-- 表情层 5：摸头呼噜 (>w<) -->
          <g class="pet-face face-purr">
            <path d="M 52 51 L 62 55 L 52 59" fill="none" stroke="var(--pet-accent2)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" filter="url(#petNeonGlow)" />
            <path d="M 88 51 L 78 55 L 88 59" fill="none" stroke="var(--pet-accent2)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" filter="url(#petNeonGlow)" />
            <path d="M 65 61.5 Q 67.5 64.5 70 61.5 Q 72.5 64.5 75 61.5" fill="none" stroke="var(--pet-accent2)" stroke-width="1.8" stroke-linecap="round" />
          </g>

          <!-- 表情层 6：连击晕眩 (@ @) -->
          <g class="pet-face face-dizzy">
            <circle cx="58" cy="54" r="5.2" fill="none" stroke="var(--pet-accent2)" stroke-width="1.8" stroke-dasharray="4 2" />
            <circle cx="58" cy="54" r="2" fill="var(--pet-collar)" />
            <circle cx="82" cy="54" r="5.2" fill="none" stroke="var(--pet-accent2)" stroke-width="1.8" stroke-dasharray="4 2" />
            <circle cx="82" cy="54" r="2" fill="var(--pet-collar)" />
            <path d="M 64 63 Q 67 60 70 63 Q 73 66 76 63" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" stroke-linecap="round" />
          </g>

          <!-- 表情层 7：被拎起惊慌 (O_O) -->
          <g class="pet-face face-panic">
            <circle cx="58" cy="54" r="6" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
            <circle cx="58" cy="54" r="2.2" fill="#060911" />
            <circle cx="82" cy="54" r="6" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
            <circle cx="82" cy="54" r="2.2" fill="#060911" />
            <ellipse cx="70" cy="63" rx="3" ry="2.2" fill="var(--pet-accent2)" />
          </g>

          <!-- 表情层 8：全息扫描瞄准环 -->
          <g class="pet-face face-scan">
            <circle cx="58" cy="54" r="5.5" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" />
            <line x1="58" y1="47" x2="58" y2="61" stroke="var(--pet-accent)" stroke-width="1" />
            <line x1="51" y1="54" x2="65" y2="54" stroke="var(--pet-accent)" stroke-width="1" />
            <circle cx="82" cy="54" r="5.5" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" />
            <line x1="82" y1="47" x2="82" y2="61" stroke="var(--pet-accent)" stroke-width="1" />
            <line x1="75" y1="54" x2="89" y2="54" stroke="var(--pet-accent)" stroke-width="1" />
            <line x1="65" y1="62" x2="75" y2="62" stroke="var(--pet-accent)" stroke-width="1.6" stroke-linecap="round" />
          </g>

          <!-- 表情层 9：黑客敲代码专注眼 -->
          <g class="pet-face face-focus">
            <rect x="52" y="51" width="12" height="5.5" rx="2" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
            <rect x="76" y="51" width="12" height="5.5" rx="2" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
            <line x1="54" y1="53.8" x2="62" y2="53.8" stroke="#060911" stroke-width="1.4" />
            <line x1="78" y1="53.8" x2="86" y2="53.8" stroke="#060911" stroke-width="1.4" />
            <path d="M 66 62 L 70 60.5 L 74 62" fill="none" stroke="var(--pet-accent)" stroke-width="1.5" stroke-linecap="round" />
          </g>

          <!-- 表情层 10：歪头傲娇/好奇 -->
          <g class="pet-face face-smug">
            <path d="M 52 53 L 64 53" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" />
            <ellipse cx="58" cy="56" rx="4.2" ry="3.2" fill="var(--pet-accent)" />
            <circle cx="59" cy="56" r="1.6" fill="#060911" />
            <path d="M 76 53 L 88 53" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" />
            <ellipse cx="82" cy="56" rx="4.2" ry="3.2" fill="var(--pet-accent)" />
            <circle cx="83" cy="56" r="1.6" fill="#060911" />
            <path d="M 66 62 Q 71 64.5 75 61" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" stroke-linecap="round" />
          </g>

          <!-- 道具层：赛博全息耳机（dance 动作激活） -->
          <g class="pet-acc pet-acc-headphones">
            <path d="M 35 50 C 35 20, 105 20, 105 50" fill="none" stroke="var(--pet-accent)" stroke-width="4" stroke-linecap="round" filter="url(#petNeonGlow)" />
            <rect x="29" y="44" width="9" height="19" rx="4" fill="#171d2e" stroke="var(--pet-accent2)" stroke-width="2" />
            <rect x="102" y="44" width="9" height="19" rx="4" fill="#171d2e" stroke="var(--pet-accent2)" stroke-width="2" />
          </g>`;
}

function buildBackBondAccessory(accessoryId) {
  if (accessoryId !== 'wings') return '';
  return `
        <!-- 羁绊配饰：过载光翼（Lv.8 解锁） -->
        <g class="pet-bond-acc pet-bond-wings" data-bond-accessory="wings">
          <g class="pet-wing-left">
            <path d="M 46 82 L 10 56 L 16 74 L 8 82 L 22 90 L 18 99 L 44 96 Z" fill="url(#petWingGrad)" stroke="var(--pet-accent)" stroke-width="1.35" stroke-linejoin="round" filter="url(#petNeonGlow)" />
            <line x1="42" y1="84" x2="15" y2="63" stroke="var(--pet-accent2)" stroke-width="1.2" stroke-opacity="0.85" />
            <line x1="42" y1="90" x2="16" y2="83" stroke="var(--pet-accent)" stroke-width="1.1" stroke-opacity="0.75" />
          </g>
          <g class="pet-wing-right">
            <path d="M 94 82 L 130 56 L 124 74 L 132 82 L 118 90 L 122 99 L 96 96 Z" fill="url(#petWingGrad)" stroke="var(--pet-accent)" stroke-width="1.35" stroke-linejoin="round" filter="url(#petNeonGlow)" />
            <line x1="98" y1="84" x2="125" y2="63" stroke="var(--pet-accent2)" stroke-width="1.2" stroke-opacity="0.85" />
            <line x1="98" y1="90" x2="124" y2="83" stroke="var(--pet-accent)" stroke-width="1.1" stroke-opacity="0.75" />
          </g>
        </g>`;
}

function buildHeadBondAccessory(accessoryId) {
  if (accessoryId === 'goggles') {
    return `
          <!-- 羁绊配饰：赛博护目镜（Lv.2 解锁） -->
          <g class="pet-bond-acc pet-bond-goggles" data-bond-accessory="goggles">
            <path d="M 38 37 Q 70 31 102 37" fill="none" stroke="var(--pet-accent2)" stroke-width="2.6" stroke-linecap="round" />
            <rect x="47" y="27" width="19" height="12" rx="4.5" fill="#0b1322" stroke="var(--pet-accent)" stroke-width="1.7" filter="url(#petNeonGlow)" />
            <rect x="74" y="27" width="19" height="12" rx="4.5" fill="#0b1322" stroke="var(--pet-accent)" stroke-width="1.7" filter="url(#petNeonGlow)" />
            <line x1="66" y1="33" x2="74" y2="33" stroke="var(--pet-collar)" stroke-width="2.2" />
            <line x1="51" y1="31" x2="57" y2="35" stroke="#ffffff" stroke-opacity="0.7" stroke-width="1.3" stroke-linecap="round" />
            <line x1="78" y1="31" x2="84" y2="35" stroke="#ffffff" stroke-opacity="0.7" stroke-width="1.3" stroke-linecap="round" />
          </g>`;
  }
  if (accessoryId === 'halo') {
    return `
          <!-- 羁绊配饰：全息数据光环（Lv.4 解锁） -->
          <g class="pet-bond-acc pet-bond-halo" data-bond-accessory="halo">
            <ellipse cx="70" cy="14" rx="26" ry="5.5" fill="none" stroke="var(--pet-accent)" stroke-width="2.2" filter="url(#petNeonGlow)" />
            <ellipse cx="70" cy="14" rx="20" ry="3.2" fill="none" stroke="var(--pet-collar)" stroke-width="1.2" stroke-dasharray="5 3" opacity="0.9" />
            <polygon points="41,14 44,11.5 47,14 44,16.5" fill="var(--pet-accent2)" />
            <polygon points="93,14 96,11.5 99,14 96,16.5" fill="var(--pet-accent2)" />
          </g>`;
  }
  if (accessoryId === 'crown') {
    return `
          <!-- 羁绊配饰：像素霓虹皇冠（Lv.6 解锁） -->
          <g class="pet-bond-acc pet-bond-crown" data-bond-accessory="crown">
            <path d="M 52 29 L 52 16 L 60 22 L 70 11 L 80 22 L 88 16 L 88 29 Z" fill="rgba(252,238,10,0.22)" stroke="var(--pet-collar)" stroke-width="2" stroke-linejoin="miter" filter="url(#petNeonGlow)" />
            <rect x="54" y="25" width="32" height="3.2" fill="var(--pet-collar)" opacity="0.85" />
            <rect x="68" y="18" width="4" height="4" fill="var(--pet-accent)" />
            <rect x="57" y="20" width="3" height="3" fill="var(--pet-accent2)" />
            <rect x="80" y="20" width="3" height="3" fill="var(--pet-accent2)" />
          </g>`;
  }
  return '';
}

function buildNekoRig(headBondAcc) {
  return `
        <!-- 赛博机械长尾 -->
        <g class="pet-tail-group">
          <path class="pet-tail-path" d="M 38 98 C 14 96, 10 70, 22 58 C 28 52, 34 56, 30 64" fill="none" stroke="#131724" stroke-width="9" stroke-linecap="round" />
          <path class="pet-tail-neon" d="M 38 98 C 14 96, 10 70, 22 58 C 28 52, 34 56, 30 64" fill="none" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" stroke-dasharray="5 4" filter="url(#petNeonGlow)" />
          <circle class="pet-tail-tip" cx="30" cy="63" r="3.4" fill="var(--pet-accent2)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 身体躯干 -->
        <g class="pet-body-group">
          <path class="pet-torso" d="M 42 78 C 40 94, 42 112, 54 114 L 86 114 C 98 112, 100 94, 98 78 C 96 71, 86 68, 70 68 C 54 68, 44 71, 42 78 Z" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.12)" stroke-width="1.3" />
          <path d="M 55 86 L 63 92 L 77 92 L 85 86" fill="none" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1.2" stroke-linecap="round" />
          <path d="M 70 92 L 70 105" fill="none" stroke="var(--pet-accent)" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="2 2" />

          <g class="pet-paw-left">
            <rect x="49" y="106" width="13" height="10" rx="5" fill="#171c2b" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1" />
            <circle cx="55.5" cy="111" r="1.8" fill="var(--pet-accent2)" opacity="0.85" />
          </g>
          <g class="pet-paw-right">
            <rect x="78" y="106" width="13" height="10" rx="5" fill="#171c2b" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1" />
            <circle cx="84.5" cy="111" r="1.8" fill="var(--pet-accent2)" opacity="0.85" />
          </g>

          <ellipse class="pet-hand-left" cx="53" cy="95" rx="6.5" ry="5" fill="#191f30" stroke="var(--pet-accent)" stroke-opacity="0.5" stroke-width="1" />
          <ellipse class="pet-hand-right" cx="87" cy="95" rx="6.5" ry="5" fill="#191f30" stroke="var(--pet-accent)" stroke-opacity="0.5" stroke-width="1" />

          <path d="M 48 74 Q 70 83 92 74" fill="none" stroke="var(--pet-accent)" stroke-width="3.4" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <polygon class="pet-collar-gem" points="70,77 75,83 70,89 65,83" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 头部 -->
        <g class="pet-head-group">
          <g class="pet-ear-left">
            <polygon points="44,44 37,16 62,31" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.16)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="45,40 42,22 57,32" fill="var(--pet-accent2)" opacity="0.78" />
            <line x1="42" y1="22" x2="47" y2="33" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1" />
          </g>
          <g class="pet-ear-right">
            <polygon points="96,44 103,16 78,31" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.16)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="95,40 98,22 83,32" fill="var(--pet-accent)" opacity="0.82" />
            <line x1="98" y1="22" x2="93" y2="33" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1" />
          </g>

          <rect x="37" y="29" width="66" height="48" rx="22" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.18)" stroke-width="1.4" />
          <path d="M 65 34 L 70 39 L 75 34" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" filter="url(#petNeonGlow)" />

          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1.1" />

          <g class="pet-whiskers" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1.2" stroke-linecap="round">
            <line x1="35" y1="53" x2="23" y2="50" />
            <line x1="35" y1="58" x2="22" y2="59" />
            <line x1="105" y1="53" x2="117" y2="50" />
            <line x1="105" y1="58" x2="118" y2="59" />
          </g>
          ${buildSharedFacesAndProps()}
          ${headBondAcc}
        </g>`;
}

function buildShibaRig(headBondAcc) {
  return `
        <!-- 蓬松卷尾 -->
        <g class="pet-tail-group">
          <path d="M 41 96 C 17 97, 11 72, 24 63 C 33 58, 39 67, 32 74 C 28 78, 22 75, 25 70" fill="none" stroke="#3c281e" stroke-width="11" stroke-linecap="round" />
          <path d="M 40 96 C 18 96, 12 72, 24 63 C 33 58, 38 67, 32 73" fill="none" stroke="var(--pet-collar)" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="6 4" filter="url(#petNeonGlow)" />
          <circle cx="26" cy="70" r="3.6" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 赛博柴犬躯干 + 赛博领结 -->
        <g class="pet-body-group">
          <path class="pet-torso" d="M 42 78 C 39 95, 42 112, 55 114 L 85 114 C 98 112, 101 95, 98 78 C 96 71, 86 68, 70 68 C 54 68, 44 71, 42 78 Z" fill="url(#petShibaGrad)" stroke="rgba(255,230,196,0.22)" stroke-width="1.35" />
          <!-- 柴犬全息浅色胸腹毛甲 -->
          <path d="M 54 81 Q 70 77 86 81 L 82 108 Q 70 112 58 108 Z" fill="rgba(255,236,204,0.16)" stroke="var(--pet-accent)" stroke-opacity="0.32" stroke-width="1" />

          <g class="pet-paw-left">
            <rect x="49" y="106" width="13" height="10" rx="5" fill="#2c1f1a" stroke="var(--pet-collar)" stroke-opacity="0.55" stroke-width="1" />
            <circle cx="55.5" cy="111" r="2" fill="var(--pet-accent)" opacity="0.88" />
          </g>
          <g class="pet-paw-right">
            <rect x="78" y="106" width="13" height="10" rx="5" fill="#2c1f1a" stroke="var(--pet-collar)" stroke-opacity="0.55" stroke-width="1" />
            <circle cx="84.5" cy="111" r="2" fill="var(--pet-accent)" opacity="0.88" />
          </g>

          <ellipse class="pet-hand-left" cx="52" cy="95" rx="6.5" ry="5" fill="#35241d" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1" />
          <ellipse class="pet-hand-right" cx="88" cy="95" rx="6.5" ry="5" fill="#35241d" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1" />

          <!-- 赛博霓虹领结 -->
          <path d="M 48 75 Q 70 81 92 75" fill="none" stroke="var(--pet-accent)" stroke-width="2.8" stroke-linecap="round" />
          <polygon points="56,77 67,82 56,88" fill="var(--pet-accent2)" opacity="0.92" filter="url(#petNeonGlow)" />
          <polygon points="84,77 73,82 84,88" fill="var(--pet-accent2)" opacity="0.92" filter="url(#petNeonGlow)" />
          <polygon class="pet-collar-gem" points="70,78 74.5,82.5 70,87 65.5,82.5" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 赛博柴犬头部（立耳 + 颊毛） -->
        <g class="pet-head-group">
          <g class="pet-ear-left">
            <path d="M 42 43 L 36 17 Q 42 15 47 19 L 61 31 Z" fill="url(#petShibaGrad)" stroke="rgba(255,232,200,0.22)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="44,39 41,23 55,32" fill="var(--pet-collar)" opacity="0.72" />
          </g>
          <g class="pet-ear-right">
            <path d="M 98 43 L 104 17 Q 98 15 93 19 L 79 31 Z" fill="url(#petShibaGrad)" stroke="rgba(255,232,200,0.22)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="96,39 99,23 85,32" fill="var(--pet-collar)" opacity="0.72" />
          </g>

          <!-- 柴犬圆润颊部轮廓 -->
          <path d="M 35 53 C 35 36, 48 29, 70 29 C 92 29, 105 36, 105 53 C 107 66, 95 77, 70 77 C 45 77, 33 66, 35 53 Z" fill="url(#petShibaGrad)" stroke="rgba(255,232,200,0.24)" stroke-width="1.4" />
          <!-- 柴犬浅色麻吕眉点 -->
          <ellipse cx="58" cy="36" rx="3.4" ry="2" fill="var(--pet-collar)" opacity="0.82" />
          <ellipse cx="82" cy="36" rx="3.4" ry="2" fill="var(--pet-collar)" opacity="0.82" />
          <!-- 颊侧全息浅毛翼 -->
          <path d="M 37 59 L 44 55 L 44 69 Q 38 66 37 59 Z" fill="rgba(255,236,204,0.18)" />
          <path d="M 103 59 L 96 55 L 96 69 Q 102 66 103 59 Z" fill="rgba(255,236,204,0.18)" />

          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent)" stroke-opacity="0.52" stroke-width="1.15" />
          ${buildSharedFacesAndProps()}
          ${headBondAcc}
        </g>`;
}

function buildDroneRig(headBondAcc) {
  return `
        <!-- 尾部战术遥测天线稳定翼 -->
        <g class="pet-tail-group">
          <path d="M 41 90 L 18 82 L 14 70" fill="none" stroke="#243145" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
          <line x1="14" y1="70" x2="14" y2="54" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <circle cx="14" cy="52" r="3.4" fill="var(--pet-accent2)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 无人机悬浮主底盘 + 底部推进光环 -->
        <g class="pet-body-group">
          <!-- 两侧矢量翼 -->
          <path d="M 42 80 L 17 73 L 22 90 L 42 93 Z" fill="url(#petDroneGrad)" stroke="var(--pet-accent)" stroke-opacity="0.6" stroke-width="1.2" stroke-linejoin="round" />
          <path d="M 98 80 L 123 73 L 118 90 L 98 93 Z" fill="url(#petDroneGrad)" stroke="var(--pet-accent)" stroke-opacity="0.6" stroke-width="1.2" stroke-linejoin="round" />
          <line x1="23" y1="81" x2="38" y2="84" stroke="var(--pet-accent2)" stroke-width="1.4" />
          <line x1="117" y1="81" x2="102" y2="84" stroke="var(--pet-accent2)" stroke-width="1.4" />

          <!-- 核心推进舱体 -->
          <path class="pet-torso" d="M 44 76 L 96 76 L 91 103 L 70 109 L 49 103 Z" fill="url(#petDroneGrad)" stroke="rgba(255,255,255,0.22)" stroke-width="1.35" stroke-linejoin="round" />
          <line x1="53" y1="84" x2="87" y2="84" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1.2" />

          <!-- 底部悬浮推进光环（脚部推进器喷口） -->
          <ellipse cx="70" cy="113" rx="22" ry="4" fill="none" stroke="var(--pet-accent)" stroke-width="2" stroke-dasharray="7 4" filter="url(#petNeonGlow)" />
          <g class="pet-paw-left">
            <polygon points="52,104 60,104 58,113 54,113" fill="var(--pet-accent)" opacity="0.78" filter="url(#petNeonGlow)" />
          </g>
          <g class="pet-paw-right">
            <polygon points="80,104 88,104 86,113 82,113" fill="var(--pet-accent)" opacity="0.78" filter="url(#petNeonGlow)" />
          </g>

          <!-- 战术迷你机械臂垫 -->
          <rect class="pet-hand-left" x="45" y="90" width="12" height="7" rx="3" fill="#1b2638" stroke="var(--pet-accent)" stroke-width="1.1" />
          <rect class="pet-hand-right" x="83" y="90" width="12" height="7" rx="3" fill="#1b2638" stroke="var(--pet-accent)" stroke-width="1.1" />

          <!-- 反应堆核心菱晶 -->
          <polygon class="pet-collar-gem" points="70,88 76,94 70,100 64,94" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 圆弧光学镜头外壳头部 -->
        <g class="pet-head-group">
          <g class="pet-ear-left">
            <path d="M 42 38 L 32 23 L 49 28 Z" fill="url(#petDroneGrad)" stroke="var(--pet-accent)" stroke-width="1.2" stroke-linejoin="round" />
            <circle cx="36" cy="26" r="2" fill="var(--pet-accent2)" />
          </g>
          <g class="pet-ear-right">
            <path d="M 98 38 L 108 23 L 91 28 Z" fill="url(#petDroneGrad)" stroke="var(--pet-accent)" stroke-width="1.2" stroke-linejoin="round" />
            <circle cx="104" cy="26" r="2" fill="var(--pet-accent)" />
          </g>

          <rect x="35" y="29" width="70" height="49" rx="24" fill="url(#petDroneGrad)" stroke="rgba(255,255,255,0.26)" stroke-width="1.5" />
          <!-- 镜头顶环刻度 -->
          <path d="M 55 34 H 85" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" stroke-dasharray="6 4" filter="url(#petNeonGlow)" />
          <rect x="42" y="40" width="56" height="31" rx="15" fill="none" stroke="var(--pet-accent2)" stroke-opacity="0.45" stroke-width="1.2" />
          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent)" stroke-opacity="0.7" stroke-width="1.3" />
          ${buildSharedFacesAndProps()}
          ${headBondAcc}
        </g>`;
}

function buildGhostRig(headBondAcc) {
  return `
        <!-- 悬浮数据尾焰 -->
        <g class="pet-tail-group">
          <path d="M 40 94 C 22 92, 16 78, 22 66" fill="none" stroke="var(--pet-accent)" stroke-width="3" stroke-linecap="round" stroke-dasharray="4 4" filter="url(#petNeonGlow)" />
          <rect x="13" y="61" width="6" height="6" rx="1" fill="var(--pet-accent2)" opacity="0.88" filter="url(#petNeonGlow)" />
          <rect x="21" y="54" width="4.5" height="4.5" rx="1" fill="var(--pet-accent)" opacity="0.8" />
          <rect x="10" y="75" width="4" height="4" rx="1" fill="var(--pet-collar)" opacity="0.75" />
        </g>

        <!-- 锯齿半透明赛博斗篷 -->
        <g class="pet-body-group">
          <path class="pet-torso" d="M 40 72 L 100 72 L 104 108 L 93 100 L 84 111 L 70 101 L 56 111 L 47 100 L 36 108 Z" fill="url(#petGhostGrad)" stroke="var(--pet-accent)" stroke-opacity="0.58" stroke-width="1.35" stroke-linejoin="round" />
          <!-- 像素故障扫描纹 -->
          <rect x="48" y="83" width="16" height="2.4" fill="var(--pet-accent)" opacity="0.5" />
          <rect x="74" y="89" width="18" height="2.4" fill="var(--pet-accent2)" opacity="0.55" />
          <rect x="56" y="95" width="10" height="2.4" fill="var(--pet-collar)" opacity="0.5" />

          <!-- 浮空像素下摆（映射脚部动画） -->
          <g class="pet-paw-left">
            <rect x="49" y="109" width="9" height="6" rx="1.5" fill="var(--pet-accent)" opacity="0.78" filter="url(#petNeonGlow)" />
          </g>
          <g class="pet-paw-right">
            <rect x="82" y="109" width="9" height="6" rx="1.5" fill="var(--pet-accent2)" opacity="0.78" filter="url(#petNeonGlow)" />
          </g>

          <!-- 幽灵悬浮像素小手 -->
          <rect class="pet-hand-left" x="45" y="90" width="10" height="8" rx="4" fill="rgba(43,33,82,0.88)" stroke="var(--pet-accent)" stroke-width="1.15" />
          <rect class="pet-hand-right" x="85" y="90" width="10" height="8" rx="4" fill="rgba(43,33,82,0.88)" stroke="var(--pet-accent2)" stroke-width="1.15" />

          <!-- 故障像素核心挂坠 -->
          <polygon class="pet-collar-gem" points="70,76 75,82 70,88 65,82" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 幽灵兜帽头部 -->
        <g class="pet-head-group">
          <g class="pet-ear-left">
            <rect x="40" y="21" width="9" height="12" rx="2" fill="var(--pet-accent2)" opacity="0.78" filter="url(#petNeonGlow)" />
            <rect x="36" y="17" width="5" height="5" fill="var(--pet-accent)" opacity="0.85" />
          </g>
          <g class="pet-ear-right">
            <rect x="91" y="21" width="9" height="12" rx="2" fill="var(--pet-accent)" opacity="0.78" filter="url(#petNeonGlow)" />
            <rect x="99" y="17" width="5" height="5" fill="var(--pet-accent2)" opacity="0.85" />
          </g>

          <path d="M 36 55 C 36 33, 49 27, 70 27 C 91 27, 104 33, 104 55 L 102 76 L 38 76 Z" fill="url(#petGhostGrad)" stroke="var(--pet-accent)" stroke-opacity="0.62" stroke-width="1.4" />
          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent2)" stroke-opacity="0.62" stroke-width="1.2" />
          ${buildSharedFacesAndProps()}
          ${headBondAcc}
        </g>`;
}

function buildPandaRig(headBondAcc) {
  return `
        <!-- 蓬松霓虹环纹大尾 -->
        <g class="pet-tail-group">
          <path d="M 42 98 C 12 100, 6 70, 20 55 C 27 48, 36 52, 33 61" fill="none" stroke="#3c1e22" stroke-width="14" stroke-linecap="round" />
          <path d="M 32 95 L 25 87" stroke="var(--pet-accent)" stroke-width="3.2" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <path d="M 21 82 L 15 74" stroke="var(--pet-collar)" stroke-width="3.2" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <path d="M 19 66 L 26 60" stroke="var(--pet-accent2)" stroke-width="3.2" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <circle cx="32" cy="58" r="4.2" fill="var(--pet-accent)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 机械红熊猫躯干 -->
        <g class="pet-body-group">
          <path class="pet-torso" d="M 41 78 C 39 95, 42 112, 54 114 L 86 114 C 98 112, 101 95, 99 78 C 97 71, 86 68, 70 68 C 54 68, 43 71, 41 78 Z" fill="url(#petPandaGrad)" stroke="rgba(255,214,200,0.22)" stroke-width="1.35" />
          <!-- 机械胸甲背带 -->
          <path d="M 52 75 L 59 109 M 88 75 L 81 109" stroke="rgba(255,255,255,0.16)" stroke-width="2.4" stroke-linecap="round" />
          <rect x="61" y="92" width="18" height="10" rx="3" fill="#180e14" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1" />

          <g class="pet-paw-left">
            <rect x="48" y="106" width="14" height="10" rx="5" fill="#180e14" stroke="var(--pet-accent2)" stroke-opacity="0.55" stroke-width="1" />
            <circle cx="55" cy="111" r="2" fill="var(--pet-collar)" opacity="0.88" />
          </g>
          <g class="pet-paw-right">
            <rect x="78" y="106" width="14" height="10" rx="5" fill="#180e14" stroke="var(--pet-accent2)" stroke-opacity="0.55" stroke-width="1" />
            <circle cx="85" cy="111" r="2" fill="var(--pet-collar)" opacity="0.88" />
          </g>

          <ellipse class="pet-hand-left" cx="51" cy="95" rx="6.8" ry="5.2" fill="#1c1118" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1" />
          <ellipse class="pet-hand-right" cx="89" cy="95" rx="6.8" ry="5.2" fill="#1c1118" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1" />

          <path d="M 48 75 Q 70 83 92 75" fill="none" stroke="var(--pet-accent2)" stroke-width="3.2" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <polygon class="pet-collar-gem" points="70,77 75,83 70,89 65,83" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 圆耳天线机械红熊猫头部 -->
        <g class="pet-head-group">
          <g class="pet-ear-left">
            <line x1="43" y1="24" x2="39" y2="14" stroke="var(--pet-accent)" stroke-width="1.8" stroke-linecap="round" />
            <circle cx="39" cy="13" r="2.5" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
            <circle cx="46" cy="32" r="10.5" fill="url(#petPandaGrad)" stroke="rgba(255,220,210,0.28)" stroke-width="1.4" />
            <circle cx="46" cy="32" r="5.5" fill="rgba(255,236,220,0.26)" stroke="var(--pet-accent)" stroke-width="1.1" />
          </g>
          <g class="pet-ear-right">
            <line x1="97" y1="24" x2="101" y2="14" stroke="var(--pet-accent)" stroke-width="1.8" stroke-linecap="round" />
            <circle cx="101" cy="13" r="2.5" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
            <circle cx="94" cy="32" r="10.5" fill="url(#petPandaGrad)" stroke="rgba(255,220,210,0.28)" stroke-width="1.4" />
            <circle cx="94" cy="32" r="5.5" fill="rgba(255,236,220,0.26)" stroke="var(--pet-accent2)" stroke-width="1.1" />
          </g>

          <rect x="36" y="29" width="68" height="48" rx="22" fill="url(#petPandaGrad)" stroke="rgba(255,220,210,0.24)" stroke-width="1.4" />
          <!-- 红熊猫白色颊斑与眉点 -->
          <ellipse cx="44" cy="60" rx="5.5" ry="6.5" fill="rgba(255,240,228,0.22)" />
          <ellipse cx="96" cy="60" rx="5.5" ry="6.5" fill="rgba(255,240,228,0.22)" />
          <ellipse cx="59" cy="36" rx="3.2" ry="1.8" fill="rgba(255,240,228,0.65)" />
          <ellipse cx="81" cy="36" rx="3.2" ry="1.8" fill="rgba(255,240,228,0.65)" />

          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent)" stroke-opacity="0.52" stroke-width="1.15" />
          ${buildSharedFacesAndProps()}
          ${headBondAcc}
        </g>`;
}

export function buildPetCharacterSvg(characterId = 'neko', accessoryId = 'none') {
  const charId = normalizeCharacterId(characterId);
  const accId = normalizeAccessoryId(accessoryId);
  const backBondAcc = buildBackBondAccessory(accId);
  const headBondAcc = buildHeadBondAccessory(accId);

  let characterRig = '';
  switch (charId) {
    case 'shiba':
      characterRig = buildShibaRig(headBondAcc);
      break;
    case 'drone':
      characterRig = buildDroneRig(headBondAcc);
      break;
    case 'ghost':
      characterRig = buildGhostRig(headBondAcc);
      break;
    case 'panda':
      characterRig = buildPandaRig(headBondAcc);
      break;
    case 'neko':
    default:
      characterRig = buildNekoRig(headBondAcc);
      break;
  }

  return `
    <svg class="cyber-pet-svg pet-char-${charId}" data-character="${charId}" data-accessory="${accId}" viewBox="0 0 140 132" width="108" height="102" aria-hidden="true">
      ${buildSharedDefs()}

      <!-- 底部全息悬浮影圈 -->
      <ellipse class="pet-shadow" cx="70" cy="122" rx="34" ry="5.5" />

      <!-- 道具层：全息扫描光束（scan 动作激活） -->
      <g class="pet-acc pet-acc-scanbeam">
        <polygon points="88,54 139,34 139,80 88,64" fill="url(#petScanBeamGrad)" />
        <line class="pet-scan-line" x1="90" y1="59" x2="138" y2="57" stroke="var(--pet-accent)" stroke-width="1.6" />
      </g>

      <!-- 道具层：前方激光红点（laser 动作激活） -->
      <g class="pet-acc pet-acc-laser">
        <circle class="pet-laser-halo" cx="126" cy="96" r="8" />
        <circle class="pet-laser-dot" cx="126" cy="96" r="3.2" />
      </g>

      <!-- 主骨架（可独立伸展/跳跃/倾斜） -->
      <g class="pet-rig">
        ${backBondAcc}
        ${characterRig}

        <!-- 道具层：浮空全息迷你键盘终端（hack 动作激活） -->
        <g class="pet-acc pet-acc-terminal">
          <rect x="44" y="88" width="52" height="16" rx="4" fill="rgba(0,240,255,0.16)" stroke="var(--pet-accent)" stroke-width="1.3" filter="url(#petNeonGlow)" />
          <line x1="50" y1="93" x2="66" y2="93" stroke="var(--pet-accent)" stroke-width="1.5" stroke-linecap="round" />
          <line x1="70" y1="93" x2="90" y2="93" stroke="var(--pet-accent2)" stroke-width="1.5" stroke-linecap="round" />
          <line x1="50" y1="99" x2="84" y2="99" stroke="var(--pet-collar)" stroke-width="1.5" stroke-dasharray="4 3" stroke-linecap="round" />
        </g>
      </g>

      <!-- 道具层：睡眠 Zzz（sleep 动作激活） -->
      <g class="pet-acc pet-acc-zzz">
        <text class="pet-zzz-1" x="98" y="34" fill="var(--pet-accent)" font-size="11" font-family="monospace" font-weight="700">z</text>
        <text class="pet-zzz-2" x="108" y="24" fill="var(--pet-accent)" font-size="14" font-family="monospace" font-weight="700">Z</text>
        <text class="pet-zzz-3" x="118" y="14" fill="var(--pet-accent2)" font-size="17" font-family="monospace" font-weight="700">Z</text>
      </g>
    </svg>
  `;
}

export function buildCyberCatSvg() {
  return buildPetCharacterSvg('neko', 'none');
}
