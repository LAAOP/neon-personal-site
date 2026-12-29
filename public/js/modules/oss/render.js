import { $, $$, escapeHtml, openModal, setNotice, timeTagHtml } from '../../api.js';
import { renderOssMarkdown } from '../markdown.js';
import {
  OSS_CATEGORIES,
  VALID_OSS_PAGE_SIZES,
  MAX_VISIBLE_OSS_CATS,
  MAX_VISIBLE_OSS_TAGS,
  state,
  runtime,
  formatStars,
  getLangTone,
  sanitizeSafeExternalUrl,
  sanitizeLocalImg,
  extractRepoShortPath,
  prefersReducedMotionOrLowFx,
  buildPageNumbers,
} from './state.js';

export function renderSortTabs() {
  $$('#ossSortTabs [data-oss-sort]').forEach((btn) => {
    const isAct = btn.dataset.ossSort === state.sort;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
}

export function renderActiveFiltersBar() {
  const bar = $('#ossActiveFiltersBar');
  if (!bar) return;

  const pills = [];
  if (state.category) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-oss-clear="category" aria-label="清除分类筛选">
        <span>分类: ${escapeHtml(state.category)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (state.tag) {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-oss-clear="tag" aria-label="清除标签筛选">
        <span>#${escapeHtml(state.tag)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (state.lang) {
    pills.push(`
      <button class="arcade-active-pill is-creator" type="button" data-oss-clear="lang" aria-label="清除语言筛选">
        <span>语言: ${escapeHtml(state.lang)}</span>
        <span class="arcade-pill-x" aria-hidden="true">×</span>
      </button>
    `);
  }
  if (state.statusFilter === 'draft') {
    pills.push(`
      <button class="arcade-active-pill" type="button" data-oss-clear="status" aria-label="清除草稿筛选">
        <span>状态: 待补图草稿</span>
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
    <button class="arcade-clear-all-link" type="button" data-oss-clear="all">清除全部筛选</button>
  `;
}

export function syncToolbarControls() {
  const searchInput = $('#ossSearchInput');
  if (searchInput && searchInput.value !== state.q) searchInput.value = state.q;
  const langSel = $('#ossLangSelect');
  if (langSel) langSel.value = state.lang;
  renderSortTabs();
  renderActiveFiltersBar();
}

/* ==================== Steam 风格：顶部开源精选大横幅舞台 ==================== */
export function stopFeaturedAutoplay() {
  if (runtime.featuredTimer) {
    clearInterval(runtime.featuredTimer);
    runtime.featuredTimer = null;
  }
}

export function startFeaturedAutoplay() {
  stopFeaturedAutoplay();
  if (state.featuredTop.length <= 1 || state.featuredPaused || prefersReducedMotionOrLowFx()) {
    return;
  }
  runtime.featuredTimer = setInterval(() => {
    const viewEl = $('#view-oss');
    if (state.featuredPaused || !viewEl?.classList.contains('active') || document.hidden) return;
    state.featuredIndex = (state.featuredIndex + 1) % state.featuredTop.length;
    renderFeaturedStage(false);
  }, 6000);
}

export function buildOssVisualHtml(p, { size = 'row' } = {}) {
  const safeCover = sanitizeLocalImg(p.cover_url);
  if (safeCover) {
    const cls = size === 'hero' ? 'arcade-hero-img' : '';
    return `<img ${cls ? `class="${cls}" ` : ''}src="${escapeHtml(safeCover)}" alt="${escapeHtml(p.name)}" ${size === 'hero' ? '' : 'loading="lazy" '}decoding="async" />`;
  }
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  return `
    <div class="oss-cover-terminal oss-term-${size}" data-lang-tone="${escapeHtml(tone)}">
      <div class="oss-term-top">
        <span class="oss-term-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="oss-term-path">${escapeHtml(shortPath)}</span>
      </div>
      <div class="oss-term-center">
        <strong class="oss-term-name">${escapeHtml(p.name)}</strong>
        <div class="oss-term-meta">
          ${p.language ? `<span>${escapeHtml(p.language)}</span>` : '<span>OPEN SOURCE</span>'}
          <span>★ ${escapeHtml(formatStars(p.stars_count))}</span>
        </div>
      </div>
    </div>
  `;
}

export function renderFeaturedStage(restartTimer = true) {
  const stage = $('#ossFeaturedStage');
  if (!stage) return;

  if (!state.featuredTop.length) {
    stage.style.display = 'none';
    stage.innerHTML = '';
    stopFeaturedAutoplay();
    return;
  }

  if (state.featuredIndex < 0 || state.featuredIndex >= state.featuredTop.length) {
    state.featuredIndex = 0;
  }

  const p = state.featuredTop[state.featuredIndex];
  const rankNo = state.featuredIndex + 1;
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tagsHtml = (p.tags || [])
    .slice(0, 5)
    .map(
      (t) =>
        `<button class="arcade-tag-chip" type="button" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    )
    .join('');

  const thumbsHtml = state.featuredTop
    .map((item, idx) => {
      const act = idx === state.featuredIndex ? 'active' : '';
      const thumbImg = sanitizeLocalImg(item.cover_url);
      return `
        <button class="arcade-hero-thumb ${act}" type="button" data-oss-hero-idx="${idx}" aria-label="切换到第 ${idx + 1} 个精选：${escapeHtml(item.name)}" aria-pressed="${idx === state.featuredIndex}">
          <div class="arcade-hero-thumb-media">
            ${
              thumbImg
                ? `<img src="${escapeHtml(thumbImg)}" alt="${escapeHtml(item.name)}" loading="lazy" />`
                : `<span class="arcade-thumb-glyph">📦</span>`
            }
            <span class="arcade-hero-thumb-rank">#${idx + 1}</span>
          </div>
          <span class="arcade-hero-thumb-title">${escapeHtml(item.name)}</span>
        </button>
      `;
    })
    .join('');

  stage.style.display = 'block';
  stage.innerHTML = `
    <div class="arcade-featured-head">
      <div class="arcade-sub-kicker">FEATURED REPOS // 精选开源推荐</div>
      <div class="arcade-featured-meta-right">
        <span class="arcade-featured-hint">悬停大封面查看推荐简介</span>
        <span class="arcade-featured-counter">${String(rankNo).padStart(2, '0')} / ${String(state.featuredTop.length).padStart(2, '0')}</span>
      </div>
    </div>

    <div class="arcade-hero-viewport" tabindex="0" data-oss-open="${escapeHtml(p.slug)}">
      ${buildOssVisualHtml(p, { size: 'hero' })}
      <div class="arcade-hero-vignette" aria-hidden="true"></div>
      <span class="arcade-hud-corner tl" aria-hidden="true"></span>
      <span class="arcade-hud-corner tr" aria-hidden="true"></span>
      <span class="arcade-hud-corner bl" aria-hidden="true"></span>
      <span class="arcade-hud-corner br" aria-hidden="true"></span>

      ${
        state.featuredTop.length > 1
          ? `
            <button class="arcade-hero-nav prev" type="button" data-oss-hero-step="-1" aria-label="上一个精选项目">‹</button>
            <button class="arcade-hero-nav next" type="button" data-oss-hero-step="1" aria-label="下一个精选项目">›</button>
          `
          : ''
      }

      <div class="arcade-hero-minimal">
        <div class="arcade-hero-minimal-badges">
          <span class="arcade-rank-pill">★ 开源精选 #${rankNo}</span>
          <span class="arcade-hero-mp-pill">★ ${escapeHtml(formatStars(p.stars_count))}</span>
          ${p.language ? `<span class="arcade-hero-play-pill">${escapeHtml(p.language)}</span>` : ''}
        </div>
        <h3 class="arcade-hero-minimal-title">${escapeHtml(p.name)}</h3>
      </div>

      <div class="arcade-hero-hover-card">
        <div class="arcade-hero-hover-top">
          <span class="arcade-rank-pill">★ 开源精选 #${rankNo}</span>
          <span class="arcade-hero-genre-tag">${escapeHtml(p.category)}</span>
          ${p.language ? `<button class="arcade-creator-chip" type="button" data-oss-lang-pick="${escapeHtml(p.language)}">✦ ${escapeHtml(p.language)}</button>` : ''}
        </div>
        <div class="arcade-hero-hover-title-block">
          <h3 class="arcade-hero-hover-title">${escapeHtml(p.name)}</h3>
          <span class="arcade-hero-subtitle-en">${escapeHtml(shortPath)}</span>
        </div>
        <p class="arcade-hero-hover-summary">${escapeHtml(p.tagline || '点击查看详细介绍、截图画廊与部署指南。')}</p>
        ${tagsHtml ? `<div class="arcade-hero-hover-tags">${tagsHtml}</div>` : ''}
        <div class="arcade-hero-hover-stats">
          <span>★ ${escapeHtml(formatStars(p.stars_count))} Stars</span>
          ${p.license ? `<span>⚖ ${escapeHtml(p.license)}</span>` : ''}
          <span>♥ ${Number(p.likes || 0)} 推荐</span>
        </div>
        <div class="arcade-hero-hover-actions">
          <button class="btn btn-primary btn-sm" type="button" data-oss-open="${escapeHtml(p.slug)}">📖 查看详情</button>
          ${
            safeRepo
              ? `<a class="btn btn-ghost-accent btn-sm" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer" data-stop-open="1">🐙 GitHub ↗</a>`
              : ''
          }
        </div>
      </div>
    </div>

    <div class="arcade-hero-touch-bar">
      <div class="arcade-hero-touch-info">
        <div class="arcade-hero-touch-head">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="badge">★ ${escapeHtml(formatStars(p.stars_count))}</span>
        </div>
        <p>${escapeHtml(p.tagline || shortPath)}</p>
      </div>
      <div class="arcade-hero-touch-actions">
        <button class="btn btn-ghost-accent btn-sm" type="button" data-oss-open="${escapeHtml(p.slug)}">详情</button>
        ${
          safeRepo
            ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
            : ''
        }
      </div>
    </div>

    ${state.featuredTop.length > 1 ? `<div class="arcade-hero-thumbs">${thumbsHtml}</div>` : ''}
  `;

  if (restartTimer) startFeaturedAutoplay();
}

/* ==================== 渲染统计、动态分类芯片、热门标签与语言下拉 ==================== */
export function renderHeaderAndFacets() {
  const isAdmin = runtime.getUserFn()?.role === 'admin';
  const addBtn = $('#ossAddProjectBtn');
  if (addBtn) addBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const facets = state.facets;
  const statsEl = $('#ossHeaderStats');
  if (statsEl && facets) {
    statsEl.textContent = `${facets.totalAll || 0} 个精选项目 · 累计 ★ ${formatStars(facets.totalStars || 0)}`;
  }

  const catBar = $('#ossCategoryChips');
  if (catBar && facets) {
    const rawCats = facets.categories || [];
    const activeCats = rawCats.filter((c) => Number(c.count || 0) > 0 || c.name === state.category);
    const listCats = activeCats.length ? activeCats : rawCats;
    const hasOverflow = listCats.length > MAX_VISIBLE_OSS_CATS;
    const visible = state.showAllCats ? listCats : listCats.slice(0, MAX_VISIBLE_OSS_CATS);
    if (!state.showAllCats && state.category && !visible.some((c) => c.name === state.category)) {
      const chosen = listCats.find((c) => c.name === state.category);
      if (chosen) visible.push(chosen);
    }

    const chips = [
      `<button type="button" class="chip-btn oss-cat-chip ${state.category === '' && state.statusFilter === '' ? 'active' : ''}" data-oss-cat=""><span>全部</span> <span class="arcade-chip-cnt">${facets.totalAll || 0}</span></button>`,
    ];
    if (isAdmin && (Number(facets.draftCount || 0) > 0 || state.statusFilter === 'draft')) {
      chips.push(
        `<button type="button" class="chip-btn oss-cat-chip ${state.statusFilter === 'draft' ? 'active' : ''}" data-oss-draft-filter="1"><span>📦 待补图草稿</span> <span class="arcade-chip-cnt">${Number(facets.draftCount || 0)}</span></button>`
      );
    }
    for (const c of visible) {
      chips.push(
        `<button type="button" class="chip-btn oss-cat-chip ${state.category === c.name ? 'active' : ''}" data-oss-cat="${escapeHtml(c.name)}"><span>${escapeHtml(c.name)}</span> <span class="arcade-chip-cnt">${c.count || 0}</span></button>`
      );
    }
    if (hasOverflow) {
      const rest = listCats.length - MAX_VISIBLE_OSS_CATS;
      chips.push(
        `<button type="button" class="chip-btn arcade-more-toggle-chip" data-oss-toggle-cats="1">${state.showAllCats ? '收起分类 ▲' : `更多分类 +${rest} ▾`}</button>`
      );
    }
    catBar.innerHTML = chips.join('');
  }

  const hotTagsRow = $('#ossHotTagsRow');
  const hotTagsBar = $('#ossHotTagsBar');
  if (hotTagsRow && hotTagsBar && facets) {
    const allTags = facets.tags || [];
    if (!allTags.length) {
      hotTagsRow.style.display = 'none';
      hotTagsBar.innerHTML = '';
    } else {
      hotTagsRow.style.display = 'flex';
      const hasOverflow = allTags.length > MAX_VISIBLE_OSS_TAGS;
      const visibleTags = state.showAllTags ? allTags : allTags.slice(0, MAX_VISIBLE_OSS_TAGS);
      const html = visibleTags.map((t) => {
        const isAct = state.tag && state.tag.toLowerCase() === String(t.name).toLowerCase();
        return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-oss-tag="${escapeHtml(t.name)}">#${escapeHtml(t.name)} <span class="arcade-chip-cnt">${t.count}</span></button>`;
      });
      if (hasOverflow) {
        const rest = allTags.length - MAX_VISIBLE_OSS_TAGS;
        html.push(
          `<button type="button" class="arcade-tag-chip arcade-more-toggle-chip" data-oss-toggle-tags="1">${state.showAllTags ? '收起 ▲' : `更多标签 +${rest} ▾`}</button>`
        );
      }
      hotTagsBar.innerHTML = html.join('');
    }
  }

  const langSel = $('#ossLangSelect');
  if (langSel && facets) {
    const prev = state.lang;
    const opts = ['<option value="">全部语言</option>'];
    for (const l of facets.languages || []) {
      opts.push(
        `<option value="${escapeHtml(l.name)}"${l.name === prev ? ' selected' : ''}>${escapeHtml(l.name)} (${l.count})</option>`
      );
    }
    if (prev && !(facets.languages || []).some((l) => l.name === prev)) {
      opts.push(`<option value="${escapeHtml(prev)}" selected>${escapeHtml(prev)}</option>`);
    }
    langSel.innerHTML = opts.join('');
  }
}

/* ==================== Steam 风格：横向条目 + 右侧实时悬停预览 + 分页 ==================== */
export function buildProjectRowHtml(p, isAdmin) {
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  const isPreviewing = p.slug === state.previewSlug;

  const tagsHtml = (p.tags || [])
    .slice(0, 5)
    .map((t) => {
      const isAct = state.tag && state.tag.toLowerCase() === String(t).toLowerCase();
      return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-stop-open="1" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  const adminMenuHtml = isAdmin
    ? `
      <div class="oss-admin-menu-wrap dropdown-wrap" data-stop-open="1">
        <button type="button" class="icon-act-btn oss-admin-menu-btn" data-oss-admin-trigger="${p.id}" aria-label="站长管理菜单" title="编辑或删除">⋯</button>
        <div class="cyber-dropdown oss-admin-dropdown ${runtime.openAdminMenuId === p.id ? 'open' : ''}" data-oss-admin-menu="${p.id}">
          <button type="button" class="dropdown-item" data-oss-edit="${p.id}">✎ 编辑项目</button>
          <button type="button" class="dropdown-item danger" data-oss-delete="${p.id}">🗑 软删除</button>
        </div>
      </div>
    `
    : '';

  return `
    <article class="arcade-row oss-row ${isPreviewing ? 'is-previewing' : ''}" tabindex="0" data-oss-row-slug="${escapeHtml(p.slug)}" data-oss-open="${escapeHtml(p.slug)}" aria-label="${escapeHtml(p.name)}">
      <div class="arcade-row-thumb oss-row-thumb">
        ${buildOssVisualHtml(p, { size: 'row' })}
        <span class="oss-row-star-badge" title="GitHub Stars">★ ${escapeHtml(formatStars(p.stars_count))}</span>
      </div>

      <div class="arcade-row-main">
        <div class="arcade-row-title-line">
          <h3 class="arcade-row-title">${escapeHtml(p.name)}</h3>
          ${p.status === 'draft' ? '<span class="badge badge-highlight">草稿 · 仅站长</span>' : ''}
          ${p.featured ? '<span class="arcade-featured-star">⭐ 精选</span>' : ''}
          ${
            p.language
              ? `<span class="oss-lang-pill"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}" aria-hidden="true"></i>${escapeHtml(p.language)}</span>`
              : ''
          }
          ${p.license ? `<span class="oss-license-pill">${escapeHtml(p.license)}</span>` : ''}
        </div>

        <div class="arcade-row-tags-line" data-stop-open="1">
          <span class="oss-row-cat-pill">${escapeHtml(p.category)}</span>
          ${tagsHtml}
        </div>

        <div class="arcade-row-meta-line">
          <span class="oss-row-repo-mono">${escapeHtml(shortPath)}</span>
          <span class="arcade-meta-dot" aria-hidden="true">·</span>
          <span>👁 ${Number(p.views || 0)} 浏览</span>
          <span class="arcade-meta-dot" aria-hidden="true">·</span>
          <span>♥ ${Number(p.likes || 0)} 推荐</span>
        </div>

        <p class="arcade-row-compact-summary">${escapeHtml(p.tagline || '点击查看详细介绍与部署指南。')}</p>
      </div>

      <div class="arcade-row-actions oss-row-actions" data-stop-open="1">
        <div class="arcade-row-btn-stack">
          ${
            isAdmin && p.status === 'draft'
              ? `<button type="button" class="btn btn-sm btn-ghost-accent arcade-row-act-btn" data-oss-publish="${p.id}">🚀 公开</button>`
              : ''
          }
          <button type="button" class="btn btn-sm btn-ghost-accent arcade-row-act-btn" data-oss-open="${escapeHtml(p.slug)}">📖 详情</button>
          ${
            safeRepo
              ? `<a class="btn btn-sm btn-ghost arcade-row-act-btn" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
              : ''
          }
        </div>
        <div class="oss-row-side-tools">
          <button type="button" class="like-btn oss-like-btn ${p.liked_by_me ? 'liked' : ''}" data-oss-like="${p.id}" title="点赞推荐">♥ <span>${Number(p.likes || 0)}</span></button>
          ${adminMenuHtml}
        </div>
      </div>
    </article>
  `;
}

export function renderHoverPreview(slug) {
  const panel = $('#ossHoverPreview');
  if (!panel) return;

  const p = state.items.find((it) => it.slug === slug) || state.items[0] || null;
  if (!p) {
    panel.innerHTML = `
      <div class="arcade-preview-empty">
        <div class="arcade-preview-empty-ico">📦</div>
        <strong>暂无可预览项目</strong>
        <p class="gb-time">调整上方分类、语言或搜索条件以浏览开源项目。</p>
      </div>
    `;
    return;
  }

  state.previewSlug = p.slug;
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const safeHome = sanitizeSafeExternalUrl(p.homepage_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  const tagsHtml = (p.tags || [])
    .map((t) => {
      const isAct = state.tag && state.tag.toLowerCase() === String(t).toLowerCase();
      return `<button type="button" class="arcade-tag-chip ${isAct ? 'active' : ''}" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`;
    })
    .join('');

  panel.innerHTML = `
    <div class="arcade-preview-head">
      <div class="arcade-preview-title-wrap">
        <h3 class="arcade-preview-title">${escapeHtml(p.name)}</h3>
        <div class="arcade-preview-subtitle">${escapeHtml(shortPath)}</div>
      </div>
      <div class="arcade-preview-badges">
        <span class="arcade-preview-mp-pill">★ ${escapeHtml(formatStars(p.stars_count))}</span>
        <span class="arcade-preview-stat-pill">${escapeHtml(p.category)}</span>
      </div>
    </div>

    <div class="arcade-preview-cover oss-preview-cover" data-oss-open="${escapeHtml(p.slug)}" role="button" tabindex="0" title="点击打开完整详情与评测笔记">
      ${buildOssVisualHtml(p, { size: 'preview' })}
    </div>

    <p class="arcade-preview-summary">${escapeHtml(p.tagline || '点击下方按钮查看完整推荐理由、截图画廊与部署指南。')}</p>

    <div class="arcade-preview-taxo">
      ${tagsHtml ? `<div class="arcade-preview-tags">${tagsHtml}</div>` : ''}
      <div class="arcade-preview-creator-row">
        ${
          p.language
            ? `<button class="arcade-creator-chip ${state.lang && state.lang.toLowerCase() === p.language.toLowerCase() ? 'active' : ''}" type="button" data-oss-lang-pick="${escapeHtml(p.language)}"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}" aria-hidden="true"></i> ${escapeHtml(p.language)}</button>`
            : ''
        }
        ${p.license ? `<span class="arcade-preview-genre-meta">协议：${escapeHtml(p.license)}</span>` : ''}
      </div>
    </div>

    <div class="arcade-preview-scores">
      <div class="arcade-preview-score-box">
        <span>👁 累计浏览</span>
        <strong>${Number(p.views || 0)}</strong>
      </div>
      <div class="arcade-preview-score-box">
        <span>♥ 站友推荐</span>
        <strong>${Number(p.likes || 0)}</strong>
      </div>
    </div>

    <div class="arcade-preview-actions">
      <button type="button" class="btn btn-ghost-accent arcade-preview-cta" data-oss-open="${escapeHtml(p.slug)}">📖 查看完整详情</button>
      ${
        safeRepo
          ? `<a class="btn btn-ghost arcade-preview-cta" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">🐙 GitHub ↗</a>`
          : ''
      }
      ${
        safeHome
          ? `<a class="btn btn-ghost arcade-preview-cta" href="${escapeHtml(safeHome)}" target="_blank" rel="noopener noreferrer">🌐 官网 ↗</a>`
          : ''
      }
    </div>
  `;
}

export function updatePreviewSelection(slug) {
  if (!slug || slug === state.previewSlug) return;
  state.previewSlug = slug;
  $$('#ossProjectsGrid .oss-row').forEach((row) => {
    row.classList.toggle('is-previewing', row.dataset.ossRowSlug === slug);
  });
  renderHoverPreview(slug);
}

export function renderPaginationBar() {
  const bar = $('#ossPaginationBar');
  if (!bar) return;

  const total = state.total;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  if (total === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  const startIdx = (state.page - 1) * state.pageSize + 1;
  const endIdx = Math.min(total, state.page * state.pageSize);
  const nums = buildPageNumbers(state.page, totalPages);

  const pagesHtml =
    totalPages > 1
      ? `
        <div class="steam-page-btns" role="navigation" aria-label="开源项目分页">
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-oss-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''} aria-label="上一页">‹ 上一页</button>
          ${nums
            .map((n) =>
              n === '…'
                ? '<span class="steam-page-ellipsis" aria-hidden="true">…</span>'
                : `<button class="btn btn-sm ${n === state.page ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-oss-page="${n}" ${n === state.page ? 'aria-current="page"' : ''}>${n}</button>`
            )
            .join('')}
          <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-oss-page="${state.page + 1}" ${state.page >= totalPages ? 'disabled' : ''} aria-label="下一页">下一页 ›</button>
        </div>
      `
      : '';

  const sizeOpts = VALID_OSS_PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${sz === state.pageSize ? ' selected' : ''}>每页 ${sz} 项</option>`
  ).join('');

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 项 · 共 <strong>${total}</strong> 项</span>
      <select class="steam-page-size-sel" id="ossPageSizeSelect" aria-label="每页显示数量">${sizeOpts}</select>
    </div>
    ${pagesHtml}
  `;
}

export function renderGrid() {
  const grid = $('#ossProjectsGrid');
  if (!grid) return;

  const isAdmin = runtime.getUserFn()?.role === 'admin';
  if (!state.items.length) {
    state.previewSlug = '';
    const hasFilter = Boolean(state.category || state.lang || state.tag || state.q);
    grid.innerHTML = `
      <div class="cyber-card oss-empty-state">
        <div class="section-kicker">RADAR_EMPTY // 暂无匹配项</div>
        <p>${hasFilter ? '当前筛选条件下未找到开源项目，可以清空筛选后再试。' : '开源兵器库尚未收录项目，站长可点击右上角「+ 推荐项目」一键抓取 GitHub 仓库入库。'}</p>
        ${hasFilter ? '<button type="button" class="btn btn-sm btn-ghost" id="ossResetFiltersBtn">重置全部筛选</button>' : ''}
      </div>
    `;
    renderPaginationBar();
    renderHoverPreview('');
    return;
  }

  if (!state.items.some((p) => p.slug === state.previewSlug)) {
    state.previewSlug = state.items[0].slug;
  }

  grid.innerHTML = state.items.map((p) => buildProjectRowHtml(p, isAdmin)).join('');
  renderPaginationBar();
  renderHoverPreview(state.previewSlug);
}


/* ==================== 项目详情检视弹窗（支持 #oss/<slug> 深链） ==================== */
export function renderDetailGallery() {
  const wrap = $('#ossDetailGallery');
  if (!wrap) return;
  const imgs = state.detailImages;
  if (!imgs.length) {
    wrap.style.display = 'none';
    wrap.innerHTML = '';
    return;
  }
  state.detailImgIdx = Math.max(0, Math.min(state.detailImgIdx, imgs.length - 1));
  const mainUrl = imgs[state.detailImgIdx];
  wrap.style.display = 'block';
  wrap.innerHTML = `
    <div class="oss-detail-stage" id="ossDetailMainImgBtn" role="button" tabindex="0" title="点击全屏放大查看">
      <img src="${escapeHtml(mainUrl)}" alt="项目截图预览" />
      <span class="oss-detail-zoom-hint">⛶ 点击放大 (${state.detailImgIdx + 1}/${imgs.length})</span>
    </div>
    ${
      imgs.length > 1
        ? `<div class="oss-detail-thumbs">${imgs
            .map(
              (u, i) => `
                <button type="button" class="oss-detail-thumb ${i === state.detailImgIdx ? 'active' : ''}" data-oss-thumb-idx="${i}">
                  <img src="${escapeHtml(u)}" alt="截图 ${i + 1}" loading="lazy" />
                </button>
              `
            )
            .join('')}</div>`
        : ''
    }
  `;
}

export function openOssLightbox(idx) {
  if (!state.detailImages.length) return;
  state.detailImgIdx = (idx + state.detailImages.length) % state.detailImages.length;
  const img = $('#ossLightboxImg');
  const counter = $('#ossLightboxCounter');
  if (img) img.src = state.detailImages[state.detailImgIdx];
  if (counter) counter.textContent = `${state.detailImgIdx + 1} / ${state.detailImages.length}`;
  openModal('ossLightboxModal');
}

export function renderDetailModal(project) {
  state.activeDetail = project;
  const isAdmin = runtime.getUserFn()?.role === 'admin';
  const safeRepo = sanitizeSafeExternalUrl(project.repo_url);
  const safeHome = sanitizeSafeExternalUrl(project.homepage_url);
  const imgs = [];
  const c = sanitizeLocalImg(project.cover_url);
  if (c) imgs.push(c);
  for (const g of project.gallery || []) {
    const s = sanitizeLocalImg(g);
    if (s && !imgs.includes(s)) imgs.push(s);
  }
  state.detailImages = imgs;
  state.detailImgIdx = 0;

  $('#ossDetailTitle').textContent = project.name;
  const featBadge = $('#ossDetailFeaturedBadge');
  if (featBadge) featBadge.style.display = project.featured ? 'inline-flex' : 'none';
  $('#ossDetailTagline').textContent = project.tagline || '';

  const tone = getLangTone(project.language);
  const metaEl = $('#ossDetailMeta');
  if (metaEl) {
    metaEl.innerHTML = [
      project.status === 'draft' ? '<span class="badge badge-highlight">草稿 · 仅站长可见</span>' : '',
      `<span class="badge">${escapeHtml(project.category)}</span>`,
      project.language
        ? `<span class="oss-lang-pill"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}"></i>${escapeHtml(project.language)}</span>`
        : '',
      project.license ? `<span class="oss-license-pill">${escapeHtml(project.license)}</span>` : '',
      `<span class="badge badge-primary">★ ${escapeHtml(formatStars(project.stars_count))}</span>`,
      `<span class="oss-views-pill">👁 ${Number(project.views || 0)} 浏览</span>`,
      project.updated_at ? timeTagHtml(project.updated_at) : '',
    ]
      .filter(Boolean)
      .join('');
  }

  const actionsEl = $('#ossDetailActions');
  if (actionsEl) {
    actionsEl.innerHTML = `
      ${
        safeRepo
          ? `<a class="btn btn-sm btn-primary" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">🐙 打开 GitHub 仓库 ↗</a>`
          : ''
      }
      ${
        safeHome
          ? `<a class="btn btn-sm btn-ghost-accent" href="${escapeHtml(safeHome)}" target="_blank" rel="noopener noreferrer">🌐 官网 / 文档 ↗</a>`
          : ''
      }
      <button type="button" class="btn btn-sm btn-ghost" id="ossDetailCopyShareBtn">🔗 复制分享链接</button>
      <button type="button" class="like-btn oss-like-btn ${project.liked_by_me ? 'liked' : ''}" id="ossDetailLikeBtn" data-oss-like="${project.id}">♥ <span>${Number(project.likes || 0)}</span> 推荐点赞</button>
      ${isAdmin && project.status === 'draft' ? `<button type="button" class="btn btn-sm btn-ghost-accent" id="ossDetailPublishBtn" data-oss-publish="${project.id}">🚀 公开上线</button>` : ''}
      ${isAdmin ? `<button type="button" class="btn btn-sm btn-ghost" id="ossDetailAdminEditBtn" data-oss-edit="${project.id}">✎ 编辑</button>` : ''}
    `;
  }

  const tagsEl = $('#ossDetailTags');
  if (tagsEl) {
    tagsEl.innerHTML = (project.tags || [])
      .map((t) => `<span class="oss-tag-pill">#${escapeHtml(t)}</span>`)
      .join('');
  }

  renderDetailGallery();

  const mdEl = $('#ossDetailMarkdown');
  if (mdEl) {
    mdEl.innerHTML = renderOssMarkdown(project.description_md);
  }
}

/* ==================== 站长 560px 管理抽屉 ==================== */
export function renderDrawerImages() {
  const coverBox = $('#ossDrawerCoverPreview');
  if (coverBox) {
    if (state.drawerCoverUrl) {
      coverBox.innerHTML = `
        <div class="oss-upload-thumb is-cover">
          <img src="${escapeHtml(state.drawerCoverUrl)}" alt="封面预览" />
          <span class="oss-upload-badge">主封面</span>
          <button type="button" class="oss-upload-del" id="ossClearCoverBtn" title="移除封面">×</button>
        </div>
      `;
    } else {
      coverBox.innerHTML = '<div class="oss-upload-empty">未上传封面（将展示赛博终端卡片样式）</div>';
    }
  }

  const galBox = $('#ossDrawerGalleryPreview');
  if (galBox) {
    if (!state.drawerGallery.length) {
      galBox.innerHTML = '<div class="oss-upload-empty">可上传最多 6 张项目截图（支持点击、拖放或 Ctrl+V 粘贴）</div>';
    } else {
      galBox.innerHTML = state.drawerGallery
        .map(
          (url, i) => `
          <div class="oss-upload-thumb">
            <img src="${escapeHtml(url)}" alt="截图 ${i + 1}" />
            <button type="button" class="oss-upload-set-cover" data-oss-set-cover="${i}" title="设为主封面">设封面</button>
            <button type="button" class="oss-upload-del" data-oss-del-gal="${i}" title="移除">×</button>
          </div>
        `
        )
        .join('');
    }
  }
}

export function switchDrawerMdTab(mode) {
  const isPreview = mode === 'preview';
  $$('[data-oss-md-tab]').forEach((b) => b.classList.toggle('active', b.dataset.ossMdTab === mode));
  const ta = $('#ossFormDescMd');
  const prev = $('#ossFormDescPreview');
  if (ta) ta.style.display = isPreview ? 'none' : 'block';
  if (prev) {
    prev.style.display = isPreview ? 'block' : 'none';
    if (isPreview) prev.innerHTML = renderOssMarkdown(ta?.value || '');
  }
}

export function resetDrawerForm() {
  state.editingId = null;
  state.drawerCoverUrl = '';
  state.drawerGallery = [];
  state.drawerSlugTouched = false;

  $('#ossDrawerHeading').textContent = '推荐开源项目';
  $('#ossDrawerSubmitBtn').textContent = '发布推荐项目';
  $('#ossFetchUrlInput').value = '';
  setNotice('#ossFetchNotice', '');
  setNotice('#ossDrawerNotice', '');

  $('#ossFormName').value = '';
  $('#ossFormSlug').value = '';
  $('#ossFormCategory').value = '开发效率';
  $('#ossFormRepoUrl').value = '';
  $('#ossFormHomepageUrl').value = '';
  $('#ossFormLanguage').value = '';
  $('#ossFormLicense').value = '';
  $('#ossFormStars').value = '0';
  $('#ossFormSortOrder').value = '100';
  $('#ossFormTags').value = '';
  $('#ossFormTagline').value = '';
  $('#ossFormDescMd').value = '';
  $('#ossFormFeatured').checked = false;
  const statusSel = $('#ossFormStatus');
  if (statusSel) statusSel.value = 'published';

  switchDrawerMdTab('edit');
  renderDrawerImages();
}

