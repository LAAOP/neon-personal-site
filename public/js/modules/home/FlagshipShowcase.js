import { api, escapeHtml, formatRelativeTime, showToast } from '../../api.js';
import { cyberAudio } from './AudioEngine.js';

const KIND_LABELS = {
  image: { icon: '🖼', label: '图像', code: 'IMG' },
  video: { icon: '🎬', label: '视频', code: 'VID' },
  model: { icon: '🧊', label: '3D 模型', code: '3D' },
  audio: { icon: '🎵', label: '音频', code: 'AUD' },
  script: { icon: '📜', label: '剧本', code: 'DOC' },
};

const GENRE_CN = {
  action: '动作',
  arcade: '街机',
  puzzle: '解谜',
  strategy: '策略',
  party: '派对',
  casual: '休闲',
  card: '卡牌',
  board: '桌游',
  racing: '竞速',
  shooter: '射击',
  rhythm: '音游',
  simulation: '模拟',
  rpg: 'RPG',
  text: '文字',
  experimental: '实验',
};

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function isLowFx() {
  return Boolean(
    document.documentElement.dataset.fx === 'low' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

function formatMultiplayerPill(g) {
  const mode = String(g.multiplayer_mode || '').toLowerCase();
  const maxP = Number(g.max_players || 1);
  if (mode === 'multiplayer' || mode === 'both' || maxP > 1) {
    const minP = Math.max(2, Number(g.min_players || 2));
    return `👥 ${minP}–${Math.max(minP, maxP)}人联机`;
  }
  return '🕹 单人街机';
}

/**
 * FlagshipShowcase — 偏游戏旗舰主页内容引擎
 * 负责驱动主页 3 个核心高视觉密度区块：
 * 1. 首屏右侧旗舰主视觉巨幕（热门街机 / 精选造物 / 精选摄影三模切换）
 * 2. 第二幕「霓虹街机速玩大厅 × 本周战神榜 × 剧本杀速开」
 * 3. 第三幕「数字美术馆精选 × 跑团实况 / 开源兵器库 / 赛博聊天室」
 */
export class FlagshipShowcase {
  constructor(deps = {}) {
    this.deps = deps;
    this.stageMount = deps.stageMount;
    this.arcadeHubMount = deps.arcadeHubMount;
    this.ecosystemMount = deps.ecosystemMount;
    this.photoCarouselEl = deps.photoCarouselEl;

    this.stageTab = 'games'; // 'games' | 'works' | 'photos'
    this.heroIndex = 0;
    this.heroPaused = false;
    this.heroTimer = null;

    this.games = [];
    this.works = [];
    this.ossItems = [];
    this.trpgRooms = [];
    this.trpgPresets = [];
    this.weeklyHighlight = null;
  }

  mount() {
    this._bindStageEvents();
    this._bindArcadeHubEvents();
    this._bindEcosystemEvents();
    this._syncStageTabUI();
    return this;
  }

  getAllGames() {
    return this.games;
  }

  launchRandomGame() {
    if (!this.games.length) {
      this.deps.onNavigate?.('arcade');
      return;
    }
    const pick = this.games[Math.floor(Math.random() * this.games.length)];
    showToast(`🎲 手气不错！正在启动《${pick.title}》…`, 'ok');
    this.deps.onLaunchGame?.(pick.slug);
  }

  async refresh() {
    const [gamesRes, worksRes, ossRes, roomsRes, presetsRes, hlRes] = await Promise.allSettled([
      api('/api/arcade/games?sort=featured&limit=12'),
      api('/api/works?sort=featured&limit=6'),
      api('/api/oss?limit=4'),
      api('/api/trpg/rooms'),
      api('/api/trpg/presets'),
      api('/api/arcade/weekly-highlight'),
    ]);

    if (gamesRes.status === 'fulfilled') {
      this.games = (gamesRes.value?.games || []).filter((g) => !g.status || g.status === 'published');
    }
    if (worksRes.status === 'fulfilled') {
      this.works = worksRes.value?.works || [];
    }
    if (ossRes.status === 'fulfilled') {
      this.ossItems = ossRes.value?.projects || ossRes.value?.items || [];
    }
    if (roomsRes.status === 'fulfilled') {
      this.trpgRooms = roomsRes.value?.rooms || [];
    }
    if (presetsRes.status === 'fulfilled') {
      this.trpgPresets = presetsRes.value?.presets || [];
    }
    if (hlRes.status === 'fulfilled') {
      this.weeklyHighlight = hlRes.value?.highlight || null;
    }

    // 同步横向遥测条新增的游戏/作品计数
    const statGames = document.querySelector('#statHomeGames');
    if (statGames) statGames.textContent = String(this.games.length);
    const statWorks = document.querySelector('#statHomeWorks');
    if (statWorks) statWorks.textContent = String(worksRes.status === 'fulfilled' ? (worksRes.value?.total ?? this.works.length) : this.works.length);

    this.renderFlagshipStage(true);
    this.renderArcadeHub();
    this.renderEcosystem();
  }

  /* ==================== 1. 首屏右侧旗舰巨幕舞台 ==================== */
  _stopHeroTimer() {
    if (this.heroTimer) {
      clearInterval(this.heroTimer);
      this.heroTimer = null;
    }
  }

  _startHeroTimer() {
    this._stopHeroTimer();
    const list = this._activeHeroList();
    if (this.stageTab === 'photos' || list.length <= 1 || this.heroPaused || isLowFx()) {
      return;
    }
    this.heroTimer = setInterval(() => {
      const homeView = document.querySelector('#view-home');
      if (this.heroPaused || !homeView?.classList.contains('active') || document.hidden) return;
      const items = this._activeHeroList();
      if (items.length <= 1) return;
      this.heroIndex = (this.heroIndex + 1) % items.length;
      this.renderFlagshipStage(false);
    }, 6800);
  }

  _activeHeroList() {
    if (this.stageTab === 'games') return this.games.slice(0, 6);
    if (this.stageTab === 'works') return this.works.slice(0, 6);
    return [];
  }

  _syncStageTabUI() {
    const wrap = document.querySelector('#homeFlagshipTabs');
    wrap?.querySelectorAll('[data-flagship-tab]').forEach((btn) => {
      const active = btn.dataset.flagshipTab === this.stageTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if (this.photoCarouselEl) {
      this.photoCarouselEl.style.display = this.stageTab === 'photos' ? 'block' : 'none';
    }
    if (this.stageMount) {
      this.stageMount.style.display = this.stageTab === 'photos' ? 'none' : 'block';
    }
  }

  renderFlagshipStage(restartTimer = true) {
    this._syncStageTabUI();
    if (!this.stageMount || this.stageTab === 'photos') {
      this._stopHeroTimer();
      return;
    }

    const list = this._activeHeroList();
    if (!list.length) {
      this.stageMount.innerHTML = `
        <div class="flagship-empty-banner">
          <span>正在接入${this.stageTab === 'games' ? '街机游戏' : '数字造物'}旗舰信号流…</span>
          <button class="btn btn-sm btn-ghost-accent" type="button" data-flagship-nav="${this.stageTab === 'games' ? 'arcade' : 'works'}">前往探索 →</button>
        </div>
      `;
      this._stopHeroTimer();
      return;
    }

    if (this.heroIndex < 0 || this.heroIndex >= list.length) this.heroIndex = 0;
    const item = list[this.heroIndex];
    const isGame = this.stageTab === 'games';

    const cover = sanitizeUrl(item.cover_url || item.thumb_url);
    const title = escapeHtml(item.title || '未命名条目');
    const summary = escapeHtml(item.summary || (isGame ? '即点即玩的原生霓虹街机游戏，支持高分榜单与实时挑战！' : '点击进入全屏检视舱查看高清详情与生成参数。'));

    const pillsHtml = isGame
      ? `
        <span class="flagship-pill is-hot">🕹 主打街机 #${this.heroIndex + 1}</span>
        <span class="flagship-pill">${escapeHtml(formatMultiplayerPill(item))}</span>
        <span class="flagship-pill">${escapeHtml(GENRE_CN[item.genre] || item.genre || '街机')}</span>
        ${item.play_count ? `<span class="flagship-pill is-muted">🔥 ${Number(item.play_count)} 局</span>` : ''}
      `
      : `
        <span class="flagship-pill is-hot">${(KIND_LABELS[item.kind] || KIND_LABELS.image).icon} ${(KIND_LABELS[item.kind] || KIND_LABELS.image).label}</span>
        ${item.ai_tool ? `<span class="flagship-pill">🛠 ${escapeHtml(item.ai_tool)}</span>` : ''}
        <span class="flagship-pill is-muted">♥ ${Number(item.likes || 0)}</span>
      `;

    const primaryActionHtml = isGame
      ? `
        <button class="btn btn-primary btn-sm flagship-play-btn" type="button" data-flagship-launch="${escapeHtml(item.slug)}">▶ 立即开玩</button>
        <button class="btn btn-ghost-accent btn-sm" type="button" data-flagship-random-game="1">🎲 随机开局</button>
        <button class="btn btn-ghost btn-sm" type="button" data-flagship-nav="arcade">游戏厅全集 →</button>
      `
      : `
        <button class="btn btn-primary btn-sm" type="button" data-flagship-work="${Number(item.id)}">🔍 进入检视舱</button>
        <button class="btn btn-ghost btn-sm" type="button" data-flagship-nav="works">造物美术馆 →</button>
      `;

    this.stageMount.innerHTML = `
      <div class="flagship-hero-card">
        <div class="flagship-hero-backdrop" ${isGame ? `data-flagship-launch="${escapeHtml(item.slug)}"` : `data-flagship-work="${Number(item.id)}"`}>
          ${
            cover
              ? `<img class="flagship-hero-img" src="${escapeHtml(cover)}" alt="${title}" decoding="async" />`
              : `<div class="flagship-hero-fallback"><span>${isGame ? '🕹' : '🧬'}</span></div>`
          }
          <div class="flagship-hero-vignette" aria-hidden="true"></div>
          <span class="arcade-hud-corner tl" aria-hidden="true"></span>
          <span class="arcade-hud-corner tr" aria-hidden="true"></span>
          <span class="arcade-hud-corner bl" aria-hidden="true"></span>
          <span class="arcade-hud-corner br" aria-hidden="true"></span>

          ${
            list.length > 1
              ? `
                <button class="arcade-hero-nav prev" type="button" data-flagship-step="-1" aria-label="上一项">‹</button>
                <button class="arcade-hero-nav next" type="button" data-flagship-step="1" aria-label="下一项">›</button>
              `
              : ''
          }

          <div class="flagship-hero-overlay">
            <div class="flagship-pills-row">${pillsHtml}</div>
            <h2 class="flagship-hero-title">${title}</h2>
            <p class="flagship-hero-summary">${summary}</p>
            <div class="flagship-hero-actions">${primaryActionHtml}</div>
          </div>
        </div>

        ${
          list.length > 1
            ? `
              <div class="flagship-thumb-rail" role="listbox" aria-label="切换焦点条目">
                ${list
                  .map((it, idx) => {
                    const tc = sanitizeUrl(it.thumb_url || it.cover_url);
                    return `
                      <button
                        class="flagship-thumb-btn ${idx === this.heroIndex ? 'active' : ''}"
                        type="button"
                        role="option"
                        aria-selected="${idx === this.heroIndex}"
                        data-flagship-pick="${idx}"
                        title="${escapeHtml(it.title)}"
                      >
                        ${tc ? `<img src="${escapeHtml(tc)}" alt="" loading="lazy" decoding="async" />` : `<span>${isGame ? '🕹' : '🧬'}</span>`}
                        <em>${escapeHtml(it.title)}</em>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            `
            : ''
        }
      </div>
    `;

    if (restartTimer) this._startHeroTimer();
  }

  /* ==================== 2. 第二幕：偏游戏重头戏「霓虹街机速玩大厅 × 战神榜」 ==================== */
  renderArcadeHub() {
    if (!this.arcadeHubMount) return;
    const featuredGames = this.games.slice(0, 6);
    const hl = this.weeklyHighlight;
    const medals = ['🥇', '🥈', '🥉'];
    const hotPresets = this.trpgPresets.slice(0, 2);

    this.arcadeHubMount.innerHTML = `
      <div class="home-section-head">
        <div>
          <span class="section-kicker">ARCADE FLAGSHIP // 霓虹游乐指挥中心</span>
          <h2>🕹 霓虹街机速玩大厅 & 本周战神榜</h2>
        </div>
        <div class="section-tools">
          <button class="btn btn-sm btn-ghost-accent" type="button" data-hub-random-game="1">🎲 手气不错（随机开玩）</button>
          <button class="btn btn-sm btn-ghost" type="button" data-hub-nav="arcade">进入完整游戏厅 (${this.games.length}) →</button>
        </div>
      </div>

      <div class="home-arcade-hub-grid">
        <div class="home-arcade-cards-grid">
          ${
            featuredGames.length
              ? featuredGames
                  .map((g) => {
                    const cover = sanitizeUrl(g.cover_url);
                    const mp = formatMultiplayerPill(g);
                    const genreName = GENRE_CN[g.genre] || g.genre || '街机';
                    return `
                      <article class="home-game-tile" data-hub-launch="${escapeHtml(g.slug)}" tabindex="0" role="button" aria-label="启动游戏：${escapeHtml(g.title)}">
                        <div class="home-game-tile-media">
                          ${
                            cover
                              ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(g.title)}" loading="lazy" decoding="async" />`
                              : '<div class="home-game-tile-fallback">🕹</div>'
                          }
                          <span class="home-game-tile-badge">${escapeHtml(mp)}</span>
                          <span class="home-game-tile-play">▶ PLAY</span>
                        </div>
                        <div class="home-game-tile-foot">
                          <strong title="${escapeHtml(g.title)}">${escapeHtml(g.title)}</strong>
                          <div class="home-game-tile-meta">
                            <span>${escapeHtml(genreName)}</span>
                            <span>🔥 ${Number(g.play_count || 0)} 局</span>
                          </div>
                        </div>
                      </article>
                    `;
                  })
                  .join('')
              : '<div class="cyber-card"><p style="margin:0;color:var(--fg-2);">游戏大厅同步中…</p></div>'
          }
        </div>

        <aside class="home-arcade-side-col">
          <!-- 本周战神榜 -->
          <div class="deck-card home-champions-card">
            <div class="home-side-head">
              <div>
                <span class="bento-code">HIGH_SCORE // 本周战神榜</span>
                <h3>🏆 ${hl?.game ? escapeHtml(hl.game.title) : '等待首位破纪录者'}</h3>
              </div>
              ${
                hl?.game
                  ? `<button class="btn btn-sm btn-ghost-accent" type="button" data-hub-launch="${escapeHtml(hl.game.slug)}">挑战 ↗</button>`
                  : `<button class="btn btn-sm btn-ghost" type="button" data-hub-nav="arcade">冲榜 ↗</button>`
              }
            </div>

            ${
              hl?.top3?.length
                ? `
                  <div class="home-champions-list">
                    ${hl.top3
                      .map(
                        (row, i) => `
                        <div class="home-champ-row rank-${i + 1}">
                          <span class="home-champ-medal">${medals[i] || `#${i + 1}`}</span>
                          <div class="home-champ-user">
                            <strong>${escapeHtml(row.nickname)}</strong>
                            <small>${escapeHtml(formatRelativeTime(row.created_at))}</small>
                          </div>
                          <div class="home-champ-score">
                            <strong>${Number(row.score).toLocaleString()}</strong>
                            <small>${escapeHtml(hl.game?.score_label || '分')}</small>
                          </div>
                        </div>
                      `
                      )
                      .join('')}
                  </div>
                `
                : '<p class="home-side-empty">本周排行榜虚位以待！点左侧任意街机封面拿下首个冠军记录吧 🎮</p>'
            }
          </div>

          <!-- 剧本杀主打剧目速通 -->
          <div class="deck-card home-trpg-quick-card">
            <div class="home-side-head">
              <div>
                <span class="bento-code">TRPG_CINEMA // 热门剧本速开</span>
                <h3>🎭 今晚开一桌剧本杀？</h3>
              </div>
              <button class="btn btn-sm btn-ghost" type="button" data-hub-nav="trpg">大厅 ↗</button>
            </div>

            <div class="home-trpg-preset-list">
              ${
                hotPresets.length
                  ? hotPresets
                      .map((p) => {
                        const pc = sanitizeUrl(p.cover_url);
                        return `
                          <button class="home-trpg-preset-row" type="button" data-hub-nav="trpg">
                            <span class="home-trpg-preset-thumb">
                              ${pc ? `<img src="${escapeHtml(pc)}" alt="" loading="lazy" decoding="async" />` : '🎲'}
                            </span>
                            <span class="home-trpg-preset-copy">
                              <strong>${escapeHtml(p.title)}</strong>
                              <small>${escapeHtml(p.category || '剧本杀')} · ${Number(p.npc_count || 0)} AI NPC · ${Number(p.clue_count || 0)} 线索</small>
                            </span>
                            <span class="home-trpg-go">→</span>
                          </button>
                        `;
                      })
                      .join('')
                  : '<p class="home-side-empty">5 部精选 AI KP 原创剧本已就绪，点击进入跑团大厅一键开房。</p>'
              }
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  /* ==================== 3. 第三幕：全站生态双栏画廊 ==================== */
  renderEcosystem() {
    if (!this.ecosystemMount) return;
    const works = this.works.slice(0, 4);
    const rooms = this.trpgRooms.slice(0, 2);
    const oss = this.ossItems.slice(0, 3);

    this.ecosystemMount.innerHTML = `
      <div class="home-eco-grid">
        <!-- 左栏：数字美术馆精选造物 -->
        <div class="deck-card home-eco-panel">
          <div class="home-side-head">
            <div>
              <span class="bento-code">CYBER_ATELIER // 数字美术馆精选</span>
              <h3>🧬 最新 AI 影像 · 3D · 音画造物</h3>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" data-eco-nav="works">进入美术馆 →</button>
          </div>

          <div class="home-eco-works-grid">
            ${
              works.length
                ? works
                    .map((w) => {
                      const cover = sanitizeUrl(w.thumb_url || w.cover_url);
                      const km = KIND_LABELS[w.kind] || KIND_LABELS.image;
                      return `
                        <article class="home-eco-work-card" data-eco-work="${Number(w.id)}" tabindex="0" role="button">
                          <div class="home-eco-work-media">
                            ${cover ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(w.title)}" loading="lazy" decoding="async" />` : `<span>${km.icon}</span>`}
                            <span class="home-eco-kind-tag">${km.icon} ${km.code}</span>
                          </div>
                          <div class="home-eco-work-info">
                            <strong title="${escapeHtml(w.title)}">${escapeHtml(w.title)}</strong>
                            <small>${escapeHtml(w.ai_tool || km.label)} · ♥ ${Number(w.likes || 0)}</small>
                          </div>
                        </article>
                      `;
                    })
                    .join('')
                : '<p class="home-side-empty">造物档案正在同步…</p>'
            }
          </div>
        </div>

        <!-- 右栏：实时联机战局 + 开源高星兵器库 + 赛博聊天室 -->
        <div class="home-eco-right-stack">
          <div class="deck-card home-eco-panel">
            <div class="home-side-head">
              <div>
                <span class="bento-code">OPEN_SOURCE // 开源兵器库精选</span>
                <h3>📦 GitHub 高星开源推荐</h3>
              </div>
              <button class="btn btn-sm btn-ghost" type="button" data-eco-nav="oss">全部项目 →</button>
            </div>

            <div class="home-eco-list">
              ${
                oss.length
                  ? oss
                      .map(
                        (p) => `
                        <button class="home-eco-oss-row" type="button" data-eco-oss="${escapeHtml(p.slug)}">
                          <div class="home-eco-oss-copy">
                            <strong>${escapeHtml(p.name)}</strong>
                            <small>${escapeHtml(p.tagline || p.category || '开源精选')}</small>
                          </div>
                          <span class="home-eco-star-pill">★ ${Number(p.stars_count || 0).toLocaleString()}</span>
                        </button>
                      `
                      )
                      .join('')
                  : '<p class="home-side-empty">开源兵器库正在雷达扫描中…</p>'
              }
            </div>
          </div>

          <div class="deck-card home-eco-panel">
            <div class="home-side-head">
              <div>
                <span class="bento-code">LIVE_SOCIAL // 实时联机与加密频道</span>
                <h3>🎲 进行中的战局 & 💬 赛博聊天室</h3>
              </div>
              <button class="btn btn-sm btn-ghost-accent" type="button" data-eco-nav="lounge">💬 进聊天室</button>
            </div>

            <div class="home-eco-list">
              ${
                rooms.length
                  ? rooms
                      .map(
                        (r) => `
                        <button class="home-eco-room-row" type="button" data-eco-room="${Number(r.id)}">
                          <div class="home-eco-oss-copy">
                            <strong>${r.online_count ? '🟢 ' : '🎲 '}${escapeHtml(r.title)}</strong>
                            <small>${escapeHtml(r.room_type)} · 第 ${Number(r.current_act || 1)} 幕 · KP: ${escapeHtml(r.creator_name)}</small>
                          </div>
                          <span class="home-trpg-go">入座 →</span>
                        </button>
                      `
                      )
                      .join('')
                  : '<p class="home-side-empty">大厅静待开桌，前往跑团大厅一键 AI 编剧建房！</p>'
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ==================== 事件绑定 ==================== */
  _bindStageEvents() {
    document.querySelector('#homeFlagshipTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-flagship-tab]');
      if (!btn) return;
      const next = btn.dataset.flagshipTab;
      if (!next || next === this.stageTab) return;
      cyberAudio.playHover();
      this.stageTab = next;
      this.heroIndex = 0;
      this.renderFlagshipStage(true);
    });

    if (!this.stageMount) return;
    this.stageMount.addEventListener('pointerenter', () => {
      this.heroPaused = true;
    });
    this.stageMount.addEventListener('pointerleave', () => {
      this.heroPaused = false;
    });
    this.stageMount.addEventListener('click', (e) => {
      const step = e.target.closest('[data-flagship-step]');
      if (step) {
        e.stopPropagation();
        const list = this._activeHeroList();
        if (list.length > 1) {
          this.heroIndex = (this.heroIndex + (Number(step.dataset.flagshipStep) || 1) + list.length) % list.length;
          this.renderFlagshipStage(true);
        }
        return;
      }
      const pick = e.target.closest('[data-flagship-pick]');
      if (pick) {
        const idx = Number(pick.dataset.flagshipPick);
        const list = this._activeHeroList();
        if (idx >= 0 && idx < list.length) {
          this.heroIndex = idx;
          this.renderFlagshipStage(true);
        }
        return;
      }
      if (e.target.closest('[data-flagship-random-game]')) {
        e.stopPropagation();
        this.launchRandomGame();
        return;
      }
      const nav = e.target.closest('[data-flagship-nav]');
      if (nav) {
        e.stopPropagation();
        this.deps.onNavigate?.(nav.dataset.flagshipNav);
        return;
      }
      const launch = e.target.closest('[data-flagship-launch]');
      if (launch) {
        this.deps.onLaunchGame?.(launch.dataset.flagshipLaunch);
        return;
      }
      const workBtn = e.target.closest('[data-flagship-work]');
      if (workBtn) {
        this.deps.onOpenWork?.(Number(workBtn.dataset.flagshipWork));
      }
    });
  }

  _bindArcadeHubEvents() {
    if (!this.arcadeHubMount) return;
    this.arcadeHubMount.addEventListener('click', (e) => {
      if (e.target.closest('[data-hub-random-game]')) {
        this.launchRandomGame();
        return;
      }
      const nav = e.target.closest('[data-hub-nav]');
      if (nav) {
        this.deps.onNavigate?.(nav.dataset.hubNav);
        return;
      }
      const launch = e.target.closest('[data-hub-launch]');
      if (launch) {
        this.deps.onLaunchGame?.(launch.dataset.hubLaunch);
      }
    });
    this.arcadeHubMount.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const launch = e.target.closest('[data-hub-launch]');
      if (launch) {
        e.preventDefault();
        this.deps.onLaunchGame?.(launch.dataset.hubLaunch);
      }
    });
  }

  _bindEcosystemEvents() {
    if (!this.ecosystemMount) return;
    this.ecosystemMount.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-eco-nav]');
      if (nav) {
        this.deps.onNavigate?.(nav.dataset.ecoNav);
        return;
      }
      const work = e.target.closest('[data-eco-work]');
      if (work) {
        this.deps.onOpenWork?.(Number(work.dataset.ecoWork));
        return;
      }
      const oss = e.target.closest('[data-eco-oss]');
      if (oss) {
        this.deps.onOpenOss?.(oss.dataset.ecoOss);
        return;
      }
      const room = e.target.closest('[data-eco-room]');
      if (room) {
        this.deps.onJumpTrpgRoom?.(Number(room.dataset.ecoRoom));
      }
    });
  }

  destroy() {
    this._stopHeroTimer();
  }
}
