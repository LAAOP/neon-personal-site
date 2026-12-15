import { escapeHtml } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { cyberAudio } from './AudioEngine.js';

/**
 * CharacterHUD — 左侧赛博角色义体 HUD 面板
 * 包含：
 * 1. 全息激光扫描 + 悬停 RGB 色差故障分离（Glitch）头像区与身份徽章
 * 2. 交互式 SVG 六维能力雷达图（悬停顶点高亮数值与极客吐槽）
 * 3. 霓虹滚动递增里程碑计数器
 */
export class CharacterHUD {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.cfg = HOMEPAGE_CONFIG.character;
    this.activeRadarIdx = 0;
    this.counterRafs = [];
  }

  _buildHoloAvatarInner(avatarUrl) {
    if (avatarUrl) {
      const safe = escapeHtml(avatarUrl);
      return `<img src="${safe}" alt="${escapeHtml(this.cfg.callsign)}" class="holo-avatar-img" />`;
    }
    // 内置赛博几何全息战术面甲矢量图
    return `
      <svg viewBox="0 0 120 120" class="holo-avatar-svg" aria-hidden="true">
        <polygon points="60,8 104,32 104,88 60,112 16,88 16,32" fill="rgba(0,243,255,0.07)" stroke="currentColor" stroke-width="2" />
        <polygon points="60,18 94,37 94,83 60,102 26,83 26,37" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-dasharray="6 4" />
        <path d="M36 52 L60 40 L84 52 L78 76 L60 88 L42 76 Z" fill="rgba(0,243,255,0.14)" stroke="currentColor" stroke-width="1.8" />
        <polygon points="38,53 82,53 76,63 44,63" fill="currentColor" fill-opacity="0.85" />
        <line x1="60" y1="22" x2="60" y2="38" stroke="currentColor" stroke-width="1.6" />
        <line x1="24" y1="60" x2="36" y2="60" stroke="currentColor" stroke-width="1.5" />
        <line x1="84" y1="60" x2="96" y2="60" stroke="currentColor" stroke-width="1.5" />
        <circle cx="60" cy="74" r="3" fill="currentColor" />
      </svg>
    `;
  }

  _polarPoint(cx, cy, radius, idx, total = 6) {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / total;
    return {
      x: Number((cx + radius * Math.cos(angle)).toFixed(2)),
      y: Number((cy + radius * Math.sin(angle)).toFixed(2)),
    };
  }

  _buildRadarSvg() {
    const dims = this.cfg.radar;
    const cx = 165;
    const cy = 122;
    const maxR = 76;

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
      const ratio = Math.max(0.1, Math.min(1, d.value / 100));
      return this._polarPoint(cx, cy, maxR * ratio, i, dims.length);
    });
    const polyPts = dataPoints.map((p) => `${p.x},${p.y}`).join(' ');

    const labelsHtml = dims
      .map((d, i) => {
        const lp = this._polarPoint(cx, cy, maxR + 25, i, dims.length);
        const anchor = lp.x < cx - 12 ? 'end' : lp.x > cx + 12 ? 'start' : 'middle';
        return `<text x="${lp.x}" y="${lp.y + 4}" text-anchor="${anchor}" class="radar-axis-label" data-radar-label="${i}">${escapeHtml(d.label)}</text>`;
      })
      .join('');

    const verticesHtml = dataPoints
      .map(
        (p, i) => `
        <g class="radar-vertex ${i === 0 ? 'active' : ''}" data-radar-idx="${i}" tabindex="0" role="button" aria-label="${escapeHtml(dims[i].label)} ${dims[i].value}">
          <circle cx="${p.x}" cy="${p.y}" r="15" fill="transparent" />
          <circle cx="${p.x}" cy="${p.y}" r="7.5" class="radar-vertex-halo" />
          <circle cx="${p.x}" cy="${p.y}" r="3.8" class="radar-vertex-dot" />
        </g>
      `
      )
      .join('');

    return `
      <svg viewBox="0 0 330 244" class="cyber-radar-svg" role="img" aria-label="六维赛博能力雷达图">
        ${ringsHtml}
        ${spokesHtml}
        <polygon points="${polyPts}" class="radar-data-poly" />
        ${labelsHtml}
        ${verticesHtml}
      </svg>
    `;
  }

  mount() {
    if (!this.mountEl) return this;
    const avatarInner = this._buildHoloAvatarInner(this.cfg.avatarUrl);
    const firstDim = this.cfg.radar[0];

    this.mountEl.innerHTML = `
      <div class="deck-card char-hud-panel">
        <div class="deck-card-corner">CHAR_HUD // BIOMETRIC</div>

        <!-- 1. 故障艺术全息头像与代号标签 -->
        <div class="char-avatar-row">
          <div class="holo-avatar-stage" id="holoAvatarStage" title="悬停触发全息色差故障扫描">
            <div class="holo-layer base">${avatarInner}</div>
            <div class="holo-layer glitch-r" aria-hidden="true">${avatarInner}</div>
            <div class="holo-layer glitch-c" aria-hidden="true">${avatarInner}</div>
            <div class="holo-laser-beam" aria-hidden="true"></div>
          </div>

          <div class="char-id-meta">
            <div class="char-callsign-row">
              <h1 class="char-callsign" id="profileName">${escapeHtml(this.cfg.callsign)}</h1>
              <button class="live-status-pill open-live-status-trigger" type="button" title="站长点击可广播实时状态">
                <span class="live-status-dot live-status-dot-target"></span>
                <span class="live-status-text-target">⚡ ONLINE</span>
              </button>
            </div>
            <p class="char-role-sub" id="profileTagline">${escapeHtml(this.cfg.title)}</p>
            <div class="char-badge-strip">
              ${this.cfg.badges
                .map(
                  (b) =>
                    `<span class="cyber-tag-chip"><em>${escapeHtml(b.key)}:</em> ${escapeHtml(b.value)}</span>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <p class="char-bio-copy" id="profileBio">${escapeHtml(this.cfg.bio)}</p>
        <div id="profileMetaPills" class="meta-pills-row"></div>

        <!-- 2. 交互式 SVG 六维能力雷达图 -->
        <div class="hud-sub-header">
          <span>NEURAL_MATRIX // 六维义体雷达</span>
          <span class="hud-sub-hint">HOVER VERTEX</span>
        </div>

        <div class="radar-stage-wrap">
          ${this._buildRadarSvg()}
          <div class="radar-quip-box" id="radarQuipBox">
            <div class="radar-quip-head">
              <strong id="radarActiveName">${escapeHtml(firstDim.label)}</strong>
              <span class="radar-score-pill" id="radarActiveScore">${firstDim.value} / 100</span>
            </div>
            <p id="radarActiveQuip">${escapeHtml(firstDim.quip)}</p>
          </div>
        </div>

        <!-- 3. 霓虹滚动里程碑计数器 -->
        <div class="hud-sub-header">
          <span>MILESTONES // 硬核运行遥测</span>
          <span class="hud-sub-hint">SYNCED</span>
        </div>

        <div class="milestone-grid" id="hudMilestoneGrid">
          ${this.cfg.milestones
            .map(
              (m) => `
              <div class="milestone-cell">
                <span class="milestone-label">${escapeHtml(m.label)}</span>
                <strong class="milestone-num" data-ms-id="${escapeHtml(m.id)}" data-ms-target="${m.target}" data-ms-suffix="${escapeHtml(m.suffix)}">0${escapeHtml(m.suffix)}</strong>
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;

    this._bindEvents();
    this.animateCounters();
    return this;
  }

  _bindEvents() {
    const activateVertex = (idx) => {
      const dim = this.cfg.radar[idx];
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

    this.mountEl.querySelector('#holoAvatarStage')?.addEventListener('mouseenter', () => {
      cyberAudio.playHover();
    });
  }

  /**
   * 结合后端真实统计动态更新并触发 0 -> 目标值 滚动递增动画
   */
  animateCounters(liveStats = null) {
    this._cancelCounterRafs();
    if (!this.mountEl) return;

    const els = this.mountEl.querySelectorAll('.milestone-num');
    const duration = 1250;

    els.forEach((el) => {
      const id = el.dataset.msId;
      let target = Number(el.dataset.msTarget) || 0;
      const suffix = el.dataset.msSuffix || '';

      if (liveStats && id === 'trpg_files' && liveStats.roomsCount) {
        target = Math.max(target, Number(liveStats.roomsCount));
      }

      const start = performance.now();
      const step = (now) => {
        const elapsed = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - elapsed, 4); // easeOutQuart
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
