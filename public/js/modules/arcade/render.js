import { $, $$, escapeHtml, openModal, setNotice, timeTagHtml } from '../../api.js';
import { getPomodoroStatus } from '../todos.js';
import {
  GUEST_NICK_KEY,
  VALID_PAGE_SIZES,
  MAX_VISIBLE_GENRES,
  MAX_VISIBLE_HOT_TAGS,
  GENRE_META,
  GENRE_LABELS,
  GENRE_ICONS,
  st,
  getRecentPlayed,
  isCoarseTouchDevice,
  getGameCreator,
  getPlayersDisplayText,
  getMultiplayerBadgeText,
  prefersReducedMotionOrLowFx,
  stopFeaturedAutoplay,
  buildPageNumbers,
  stopBootTimer,
  stopScoreAnim,
  focusGameIframe,
} from './state.js';

export function startFeaturedAutoplay() {
  stopFeaturedAutoplay();
  if (st.featuredGamesCache.length <= 1 || st.featuredPaused || st.playerOpen || prefersReducedMotionOrLowFx()) {
    return;
  }
  st.featuredTimer = setInterval(() => {
    const viewEl = $('#view-arcade');
    if (st.featuredPaused || st.playerOpen || !viewEl?.classList.contains('active') || document.hidden) {
      return;
    }
    st.featuredIndex = (st.featuredIndex + 1) % st.featuredGamesCache.length;
    renderFeaturedStage(false);
  }, 6000);
}

export function renderFeaturedStage(restartTimer = true) {
  const stage = $('#arcadeFeaturedStage');
  if (!stage) return;

  if (!st.featuredGamesCache.length) {
    stage.style.display = 'none';
    stage.innerHTML = '';
    stopFeaturedAutoplay();
    return;
  }

  if (st.featuredIndex < 0 || st.featuredIndex >= st.featuredGamesCache.length) {
    st.featuredIndex = 0;
  }

  const g = st.featuredGamesCache[st.featuredIndex];
  const rankNo = st.featuredIndex + 1;
  const creator = getGameCreator(g);
  const playersText = getPlayersDisplayText(g);
  const mpBadge = getMultiplayerBadgeText(g);
  const isOnlineOnly = g.multiplayer_mode === 'online';
  const canOnline = g.multiplayer_mode === 'online' || g.multiplayer_mode === 'both';
  const tags = Array.isArray(g.tags) ? g.tags : [];
  const topScoreText = g.topScore ? `🏆 榜首 ${g.topScore.score} ${g.score_label || '分'}` : '';

  const coverHtml = g.cover_url
    ? `<img class="arcade-hero-img" src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" decoding="async" />`
    : `
      <div class="arcade-cover-placeholder arcade-hero-placeholder">
        <span class="arcade-placeholder-code">FEATURED // #0${rankNo}</span>
        <strong>${escapeHtml(g.title)}</strong>
      </div>
    `;

  const tagsHtml = tags
    .map(
      (t) =>
        `<button class="arcade-tag-chip" type="button" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    )
    .join('');

  const thumbsHtml = st.featuredGamesCache
    .map((item, idx) => {
      const activeCls = idx === st.featuredIndex ? 'active' : '';
      return `
        <button class="arcade-hero-thumb ${activeCls}" type="button" data-hero-thumb-idx="${idx}" aria-label="切换到第 ${idx + 1} 个精选：${escapeHtml(item.title)}" aria-pressed="${idx === st.featuredIndex}">
          <div class="arcade-hero-thumb-media">
            ${
              item.cover_url
                ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.title)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">🕹</span>`
            }
            <span class="arcade-hero-thumb-rank">#${idx + 1}</span>
          </div>
          <span class="arcade-hero-thumb-title">${escapeHtml(item.title)}</span>
        </button>
      `;
    })
    .join('');

  stage.style.display = 'block';
  stage.innerHTML = `
    <div class="arcade-featured-head">
      <div class="arcade-sub-kicker">FEATURED // 主打街机舞台</div>
      <div class="arcade-featured-meta-right">
        <span class="arcade-featured-hint">悬停大封面查看玩法详情</span>
        <span class="arcade-featured-counter">${String(rankNo).padStart(2, '0')} / ${String(st.featuredGamesCache.length).padStart(2, '0')}</span>
      </div>
    </div>

    <div class="arcade-hero-viewport" tabindex="0" data-hero-slug="${escapeHtml(g.slug)}" data-mp-mode="${escapeHtml(g.multiplayer_mode || 'solo')}">
      ${coverHtml}
      <div class="arcade-hero-vignette" aria-hidden="true"></div>
      <span class="arcade-hud-corner tl" aria-hidden="true"></span>
      <span class="arcade-hud-corner tr" aria-hidden="true"></span>
      <span class="arcade-hud-corner bl" aria-hidden="true"></span>
      <span class="arcade-hud-corner br" aria-hidden="true"></span>

      ${
        st.featuredGamesCache.length > 1
          ? `
            <button class="arcade-hero-nav prev" type="button" data-hero-step="-1" aria-label="上一款精选游戏">‹</button>
            <button class="arcade-hero-nav next" type="button" data-hero-step="1" aria-label="下一款精选游戏">›</button>
          `
          : ''
      }

      <!-- 默认极简角标：不遮挡大封面画面 -->
      <div class="arcade-hero-minimal">
        <div class="arcade-hero-minimal-badges">
          <span class="arcade-rank-pill">🔥 主打精选 #${rankNo}</span>
          ${mpBadge ? `<span class="arcade-hero-mp-pill">${escapeHtml(mpBadge)}</span>` : ''}
          <span class="arcade-hero-play-pill">▶ ${Number(g.play_count || 0)} 次游玩</span>
        </div>
        <h3 class="arcade-hero-minimal-title">${escapeHtml(g.title)}</h3>
      </div>

      <!-- 悬停 / 聚焦浮现的赛博毛玻璃详情层 -->
      <div class="arcade-hero-hover-card">
        <div class="arcade-hero-hover-top">
          <span class="arcade-rank-pill">🔥 主打精选 #${rankNo}</span>
          <span class="arcade-hero-genre-tag">${escapeHtml(GENRE_LABELS[g.genre] || g.genre)}</span>
          <button class="arcade-creator-chip" type="button" data-filter-creator="${escapeHtml(creator)}" title="按创建者筛选">✦ 创建者：${escapeHtml(creator)}</button>
        </div>
        <div class="arcade-hero-hover-title-block">
          <h3 class="arcade-hero-hover-title">${escapeHtml(g.title)}</h3>
          ${g.subtitle_en ? `<span class="arcade-hero-subtitle-en">${escapeHtml(g.subtitle_en)}</span>` : ''}
        </div>
        <p class="arcade-hero-hover-summary">${escapeHtml(g.summary || '点击立即进入赛博机台开玩！')}</p>
        ${tagsHtml ? `<div class="arcade-hero-hover-tags">${tagsHtml}</div>` : ''}
        <div class="arcade-hero-hover-stats">
          <span>👥 ${escapeHtml(playersText)}</span>
          <span>▶ ${Number(g.play_count || 0)} 次游玩</span>
          ${topScoreText ? `<span>${escapeHtml(topScoreText)}</span>` : ''}
        </div>
        <div class="arcade-hero-hover-actions">
          ${
            isOnlineOnly
              ? `<button class="btn btn-primary btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 开设联机房</button>`
              : `
                <button class="btn btn-primary btn-sm" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 立即开玩</button>
                ${canOnline ? `<button class="btn btn-ghost-accent btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 开设联机房</button>` : ''}
              `
          }
        </div>
      </div>
    </div>

    <!-- 触屏 / 手机端常驻简洁信息条 -->
    <div class="arcade-hero-touch-bar">
      <div class="arcade-hero-touch-info">
        <div class="arcade-hero-touch-head">
          <strong>${escapeHtml(g.title)}</strong>
          <button class="arcade-creator-chip" type="button" data-filter-creator="${escapeHtml(creator)}">✦ ${escapeHtml(creator)}</button>
        </div>
        <p>${escapeHtml(g.summary || '点击立即开玩')}</p>
      </div>
      <div class="arcade-hero-touch-actions">
        ${
          isOnlineOnly
            ? `<button class="btn btn-ghost-accent btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>`
            : `
              <button class="btn btn-ghost-accent btn-sm" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>
              ${canOnline ? `<button class="btn btn-ghost btn-sm" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>` : ''}
            `
        }
      </div>
    </div>

    <!-- 底部 5 张迷你封面缩略图条 -->
    ${st.featuredGamesCache.length > 1 ? `<div class="arcade-hero-thumbs">${thumbsHtml}</div>` : ''}
  `;

  if (restartTimer) {
    startFeaturedAutoplay();
  }
}

export function renderSortTabs() {
  $$('#arcadeSortTabs [data-arcade-sort]').forEach((btn) => {
    const isAct = btn.dataset.arcadeSort === st.activeSort;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

export function renderPlayersModeBar() {
  $$('#arcadePlayersModeBar [data-arcade-players]').forEach((btn) => {
    const isAct = btn.dataset.arcadePlayers === st.activePlayersMode;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

export function renderGenreBar() {
  const bar = $('#arcadeGenreBar');
  if (!bar) return;

  const countsByGenre = {};
  for (const g of st.allGamesCache) {
    const k = String(g.genre || 'arcade').trim().toLowerCase();
    countsByGenre[k] = (countsByGenre[k] || 0) + 1;
  }

  // 动态按“当前有游戏”的分类自动生长，按游戏数降序排列；确保已选分类始终可见
  const activeCatalog = GENRE_META.filter((m) => m.id).filter(
    (m) => (countsByGenre[m.id] || 0) > 0 || st.activeGenre === m.id
  );
  // 若有未来扩展出的自定义 genre 也自动纳入
  for (const k of Object.keys(countsByGenre)) {
    if (!activeCatalog.some((m) => m.id === k)) {
      activeCatalog.push({ id: k, label: GENRE_LABELS[k] || k, icon: '🎮' });
    }
  }
  activeCatalog.sort(
    (a, b) => (countsByGenre[b.id] || 0) - (countsByGenre[a.id] || 0)
  );

  const hasOverflow = activeCatalog.length > MAX_VISIBLE_GENRES;
  const visibleCatalog = st.showAllGenres ? activeCatalog : activeCatalog.slice(0, MAX_VISIBLE_GENRES);
  if (!st.showAllGenres && st.activeGenre && !visibleCatalog.some((m) => m.id === st.activeGenre)) {
    const chosen = activeCatalog.find((m) => m.id === st.activeGenre);
    if (chosen) visibleCatalog.push(chosen);
  }

  const parts = [
    `<button class="chip-btn ${st.activeGenre === '' ? 'active' : ''}" type="button" role="tab" aria-selected="${st.activeGenre === ''}" data-arcade-genre="">
      <span>全部</span>
      <span class="arcade-chip-cnt">${st.allGamesCache.length}</span>
    </button>`,
  ];

  for (const m of visibleCatalog) {
    const cnt = countsByGenre[m.id] || 0;
    const isAct = st.activeGenre === m.id;
    const ico = GENRE_ICONS[m.id] || m.icon || '';
    parts.push(`
      <button class="chip-btn ${isAct ? 'active' : ''}" type="button" role="tab" aria-selected="${isAct}" data-arcade-genre="${escapeHtml(m.id)}">
        <span>${ico ? `${ico} ` : ''}${escapeHtml(m.label)}</span>
        <span class="arcade-chip-cnt">${cnt}</span>
      </button>
    `);
  }

  if (hasOverflow) {
    const hiddenCount = activeCatalog.length - MAX_VISIBLE_GENRES;
    parts.push(`
      <button class="chip-btn arcade-more-toggle-chip" type="button" data-toggle-more-genres="1" data-pet-avoid="1" aria-expanded="${st.showAllGenres}">
        <span>${st.showAllGenres ? '收起分类 ▲' : `更多分类 +${hiddenCount} ▾`}</span>
      </button>
    `);
  }

  bar.innerHTML = parts.join('');
}

export function renderHotTagsBar() {
  const row = $('#arcadeHotTagsRow');
  const bar = $('#arcadeHotTagsBar');
  if (!row || !bar) return;

  const tagCounts = new Map();
  for (const g of st.allGamesCache) {
    for (const raw of Array.isArray(g.tags) ? g.tags : []) {
      const t = String(raw || '').trim();
      if (!t) continue;
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }

  const sortedTags = Array.from(tagCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  if (!sortedTags.length) {
    row.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  row.style.display = 'flex';
  const hasOverflow = sortedTags.length > MAX_VISIBLE_HOT_TAGS;
  const visibleTags = st.showAllHotTags ? sortedTags : sortedTags.slice(0, MAX_VISIBLE_HOT_TAGS);

  const html = visibleTags.map((t) => {
    const isAct = st.activeTag && st.activeTag.toLowerCase() === t.name.toLowerCase();
    return `
      <button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-hot-tag="${escapeHtml(t.name)}">
        #${escapeHtml(t.name)} <span class="arcade-chip-cnt">${t.count}</span>
      </button>
    `;
  });

  if (hasOverflow) {
    const rest = sortedTags.length - MAX_VISIBLE_HOT_TAGS;
    html.push(`
      <button class="arcade-tag-chip arcade-more-toggle-chip" type="button" data-toggle-more-tags="1" aria-expanded="${st.showAllHotTags}">
        ${st.showAllHotTags ? '收起 ▲' : `更多标签 +${rest} ▾`}
      </button>
    `);
  }

  bar.innerHTML = html.join('');
}

export function renderPaginationBar() {
  const bar = $('#arcadePaginationBar');
  if (!bar) return;

  const total = st.filteredGamesCache.length;
  const totalPages = Math.max(1, Math.ceil(total / st.pageSize));
  if (total === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  if (st.currentPage > totalPages) st.currentPage = totalPages;
  if (st.currentPage < 1) st.currentPage = 1;

  const startIdx = (st.currentPage - 1) * st.pageSize + 1;
  const endIdx = Math.min(total, st.currentPage * st.pageSize);
  const nums = buildPageNumbers(st.currentPage, totalPages);

  const pagesHtml =
    totalPages > 1
      ? `
        <div class="steam-page-btns" role="navigation" aria-label="游戏列表分页" data-pet-avoid="1">
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-arcade-page="${st.currentPage - 1}" ${st.currentPage <= 1 ? 'disabled' : ''} aria-label="上一页">‹ 上一页</button>
          ${nums
            .map((n) =>
              n === '…'
                ? '<span class="steam-page-ellipsis" aria-hidden="true">…</span>'
                : `<button class="btn btn-sm ${n === st.currentPage ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-arcade-page="${n}" ${n === st.currentPage ? 'aria-current="page"' : ''}>${n}</button>`
            )
            .join('')}
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-arcade-page="${st.currentPage + 1}" ${st.currentPage >= totalPages ? 'disabled' : ''} aria-label="下一页">下一页 ›</button>
        </div>
      `
      : '';

  const sizeOpts = VALID_PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${sz === st.pageSize ? ' selected' : ''}>每页 ${sz} 款</option>`
  ).join('');

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 款 · 共 <strong>${total}</strong> 款</span>
      <select class="steam-page-size-sel" id="arcadePageSizeSelect" aria-label="每页显示数量">${sizeOpts}</select>
    </div>
    ${pagesHtml}
  `;
}

export function renderActiveFiltersBar() {
  const bar = $('#arcadeActiveFiltersBar');
  if (!bar) return;

  const pills = [];
  if (st.activeTag) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-clear-filter="tag" aria-label="移除标签筛选 ${escapeHtml(st.activeTag)}">
        <span>#${escapeHtml(st.activeTag)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (st.activeCreator) {
    pills.push(`
      <button class="arcade-active-pill is-creator" type="button" data-clear-filter="creator" aria-label="移除创建者筛选 ${escapeHtml(st.activeCreator)}">
        <span>创建者: ${escapeHtml(st.activeCreator)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }

  if (!pills.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  bar.style.display = 'flex';
  bar.innerHTML = `
    <span class="arcade-active-label">已选条件：</span>
    ${pills.join('')}
    <button class="arcade-clear-all-link" type="button" data-clear-filter="all">清除全部筛选</button>
  `;
}

export function renderContinueStrip() {
  const wrap = $('#arcadeContinueWrap');
  const strip = $('#arcadeContinueStrip');
  if (!wrap || !strip) return;

  const recent = getRecentPlayed();
  const bySlug = new Map(st.allGamesCache.map((g) => [g.slug, g]));
  const items = recent.map((r) => bySlug.get(r.slug)).filter(Boolean);

  if (!items.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = items
    .map((g) => {
      const bestText =
        g.myBest !== null && g.myBest !== undefined
          ? `⭐ 最佳 ${g.myBest} ${g.score_label}`
          : g.topScore
            ? `🏆 榜首 ${g.topScore.score}`
            : '继续挑战';
      return `
        <button class="arcade-continue-card" type="button" data-launch-game="${escapeHtml(g.slug)}">
          <div class="arcade-continue-thumb">
            ${
              g.cover_url
                ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">🕹</span>`
            }
          </div>
          <div class="arcade-continue-info">
            <strong>${escapeHtml(g.title)}</strong>
            <span class="gb-time">${escapeHtml(bestText)}</span>
          </div>
        </button>
      `;
    })
    .join('');
}

export function renderLiveRoomsStrip() {
  const wrap = $('#arcadeLiveRoomsWrap');
  const strip = $('#arcadeLiveRoomsStrip');
  if (!wrap || !strip) return;

  if (!st.liveRoomsCache.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = st.liveRoomsCache
    .map((r) => {
      const statusText = r.status === 'waiting' ? '等待开局' : '对局中';
      const statusCls = r.status === 'waiting' ? 'badge-success' : 'badge-highlight';
      const btnText = r.isMember ? '回到房间' : r.canJoin ? '加入' : '观战';
      const roundsTag = Number(r.targetRounds || 0) > 0 ? ` · ${Number(r.targetRounds)}局赛` : '';
      return `
        <div class="arcade-live-room-card">
          <div class="arcade-live-room-top">
            <strong class="arcade-live-room-title">${escapeHtml(r.gameTitle || r.gameSlug)}</strong>
            <span class="badge ${statusCls}">${statusText}</span>
          </div>
          <div class="arcade-live-room-meta">
            <span class="arcade-live-room-code">ROOM ${escapeHtml(r.code)}</span>
            <span>👥 ${Number(r.occupied || 0)}/${Number(r.maxPlayers || 2)}${roundsTag}</span>
            <span>房主: ${escapeHtml(r.hostNickname || '房主')}</span>
          </div>
          <button class="btn btn-sm ${r.canJoin || r.isMember ? 'btn-ghost-accent' : 'btn-ghost'}" type="button" data-join-live-room="${escapeHtml(r.code)}">${btnText}</button>
        </div>
      `;
    })
    .join('');
}

export function renderRetroRoomsStrip() {
  const wrap = $('#arcadeRetroRoomsWrap');
  const strip = $('#arcadeRetroRoomsStrip');
  if (!wrap || !strip) return;

  const list = Array.isArray(st.retroRoomsCache) ? st.retroRoomsCache : [];
  if (!list.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = list
    .map((r) => {
      const romTitle = r.romMeta?.name ? `📼 ${r.romMeta.name}` : '📼 等待房主插卡 (FC)';
      const isFull = Number(r.occupied || 0) >= 2 && !r.isMember;
      const statusText = isFull ? '对局中' : '等 2P 加入';
      const statusCls = isFull ? 'badge-highlight' : 'badge-success';
      const btnText = r.isMember ? '回到联机舱' : isFull ? '房间已满' : '加入 2P';
      return `
        <div class="arcade-live-room-card">
          <div class="arcade-live-room-top">
            <strong class="arcade-live-room-title">${escapeHtml(romTitle)}</strong>
            <span class="badge ${statusCls}">${statusText}</span>
          </div>
          <div class="arcade-live-room-meta">
            <span class="arcade-live-room-code">RETRO ${escapeHtml(r.code)}</span>
            <span>👥 ${Number(r.occupied || 0)}/2</span>
            <span>房主: ${escapeHtml(r.hostNickname || '房主')}</span>
          </div>
          <button class="btn btn-sm ${r.canJoin || r.isMember ? 'btn-ghost-accent' : 'btn-ghost'}" type="button" data-join-retro-room="${escapeHtml(r.code)}" ${isFull ? 'disabled' : ''}>${btnText}</button>
        </div>
      `;
    })
    .join('');
}

export function renderControlsMiniList(controls) {
  const arr = (Array.isArray(controls) ? controls : [])
    .map((c) => ({
      keys: String(c?.keys ?? c?.key ?? '').trim(),
      desc: String(c?.desc ?? c?.action ?? '').trim(),
    }))
    .filter((c) => c.keys || c.desc)
    .slice(0, 3);
  if (!arr.length) {
    return '<div class="arcade-preview-ctrl-empty">鼠标点击或触屏操作，进入机台查看完整说明</div>';
  }
  return arr
    .map(
      (c) => `
        <div class="arcade-preview-ctrl-row">
          <kbd>${escapeHtml(c.keys)}</kbd>
          <span>${escapeHtml(c.desc)}</span>
        </div>
      `
    )
    .join('');
}

export function renderHoverPreview(slug) {
  const panel = $('#arcadeHoverPreview');
  if (!panel) return;

  const game =
    st.filteredGamesCache.find((g) => g.slug === slug) ||
    st.filteredGamesCache[0] ||
    null;

  if (!game) {
    panel.innerHTML = `
      <div class="arcade-preview-empty">
        <div class="arcade-preview-empty-ico">📡</div>
        <strong>暂无可预览机台</strong>
        <p class="gb-time">调整上方分类、人数或搜索词以浏览更多游戏。</p>
      </div>
    `;
    return;
  }

  st.previewSlug = game.slug;
  const creator = getGameCreator(game);
  const genreLabel = GENRE_LABELS[game.genre] || game.genre;
  const playersText = getPlayersDisplayText(game);
  const mpBadge = getMultiplayerBadgeText(game);
  const isOnlineOnly = game.multiplayer_mode === 'online';
  const canOnline = game.multiplayer_mode === 'online' || game.multiplayer_mode === 'both';
  const tags = Array.isArray(game.tags) ? game.tags : [];
  const topText = game.topScore ? `${game.topScore.score} ${game.score_label || '分'}` : '虚位以待';
  const myText =
    game.myBest !== null && game.myBest !== undefined
      ? `${game.myBest} ${game.score_label || '分'}`
      : '暂无记录';

  const coverHtml = game.cover_url
    ? `<img src="${escapeHtml(game.cover_url)}" alt="${escapeHtml(game.title)}" decoding="async" />`
    : `
      <div class="arcade-cover-placeholder">
        <span class="arcade-placeholder-code">PREVIEW</span>
        <strong>${escapeHtml(game.title)}</strong>
      </div>
    `;

  const tagsHtml = tags
    .map((t) => {
      const isAct = st.activeTag && st.activeTag.toLowerCase() === String(t).toLowerCase();
      return `<button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  panel.innerHTML = `
    <div class="arcade-preview-head">
      <div class="arcade-preview-title-wrap">
        <h3 class="arcade-preview-title">${escapeHtml(game.title)}</h3>
        ${game.subtitle_en ? `<div class="arcade-preview-subtitle">${escapeHtml(game.subtitle_en)}</div>` : ''}
      </div>
      <div class="arcade-preview-badges">
        <span class="arcade-preview-stat-pill">▶ ${Number(game.play_count || 0)} 次</span>
        ${mpBadge ? `<span class="arcade-preview-mp-pill">${escapeHtml(mpBadge)}</span>` : `<span class="arcade-preview-stat-pill">👤 单人</span>`}
      </div>
    </div>

    <div class="arcade-preview-cover">
      ${coverHtml}
    </div>

    <p class="arcade-preview-summary">${escapeHtml(game.summary || '点击下方按钮直接进入机台体验。')}</p>

    <div class="arcade-preview-taxo">
      <div class="arcade-preview-tags">${tagsHtml}</div>
      <div class="arcade-preview-creator-row">
        <button class="arcade-creator-chip ${st.activeCreator && st.activeCreator.toLowerCase() === creator.toLowerCase() ? 'active' : ''}" type="button" data-filter-creator="${escapeHtml(creator)}">✦ 创建者：${escapeHtml(creator)}</button>
        <span class="arcade-preview-genre-meta">${escapeHtml(genreLabel)} · ${escapeHtml(playersText)}</span>
      </div>
    </div>

    <div class="arcade-preview-section">
      <div class="arcade-preview-section-kicker">CONTROLS // 快捷操作</div>
      <div class="arcade-preview-controls">${renderControlsMiniList(game.controls)}</div>
    </div>

    <div class="arcade-preview-scores">
      <div class="arcade-preview-score-box">
        <span>🏆 全站最高</span>
        <strong>${escapeHtml(topText)}</strong>
      </div>
      <div class="arcade-preview-score-box">
        <span>⭐ 我的最佳</span>
        <strong>${escapeHtml(myText)}</strong>
      </div>
    </div>

    <div class="arcade-preview-actions">
      ${
        isOnlineOnly
          ? `<button class="btn btn-ghost-accent arcade-preview-cta" type="button" data-launch-online="${escapeHtml(game.slug)}">🌐 开设联机房</button>`
          : `
            <button class="btn btn-ghost-accent arcade-preview-cta" type="button" data-launch-solo="${escapeHtml(game.slug)}">▶ 单人开玩</button>
            ${canOnline ? `<button class="btn btn-ghost arcade-preview-cta" type="button" data-launch-online="${escapeHtml(game.slug)}">🌐 开设联机房</button>` : ''}
          `
      }
    </div>
  `;
}

export function updatePreviewSelection(slug) {
  if (!slug || slug === st.previewSlug) return;
  st.previewSlug = slug;
  $$('#arcadeGamesGrid .arcade-row').forEach((row) => {
    row.classList.toggle('is-previewing', row.dataset.gameSlug === slug);
  });
  renderHoverPreview(slug);
}

export function renderGamesGrid() {
  const grid = $('#arcadeGamesGrid');
  if (!grid) return;

  const user = st.getUserFn();
  const isAdmin = user?.role === 'admin';

  const totalPlays = st.allGamesCache.reduce((sum, g) => sum + Number(g.play_count || 0), 0);
  const statsEl = $('#arcadeStatsText');
  if (statsEl) {
    statsEl.textContent = `${st.allGamesCache.length} 款游戏 · 累计 ${totalPlays} 局`;
  }

  const addBtn = $('#arcadeAddGameBtn');
  if (addBtn) {
    addBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  if (!st.filteredGamesCache.length) {
    st.previewSlug = '';
    renderPaginationBar();
    if (!st.allGamesCache.length) {
      grid.innerHTML = isAdmin
        ? `
          <div class="cyber-card arcade-empty-card">
            <div class="arcade-empty-ico">🕹</div>
            <h3>接入第一台游戏机</h3>
            <p class="gb-time">粘贴任意单文件 HTML 小游戏代码，自动静态体检、隔离运行并接入排行榜与云存档。</p>
            <button class="btn btn-ghost-accent btn-sm" type="button" id="arcadeEmptyAddBtn">+ 接入新游戏</button>
          </div>
        `
        : `
          <div class="cyber-card arcade-empty-card">
            <div class="arcade-empty-ico">📡</div>
            <h3>机台正在调试中…</h3>
            <p class="gb-time">站长的第一批霓虹街机正在接入神经网格，敬请期待。</p>
          </div>
        `;
    } else {
      grid.innerHTML = `
        <div class="cyber-card arcade-empty-card">
          <h3>当前筛选下暂无匹配游戏</h3>
          <p class="gb-time">试试切换其他玩法分类、人数模式或清空标签筛选。</p>
          <button class="btn btn-ghost btn-sm" type="button" id="arcadeResetFilterBtn">清除全部筛选</button>
        </div>
      `;
    }
    renderHoverPreview('');
    return;
  }

  const totalPages = Math.max(1, Math.ceil(st.filteredGamesCache.length / st.pageSize));
  if (st.currentPage > totalPages) st.currentPage = totalPages;
  if (st.currentPage < 1) st.currentPage = 1;
  const pageStart = (st.currentPage - 1) * st.pageSize;
  const pageItems = st.filteredGamesCache.slice(pageStart, pageStart + st.pageSize);

  if (!pageItems.some((g) => g.slug === st.previewSlug)) {
    st.previewSlug = pageItems[0].slug;
  }

  grid.innerHTML = pageItems
    .map((g, localIdx) => {
      const idx = pageStart + localIdx;
      const genreLabel = GENRE_LABELS[g.genre] || g.genre;
      const creator = getGameCreator(g);
      const playersText = getPlayersDisplayText(g);
      const mpBadgeText = getMultiplayerBadgeText(g);
      const isOnlineOnly = g.multiplayer_mode === 'online';
      const isBothMode = g.multiplayer_mode === 'both';
      const isPreviewing = g.slug === st.previewSlug;
      const isExpanded = g.slug === st.expandedRowSlug;

      const statusBadge =
        isAdmin && g.status === 'draft'
          ? '<span class="badge badge-highlight">草稿</span>'
          : isAdmin && g.status === 'hidden'
            ? '<span class="badge badge-private">隐藏</span>'
            : '';

      const adminMenu = isAdmin
        ? `
          <div class="dropdown-wrap arcade-card-admin-wrap" data-stop-launch="1">
            <button class="icon-act-btn arcade-card-more-btn" type="button" data-arcade-menu-btn="${escapeHtml(g.slug)}" aria-label="机台管理菜单">⋯</button>
            <div class="cyber-dropdown arcade-card-dropdown" id="arcadeMenu-${escapeHtml(g.slug)}">
              <button class="dropdown-item" type="button" data-arcade-edit="${escapeHtml(g.slug)}">✎ 编辑信息与创建者</button>
              <button class="dropdown-item" type="button" data-arcade-toggle-status="${escapeHtml(g.slug)}" data-next-status="${g.status === 'published' ? 'hidden' : 'published'}">
                ${g.status === 'published' ? '👁 设为隐藏下架' : '🚀 发布上线'}
              </button>
              <hr class="dropdown-sep" />
              <button class="dropdown-item danger" type="button" data-arcade-delete="${escapeHtml(g.slug)}">🗑 删除机台</button>
            </div>
          </div>
        `
        : '';

      const coverHtml = g.cover_url
        ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" loading="lazy" decoding="async" />`
        : `
          <div class="arcade-cover-placeholder arcade-row-placeholder">
            <span class="arcade-placeholder-code">#${String(idx + 1).padStart(2, '0')}</span>
            <strong>${escapeHtml(g.title)}</strong>
          </div>
        `;

      const tagsHtml = (Array.isArray(g.tags) ? g.tags : [])
        .map((t) => {
          const isAct = st.activeTag && st.activeTag.toLowerCase() === String(t).toLowerCase();
          return `<button class="arcade-tag-chip ${isAct ? 'active' : ''}" type="button" data-stop-launch="1" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
        })
        .join('');

      const creatorAct = st.activeCreator && st.activeCreator.toLowerCase() === creator.toLowerCase();
      const scoreMeta =
        g.myBest !== null && g.myBest !== undefined
          ? `⭐ 最佳 ${g.myBest}`
          : g.topScore
            ? `🏆 榜首 ${g.topScore.score}`
            : '';

      const actionsHtml = isBothMode
        ? `
          <button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>
          <button class="btn btn-sm btn-ghost arcade-row-act-btn" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>
        `
        : isOnlineOnly
          ? `<button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-online="${escapeHtml(g.slug)}">🌐 联机</button>`
          : `<button class="btn btn-sm btn-ghost-accent arcade-row-act-btn" type="button" data-launch-solo="${escapeHtml(g.slug)}">▶ 开玩</button>`;

      return `
        <article class="arcade-row ${isPreviewing ? 'is-previewing' : ''} ${isExpanded ? 'is-expanded' : ''}" tabindex="0" data-game-slug="${escapeHtml(g.slug)}" data-launch-game="${escapeHtml(g.slug)}" data-mp-mode="${escapeHtml(g.multiplayer_mode || 'solo')}" aria-label="${escapeHtml(g.title)}">
          <div class="arcade-row-thumb">
            ${coverHtml}
            ${mpBadgeText ? `<span class="arcade-row-mp-badge">${escapeHtml(mpBadgeText)}</span>` : ''}
          </div>

          <div class="arcade-row-main">
            <div class="arcade-row-title-line">
              <h3 class="arcade-row-title">${escapeHtml(g.title)}</h3>
              ${g.featured ? '<span class="arcade-featured-star" title="站长推荐">⭐ 精选</span>' : ''}
              ${statusBadge}
            </div>

            <div class="arcade-row-tags-line" data-stop-launch="1">
              ${tagsHtml}
              <button class="arcade-creator-chip ${creatorAct ? 'active' : ''}" type="button" data-filter-creator="${escapeHtml(creator)}" title="点击按创建者筛选">✦ ${escapeHtml(creator)}</button>
            </div>

            <div class="arcade-row-meta-line">
              <span>${escapeHtml(genreLabel)}</span>
              <span class="arcade-meta-dot" aria-hidden="true">·</span>
              <span>${escapeHtml(playersText)}</span>
              <span class="arcade-meta-dot" aria-hidden="true">·</span>
              <span>▶ 游玩 ${Number(g.play_count || 0)} 次</span>
              ${scoreMeta ? `<span class="arcade-meta-dot" aria-hidden="true">·</span><span>${escapeHtml(scoreMeta)}</span>` : ''}
            </div>

            <!-- 中窄屏（≤1139px）行内简介与可展开操作提示 -->
            <p class="arcade-row-compact-summary">${escapeHtml(g.summary || '点击开玩体验')}</p>
            <div class="arcade-row-expand-body">
              <p class="arcade-row-expand-full">${escapeHtml(g.summary || '暂无补充说明')}</p>
              <div class="arcade-row-expand-controls">${renderControlsMiniList(g.controls)}</div>
            </div>
          </div>

          <div class="arcade-row-actions" data-stop-launch="1">
            <div class="arcade-row-btn-stack">
              ${actionsHtml}
            </div>
            ${adminMenu}
          </div>
        </article>
      `;
    })
    .join('');

  renderPaginationBar();
  renderHoverPreview(st.previewSlug);
}

export function syncFocusWarnBanner() {
  const banner = $('#arcadeFocusWarnBanner');
  if (!banner) return;
  const st = getPomodoroStatus();
  if (st.running && !st.isBreak && !st.focusWarnDismissed) {
    banner.style.display = 'flex';
  } else {
    banner.style.display = 'none';
    if (!st.running || st.isBreak) st.focusWarnDismissed = false;
  }
}

export function resetAllFilters() {
  st.activeGenre = '';
  st.activePlayersMode = 'all';
  st.activeTag = '';
  st.activeCreator = '';
  st.searchQuery = '';
  st.currentPage = 1;
  if ($('#arcadeSearchInput')) $('#arcadeSearchInput').value = '';
}

export function renderDailyChallengeCard() {
  const card = $('#arcadeDailyCard');
  if (!card) return;
  const ch = st.dailyChallengeCache;
  if (!ch || !ch.game) {
    card.style.display = 'none';
    card.innerHTML = '';
    return;
  }

  const g = ch.game;
  const user = st.getUserFn();
  const top10 = Array.isArray(ch.top10) ? ch.top10 : [];
  const myBest = ch.myBest || null;
  const medals = ['🥇', '🥈', '🥉'];

  const myStatusHtml = myBest
    ? `<span class="arcade-daily-my-pill">⭐ 我的今日排名 <strong>#${Number(myBest.rank)}</strong> · ${Number(myBest.score).toLocaleString()} ${escapeHtml(g.score_label || '分')}</span>`
    : user
      ? '<span class="arcade-daily-my-pill is-empty">今日尚未上榜 · 每天仅计最佳一次</span>'
      : '<span class="arcade-daily-my-pill is-empty">今日同种子竞技 · 登录后记录个人周赛累计榜</span>';

  const topHtml = top10.length
    ? top10
        .map((s, idx) => {
          const isMine = user && Number(s.user_id) === Number(user.id);
          const nickHtml = s.username
            ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
            : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
          return `
            <div class="arcade-daily-lb-row ${isMine ? 'is-me' : ''}">
              <span class="arcade-lb-rank">${medals[idx] || `#${idx + 1}`}</span>
              ${nickHtml}
              <strong class="arcade-lb-score">${Number(s.score).toLocaleString()} <small>${escapeHtml(g.score_label || '分')}</small></strong>
            </div>
          `;
        })
        .join('')
    : '<div class="gb-time">今日种子榜虚位以待，快来拿下首杀！</div>';

  card.style.display = 'grid';
  card.innerHTML = `
    <div class="arcade-daily-left">
      <div class="arcade-daily-kicker-row">
        <span class="badge badge-highlight">⚡ 今日挑战 · ${escapeHtml(ch.date)}</span>
        <span class="badge">周赛 ${escapeHtml(ch.week || '')}</span>
        <span class="arcade-daily-seed-pill">SEED: ${escapeHtml(String(ch.seed || '').toUpperCase())}</span>
      </div>
      <div class="arcade-daily-game-row">
        <div class="arcade-daily-thumb">
          ${g.cover_url ? `<img src="${escapeHtml(g.cover_url)}" alt="${escapeHtml(g.title)}" width="160" height="90" decoding="async" />` : '<span>🕹</span>'}
        </div>
        <div class="arcade-daily-copy">
          <h3>${escapeHtml(g.title)}</h3>
          <p>${escapeHtml(g.summary || '全站玩家使用同一今日随机种子竞技，每人每天仅计最佳成绩并自动计入本周周赛榜！')}</p>
          <div class="arcade-daily-actions">
            <button class="btn btn-sm btn-ghost-accent" type="button" data-launch-daily="${escapeHtml(g.slug)}">⚡ 立即挑战今日种子</button>
            ${myStatusHtml}
          </div>
        </div>
      </div>
    </div>
    <div class="arcade-daily-right">
      <div class="arcade-daily-lb-head">
        <strong>🏆 今日挑战前 10</strong>
        <span class="gb-time">UTC+8 零点轮换</span>
      </div>
      <div class="arcade-daily-lb-list">${topHtml}</div>
    </div>
  `;
}

export function startBootLoader() {
  stopBootTimer();
  st.bootProgress = 8;
  const overlay = $('#arcadeBootOverlay');
  const textEl = $('#arcadeBootText');
  const fillEl = $('#arcadeBootFill');
  const timeoutBox = $('#arcadeBootTimeoutActions');
  if (overlay) overlay.style.display = 'flex';
  if (timeoutBox) timeoutBox.style.display = 'none';
  if (textEl) textEl.textContent = `BOOTING CARTRIDGE… ${st.bootProgress}%`;
  if (fillEl) fillEl.style.width = `${st.bootProgress}%`;

  st.bootTimer = setInterval(() => {
    st.bootProgress = Math.min(94, st.bootProgress + Math.floor(Math.random() * 11 + 4));
    if (textEl) textEl.textContent = `BOOTING CARTRIDGE… ${st.bootProgress}%`;
    if (fillEl) fillEl.style.width = `${st.bootProgress}%`;
  }, 240);
}

export function finishBootLoader() {
  stopBootTimer();
  const overlay = $('#arcadeBootOverlay');
  const textEl = $('#arcadeBootText');
  const fillEl = $('#arcadeBootFill');
  if (textEl) textEl.textContent = 'BOOTING CARTRIDGE… 100%';
  if (fillEl) fillEl.style.width = '100%';
  if (overlay) overlay.style.display = 'none';
}

export function showBootTimeout() {
  stopBootTimer();
  const textEl = $('#arcadeBootText');
  const timeoutBox = $('#arcadeBootTimeoutActions');
  if (textEl) textEl.textContent = '⚠ 游戏未响应（10 秒内未收到启动信号）';
  if (timeoutBox) timeoutBox.style.display = 'flex';
}

export function updateRotateHint() {
  const hint = $('#arcadeRotateHint');
  if (!hint || !st.activeGame) return;
  const shouldShow =
    !st.rotateHintDismissed &&
    st.activeGame.aspect === '16:9' &&
    window.innerWidth <= 768 &&
    window.innerHeight > window.innerWidth;
  hint.style.display = shouldShow ? 'flex' : 'none';
}

export function syncVirtualGamepadVisibility() {
  const vpad = $('#arcadeVirtualGamepad');
  const toggleBtn = $('#arcadeGamepadToggleBtn');
  if (!vpad || !st.activeGame) return;

  const eligible = isCoarseTouchDevice() && Boolean(st.activeGame.supports_touch);
  if (toggleBtn) {
    toggleBtn.style.display = eligible ? 'inline-flex' : 'none';
    toggleBtn.classList.toggle('active', eligible && !st.gamepadHiddenByUser);
  }
  vpad.style.display = eligible && !st.gamepadHiddenByUser ? 'block' : 'none';
}

export function renderSidebarControls(controls = []) {
  const el = $('#arcadeControlsList');
  if (!el) return;
  if (!controls.length) {
    el.innerHTML = '<div class="gb-time">该机台使用鼠标 / 触屏或默认方向键操作。</div>';
    return;
  }
  el.innerHTML = controls
    .map(
      (c) => `
      <div class="arcade-ctrl-row">
        <kbd class="arcade-kbd">${escapeHtml(c.keys)}</kbd>
        <span>${escapeHtml(c.desc)}</span>
      </div>
    `
    )
    .join('');
}

export function renderSidebarLeaderboard(scores = [], game) {
  const listEl = $('#arcadeLbList');
  if (!listEl) return;
  const user = st.getUserFn();
  if (!scores.length) {
    listEl.innerHTML = '<div class="gb-time">虚位以待，快来拿下首杀纪录！</div>';
    return;
  }

  listEl.innerHTML = scores
    .slice(0, 10)
    .map((s, idx) => {
      const isMine = user && Number(s.user_id) === Number(user.id);
      const nickHtml = s.username
        ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
        : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
      return `
        <div class="arcade-lb-row ${isMine ? 'is-me' : ''}">
          <span class="arcade-lb-rank">#${idx + 1}</span>
          ${nickHtml}
          <strong class="arcade-lb-score">${Number(s.score)} <small>${escapeHtml(game?.score_label || '')}</small></strong>
        </div>
      `;
    })
    .join('');
}

export function renderMyBestBox(myBest, game) {
  const el = $('#arcadeMyBestBox');
  if (!el) return;
  const user = st.getUserFn();
  if (!user) {
    el.innerHTML = '<span class="gb-time">登录后自动同步云存档与个人排名</span>';
    return;
  }
  if (!myBest) {
    el.innerHTML = '<span class="gb-time">⭐ 我的最佳：暂无成绩</span>';
    return;
  }
  el.innerHTML = `<span>⭐ 我的最佳：<strong>${Number(myBest.score)}</strong> ${escapeHtml(game?.score_label || '')}</span><span class="badge badge-primary">#${myBest.rank}</span>`;
}

export function syncDailyModeUi() {
  const pill = $('#arcadeDailyModePill');
  const toggleBtn = $('#arcadeDailyToggleBtn');
  const isDaily = Boolean(st.activeDailyContext?.available);
  if (pill) {
    if (isDaily) {
      pill.textContent = `⚡ 今日挑战 · ${st.activeDailyContext.date} (${String(st.activeDailyContext.seed || '').toUpperCase()})`;
      pill.style.display = 'inline-flex';
    } else {
      pill.style.display = 'none';
    }
  }
  if (toggleBtn) {
    const canDaily = Boolean(!st.isRoomMode && st.activeGame?.supports_daily);
    toggleBtn.style.display = canDaily ? 'inline-flex' : 'none';
    toggleBtn.textContent = isDaily ? '🕹 切回常规模式' : '⚡ 今日挑战';
  }
}

export function switchSidebarTab(tab = 'info') {
  st.activeSideTab = tab === 'achievements' ? 'achievements' : 'info';
  $$('#arcadeSideTabs [data-side-tab]').forEach((btn) => {
    const isAct = btn.dataset.sideTab === st.activeSideTab;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
  const infoPane = $('#arcadeSidePaneInfo');
  const achPane = $('#arcadeSidePaneAch');
  if (infoPane) infoPane.style.display = st.activeSideTab === 'info' ? '' : 'none';
  if (achPane) achPane.style.display = st.activeSideTab === 'achievements' ? '' : 'none';
}

export function renderSidebarAchievements(list = []) {
  st.activeAchievements = Array.isArray(list) ? list : [];
  const listEl = $('#arcadeAchList');
  const progressText = $('#arcadeAchProgressText');
  const progressFill = $('#arcadeAchProgressFill');
  const tabCount = $('#arcadeAchTabCount');
  const guestHint = $('#arcadeAchGuestHint');
  const user = st.getUserFn();

  const total = st.activeAchievements.length;
  const unlockedCount = st.activeAchievements.filter((a) => a.unlocked).length;
  const pct = total > 0 ? Math.round((unlockedCount / total) * 100) : 0;

  if (progressText) progressText.textContent = `${unlockedCount} / ${total}`;
  if (progressFill) progressFill.style.width = `${pct}%`;
  if (tabCount) tabCount.textContent = `${unlockedCount}/${total}`;
  if (guestHint) guestHint.style.display = !user && total > 0 ? 'flex' : 'none';

  if (!listEl) return;
  if (!total) {
    listEl.innerHTML = '<div class="gb-time">本机台暂未配置成就清单。</div>';
    return;
  }

  listEl.innerHTML = st.activeAchievements
    .map((ach) => {
      const unlocked = Boolean(ach.unlocked);
      const isHiddenLocked = Boolean(ach.hidden) && !unlocked;
      const rateVal = Number(ach.unlockRate || 0);
      const rateText = rateVal > 0 ? `${rateVal.toFixed(rateVal < 10 ? 1 : 0)}%` : '0%';
      const timeHtml = unlocked && ach.unlocked_at ? timeTagHtml(ach.unlocked_at) : '';
      return `
        <div class="arcade-ach-item ${unlocked ? 'is-unlocked' : 'is-locked'} ${isHiddenLocked ? 'is-hidden' : ''}">
          <div class="arcade-ach-ico" aria-hidden="true">${escapeHtml(ach.icon || (isHiddenLocked ? '❓' : '🏆'))}</div>
          <div class="arcade-ach-body">
            <div class="arcade-ach-title-row">
              <strong class="arcade-ach-title">${escapeHtml(ach.title || '成就')}</strong>
              ${unlocked ? '<span class="badge badge-success">✓ 已解锁</span>' : isHiddenLocked ? '<span class="badge badge-private">隐藏</span>' : '<span class="badge">未解锁</span>'}
            </div>
            <div class="arcade-ach-desc">${escapeHtml(ach.desc || '')}</div>
            <div class="arcade-ach-meta">
              <span>全站解锁率 ${escapeHtml(rateText)}</span>
              ${timeHtml}
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

export function showAchievementUnlockBanner(ach) {
  const stack = $('#arcadeAchBannerStack');
  if (!stack || !ach) return;
  const el = document.createElement('div');
  el.className = 'arcade-ach-banner';
  el.innerHTML = `
    <div class="arcade-ach-banner-ico" aria-hidden="true">${escapeHtml(ach.icon || '🏆')}</div>
    <div class="arcade-ach-banner-copy">
      <div class="arcade-ach-banner-kicker">ACHIEVEMENT UNLOCKED // 成就解锁</div>
      <strong class="arcade-ach-banner-title">${escapeHtml(ach.title || '新成就')}</strong>
      ${ach.desc ? `<div class="arcade-ach-banner-desc">${escapeHtml(ach.desc)}</div>` : ''}
    </div>
  `;
  stack.appendChild(el);
  while (stack.children.length > 3) {
    stack.firstElementChild?.remove();
  }
  requestAnimationFrame(() => el.classList.add('is-visible'));
  setTimeout(() => {
    el.classList.remove('is-visible');
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 340);
  }, 4200);
}

export function animateScoreValue(targetScore) {
  stopScoreAnim();
  const el = $('#arcadeGoScoreVal');
  if (!el) return;
  const finalVal = Math.max(0, Math.round(Number(targetScore) || 0));
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced || finalVal === 0) {
    el.textContent = String(finalVal);
    return;
  }

  const start = performance.now();
  const dur = 680;
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(finalVal * eased));
    if (p < 1) {
      st.scoreAnimRaf = requestAnimationFrame(tick);
    } else {
      st.scoreAnimRaf = null;
    }
  };
  st.scoreAnimRaf = requestAnimationFrame(tick);
}

export function renderGameOverTop5(scores = [], game) {
  const box = $('#arcadeGoTop5');
  if (!box) return;
  if (!scores.length) {
    box.innerHTML = '<div class="gb-time" style="text-align:center;">暂无上榜成绩</div>';
    return;
  }
  const user = st.getUserFn();
  box.innerHTML = scores
    .slice(0, 5)
    .map((s, idx) => {
      const isMine = user && Number(s.user_id) === Number(user.id);
      const nickHtml = s.username
        ? `<button type="button" class="arcade-lb-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看 ${escapeHtml(s.nickname)} 的玩家档案">${escapeHtml(s.nickname)}</button>`
        : `<span class="arcade-lb-nick">${escapeHtml(s.nickname)}</span>`;
      return `
        <div class="arcade-lb-row ${isMine ? 'is-me' : ''}">
          <span class="arcade-lb-rank">#${idx + 1}</span>
          ${nickHtml}
          <strong class="arcade-lb-score">${Number(s.score)} <small>${escapeHtml(game?.score_label || '')}</small></strong>
        </div>
      `;
    })
    .join('');
}

export function renderCreateRoomDynamicPlayers(game) {
  const sec = $('#crPlayersSection');
  const botWrap = $('#crBotWrap');
  const botCb = $('#crAllowBotFill');
  if (!sec) return;

  if (!game) {
    sec.innerHTML = '<div class="gb-time">暂无支持在线联机的游戏。</div>';
    if (botWrap) botWrap.style.display = 'none';
    return;
  }

  const minP = Math.max(2, Number(game.min_players || 2));
  const maxP = Math.min(6, Math.max(minP, Number(game.max_players || minP)));
  const recP = Math.min(maxP, Math.max(minP, Number(game.recommended_players || minP)));

  if (game.fixed_players) {
    st.createRoomSelectedPlayers = maxP;
    sec.innerHTML = `
      <label>对局人数</label>
      <div class="arcade-cr-fixed-note">
        🔒 本游戏为固定 <strong>${maxP}</strong> 人对局（不可增减人数）
      </div>
    `;
  } else {
    st.createRoomSelectedPlayers = recP;
    const chips = [];
    for (let n = minP; n <= maxP; n += 1) {
      const isRec = n === recP;
      chips.push(`
        <button class="arcade-player-chip ${n === st.createRoomSelectedPlayers ? 'active' : ''}" type="button" data-cr-players="${n}">
          <strong>${n} 人</strong>
          ${isRec ? '<span class="arcade-rec-tag">推荐</span>' : ''}
        </button>
      `);
    }
    sec.innerHTML = `
      <label>选择房间人数（${minP}–${maxP} 人）</label>
      <div class="arcade-player-chips" id="crPlayerChips">${chips.join('')}</div>
    `;
  }

  if (botWrap) {
    botWrap.style.display = game.allow_bot_fill ? 'flex' : 'none';
  }
  if (botCb) {
    botCb.checked = Boolean(game.allow_bot_fill);
  }
}

export function openJoinCodeModal() {
  if ($('#jcRoomCodeInput')) $('#jcRoomCodeInput').value = '';
  setNotice('#jcNotice', '');
  openModal('arcadeJoinCodeModal');
  setTimeout(() => $('#jcRoomCodeInput')?.focus(), 40);
}

export function syncMpTopBar(room) {
  const roundPill = $('#arcadeMpRoundPill');
  const quickBtn = $('#arcadeMpQuickRematchBtn');
  if (!room || !st.isRoomMode) {
    if (roundPill) roundPill.style.display = 'none';
    if (quickBtn) quickBtn.style.display = 'none';
    return;
  }
  const rNo = Number(room.roundNo || 0);
  const tRounds = Number(room.targetRounds || 0);
  if (roundPill) {
    if (rNo > 0) {
      roundPill.textContent = tRounds > 0 ? `第 ${rNo}/${tRounds} 局` : `第 ${rNo} 局`;
      roundPill.style.display = 'inline-flex';
    } else if (tRounds > 0) {
      roundPill.textContent = `${tRounds} 局系列赛`;
      roundPill.style.display = 'inline-flex';
    } else {
      roundPill.style.display = 'none';
    }
  }
  if (quickBtn) {
    const showQuick = Boolean(room.isHost && (room.status === 'playing' || room.status === 'finished'));
    quickBtn.style.display = showQuick ? 'inline-flex' : 'none';
    if (showQuick) {
      const doneSeries = Boolean(room.seriesFinished || (tRounds > 0 && rNo >= tRounds && room.status === 'finished'));
      quickBtn.textContent = doneSeries ? '🔄 新系列赛' : '⚡ 下一局';
      quickBtn.title = doneSeries ? '重置积分并开始新一轮系列赛' : '快速开始下一局（无需退房重建）';
    }
  }
}

export function renderMpSidebarSeats(room) {
  const card = $('#arcadeMpSeatsSideCard');
  const list = $('#arcadeMpSideSeatsList');
  const roundBadge = $('#arcadeMpSideRound');
  syncMpTopBar(room);
  if (!card || !list || !room) return;

  card.style.display = 'block';
  const rNo = Number(room.roundNo || 0);
  const tRounds = Number(room.targetRounds || 0);
  if (roundBadge) {
    roundBadge.textContent =
      rNo > 0 ? (tRounds > 0 ? `第 ${rNo}/${tRounds} 局` : `第 ${rNo} 局`) : tRounds > 0 ? `${tRounds} 局赛` : '等待中';
  }

  const winsBySeat = new Map();
  for (const sEntry of Array.isArray(room.seriesScores) ? room.seriesScores : []) {
    if (Number(sEntry.currentSeat) >= 0 && Number(sEntry.wins || 0) > 0) {
      winsBySeat.set(Number(sEntry.currentSeat), Number(sEntry.wins));
    }
  }

  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const rows = [];
  for (let i = 0; i < room.maxPlayers; i += 1) {
    const s = bySeat.get(i);
    if (!s) {
      rows.push(`
        <div class="arcade-mp-side-seat is-empty">
          <span class="arcade-seat-dot"></span>
          <span class="arcade-mp-side-name">空位 #${i + 1}</span>
        </div>
      `);
      continue;
    }
    const isMe = room.mySeat === i;
    const wCnt = winsBySeat.get(i) || 0;
    const seatNameHtml = s.username
      ? `<button type="button" class="arcade-mp-side-name player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看玩家档案">${escapeHtml(s.nickname)}</button>`
      : `<span class="arcade-mp-side-name">${escapeHtml(s.nickname)}</span>`;
    rows.push(`
      <div class="arcade-mp-side-seat ${isMe ? 'is-me' : ''}">
        <span class="arcade-seat-dot ${s.online ? 'online' : ''}" style="--seat-color:${escapeHtml(s.avatarColor || '#00F3FF')};"></span>
        ${seatNameHtml}
        <span class="arcade-mp-side-tags">
          ${wCnt > 0 ? `<span class="badge badge-highlight">🏆${wCnt}</span>` : ''}
          ${s.isHost ? '<span class="badge badge-primary">房主</span>' : ''}
          ${s.isBot ? '<span class="badge badge-private">BOT</span>' : ''}
          ${isMe ? '<span class="badge badge-success">我</span>' : ''}
        </span>
      </div>
    `);
  }
  list.innerHTML = rows.join('');
}

export function renderMpLobbyOverlay() {
  const overlay = $('#arcadeMpLobbyOverlay');
  if (!overlay || !st.isRoomMode || !st.activeRoomState?.room) {
    if (overlay) overlay.style.display = 'none';
    return;
  }

  const room = st.activeRoomState.room;
  const user = st.getUserFn();

  // 未登录游客免注册一键入座条
  const guestBar = $('#arcadeMpGuestBar');
  if (guestBar) {
    const showGuest = !user && room.status === 'waiting';
    guestBar.style.display = showGuest ? 'flex' : 'none';
    if (showGuest && $('#arcadeMpGuestNick') && !$('#arcadeMpGuestNick').value) {
      $('#arcadeMpGuestNick').value = localStorage.getItem(GUEST_NICK_KEY) || '';
    }
  }

  renderMpSidebarSeats(room);

  if (room.status !== 'waiting') {
    overlay.style.display = 'none';
    return;
  }

  overlay.style.display = 'flex';
  const titleEl = $('#arcadeMpLobbyTitle');
  const countEl = $('#arcadeMpLobbyCount');
  const gridEl = $('#arcadeMpSeatsGrid');
  const hintEl = $('#arcadeMpStartHint');
  const readyBtn = $('#arcadeMpReadyBtn');
  const addBotBtn = $('#arcadeMpAddBotBtn');
  const remBotBtn = $('#arcadeMpRemoveBotBtn');
  const startBtn = $('#arcadeMpStartBtn');
  const inviteUserForm = $('#arcadeMpInviteUserForm');
  if (inviteUserForm) {
    inviteUserForm.style.display = room.isHost ? 'flex' : 'none';
  }

  if (titleEl) {
    const metaTags = [];
    if (Number(room.targetRounds || 0) > 0) metaTags.push(`${Number(room.targetRounds)} 局赛`);
    if (room.shuffleSeats) metaTags.push('🎲 随机座位');
    const suffix = metaTags.length ? ` · ${metaTags.join(' · ')}` : '';
    titleEl.textContent = `${room.game?.title || room.gameSlug} · 房间 ${room.code}${suffix}`;
  }
  if (countEl) countEl.textContent = `${room.occupied} / ${room.maxPlayers}`;

  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const cards = [];
  for (let i = 0; i < room.maxPlayers; i += 1) {
    const s = bySeat.get(i);
    if (!s) {
      cards.push(`
        <div class="arcade-mp-seat-card is-empty">
          <div class="arcade-seat-idx">SEAT ${i + 1}</div>
          <div class="arcade-seat-empty-txt">等待玩家入座…</div>
        </div>
      `);
      continue;
    }
    const isMe = room.mySeat === i;
    const initial = String(s.nickname || '?').slice(0, 1).toUpperCase();
    cards.push(`
      <div class="arcade-mp-seat-card ${isMe ? 'is-me' : ''} ${s.ready ? 'is-ready' : ''}">
        <div class="arcade-seat-top">
          <span class="arcade-seat-idx">SEAT ${i + 1}</span>
          <span class="arcade-seat-online ${s.online ? 'online' : ''}">${s.isBot ? 'AI' : s.online ? '● 在线' : '○ 离线'}</span>
        </div>
        <div class="arcade-seat-user">
          <span class="arcade-seat-avatar" style="background:${escapeHtml(s.avatarColor || '#00F3FF')};">${escapeHtml(initial)}</span>
          ${
            s.username
              ? `<button type="button" class="arcade-seat-nick player-nick-link" data-player-profile="${escapeHtml(s.username)}" title="查看玩家档案">${escapeHtml(s.nickname)}</button>`
              : `<strong class="arcade-seat-nick">${escapeHtml(s.nickname)}</strong>`
          }
        </div>
        <div class="arcade-seat-badges">
          ${s.isHost ? '<span class="badge badge-primary">房主</span>' : ''}
          ${s.isBot ? '<span class="badge badge-private">🤖 BOT</span>' : ''}
          ${isMe ? '<span class="badge">我</span>' : ''}
          <span class="badge ${s.ready ? 'badge-success' : 'badge-highlight'}">${s.ready ? '✓ 已准备' : '等待中'}</span>
        </div>
      </div>
    `);
  }
  if (gridEl) gridEl.innerHTML = cards.join('');

  const mySeatObj = room.mySeat >= 0 ? bySeat.get(room.mySeat) : null;
  const humans = (room.seats || []).filter((s) => !s.isBot);
  const bots = (room.seats || []).filter((s) => s.isBot);
  const unreadyHumans = humans.filter((s) => !s.isHost && !s.ready);

  if (readyBtn) {
    if (user && mySeatObj && !room.isHost) {
      readyBtn.style.display = 'inline-flex';
      readyBtn.textContent = mySeatObj.ready ? '✕ 取消准备' : '✓ 准备';
    } else {
      readyBtn.style.display = 'none';
    }
  }

  if (addBotBtn) {
    addBotBtn.style.display = room.isHost && room.allowBotFill && room.occupied < room.maxPlayers ? 'inline-flex' : 'none';
  }
  if (remBotBtn) {
    remBotBtn.style.display = room.isHost && room.allowBotFill && bots.length > 0 ? 'inline-flex' : 'none';
  }

  let blockReason = '';
  if (!user) {
    blockReason = '在上方输入昵称点击「一键入座」即可直接加入本局，无需注册密码。';
  } else if (room.mySeat < 0) {
    blockReason = '当前座位已满，你正以旁观者身份等待开局。';
  } else if (room.fixedPlayers && room.occupied !== room.maxPlayers) {
    blockReason = `本游戏为固定 ${room.maxPlayers} 人局，还差 ${room.maxPlayers - room.occupied} 人入座${room.allowBotFill ? '（或添加 Bot 补位）' : ''}。`;
  } else if (room.occupied < room.minPlayers) {
    blockReason = `人数不足，至少还差 ${room.minPlayers - room.occupied} 人才能开局。`;
  } else if (unreadyHumans.length > 0) {
    blockReason = `等待玩家准备：${unreadyHumans.map((u) => u.nickname).join('、')}`;
  } else if (!room.isHost) {
    blockReason = '全员已就绪，等待房主点击「开始对局」…';
  }

  if (hintEl) {
    hintEl.textContent = blockReason;
    hintEl.style.display = blockReason ? 'block' : 'none';
  }

  if (startBtn) {
    if (room.isHost) {
      startBtn.style.display = 'inline-flex';
      const canStart =
        humans.length >= 1 &&
        (room.fixedPlayers ? room.occupied === room.maxPlayers : room.occupied >= room.minPlayers) &&
        unreadyHumans.length === 0;
      startBtn.disabled = !canStart;
      startBtn.title = canStart ? '立即开始联机对局' : blockReason;
    } else {
      startBtn.style.display = 'none';
    }
  }
}

export function renderMpFinishOverlay(result) {
  st.activeMpFinishResult = result;
  const overlay = $('#arcadeMpFinishOverlay');
  if (!overlay || !st.activeRoomState?.room) return;

  const room = st.activeRoomState.room;
  syncMpTopBar(room);
  const bySeat = new Map((room.seats || []).map((s) => [s.seatIndex, s]));
  const winners = Array.isArray(result?.winnerSeats) ? result.winnerSeats : [];
  const rNo = Number(result?.roundNo || room.roundNo || 1);
  const tRounds = Number(result?.targetRounds ?? room.targetRounds ?? 0);
  const seriesFinished = Boolean(result?.seriesFinished ?? (tRounds > 0 && rNo >= tRounds));
  const seriesScores = Array.isArray(result?.seriesScores)
    ? result.seriesScores
    : Array.isArray(room.seriesScores)
      ? room.seriesScores
      : [];
  const seriesChampions = Array.isArray(result?.seriesChampions)
    ? result.seriesChampions
    : Array.isArray(room.seriesChampions)
      ? room.seriesChampions
      : [];

  const roundPillEl = $('#arcadeMpFinishRoundPill');
  const champEl = $('#arcadeMpFinishChampion');
  const winEl = $('#arcadeMpFinishWinners');
  const sumEl = $('#arcadeMpFinishSummary');
  const scoresEl = $('#arcadeMpFinishScores');
  const seriesWrap = $('#arcadeMpFinishSeriesWrap');
  const seriesProg = $('#arcadeMpFinishSeriesProgress');
  const seriesList = $('#arcadeMpFinishSeriesList');
  const waitEl = $('#arcadeMpFinishWaitText');
  const rematchBtn = $('#arcadeMpRematchBtn');
  const leaveBtn = $('#arcadeMpFinishLeaveBtn');

  if (roundPillEl) {
    roundPillEl.style.display = 'inline-flex';
    roundPillEl.textContent =
      tRounds > 0
        ? seriesFinished
          ? `🏁 第 ${rNo} / ${tRounds} 局 · 系列赛收官`
          : `⚡ 第 ${rNo} / ${tRounds} 局 · 本局结算`
        : `⚡ 第 ${rNo} 局 · 本局结算`;
  }

  if (champEl) {
    if (seriesFinished && seriesChampions.length) {
      const champNames = seriesChampions.map((c) => escapeHtml(c.nickname)).join(' / ');
      champEl.innerHTML = `👑 系列赛总冠军：<strong>${champNames}</strong>（${Number(seriesChampions[0].wins || 0)} 胜）`;
      champEl.style.display = 'block';
    } else {
      champEl.style.display = 'none';
      champEl.textContent = '';
    }
  }

  if (winEl) {
    if (!winners.length) {
      winEl.textContent = '🤝 本局平局收官';
    } else {
      const names = winners.map((s) => bySeat.get(Number(s))?.nickname || `Seat ${Number(s) + 1}`);
      winEl.textContent = `🏆 本局胜者：${names.join(' / ')}`;
    }
  }
  if (sumEl) sumEl.textContent = result?.summary || '本局联机对战已结束';

  if (scoresEl) {
    const scoreMap = result?.scores && typeof result.scores === 'object' ? result.scores : null;
    if (scoreMap) {
      const rows = (room.seats || []).map((s) => {
        const val = scoreMap[String(s.seatIndex)];
        const isWin = winners.includes(s.seatIndex);
        return `
          <div class="arcade-lb-row ${isWin ? 'is-me' : ''}">
            <span class="arcade-lb-rank">S${s.seatIndex + 1}</span>
            <span class="arcade-lb-nick">${escapeHtml(s.nickname)}${isWin ? ' 🏆' : ''}</span>
            <strong class="arcade-lb-score">${escapeHtml(val !== undefined ? String(val) : '--')}</strong>
          </div>
        `;
      });
      scoresEl.innerHTML = rows.join('');
    } else {
      scoresEl.innerHTML = '';
    }
  }

  if (seriesWrap && seriesList) {
    const showSeries = seriesScores.length > 0 && (tRounds > 0 || rNo >= 2);
    seriesWrap.style.display = showSeries ? 'flex' : 'none';
    if (showSeries) {
      if (seriesProg) {
        seriesProg.textContent = tRounds > 0 ? `已完成 ${rNo} / ${tRounds} 局` : `已连玩 ${rNo} 局`;
      }
      const medals = ['🥇', '🥈', '🥉'];
      seriesList.innerHTML = seriesScores
        .map((p, idx) => {
          const isMe = Number(p.currentSeat) === room.mySeat && room.mySeat >= 0;
          return `
            <div class="arcade-lb-row ${isMe ? 'is-me' : ''}">
              <span class="arcade-lb-rank">${medals[idx] || `#${idx + 1}`}</span>
              <span class="arcade-lb-nick">${escapeHtml(p.nickname)}${p.isBot ? ' [BOT]' : ''}</span>
              <strong class="arcade-lb-score">${Number(p.wins || 0)} 胜 · ${Number(p.score || 0)} 分</strong>
            </div>
          `;
        })
        .join('');
    }
  }

  if (rematchBtn) {
    rematchBtn.style.display = room.isHost ? 'inline-flex' : 'none';
    rematchBtn.disabled = false;
    rematchBtn.dataset.resetSeries = seriesFinished ? '1' : '0';
    if (seriesFinished) {
      rematchBtn.textContent = `🔄 再开新系列赛（${tRounds} 局）`;
    } else if (tRounds > 0) {
      rematchBtn.textContent = `⚡ 快速开始下一局（第 ${rNo + 1}/${tRounds} 局）`;
    } else {
      rematchBtn.textContent = `⚡ 快速开始下一局（第 ${rNo + 1} 局）`;
    }
  }
  if (waitEl) {
    waitEl.style.display = room.isHost ? 'none' : 'block';
    waitEl.textContent = seriesFinished
      ? '🏆 本轮系列赛已收官，等待房主开启新系列赛…'
      : tRounds > 0
        ? `⏳ 第 ${rNo}/${tRounds} 局已结束，等待房主快速开启第 ${rNo + 1} 局…`
        : '⏳ 本局已结束，等待房主快速开启下一局…';
  }
  if (leaveBtn) leaveBtn.textContent = room.isHost ? '← 返回大厅' : '🚪 离开房间';
  overlay.style.display = 'flex';
}
