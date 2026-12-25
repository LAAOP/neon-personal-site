/**
 * NEON-NEKO // 原生矢量赛博黑猫 SVG 骨架
 * - 全部件分层分组，支持独立 CSS 骨骼动画、眼球鼠标追踪、10+ 表情瞬切与全息道具挂件
 * - 颜色通过 --pet-accent / --pet-accent-2 / --pet-collar CSS 变量驱动，原生适配双主题与自定义皮肤
 */

export function buildCyberCatSvg() {
  return `
    <svg class="cyber-pet-svg" viewBox="0 0 140 132" width="108" height="102" aria-hidden="true">
      <defs>
        <linearGradient id="petBodyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#222838" />
          <stop offset="55%" stop-color="#121622" />
          <stop offset="100%" stop-color="#090b12" />
        </linearGradient>
        <linearGradient id="petVisorGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0c1322" />
          <stop offset="100%" stop-color="#050811" />
        </linearGradient>
        <linearGradient id="petScanBeamGrad" x1="0" y1="0.5" x2="1" y2="0.5">
          <stop offset="0%" stop-color="var(--pet-accent)" stop-opacity="0.72" />
          <stop offset="100%" stop-color="var(--pet-accent)" stop-opacity="0" />
        </linearGradient>
        <filter id="petNeonGlow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.1" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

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
        <!-- 赛博机械长尾 -->
        <g class="pet-tail-group">
          <path class="pet-tail-path" d="M 38 98 C 14 96, 10 70, 22 58 C 28 52, 34 56, 30 64" fill="none" stroke="#131724" stroke-width="9" stroke-linecap="round" />
          <path class="pet-tail-neon" d="M 38 98 C 14 96, 10 70, 22 58 C 28 52, 34 56, 30 64" fill="none" stroke="var(--pet-accent)" stroke-width="2" stroke-linecap="round" stroke-dasharray="5 4" filter="url(#petNeonGlow)" />
          <circle class="pet-tail-tip" cx="30" cy="63" r="3.4" fill="var(--pet-accent2)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 身体躯干 -->
        <g class="pet-body-group">
          <path class="pet-torso" d="M 42 78 C 40 94, 42 112, 54 114 L 86 114 C 98 112, 100 94, 98 78 C 96 71, 86 68, 70 68 C 54 68, 44 71, 42 78 Z" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.12)" stroke-width="1.3" />
          <!-- 胸口装甲微电路纹 -->
          <path d="M 55 86 L 63 92 L 77 92 L 85 86" fill="none" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1.2" stroke-linecap="round" />
          <path d="M 70 92 L 70 105" fill="none" stroke="var(--pet-accent)" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="2 2" />

          <!-- 左右脚爪（行走/被拎起晃动） -->
          <g class="pet-paw-left">
            <rect x="49" y="106" width="13" height="10" rx="5" fill="#171c2b" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1" />
            <circle cx="55.5" cy="111" r="1.8" fill="var(--pet-accent2)" opacity="0.85" />
          </g>
          <g class="pet-paw-right">
            <rect x="78" y="106" width="13" height="10" rx="5" fill="#171c2b" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1" />
            <circle cx="84.5" cy="111" r="1.8" fill="var(--pet-accent2)" opacity="0.85" />
          </g>

          <!-- 前胸可动双小爪（洗脸/敲代码用） -->
          <ellipse class="pet-hand-left" cx="53" cy="95" rx="6.5" ry="5" fill="#191f30" stroke="var(--pet-accent)" stroke-opacity="0.5" stroke-width="1" />
          <ellipse class="pet-hand-right" cx="87" cy="95" rx="6.5" ry="5" fill="#191f30" stroke="var(--pet-accent)" stroke-opacity="0.5" stroke-width="1" />

          <!-- 霓虹项圈 & 菱形芯片铭牌 -->
          <path d="M 48 74 Q 70 83 92 74" fill="none" stroke="var(--pet-accent)" stroke-width="3.4" stroke-linecap="round" filter="url(#petNeonGlow)" />
          <polygon class="pet-collar-gem" points="70,77 75,83 70,89 65,83" fill="var(--pet-collar)" filter="url(#petNeonGlow)" />
        </g>

        <!-- 头部（支持歪头/呼吸/摸头反馈） -->
        <g class="pet-head-group">
          <!-- 左耳 -->
          <g class="pet-ear-left">
            <polygon points="44,44 37,16 62,31" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.16)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="45,40 42,22 57,32" fill="var(--pet-accent2)" opacity="0.78" />
            <line x1="42" y1="22" x2="47" y2="33" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1" />
          </g>
          <!-- 右耳 -->
          <g class="pet-ear-right">
            <polygon points="96,44 103,16 78,31" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.16)" stroke-width="1.3" stroke-linejoin="round" />
            <polygon points="95,40 98,22 83,32" fill="var(--pet-accent)" opacity="0.82" />
            <line x1="98" y1="22" x2="93" y2="33" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1" />
          </g>

          <!-- 头部外廓 -->
          <rect x="37" y="29" width="66" height="48" rx="22" fill="url(#petBodyGrad)" stroke="rgba(255,255,255,0.18)" stroke-width="1.4" />
          <!-- 额头赛博印记 -->
          <path d="M 65 34 L 70 39 L 75 34" fill="none" stroke="var(--pet-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" filter="url(#petNeonGlow)" />

          <!-- LED 全息面罩屏 -->
          <rect x="44" y="42" width="52" height="27" rx="12" fill="url(#petVisorGrad)" stroke="var(--pet-accent)" stroke-opacity="0.45" stroke-width="1.1" />

          <!-- 脸颊微红（摸头/开心显现） -->
          <ellipse class="pet-blush" cx="50" cy="61" rx="4.5" ry="2.2" fill="var(--pet-accent2)" />
          <ellipse class="pet-blush" cx="90" cy="61" rx="4.5" ry="2.2" fill="var(--pet-accent2)" />

          <!-- 发光赛博胡须 -->
          <g class="pet-whiskers" stroke="var(--pet-accent)" stroke-opacity="0.55" stroke-width="1.2" stroke-linecap="round">
            <line x1="35" y1="53" x2="23" y2="50" />
            <line x1="35" y1="58" x2="22" y2="59" />
            <line x1="105" y1="53" x2="117" y2="50" />
            <line x1="105" y1="58" x2="118" y2="59" />
          </g>

          <!-- 表情层 1：标准猫眼（支持眼球追踪鼠标 + 自动眨眼） -->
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

          <!-- 表情层 9：黑客敲代码专注眼 (>_< / 方块眼) -->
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
          </g>
        </g>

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
