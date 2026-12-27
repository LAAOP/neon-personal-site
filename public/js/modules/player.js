import { $, api, escapeHtml, showToast, timeTagHtml } from '../api.js';

let initialized = false;
let getUserFn = () => null;
let depsRef = {};
let activeUsername = '';

function formatDurationCn(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs} 小时 ${remMin} 分` : `${hrs} 小时`;
}

function formatDateOnly(str) {
  const s = String(str || '').trim();
  return s ? s.slice(0, 10) : '--';
}

function renderLoading(username) {
  const mount = $('#playerProfileMount');
  if (!mount) return;
  mount.innerHTML = `
    <div class="cyber-card player-empty-card">
      <div class="bento-code">PLAYER_DOSSIER // SYNCING</div>
      <h2>正在检索玩家档案 @${escapeHtml(username)}…</h2>
      <div class="route-skeleton-grid" style="width:100%;margin-top:12px;">
        <div class="cyber-card route-skeleton-card"><span class="skeleton-bar sk-line-lg"></span><span class="skeleton-bar sk-line-md"></span></div>
        <div class="cyber-card route-skeleton-card"><span class="skeleton-bar sk-line-lg"></span><span class="skeleton-bar sk-line-md"></span></div>
      </div>
    </div>
  `;
}

function renderNotFound(username, errMsg = '') {
  const mount = $('#playerProfileMount');
  if (!mount) return;
  mount.innerHTML = `
    <div class="cyber-card player-empty-card">
      <div class="player-empty-ico" aria-hidden="true">🔒</div>
      <div class="bento-code">SIGNAL_404 // PRIVATE_OR_UNKNOWN</div>
      <h2>无法访问该玩家档案</h2>
      <p class="gb-time">${escapeHtml(errMsg || `玩家 @${username} 不存在，或已关闭档案公开权限（临时游客档案仅本人可见）。`)}</p>
      <div class="player-empty-actions">
        <button class="btn btn-sm btn-ghost-accent" type="button" data-nav="arcade">🕹 前往游戏厅</button>
        <button class="btn btn-sm btn-ghost" type="button" data-nav="home">← 返回主页</button>
      </div>
    </div>
  `;
}

function renderProfile(data) {
  const mount = $('#playerProfileMount');
  if (!mount || !data?.player) return;

  const { player, stats, topGames = [], bestScores = [], achievementWall = [], badges = [], multiplayer = null } = data;
  const initial = String(player.nickname || player.username || '?').slice(0, 1).toUpperCase();
  const color = player.avatar_color || '#00f0ff';

  const statusTags = [];
  if (player.role === 'admin') statusTags.push('<span class="role-pill">ADMIN</span>');
  if (player.is_guest) statusTags.push('<span class="badge badge-private">临时游客 · 仅本人可见</span>');
  else if (!player.profile_public) statusTags.push('<span class="badge badge-highlight">🔒 已关闭公开 · 仅本人可见</span>');

  const kpiCards = [
    { label: '总游玩局数', value: String(stats?.totalPlays ?? 0), sub: `${stats?.gamesPlayedCount ?? 0} 款游戏 · ${stats?.genresPlayedCount ?? 0} 个分类` },
    { label: '累计游玩时长', value: formatDurationCn(stats?.totalDurationMs ?? 0), sub: '记录自已入榜对局' },
    { label: '已解锁成就', value: String(stats?.achievementsUnlocked ?? 0), sub: `${achievementWall.length} 款游戏留痕` },
  ];
  if (multiplayer) {
    kpiCards.push({
      label: '在线联机战绩',
      value: `${multiplayer.wins} 胜 / ${multiplayer.matches} 局`,
      sub: `综合胜率 ${multiplayer.winRate}%`,
    });
  }

  const badgesHtml = badges
    .map((b) => {
      const pct = b.target > 0 ? Math.min(100, Math.round((b.progress / b.target) * 100)) : 0;
      return `
        <div class="player-badge-card ${b.unlocked ? 'is-unlocked' : 'is-locked'}">
          <div class="player-badge-ico" aria-hidden="true">${escapeHtml(b.icon || '🏅')}</div>
          <div class="player-badge-copy">
            <div class="player-badge-head">
              <strong>${escapeHtml(b.title)}</strong>
              ${b.unlocked ? '<span class="badge badge-success">已达成</span>' : `<span class="player-badge-prog">${Number(b.progress)}/${Number(b.target)}</span>`}
            </div>
            <div class="player-badge-desc">${escapeHtml(b.desc)}</div>
            <div class="player-badge-bar" aria-hidden="true"><span style="width:${pct}%;"></span></div>
          </div>
        </div>
      `;
    })
    .join('');

  const topGamesHtml = topGames.length
    ? topGames
        .map(
          (g) => `
          <button class="player-top-game-card" type="button" data-player-launch-game="${escapeHtml(g.slug)}">
            <div class="player-top-game-thumb">
              ${g.cover_url ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" width="160" height="90" loading="lazy" decoding="async" />` : '<span>🕹</span>'}
            </div>
            <div class="player-top-game-info">
              <strong>${escapeHtml(g.title)}</strong>
              <span class="gb-time">游玩 ${Number(g.plays)} 局 · ${escapeHtml(formatDurationCn(g.durationMs))}</span>
              <span class="player-best-pill">⭐ 最佳 ${Number(g.bestScore).toLocaleString()} ${escapeHtml(g.score_label || '分')}</span>
            </div>
          </button>
        `
        )
        .join('')
    : '<div class="gb-time">暂无街机游玩记录，去游戏厅挑战一局吧！</div>';

  const bestScoresHtml = bestScores.length
    ? `
      <div class="player-scores-table">
        ${bestScores
          .map(
            (s) => `
            <div class="player-score-row">
              <div class="player-score-game">
                <strong>${escapeHtml(s.title)}</strong>
                <span class="gb-time">共 ${Number(s.plays)} 局 · 最近 ${escapeHtml(formatDateOnly(s.lastPlayedAt))}</span>
              </div>
              <div class="player-score-val">
                <strong>${Number(s.bestScore).toLocaleString()}</strong>
                <small>${escapeHtml(s.score_label || '分')}</small>
              </div>
              <button class="btn btn-sm btn-ghost" type="button" data-player-launch-game="${escapeHtml(s.slug)}">开玩 →</button>
            </div>
          `
          )
          .join('')}
      </div>
    `
    : '<div class="gb-time">尚未留下任何排行榜成绩。</div>';

  const achWallHtml = achievementWall.length
    ? achievementWall
        .map(
          (grp) => `
          <div class="player-ach-group">
            <div class="player-ach-group-head">
              <button class="player-ach-game-link" type="button" data-player-launch-game="${escapeHtml(grp.slug)}">
                <strong>${escapeHtml(grp.title)}</strong>
                <span class="badge badge-primary">${Number(grp.unlockedCount)} / ${Math.max(Number(grp.totalCount || 0), Number(grp.unlockedCount))}</span>
              </button>
            </div>
            <div class="player-ach-chips">
              ${grp.items
                .map(
                  (it) => `
                  <div class="player-ach-chip" title="${escapeHtml(it.desc || it.title)}">
                    <span class="player-ach-chip-ico" aria-hidden="true">${escapeHtml(it.icon || '🏆')}</span>
                    <div class="player-ach-chip-copy">
                      <strong>${escapeHtml(it.title)}</strong>
                      <small>${escapeHtml(it.desc || '')}</small>
                    </div>
                    <span class="player-ach-chip-time">${timeTagHtml(it.unlocked_at)}</span>
                  </div>
                `
                )
                .join('')}
            </div>
          </div>
        `
        )
        .join('')
    : '<div class="gb-time">尚未解锁任何游戏成就，进入支持成就的机台即可点亮成就墙。</div>';

  mount.innerHTML = `
    <header class="cyber-card player-hero-card">
      <div class="player-hero-left">
        <div class="player-hero-avatar" style="--player-color:${escapeHtml(color)};" aria-hidden="true">${escapeHtml(initial)}</div>
        <div class="player-hero-meta">
          <div class="player-hero-name-row">
            <h1>${escapeHtml(player.nickname)}</h1>
            <span class="player-username-tag">@${escapeHtml(player.username)}</span>
            ${statusTags.join('')}
          </div>
          <p class="player-hero-bio">${escapeHtml(player.bio || '这位赛博旅人还没有写下个人签名。')}</p>
          <div class="player-hero-dates">
            <span>🗓 注册于 ${escapeHtml(formatDateOnly(player.created_at))}</span>
          </div>
        </div>
      </div>
      <div class="player-hero-actions">
        ${player.isOwner ? '<button class="btn btn-sm btn-ghost-accent" type="button" id="playerOpenAccPrivacyBtn">⚙ 隐私设置</button>' : ''}
        <button class="btn btn-sm btn-ghost" type="button" id="playerCopyLinkBtn">🔗 复制档案链接</button>
      </div>
    </header>

    <section class="player-kpi-grid" aria-label="玩家统计概览">
      ${kpiCards
        .map(
          (c) => `
          <div class="cyber-card player-kpi-card">
            <span class="bento-code">${escapeHtml(c.label)}</span>
            <strong class="player-kpi-val">${escapeHtml(c.value)}</strong>
            <small class="gb-time">${escapeHtml(c.sub)}</small>
          </div>
        `
        )
        .join('')}
    </section>

    <section class="cyber-card player-section-card">
      <div class="player-sec-head">
        <div>
          <span class="bento-code">CROSS_GAME_BADGES // 跨游戏徽章</span>
          <h2>🏅 玩家荣誉徽章</h2>
        </div>
        <span class="badge">${badges.filter((b) => b.unlocked).length} / ${badges.length}</span>
      </div>
      <div class="player-badges-grid">${badgesHtml}</div>
    </section>

    <section class="cyber-card player-section-card">
      <div class="player-sec-head">
        <div>
          <span class="bento-code">TOP_GAMES // 最常游玩</span>
          <h2>🕹 最常玩的 5 款游戏</h2>
        </div>
      </div>
      <div class="player-top-games-grid">${topGamesHtml}</div>
    </section>

    <div class="player-two-col">
      <section class="cyber-card player-section-card">
        <div class="player-sec-head">
          <div>
            <span class="bento-code">HIGH_SCORES // 个人最佳</span>
            <h2>⭐ 各游戏最佳成绩</h2>
          </div>
        </div>
        ${bestScoresHtml}
      </section>

      <section class="cyber-card player-section-card">
        <div class="player-sec-head">
          <div>
            <span class="bento-code">ACHIEVEMENT_WALL // 成就墙</span>
            <h2>🏆 游戏成就墙</h2>
          </div>
        </div>
        <div class="player-ach-wall">${achWallHtml}</div>
      </section>
    </div>
  `;
}

export function initPlayerProfile(getUser, deps = {}) {
  if (initialized) return;
  initialized = true;
  getUserFn = getUser;
  depsRef = deps;

  const mount = $('#playerProfileMount');
  mount?.addEventListener('click', (e) => {
    const launchBtn = e.target.closest('[data-player-launch-game]');
    if (launchBtn) {
      depsRef.onLaunchGame?.(launchBtn.dataset.playerLaunchGame);
      return;
    }
    if (e.target.closest('#playerOpenAccPrivacyBtn')) {
      depsRef.onOpenAccount?.();
      return;
    }
    if (e.target.closest('#playerCopyLinkBtn')) {
      const url = `${window.location.origin}${window.location.pathname}#u/${encodeURIComponent(activeUsername)}`;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(
          () => showToast('🔗 已复制玩家档案链接', 'ok'),
          () => prompt('复制档案链接：', url)
        );
      } else {
        prompt('复制档案链接：', url);
      }
    }
  });
}

export async function loadPlayerProfile(username) {
  const clean = String(username || '').trim().toLowerCase();
  const fallback = getUserFn()?.username || '';
  const target = clean || fallback;
  activeUsername = target;

  if (!target) {
    renderNotFound('', '请指定要查看的玩家用户名，或先登录查看自己的档案。');
    return;
  }

  renderLoading(target);
  try {
    const data = await api(`/api/players/${encodeURIComponent(target)}`);
    if (activeUsername !== target) return;
    renderProfile(data);
  } catch (err) {
    if (activeUsername !== target) return;
    renderNotFound(target, err?.message || '玩家不存在或档案未公开');
  }
}
