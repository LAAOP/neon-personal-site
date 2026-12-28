import { api, escapeHtml, showToast } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { cyberAudio } from './AudioEngine.js';
import {
  CHARACTER_TEMPLATES,
  computeMemberRankAndTitle,
  getCharacterTemplateById,
  hashSeed,
  pickRandomTemplate,
  pickTemplateBySeed,
} from './CharacterPresets.js';

const USER_RIG_STORAGE_PREFIX = 'neon_char_rig_v2_';
const GUEST_PASS_KEY = 'neon_guest_pass_v2';

/**
 * CharacterHUD — 千人千面 × 8 套风格迥异赛博义体档案舱
 * - 不同注册用户登录自动展示自己的昵称、头像色、签名、真实战绩与动态六维雷达；
 *   新注册且未自定义过的账号按账号 ID 随机分配不重样预设模板；
 * - 支持在 8 套视觉外壳/头像框/微组件截然不同的模板间一键切换或「🎲 随机换装」；
 * - 注册成员可一键切回「站长名片」，游客可一键生成「访客临时赛博通行证」体验千人千面。
 */
export class CharacterHUD {
  constructor(mountEl, deps = {}) {
    this.mountEl = mountEl;
    this.deps = deps || {};
    this.cfg = HOMEPAGE_CONFIG.character;

    this.siteProfile = null;
    this.siteSummary = null;
    this.memberData = null;
    this.liveStats = null;
    this._serverLoaded = false;

    // 'member'（当前登录用户的专属卡）| 'host'（站长名片）| 'guest_pass'（游客随机通行证）
    this.viewPerspective = 'guest_pass';
    this.activeTemplateId = 'arcade-ace';
    this.activeRadarIdx = 0;
    this.pickerExpanded = false;
    this.counterRafs = [];
    this.lastKeeperRoll = null;
  }

  _storageKeyForCurrentPerspective() {
    if (this.viewPerspective === 'member' && this.memberData?.id) {
      return `${USER_RIG_STORAGE_PREFIX}u_${this.memberData.id}`;
    }
    if (this.viewPerspective === 'guest_pass') {
      return `${USER_RIG_STORAGE_PREFIX}guest`;
    }
    return `${USER_RIG_STORAGE_PREFIX}host`;
  }

  _getOrCreateGuestPass(forceNew = false) {
    if (!forceNew) {
      try {
        const raw = localStorage.getItem(GUEST_PASS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.templateId && parsed.callsign) return parsed;
        }
      } catch {
        // ignore
      }
    }
    const tpl = pickRandomTemplate(forceNew ? this.activeTemplateId : '');
    const namePool = tpl.guestNames || ['CYBER_GUEST'];
    const callsign = namePool[Math.floor(Math.random() * namePool.length)];
    const pass = {
      templateId: tpl.id,
      callsign,
      serial: String(Math.floor(1000 + Math.random() * 9000)),
      accent: tpl.accent,
    };
    try {
      localStorage.setItem(GUEST_PASS_KEY, JSON.stringify(pass));
    } catch {
      // ignore
    }
    return pass;
  }

  _resolveTemplateId() {
    const key = this._storageKeyForCurrentPerspective();
    const saved = localStorage.getItem(key);
    if (saved && CHARACTER_TEMPLATES.some((t) => t.id === saved)) {
      return saved;
    }

    // 新注册且从未挑过模板的账号：按用户 ID + 注册时间自动随机分配一套，避免撞脸
    if (this.viewPerspective === 'member' && this.memberData?.id) {
      const picked = pickTemplateBySeed(`user-${this.memberData.id}-${this.memberData.nickname || ''}`);
      return picked.id;
    }

    if (this.viewPerspective === 'guest_pass') {
      return this._getOrCreateGuestPass(false).templateId;
    }

    // 站长名片默认主打游戏感最强的街机王牌，也可随意切换其余 7 套
    return 'arcade-ace';
  }

  _saveTemplateChoice(tplId) {
    this.activeTemplateId = tplId;
    try {
      localStorage.setItem(this._storageKeyForCurrentPerspective(), tplId);
    } catch {
      // ignore
    }
  }

  async refreshFromServer(liveStats = null) {
    if (liveStats) this.liveStats = liveStats;
    try {
      const data = await api('/api/profile/member-card');
      this.siteProfile = data.profile || this.siteProfile;
      this.siteSummary = data.siteSummary || this.siteSummary;
      this.memberData = data.member || null;
    } catch {
      // fallback silently to existing cached data
    }

    // 正式注册成员默认看自己的专属档案；站长看站长档案；未登录或临时免注册游客默认直接展示随机访客卡（不默认显示站长名片）
    const isAdmin = Boolean(this.memberData && this.memberData.role === 'admin');
    const isRegisteredMember = Boolean(this.memberData && !isAdmin && !this.memberData.is_guest);
    const isTempGuest = Boolean(this.memberData && !isAdmin && this.memberData.is_guest);

    if (isAdmin) {
      this.viewPerspective = 'host';
    } else if (isRegisteredMember) {
      if (this.viewPerspective === 'guest_pass' || !this._userManuallySwitchedPerspective) {
        this.viewPerspective = 'member';
      }
    } else if (isTempGuest) {
      if (this.viewPerspective === 'host' || !this._userManuallySwitchedPerspective) {
        this.viewPerspective = 'guest_pass';
      }
    } else {
      this.viewPerspective = 'guest_pass';
    }

    this._serverLoaded = true;
    this.activeTemplateId = this._resolveTemplateId();
    this.render();
    this.animateCounters(this.liveStats);
  }

  _computeDynamicRadar(template) {
    const m = this.viewPerspective === 'member' ? this.memberData : null;
    const s = m?.stats || {};
    const site = this.siteSummary || {};
    const seedNum = hashSeed(
      m ? `u-${m.id}-${template.id}` : this.viewPerspective === 'guest_pass' ? `g-${this._getOrCreateGuestPass().serial}` : `host-${template.id}`
    );

    return template.radar.map((dim, idx) => {
      let bonus = 0;
      if (m && m.role !== 'admin') {
        const boosts = [
          Math.min(14, (s.arcadeScores || 0) * 3 + (s.todosDone || 0) * 2),
          Math.min(14, (s.sparksCount || 0) * 3),
          Math.min(14, (s.trpgRooms || 0) * 6),
          Math.min(14, (s.loungeMessages || 0) * 2),
          Math.min(12, Math.floor((s.focusMinutes || 0) / 25) * 3),
          Math.min(12, (s.arcadeGamesPlayed || 0) * 4),
        ];
        const variance = (((seedNum >> (idx * 3)) & 7) - 3) * 3;
        bonus = boosts[idx % boosts.length] + variance - 10;
      } else if (this.viewPerspective === 'guest_pass') {
        bonus = (((seedNum >> (idx * 3)) & 15) - 7) * 3;
      } else {
        // 站长名片随全站真实体量微调
        const siteBoost = idx === 0 ? Math.min(5, Math.floor((site.gamesCount || 0) / 3)) : idx === 3 ? Math.min(5, Math.floor((site.worksCount || 0) / 4)) : 0;
        bonus = siteBoost;
      }
      const value = Math.max(48, Math.min(99, Math.round(dim.base + bonus)));
      return { ...dim, value };
    });
  }

  _buildAvatarGraphic(template, persona) {
    const initial = escapeHtml((persona.callsign || 'N').slice(0, 1).toUpperCase());
    const accent = escapeHtml(persona.avatarColor || template.accent);

    if (this.viewPerspective === 'host' && this.cfg.avatarUrl) {
      return `<img src="${escapeHtml(this.cfg.avatarUrl)}" alt="${escapeHtml(persona.callsign)}" class="holo-avatar-img" width="112" height="112" decoding="async" />`;
    }

    // 按模板不同渲染 8 种几何赛博徽记/头像框
    switch (template.avatarFrame) {
      case 'crt':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <rect x="10" y="14" width="92" height="84" rx="14" fill="rgba(255,42,109,0.12)" stroke="currentColor" stroke-width="2.4" />
            <rect x="18" y="22" width="76" height="58" rx="8" fill="rgba(0,0,0,0.45)" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.4" />
            <text x="56" y="61" text-anchor="middle" fill="${accent}" font-size="30" font-weight="800" font-family="monospace">${initial}</text>
            <circle cx="28" cy="89" r="3.2" fill="#fcee0a" />
            <circle cx="40" cy="89" r="3.2" fill="#ff2a6d" />
            <rect x="64" y="86" width="24" height="6" rx="3" fill="currentColor" opacity="0.55" />
          </svg>
        `;
      case 'compass':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <circle cx="56" cy="56" r="46" fill="rgba(178,107,255,0.1)" stroke="currentColor" stroke-width="2" />
            <circle cx="56" cy="56" r="36" fill="none" stroke="currentColor" stroke-dasharray="5 4" stroke-opacity="0.6" />
            <polygon points="56,12 64,44 96,56 64,68 56,100 48,68 16,56 48,44" fill="rgba(178,107,255,0.22)" stroke="currentColor" stroke-width="1.4" />
            <text x="56" y="65" text-anchor="middle" fill="${accent}" font-size="28" font-weight="800" font-family="serif">${initial}</text>
          </svg>
        `;
      case 'gallery':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <rect x="12" y="10" width="88" height="92" rx="4" fill="rgba(245,184,65,0.08)" stroke="currentColor" stroke-width="2" />
            <rect x="20" y="18" width="72" height="66" fill="rgba(0,0,0,0.42)" stroke="currentColor" stroke-opacity="0.45" />
            <text x="56" y="61" text-anchor="middle" fill="${accent}" font-size="30" font-weight="700" font-family="Georgia, serif">${initial}</text>
            <line x1="28" y1="93" x2="84" y2="93" stroke="currentColor" stroke-width="2" stroke-opacity="0.7" />
          </svg>
        `;
      case 'crosshair':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <polygon points="24,10 88,10 102,24 102,88 88,102 24,102 10,88 10,24" fill="rgba(252,238,10,0.09)" stroke="currentColor" stroke-width="2.2" />
            <line x1="56" y1="8" x2="56" y2="24" stroke="currentColor" stroke-width="2" />
            <line x1="56" y1="88" x2="56" y2="104" stroke="currentColor" stroke-width="2" />
            <line x1="8" y1="56" x2="24" y2="56" stroke="currentColor" stroke-width="2" />
            <line x1="88" y1="56" x2="104" y2="56" stroke="currentColor" stroke-width="2" />
            <text x="56" y="66" text-anchor="middle" fill="${accent}" font-size="30" font-weight="900" font-family="monospace">${initial}</text>
          </svg>
        `;
      case 'vinyl':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <circle cx="56" cy="56" r="46" fill="#0d111d" stroke="currentColor" stroke-width="2.5" />
            <circle cx="56" cy="56" r="35" fill="none" stroke="currentColor" stroke-opacity="0.3" stroke-width="1.2" />
            <circle cx="56" cy="56" r="24" fill="rgba(255,79,216,0.22)" stroke="currentColor" stroke-width="1.6" />
            <text x="56" y="65" text-anchor="middle" fill="${accent}" font-size="26" font-weight="800" font-family="monospace">${initial}</text>
          </svg>
        `;
      case 'visor':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <circle cx="56" cy="56" r="44" fill="rgba(56,189,248,0.09)" stroke="currentColor" stroke-width="2" />
            <ellipse cx="56" cy="56" rx="49" ry="18" fill="none" stroke="currentColor" stroke-opacity="0.48" transform="rotate(-24 56 56)" />
            <rect x="26" y="37" width="60" height="38" rx="18" fill="rgba(8,14,28,0.75)" stroke="currentColor" stroke-width="1.8" />
            <text x="56" y="65" text-anchor="middle" fill="${accent}" font-size="26" font-weight="800" font-family="monospace">${initial}</text>
          </svg>
        `;
      case 'blade':
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <polygon points="16,24 96,10 102,86 18,100" fill="rgba(255,51,85,0.12)" stroke="currentColor" stroke-width="2.2" />
            <line x1="12" y1="92" x2="100" y2="20" stroke="currentColor" stroke-opacity="0.5" stroke-width="1.5" />
            <text x="56" y="66" text-anchor="middle" fill="${accent}" font-size="30" font-weight="900" font-family="monospace">${initial}</text>
          </svg>
        `;
      default:
        // hex netrunner
        return `
          <svg viewBox="0 0 112 112" class="holo-avatar-svg" aria-hidden="true">
            <polygon points="56,8 98,30 98,82 56,104 14,82 14,30" fill="rgba(0,240,255,0.09)" stroke="currentColor" stroke-width="2.2" />
            <polygon points="56,18 88,36 88,76 56,94 24,76 24,36" fill="none" stroke="currentColor" stroke-opacity="0.38" stroke-dasharray="6 4" />
            <text x="56" y="66" text-anchor="middle" fill="${accent}" font-size="30" font-weight="800" font-family="monospace">${initial}</text>
          </svg>
        `;
    }
  }

  _polarPoint(cx, cy, radius, idx, total = 6) {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / total;
    return {
      x: Number((cx + radius * Math.cos(angle)).toFixed(2)),
      y: Number((cy + radius * Math.sin(angle)).toFixed(2)),
    };
  }

  _buildRadarSvg(dims) {
    const cx = 160;
    const cy = 114;
    const maxR = 70;

    const ringsHtml = [0.25, 0.5, 0.75, 1]
      .map((scale) => {
        const pts = dims
          .map((_, i) => {
            const p = this._polarPoint(cx, cy, maxR * scale, i, dims.length);
            return `${p.x},${p.y}`;
          })
          .join(' ');
        return `<polygon points="${pts}" class="radar-grid-ring ${scale === 1 ? 'outer' : ''}" />`;
      })
      .join('');

    const spokesHtml = dims
      .map((_, i) => {
        const p = this._polarPoint(cx, cy, maxR, i, dims.length);
        return `<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" class="radar-spoke" />`;
      })
      .join('');

    const dataPoints = dims.map((d, i) => {
      const ratio = Math.max(0.12, Math.min(1, d.value / 100));
      return this._polarPoint(cx, cy, maxR * ratio, i, dims.length);
    });
    const polyPts = dataPoints.map((p) => `${p.x},${p.y}`).join(' ');

    const labelsHtml = dims
      .map((d, i) => {
        const lp = this._polarPoint(cx, cy, maxR + 24, i, dims.length);
        const anchor = lp.x < cx - 12 ? 'end' : lp.x > cx + 12 ? 'start' : 'middle';
        return `<text x="${lp.x}" y="${lp.y + 4}" text-anchor="${anchor}" class="radar-axis-label ${i === this.activeRadarIdx ? 'active' : ''}" data-radar-label="${i}">${escapeHtml(d.label)}</text>`;
      })
      .join('');

    const verticesHtml = dataPoints
      .map(
        (p, i) => `
        <g class="radar-vertex ${i === this.activeRadarIdx ? 'active' : ''}" data-radar-idx="${i}" tabindex="0" role="button" aria-label="${escapeHtml(dims[i].label)} ${dims[i].value}">
          <circle cx="${p.x}" cy="${p.y}" r="14" fill="transparent" />
          <circle cx="${p.x}" cy="${p.y}" r="7" class="radar-vertex-halo" />
          <circle cx="${p.x}" cy="${p.y}" r="3.6" class="radar-vertex-dot" />
        </g>
      `
      )
      .join('');

    return `
      <svg viewBox="0 0 320 228" class="cyber-radar-svg" role="img" aria-label="六维赛博能力雷达图">
        ${ringsHtml}
        ${spokesHtml}
        <polygon points="${polyPts}" class="radar-data-poly" />
        ${labelsHtml}
        ${verticesHtml}
      </svg>
    `;
  }

  /**
   * 8 套模板各自独有的「专属特征微组件」（让每套面板不仅换皮，结构与玩法都不同）
   */
  _buildTemplateSignatureWidget(template) {
    const site = this.siteSummary || {};
    const mStats = this.viewPerspective === 'member' ? this.memberData?.stats || {} : null;

    switch (template.widgetType) {
      case 'arcade': {
        const plays = mStats ? mStats.arcadeScores || 0 : site.totalGamePlays || 0;
        const best = mStats ? mStats.arcadeBestScore || 0 : site.gamesCount || 0;
        return `
          <div class="char-sig-widget sig-arcade">
            <div class="char-sig-head">
              <span>🕹 ARCADE_LOADOUT // 街机战备</span>
              <strong>${mStats ? `最高分 ${best}` : `${best} 款可玩`}</strong>
            </div>
            <div class="char-sig-row">
              <span class="char-sig-metric">${mStats ? `我的上榜 ${plays} 次` : `全站热度 ${plays} 局`}</span>
              <button class="btn btn-sm btn-ghost-accent" type="button" data-char-sig-act="random-game">🎲 立刻随机开局</button>
            </div>
          </div>
        `;
      }
      case 'keeper': {
        const sanVal = 78 + (hashSeed(this.memberData?.nickname || 'kp') % 20);
        const rollStr = this.lastKeeperRoll !== null ? `上次检定：1D20 = ${this.lastKeeperRoll}` : '命运骰已就绪';
        return `
          <div class="char-sig-widget sig-keeper">
            <div class="char-sig-head">
              <span>🎲 MYTHOS_SAN // 守秘理智条</span>
              <strong>SAN ${sanVal} / 99</strong>
            </div>
            <div class="char-sig-bar"><i style="width:${sanVal}%;"></i></div>
            <div class="char-sig-row">
              <span class="char-sig-metric" id="charKeeperRollOut">${rollStr}</span>
              <button class="btn btn-sm btn-ghost-accent" type="button" data-char-sig-act="roll-d20">🎲 掷 1D20</button>
            </div>
          </div>
        `;
      }
      case 'atelier': {
        const wk = site.worksByKind || { image: 0, video: 0, model: 0, audio: 0, script: 0 };
        const total = Math.max(1, site.worksCount || 1);
        const segs = [
          { k: '图', n: wk.image, c: '#00f0ff' },
          { k: '视', n: wk.video, c: '#ff2a6d' },
          { k: '3D', n: wk.model, c: '#00ff9d' },
          { k: '音', n: wk.audio, c: '#fcee0a' },
          { k: '剧', n: wk.script, c: '#b26bff' },
        ];
        return `
          <div class="char-sig-widget sig-atelier">
            <div class="char-sig-head">
              <span>🎨 ATELIER_MIX // 造物媒介光谱</span>
              <strong>${site.worksCount || 0} 件馆藏</strong>
            </div>
            <div class="char-atelier-bar">
              ${segs.map((s) => `<i style="width:${Math.max(8, Math.round((s.n / total) * 100))}%;background:${s.c};" title="${s.k}: ${s.n}"></i>`).join('')}
            </div>
            <div class="char-sig-row">
              <span class="char-sig-metric">${segs.map((s) => `${s.k}${s.n}`).join(' · ')}</span>
              <button class="btn btn-sm btn-ghost" type="button" data-char-sig-act="go-works">逛美术馆 →</button>
            </div>
          </div>
        `;
      }
      case 'mecha': {
        const syncPct = Math.min(99.8, (88.4 + ((mStats?.todosDone || site.gamesCount || 4) * 1.1)).toFixed(1));
        return `
          <div class="char-sig-widget sig-mecha">
            <div class="char-sig-head">
              <span>🤖 NEURAL_SYNC // 机甲同步率</span>
              <strong>${syncPct}%</strong>
            </div>
            <div class="char-sig-bar is-warn"><i style="width:${syncPct}%;"></i></div>
            <div class="char-sig-row">
              <span class="char-sig-metric">反应堆温度：OPTIMAL</span>
              <button class="btn btn-sm btn-ghost" type="button" data-char-sig-act="go-arcade">出击大厅 →</button>
            </div>
          </div>
        `;
      }
      case 'synth': {
        return `
          <div class="char-sig-widget sig-synth">
            <div class="char-sig-head">
              <span>🎧 NIGHTWAVE // 频率调音台</span>
              <strong>108.9 MHz</strong>
            </div>
            <div class="char-eq-bars" aria-hidden="true">
              <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            </div>
            <div class="char-sig-row">
              <span class="char-sig-metric">Web Audio 零外链合成器</span>
              <button class="btn btn-sm btn-ghost-accent" type="button" data-char-sig-act="cycle-music">📻 切换音景</button>
            </div>
          </div>
        `;
      }
      case 'orbit': {
        return `
          <div class="char-sig-widget sig-orbit">
            <div class="char-sig-head">
              <span>🌌 STAR_CHART // 轨道探索坐标</span>
              <strong>OSS ${site.ossCount || 0} 库</strong>
            </div>
            <div class="char-sig-row">
              <span class="char-sig-metric">当前星域：NEON-SOL-09</span>
              <button class="btn btn-sm btn-ghost" type="button" data-char-sig-act="go-oss">探索开源 →</button>
            </div>
          </div>
        `;
      }
      case 'ronin': {
        const streak = mStats ? Math.max(1, (mStats.todosDone || 0) + (mStats.arcadeScores || 0)) : Math.max(7, site.gamesCount || 7);
        return `
          <div class="char-sig-widget sig-ronin">
            <div class="char-sig-head">
              <span>⚔️ BLADE_STREAK // 锋刃连胜槽</span>
              <strong>${streak} CHAIN</strong>
            </div>
            <div class="char-sig-bar is-blade"><i style="width:${Math.min(100, streak * 12)}%;"></i></div>
            <div class="char-sig-row">
              <span class="char-sig-metric">黑墙协议：ARMS READY</span>
              <button class="btn btn-sm btn-ghost-accent" type="button" data-char-sig-act="random-game">⚔️ 挑战街机</button>
            </div>
          </div>
        `;
      }
      default: {
        const done = mStats ? mStats.todosDone || 0 : site.worksCount || 0;
        const total = mStats ? Math.max(1, mStats.todosTotal || 1) : Math.max(1, (site.worksCount || 0) + (site.gamesCount || 0));
        const pct = Math.min(100, Math.round((done / total) * 100));
        return `
          <div class="char-sig-widget sig-netrunner">
            <div class="char-sig-head">
              <span>⚡ ICE_DECK // 神经吞吐率</span>
              <strong>${pct}% SYNC</strong>
            </div>
            <div class="char-sig-bar"><i style="width:${Math.max(18, pct)}%;"></i></div>
            <div class="char-sig-row">
              <span class="char-sig-metric">${mStats ? `已完成 ${done} 项待办` : `${site.gamesCount || 0} 游戏 · ${site.ossCount || 0} 开源`}</span>
              <button class="btn btn-sm btn-ghost" type="button" data-char-sig-act="go-todos">进入工作台 →</button>
            </div>
          </div>
        `;
      }
    }
  }

  _buildPersonaModel(template) {
    const sp = this.siteProfile || {};
    const site = this.siteSummary || {};

    if (this.viewPerspective === 'member' && this.memberData) {
      const m = this.memberData;
      const rank = computeMemberRankAndTitle(m, template);
      const s = m.stats || {};
      return {
        isOwnMemberCard: true,
        callsign: m.nickname || 'CYBER_MEMBER',
        title: rank.autoTitle,
        bio: m.bio?.trim() || template.defaultBio,
        avatarColor: m.avatar_color || template.accent,
        roleLabel: m.role === 'admin' ? 'ROOT ADMIN' : m.is_guest ? 'GUEST' : `LV.${rank.level} 成员`,
        badges: [
          { key: 'RANK', value: `LV.${rank.level}` },
          ...template.tags,
        ],
        milestones: [
          { id: 'm_arcade', label: '街机上榜', target: s.arcadeScores || 0, suffix: ' 次' },
          { id: 'm_trpg', label: '参演跑团', target: s.trpgRooms || 0, suffix: ' 局' },
          { id: 'm_sparks', label: '我的灵感', target: s.sparksCount || 0, suffix: ' 条' },
          { id: 'm_todos', label: '完成待办', target: s.todosDone || 0, suffix: ' 项' },
        ],
      };
    }

    if (this.viewPerspective === 'guest_pass') {
      const pass = this._getOrCreateGuestPass(false);
      return {
        isGuestPass: true,
        callsign: pass.callsign,
        title: template.defaultTitle,
        bio: `${template.defaultBio}（访客随机身份卡 #${pass.serial}，登录后绑定你的真实战绩！）`,
        avatarColor: template.accent,
        roleLabel: `GUEST #${pass.serial}`,
        badges: [
          { key: 'PASS', value: `#${pass.serial}` },
          ...template.tags,
        ],
        milestones: [
          { id: 'g_games', label: '可玩街机', target: site.gamesCount || 8, suffix: ' 款' },
          { id: 'g_works', label: '馆藏造物', target: site.worksCount || 14, suffix: ' 件' },
          { id: 'g_rooms', label: '联机跑团', target: site.roomsCount || 2, suffix: ' 桌' },
          { id: 'g_oss', label: '开源兵器', target: site.ossCount || 16, suffix: ' 库' },
        ],
      };
    }

    // 站长名片（默认展示真实站点数据 + 站长资料）
    const hostName = sp.display_name && sp.display_name !== 'CYBER_HOST' ? sp.display_name : this.cfg.callsign;
    const hostTagline = sp.tagline && sp.display_name !== 'CYBER_HOST' ? sp.tagline : template.defaultTitle;
    const hostBio = sp.bio && sp.display_name !== 'CYBER_HOST' ? sp.bio : template.defaultBio;

    return {
      isHostCard: true,
      callsign: hostName,
      title: hostTagline,
      bio: hostBio,
      avatarColor: template.accent,
      roleLabel: 'HOST // ARCHITECT',
      badges: [
        { key: 'HOST', value: hostName },
        ...template.tags,
      ],
      milestones: [
        { id: 's_games', label: '霓虹街机', target: site.gamesCount || 0, suffix: ' 款' },
        { id: 's_works', label: '数字造物', target: site.worksCount || 0, suffix: ' 件' },
        { id: 's_rooms', label: '跑团战局', target: site.roomsCount || 0, suffix: ' 桌' },
        { id: 's_oss', label: '开源精选', target: site.ossCount || 0, suffix: ' 库' },
      ],
    };
  }

  mount() {
    if (!this.mountEl) return this;
    this.activeTemplateId = this._resolveTemplateId();
    this.render();
    this.animateCounters();
    return this;
  }

  render() {
    if (!this.mountEl) return;
    const template = getCharacterTemplateById(this.activeTemplateId);
    const persona = this._buildPersonaModel(template);
    const dims = this._computeDynamicRadar(template);
    if (this.activeRadarIdx >= dims.length) this.activeRadarIdx = 0;
    const activeDim = dims[this.activeRadarIdx];

    const avatarInner = this._buildAvatarGraphic(template, persona);
    const isAdmin = this.memberData?.role === 'admin';
    const isRegisteredMember = Boolean(this.memberData && !isAdmin && !this.memberData.is_guest);
    const isTempGuest = Boolean(this.memberData && !isAdmin && this.memberData.is_guest);

    const perspectiveBarHtml = isRegisteredMember
      ? `
        <div class="char-perspective-tabs" role="tablist" aria-label="人物卡片视角">
          <button class="char-persp-btn ${this.viewPerspective === 'member' ? 'active' : ''}" type="button" data-char-persp="member">👤 我的档案</button>
          <button class="char-persp-btn ${this.viewPerspective === 'host' ? 'active' : ''}" type="button" data-char-persp="host">👑 站长名片</button>
        </div>
      `
      : isTempGuest
        ? `
          <div class="char-perspective-tabs" role="tablist" aria-label="人物卡片视角">
            <button class="char-persp-btn ${this.viewPerspective === 'guest_pass' ? 'active' : ''}" type="button" data-char-persp="guest_pass">🎟 随机访客卡</button>
            <button class="char-persp-btn ${this.viewPerspective === 'member' ? 'active' : ''}" type="button" data-char-persp="member">👤 访客档案</button>
          </div>
        `
        : !this.memberData
          ? `
            <div class="char-perspective-tabs">
              <span class="char-persp-admin-tag">🎟 随机访客卡</span>
            </div>
          `
          : `
            <div class="char-perspective-tabs">
              <span class="char-persp-admin-tag">👑 ROOT 站长档案</span>
            </div>
          `;

    this.mountEl.innerHTML = `
      <div class="deck-card char-hud-panel ${template.shellClass}" style="--char-accent:${escapeHtml(template.accent)};--char-accent2:${escapeHtml(template.accent2)};">
        <div class="char-shell-bg-fx" aria-hidden="true"></div>
        <div class="char-top-chrome">
          ${perspectiveBarHtml}
          <div class="char-rig-actions">
            <button class="char-mini-btn" type="button" data-char-random-rig title="随机切换一套预设义体模板">🎲 随机</button>
            <button class="char-mini-btn ${this.pickerExpanded ? 'active' : ''}" type="button" data-char-toggle-picker title="展开 / 收起 8 套预设模板">🎨 模板(${CHARACTER_TEMPLATES.length})</button>
          </div>
        </div>

        <!-- 8 套预设风格模板快速切换条 -->
        <div class="char-template-strip ${this.pickerExpanded ? 'is-expanded' : ''}" id="charTemplateStrip" role="listbox" aria-label="选择赛博角色面板模板">
          ${CHARACTER_TEMPLATES.map(
            (t) => `
              <button
                class="char-tpl-pill ${t.id === template.id ? 'active' : ''}"
                type="button"
                role="option"
                aria-selected="${t.id === template.id}"
                data-char-tpl="${escapeHtml(t.id)}"
                style="--tpl-c:${escapeHtml(t.accent)};"
                title="${escapeHtml(`${t.name} · ${t.defaultTitle}`)}"
              >
                <span>${t.icon}</span>
                <span>${escapeHtml(t.shortName)}</span>
              </button>
            `
          ).join('')}
        </div>

        <div class="char-rig-code-row">
          <span class="char-rig-code">${escapeHtml(template.code)}</span>
          <span class="char-role-pill">${escapeHtml(persona.roleLabel)}</span>
        </div>

        <!-- 1. 专属几何全息头像与代号信息 -->
        <div class="char-avatar-row">
          <div class="holo-avatar-stage avatar-frame-${escapeHtml(template.avatarFrame)}" id="holoAvatarStage" title="悬停触发全息色差故障扫描">
            <div class="holo-layer base">${avatarInner}</div>
            <div class="holo-layer glitch-r" aria-hidden="true">${avatarInner}</div>
            <div class="holo-layer glitch-c" aria-hidden="true">${avatarInner}</div>
            <div class="holo-laser-beam" aria-hidden="true"></div>
          </div>

          <div class="char-id-meta">
            <div class="char-callsign-row">
              <h1 class="char-callsign" id="profileName">${escapeHtml(persona.callsign)}</h1>
              ${
                this.viewPerspective === 'host'
                  ? `
                    <button class="live-status-pill open-live-status-trigger" type="button" title="${isAdmin ? '点击广播站长实时状态' : '站长实时在线状态'}">
                      <span class="live-status-dot live-status-dot-target" style="background:${escapeHtml(this.siteProfile?.status_color || '#00ff9d')};box-shadow:0 0 8px ${escapeHtml(this.siteProfile?.status_color || '#00ff9d')};"></span>
                      <span class="live-status-text-target">${escapeHtml(`${this.siteProfile?.status_emoji || '⚡'} ${this.siteProfile?.status_text || 'ONLINE'}`)}</span>
                    </button>
                  `
                  : ''
              }
            </div>
            <p class="char-role-sub" id="profileTagline">${escapeHtml(persona.title)}</p>
            <div class="char-badge-strip">
              ${persona.badges
                .map(
                  (b) =>
                    `<span class="cyber-tag-chip"><em>${escapeHtml(b.key)}:</em> ${escapeHtml(b.value)}</span>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <p class="char-bio-copy" id="profileBio">${escapeHtml(persona.bio)}</p>
        ${this.viewPerspective === 'host' ? `<div id="profileMetaPills" class="meta-pills-row">${this._buildHostMetaPillsHtml()}</div>` : ''}

        <!-- 2. 本模板独有的特征微组件 -->
        ${this._buildTemplateSignatureWidget(template)}

        <!-- 3. 动态六维能力雷达图（按模板+个人数据实时生成） -->
        <div class="hud-sub-header">
          <span>NEURAL_MATRIX // 六维义体雷达</span>
          <span class="hud-sub-hint">HOVER VERTEX</span>
        </div>

        <div class="radar-stage-wrap">
          ${this._buildRadarSvg(dims)}
          <div class="radar-quip-box" id="radarQuipBox" data-pet-avoid="1">
            <div class="radar-quip-head">
              <strong id="radarActiveName">${escapeHtml(activeDim.label)}</strong>
              <span class="radar-score-pill" id="radarActiveScore">${activeDim.value} / 100</span>
            </div>
            <p id="radarActiveQuip">${escapeHtml(activeDim.quip)}</p>
          </div>
        </div>

        <!-- 4. 真实数据里程碑计数器（数据返回前展示骨架条而非 0） -->
        <div class="milestone-grid" id="hudMilestoneGrid" data-pet-avoid="1">
          ${persona.milestones
            .map(
              (m) => `
              <div class="milestone-cell">
                <span class="milestone-label">${escapeHtml(m.label)}</span>
                <strong class="milestone-num ${this._serverLoaded ? '' : 'is-skeleton'}" data-ms-id="${escapeHtml(m.id)}" data-ms-target="${m.target}" data-ms-suffix="${escapeHtml(m.suffix)}">${
                  this._serverLoaded
                    ? `${m.target}${escapeHtml(m.suffix)}`
                    : '<span class="skeleton-bar sk-ms-num" aria-label="加载中"></span>'
                }</strong>
              </div>
            `
            )
            .join('')}
        </div>

        <!-- 5. 身份专属底栏操作 -->
        <div class="char-card-footer">
          ${
            this.viewPerspective === 'guest_pass'
              ? `
                <button class="btn btn-sm btn-ghost" type="button" data-char-reroll-guest>🎲 再抽一张访客卡</button>
                <button class="btn btn-sm btn-ghost-accent" type="button" data-open-auth>注册 / 登录永久保存 →</button>
              `
              : this.memberData
                ? `
                  <button class="btn btn-sm btn-ghost" type="button" data-char-open-account>✎ 编辑我的昵称 / 签名 / 头像色</button>
                `
                : `
                  <button class="btn btn-sm btn-ghost-accent" type="button" data-open-auth>🚀 登录解锁你的专属人物面板</button>
                `
          }
        </div>
      </div>
    `;

    this._bindEvents(dims);
  }

  _buildHostMetaPillsHtml() {
    const p = this.siteProfile;
    if (!p) return '';
    const pills = [];
    if (p.location) pills.push(`<span class="badge">📍 ${escapeHtml(p.location)}</span>`);
    if (p.email && p.email !== 'hello@example.com') {
      pills.push(`<a class="badge" href="mailto:${escapeHtml(p.email)}">✉ ${escapeHtml(p.email)}</a>`);
    }
    if (p.github_url && p.github_url !== 'https://github.com') {
      pills.push(`<a class="badge badge-primary" href="${escapeHtml(p.github_url)}" target="_blank" rel="noopener">↗ GITHUB / 主页</a>`);
    }
    return pills.join('');
  }

  _bindEvents(dims) {
    const activateVertex = (idx) => {
      const dim = dims[idx];
      if (!dim) return;
      if (this.activeRadarIdx !== idx) {
        this.activeRadarIdx = idx;
        cyberAudio.playHover();
      }
      this.mountEl.querySelectorAll('.radar-vertex').forEach((el, i) => {
        el.classList.toggle('active', i === idx);
      });
      this.mountEl.querySelectorAll('[data-radar-label]').forEach((el, i) => {
        el.classList.toggle('active', i === idx);
      });
      const nameEl = this.mountEl.querySelector('#radarActiveName');
      const scoreEl = this.mountEl.querySelector('#radarActiveScore');
      const quipEl = this.mountEl.querySelector('#radarActiveQuip');
      if (nameEl) nameEl.textContent = dim.label;
      if (scoreEl) scoreEl.textContent = `${dim.value} / 100`;
      if (quipEl) quipEl.textContent = dim.quip;
    };

    this.mountEl.querySelectorAll('.radar-vertex').forEach((v) => {
      const idx = Number(v.dataset.radarIdx);
      v.addEventListener('mouseenter', () => activateVertex(idx));
      v.addEventListener('focus', () => activateVertex(idx));
      v.addEventListener('click', () => activateVertex(idx));
    });

    this.mountEl.querySelectorAll('[data-char-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.charTpl;
        if (!nextId || nextId === this.activeTemplateId) return;
        cyberAudio.playHover();
        this._saveTemplateChoice(nextId);
        this.activeRadarIdx = 0;
        this.render();
      });
    });

    this.mountEl.querySelector('[data-char-random-rig]')?.addEventListener('click', () => {
      cyberAudio.playHover();
      const next = pickRandomTemplate(this.activeTemplateId);
      this._saveTemplateChoice(next.id);
      this.activeRadarIdx = 0;
      this.render();
      showToast(`🎲 已切换为「${next.icon} ${next.name}」赛博义体模板`, 'ok');
    });

    this.mountEl.querySelector('[data-char-toggle-picker]')?.addEventListener('click', () => {
      this.pickerExpanded = !this.pickerExpanded;
      this.mountEl.querySelector('#charTemplateStrip')?.classList.toggle('is-expanded', this.pickerExpanded);
      this.mountEl.querySelector('[data-char-toggle-picker]')?.classList.toggle('active', this.pickerExpanded);
    });

    this.mountEl.querySelectorAll('[data-char-persp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.charPersp;
        if (!next || next === this.viewPerspective) return;
        this._userManuallySwitchedPerspective = true;
        this.viewPerspective = next;
        this.activeTemplateId = this._resolveTemplateId();
        this.activeRadarIdx = 0;
        this.render();
      });
    });

    this.mountEl.querySelector('[data-char-reroll-guest]')?.addEventListener('click', () => {
      const nextPass = this._getOrCreateGuestPass(true);
      this._saveTemplateChoice(nextPass.templateId);
      this.activeRadarIdx = 0;
      this.render();
    });

    this.mountEl.querySelector('[data-char-open-account]')?.addEventListener('click', () => {
      this.deps.onOpenAccount?.();
    });

    this.mountEl.querySelectorAll('[data-char-sig-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.charSigAct;
        if (act === 'random-game') {
          this.deps.onLaunchRandomGame?.();
        } else if (act === 'go-arcade') {
          this.deps.onNavigate?.('arcade');
        } else if (act === 'go-works') {
          this.deps.onNavigate?.('works');
        } else if (act === 'go-oss') {
          this.deps.onNavigate?.('oss');
        } else if (act === 'go-todos') {
          this.deps.onNavigate?.('todos');
        } else if (act === 'cycle-music') {
          await this.deps.onCycleAmbient?.();
        } else if (act === 'roll-d20') {
          const roll = Math.floor(Math.random() * 20) + 1;
          this.lastKeeperRoll = roll;
          const out = this.mountEl.querySelector('#charKeeperRollOut');
          if (out) out.textContent = `上次检定：1D20 = ${roll}${roll === 20 ? ' ✨大成功' : roll === 1 ? ' 💀大失败' : ''}`;
          showToast(`🎲 守秘人命运检定：1D20 = ${roll}`, roll === 1 ? 'err' : 'ok');
        }
      });
    });
  }

  animateCounters(liveStats = null) {
    if (liveStats) this.liveStats = liveStats;
    this._cancelCounterRafs();
    if (!this.mountEl) return;

    const els = this.mountEl.querySelectorAll('.milestone-num');
    const duration = 900;

    els.forEach((el) => {
      const target = Number(el.dataset.msTarget) || 0;
      const suffix = el.dataset.msSuffix || '';
      const start = performance.now();
      const step = (now) => {
        const elapsed = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - elapsed, 4);
        const current = Math.round(target * eased);
        el.textContent = `${current.toLocaleString('en-US')}${suffix}`;
        if (elapsed < 1) {
          const raf = requestAnimationFrame(step);
          this.counterRafs.push(raf);
        }
      };
      const raf = requestAnimationFrame(step);
      this.counterRafs.push(raf);
    });
  }

  _cancelCounterRafs() {
    for (const id of this.counterRafs) cancelAnimationFrame(id);
    this.counterRafs = [];
  }

  destroy() {
    this._cancelCounterRafs();
  }
}
