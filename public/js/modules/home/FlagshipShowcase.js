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
 * FlagshipShowcase — 精简零重复主页内容引擎
 * 清晰分工，拒绝上下重复堆砌：
 * 1. 首屏右侧旗舰舞台：专注呈现「🕹 今日主打街机」（不再混塞精选造物/精选影像）
 * 2. 第二幕精简聚合展台：
 *    - 左栏单一 Tab 频道（🧬 精选造物 / 🎲 跑团与剧本 / 📦 开源推荐），一次只显示 1 组
 *    - 右栏固定游戏向侧栏（🏆 本周战神榜 Top 3 + 💬 赛博聊天室速达）
 */
export class FlagshipShowcase {
  constructor(deps = {}) {
    this.deps = deps;
    this.stageMount = deps.stageMount;
    this.discoverMount = deps.discoverMount;

    this.heroIndex = 0;
    this.heroPaused = false;
    this.heroTimer = null;

    this.discoverTab = 'works'; // 'works' | 'trpg' | 'oss'

    this.games = [];
    this.works = [];
    this.ossItems = [];
    this.trpgRooms = [];
    this.trpgPresets = [];
    this.weeklyHighlight = null;
  }

  mount() {
    this._bindStageEvents();
    this._bindDiscoverEvents();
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
      api('/api/arcade/games?sort=featured&limit=10'),
      api('/api/works?sort=featured&limit=12'),
      api('/api/oss?limit=4'),
      api('/api/trpg/rooms'),
      api('/api/trpg/presets'),
      api('/api/arcade/weekly-highlight'),
    ]);

    if (gamesRes.status === 'fulfilled') {
      this.games = (gamesRes.value?.games || []).filter((g) => !g.status || g.status === 'published');
    }
    if (worksRes.status === 'fulfilled') {
      // 视觉类作品（图像 / 3D / 视频）优先展示，音频与剧本作为补位
      const visualRank = { image: 0, model: 1, video: 2, audio: 3, script: 4 };
      const rawWorks = worksRes.value?.works || [];
      this.works = [...rawWorks].sort((a, b) => {
        const ra = visualRank[a.kind] ?? 5;
        const rb = visualRank[b.kind] ?? 5;
        return ra - rb;
      });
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

    this.renderFlagshipStage(true);
    this.renderDiscoverHub();
  }

  /* ==================== 1. 首屏右侧旗舰舞台（仅聚焦热门街机） ==================== */
  _stopHeroTimer() {
    if (this.heroTimer) {
      clearInterval(this.heroTimer);
      this.heroTimer = null;
    }
  }

  _startHeroTimer() {
    this._stopHeroTimer();
    const list = this.games.slice(0, 5);
    if (list.length <= 1 || this.heroPaused || isLowFx()) return;
    this.heroTimer = setInterval(() => {
      const homeView = document.querySelector('#view-home');
      if (this.heroPaused || !homeView?.classList.contains('active') || document.hidden) return;
      const items = this.games.slice(0, 5);
      if (items.length <= 1) return;
      this.heroIndex = (this.heroIndex + 1) % items.length;
      this.renderFlagshipStage(false);
    }, 6800);
  }

  renderFlagshipStage(restartTimer = true) {
    if (!this.stageMount) return;
    const list = this.games.slice(0, 5);

    if (!list.length) {
      this.stageMount.innerHTML = `
        <div class="flagship-empty-banner">
          <span>正在接入热门街机信号流…</span>
          <button class="btn btn-sm btn-ghost-accent" type="button" data-flagship-nav="arcade">进入游戏厅 →</button>
        </div>
      `;
      this._stopHeroTimer();
      return;
    }

    if (this.heroIndex < 0 || this.heroIndex >= list.length) this.heroIndex = 0;
    const item = list[this.heroIndex];
    const cover = sanitizeUrl(item.cover_url || item.thumb_url);
    const title = escapeHtml(item.title || '霓虹街机');
    const summary = escapeHtml(item.summary || '即点即玩的原生霓虹街机游戏，支持高分榜单与实时挑战！');

    this.stageMount.innerHTML = `
      <div class="flagship-hero-card">
        <div class="flagship-hero-backdrop" data-flagship-launch="${escapeHtml(item.slug)}">
          ${
            cover
              ? `<img class="flagship-hero-img" src="${escapeHtml(cover)}" alt="${title}" width="960" height="540" decoding="async" />`
              : '<div class="flagship-hero-fallback"><span>🕹</span></div>'
          }
          <div class="flagship-hero-vignette" aria-hidden="true"></div>
          <span class="arcade-hud-corner tl" aria-hidden="true"></span>
          <span class="arcade-hud-corner tr" aria-hidden="true"></span>
          <span class="arcade-hud-corner bl" aria-hidden="true"></span>
          <span class="arcade-hud-corner br" aria-hidden="true"></span>

          ${
            list.length > 1
              ? `
                <button class="arcade-hero-nav prev" type="button" data-flagship-step="-1" aria-label="上一款游戏">‹</button>
                <button class="arcade-hero-nav next" type="button" data-flagship-step="1" aria-label="下一款游戏">›</button>
              `
              : ''
          }

          <div class="flagship-stage-counter" aria-label="当前主打街机序号">
            <span class="flagship-pill is-hot">🕹 主打街机 ${this.heroIndex + 1}/${list.length}</span>
          </div>

          <div class="flagship-hero-overlay">
            <div class="flagship-pills-row">
              <span class="flagship-pill">${escapeHtml(formatMultiplayerPill(item))}</span>
              <span class="flagship-pill">${escapeHtml(GENRE_CN[item.genre] || item.genre || '街机')}</span>
              ${item.play_count ? `<span class="flagship-pill is-muted">🔥 ${Number(item.play_count)} 局</span>` : ''}
            </div>
            <h2 class="flagship-hero-title">${title}</h2>
            <p class="flagship-hero-summary">${summary}</p>
            <div class="flagship-hero-actions">
              <button class="btn btn-primary btn-sm flagship-play-btn" type="button" data-flagship-launch="${escapeHtml(item.slug)}">▶ 立即开玩</button>
              <button class="btn btn-ghost-accent btn-sm" type="button" data-flagship-random-game="1">🎲 换一款随机玩</button>
              <button class="btn btn-ghost btn-sm" type="button" data-flagship-nav="arcade">全部 ${this.games.length}+ 款 →</button>
            </div>
          </div>
        </div>

        ${
          list.length > 1
            ? `
              <div class="flagship-thumb-rail is-5col" role="listbox" aria-label="切换主打游戏">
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
                        ${tc ? `<img src="${escapeHtml(tc)}" alt="" width="160" height="90" loading="lazy" decoding="async" />` : '<span>🕹</span>'}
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

  /* ==================== 2. 第二幕：精简聚合展台 × 本周战神榜 ==================== */
  _renderDiscoverMainPanel() {
    if (this.discoverTab === 'works') {
      const works = this.works.slice(0, 4);
      return `
        <div class="home-discover-works-grid">
          ${
            works.length
              ? works
                  .map((w) => {
                    const cover = sanitizeUrl(w.thumb_url || w.cover_url);
                    const km = KIND_LABELS[w.kind] || KIND_LABELS.image;
                    return `
                      <article class="home-eco-work-card" data-discover-work="${Number(w.id)}" tabindex="0" role="button">
                        <div class="home-eco-work-media">
                          ${cover ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(w.title)}" width="320" height="180" loading="lazy" decoding="async" />` : `<span>${km.icon}</span>`}
                          <span class="home-eco-kind-tag">${km.icon} ${km.label}</span>
                        </div>
                        <div class="home-eco-work-info">
                          <strong title="${escapeHtml(w.title)}">${escapeHtml(w.title)}</strong>
                          <small>${escapeHtml(w.ai_tool || km.label)} · ♥ ${Number(w.likes || 0)}</small>
                        </div>
                      </article>
                    `;
                  })
                  .join('')
              : '<p class="home-side-empty">造物展厅同步中…</p>'
          }
        </div>
      `;
    }

    if (this.discoverTab === 'trpg') {
      const hotPresets = this.trpgPresets.slice(0, 2);
      const rooms = this.trpgRooms.slice(0, 2);
      return `
        <div class="home-discover-trpg-grid">
          <div class="home-discover-subcol">
            <span class="bento-code">HOT_SCRIPTS // 热门剧本</span>
            <div class="home-trpg-preset-list">
              ${
                hotPresets.length
                  ? hotPresets
                      .map((p) => {
                        const pc = sanitizeUrl(p.cover_url);
                        return `
                          <button class="home-trpg-preset-row" type="button" data-discover-nav="trpg">
                            <span class="home-trpg-preset-thumb">
                              ${pc ? `<img src="${escapeHtml(pc)}" alt="" width="72" height="44" loading="lazy" decoding="async" />` : '🎲'}
                            </span>
                            <span class="home-trpg-preset-copy">
                              <strong>${escapeHtml(p.title)}</strong>
                              <small>${escapeHtml(p.category || '剧本杀')} · ${Number(p.npc_count || 0)} NPC · ${Number(p.clue_count || 0)} 线索</small>
                            </span>
                            <span class="home-trpg-go">开桌 →</span>
                          </button>
                        `;
                      })
                      .join('')
                  : '<p class="home-side-empty">精选 AI KP 剧本已就绪，点击进入跑团大厅一键建房。</p>'
              }
            </div>
          </div>
          <div class="home-discover-subcol">
            <span class="bento-code">LIVE_ROOMS // 活跃战局</span>
            <div class="home-eco-list">
              ${
                rooms.length
                  ? rooms
                      .map(
                        (r) => `
                        <button class="home-eco-room-row" type="button" data-discover-room="${Number(r.id)}">
                          <div class="home-eco-oss-copy">
                            <strong>${r.online_count ? '🟢 ' : '🎲 '}${escapeHtml(r.title)}</strong>
                            <small>${escapeHtml(r.room_type)} · 第 ${Number(r.current_act || 1)} 幕 · KP: ${escapeHtml(r.creator_name)}</small>
                          </div>
                          <span class="home-trpg-go">入座 →</span>
                        </button>
                      `
                      )
                      .join('')
                  : '<p class="home-side-empty">暂无进行中房间，前往大厅开启第一桌吧！</p>'
              }
            </div>
          </div>
        </div>
      `;
    }

    const oss = this.ossItems.slice(0, 4);
    return `
      <div class="home-discover-oss-grid">
        ${
          oss.length
            ? oss
                .map(
                  (p) => `
                  <button class="home-eco-oss-row" type="button" data-discover-oss="${escapeHtml(p.slug)}">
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
    `;
  }

  renderDiscoverHub() {
    if (!this.discoverMount) return;
    const hl = this.weeklyHighlight;
    const medals = ['🥇', '🥈', '🥉'];
    const moreMap = {
      works: { view: 'works', label: '完整造物展厅 →' },
      trpg: { view: 'trpg', label: '进入跑团大厅 →' },
      oss: { view: 'oss', label: '全部开源项目 →' },
    };
    const more = moreMap[this.discoverTab] || moreMap.works;

    this.discoverMount.innerHTML = `
      <div class="home-discover-grid">
        <!-- 左栏：精简单屏多频道精选展台（一次仅呈现 1 组内容，杜绝臃肿重复） -->
        <div class="deck-card home-discover-main">
          <div class="home-discover-head">
            <div class="home-discover-tabs" role="tablist" aria-label="全站精选切换">
              <button class="flagship-tab-btn ${this.discoverTab === 'works' ? 'active' : ''}" type="button" role="tab" aria-selected="${this.discoverTab === 'works'}" data-discover-tab="works">🧬 精选造物</button>
              <button class="flagship-tab-btn ${this.discoverTab === 'trpg' ? 'active' : ''}" type="button" role="tab" aria-selected="${this.discoverTab === 'trpg'}" data-discover-tab="trpg">🎲 跑团与剧本</button>
              <button class="flagship-tab-btn ${this.discoverTab === 'oss' ? 'active' : ''}" type="button" role="tab" aria-selected="${this.discoverTab === 'oss'}" data-discover-tab="oss">📦 开源推荐</button>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" data-discover-nav="${more.view}">${more.label}</button>
          </div>
          <div class="home-discover-body">
            ${this._renderDiscoverMainPanel()}
          </div>
        </div>

        <!-- 右栏：本周周赛榜 + 聊天室速达 -->
        <aside class="home-discover-side" data-pet-avoid="1">
          <div class="deck-card home-champions-card" data-pet-avoid="1">
            <div class="home-side-head">
              <div>
                <span class="bento-code">${hl?.isWeeklyChallenge ? `WEEKLY_CUP // 本周周赛榜 · ${escapeHtml(hl.week || '')}` : `WEEKLY_CUP // 本周周赛榜${hl?.week ? ` · ${escapeHtml(hl.week)}` : ''}`}</span>
                <h3>🏆 ${hl?.game ? escapeHtml(hl.game.title) : '等待首位周赛选手'}</h3>
              </div>
              ${
                hl?.game
                  ? `<button class="btn btn-sm btn-ghost-accent" type="button" data-discover-launch="${escapeHtml(hl.game.slug)}">挑战 ↗</button>`
                  : `<button class="btn btn-sm btn-ghost" type="button" data-discover-nav="arcade">冲榜 ↗</button>`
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
                            ${
                              row.username
                                ? `<button type="button" class="player-nick-link" data-player-profile="${escapeHtml(row.username)}" title="查看 ${escapeHtml(row.nickname)} 的玩家档案">${escapeHtml(row.nickname)}</button>`
                                : `<strong>${escapeHtml(row.nickname)}</strong>`
                            }
                            <small>${row.days_played ? `本周参赛 ${Number(row.days_played)} 天` : escapeHtml(formatRelativeTime(row.created_at))}</small>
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
                : '<p class="home-side-empty">本周周赛榜虚位以待，前往游戏厅参与今日挑战即可上榜 🎮</p>'
            }
          </div>

          <button class="deck-card home-lounge-banner" type="button" data-discover-nav="lounge">
            <div class="home-lounge-banner-copy">
              <span class="bento-code">CYBER_LOUNGE // 实时加密频道</span>
              <strong>💬 进入赛博聊天室，和在线玩家组局聊天</strong>
            </div>
            <span class="home-trpg-go">进入 →</span>
          </button>
        </aside>
      </div>
    `;
  }

  /* ==================== 事件绑定 ==================== */
  _bindStageEvents() {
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
        const list = this.games.slice(0, 5);
        if (list.length > 1) {
          this.heroIndex = (this.heroIndex + (Number(step.dataset.flagshipStep) || 1) + list.length) % list.length;
          this.renderFlagshipStage(true);
        }
        return;
      }
      const pick = e.target.closest('[data-flagship-pick]');
      if (pick) {
        const idx = Number(pick.dataset.flagshipPick);
        const list = this.games.slice(0, 5);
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
      }
    });
  }

  _bindDiscoverEvents() {
    if (!this.discoverMount) return;
    this.discoverMount.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-discover-tab]');
      if (tab) {
        const next = tab.dataset.discoverTab;
        if (next && next !== this.discoverTab) {
          cyberAudio.playHover();
          this.discoverTab = next;
          this.renderDiscoverHub();
        }
        return;
      }
      const nav = e.target.closest('[data-discover-nav]');
      if (nav) {
        this.deps.onNavigate?.(nav.dataset.discoverNav);
        return;
      }
      const launch = e.target.closest('[data-discover-launch]');
      if (launch) {
        this.deps.onLaunchGame?.(launch.dataset.discoverLaunch);
        return;
      }
      const work = e.target.closest('[data-discover-work]');
      if (work) {
        this.deps.onOpenWork?.(Number(work.dataset.discoverWork));
        return;
      }
      const oss = e.target.closest('[data-discover-oss]');
      if (oss) {
        this.deps.onOpenOss?.(oss.dataset.discoverOss);
        return;
      }
      const room = e.target.closest('[data-discover-room]');
      if (room) {
        this.deps.onJumpTrpgRoom?.(Number(room.dataset.discoverRoom));
      }
    });
  }

  destroy() {
    this._stopHeroTimer();
  }
}
