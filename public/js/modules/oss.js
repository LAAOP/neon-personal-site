import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  readFileAsDataUrl,
  setNotice,
  showToast,
  showUndoToast,
  timeTagHtml,
} from '../api.js';
import { pauseParticlesForModal, resumeParticlesAfterModal } from './fx.js';
import { renderOssMarkdown } from './markdown.js';

const OSS_CATEGORIES = [
  'AI 工具',
  '开发效率',
  '自托管',
  '影音创作',
  '系统工具',
  '网络安全',
  '游戏与引擎',
  '其他精选',
];

const VALID_SORTS = new Set(['featured', 'stars', 'latest', 'popular']);
const PAGE_LIMIT = 24;

const state = {
  category: '',
  lang: '',
  tag: '',
  q: '',
  sort: 'featured',
  offset: 0,
  total: 0,
  hasMore: false,
  loading: false,
  items: [],
  facets: null,
  activeDetail: null,
  detailImages: [],
  detailImgIdx: 0,
  editingId: null,
  drawerCoverUrl: '',
  drawerGallery: [],
  drawerSlugTouched: false,
};

let initialized = false;
let getUserFn = () => null;
let searchDebounceTimer = null;
let detailModalParticlesPaused = false;
let openAdminMenuId = null;

function formatStars(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function getLangTone(lang) {
  const l = String(lang || '').toLowerCase();
  if (['typescript', 'go', 'c', 'c++', 'docker', 'shell'].includes(l)) return 'primary';
  if (['python', 'javascript', 'html', 'zig'].includes(l)) return 'highlight';
  if (['rust', 'ruby', 'swift', 'java'].includes(l)) return 'danger';
  if (['vue', 'svelte', 'shell', 'bash', 'nix'].includes(l)) return 'success';
  if (['c#', 'kotlin', 'elixir', 'css', 'php'].includes(l)) return 'private';
  return 'accent';
}

function sanitizeSafeExternalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return '';
  }
  return '';
}

function sanitizeLocalImg(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\/(?:uploads|images|media\/works)\/[A-Za-z0-9._/%-]+$/.test(s) && !s.includes('..')) {
    return s;
  }
  return '';
}

function extractRepoShortPath(repoUrl, fallback = '') {
  if (fallback) return fallback;
  const s = String(repoUrl || '').trim();
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/?#]+)/i.exec(s);
  if (m) return m[1].replace(/\.git$/i, '');
  try {
    const u = new URL(s);
    return `${u.hostname}${u.pathname}`.replace(/\/$/, '').slice(0, 42);
  } catch {
    return 'open-source/repo';
  }
}

function slugifyName(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/* ==================== URL Hash 筛选状态同步 ==================== */
function readFiltersFromHash() {
  const h = window.location.hash || '';
  if (!h.startsWith('#oss?')) return false;
  const params = new URLSearchParams(h.slice('#oss?'.length));
  const cat = params.get('category') || '';
  state.category = OSS_CATEGORIES.includes(cat) ? cat : '';
  state.lang = String(params.get('lang') || '').trim();
  state.tag = String(params.get('tag') || '').trim();
  state.q = String(params.get('q') || '').trim();
  const s = params.get('sort') || 'featured';
  state.sort = VALID_SORTS.has(s) ? s : 'featured';
  return true;
}

function buildFilterHash() {
  const params = new URLSearchParams();
  if (state.category) params.set('category', state.category);
  if (state.lang) params.set('lang', state.lang);
  if (state.tag) params.set('tag', state.tag);
  if (state.q) params.set('q', state.q);
  if (state.sort && state.sort !== 'featured') params.set('sort', state.sort);
  const qs = params.toString();
  return qs ? `#oss?${qs}` : '#oss';
}

function syncFilterHashToUrl() {
  if (state.activeDetail) return;
  const target = buildFilterHash();
  if (window.location.hash !== target) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

function syncToolbarControls() {
  const searchInput = $('#ossSearchInput');
  if (searchInput && searchInput.value !== state.q) searchInput.value = state.q;
  const sortSel = $('#ossSortSelect');
  if (sortSel) sortSel.value = state.sort;
  const langSel = $('#ossLangSelect');
  if (langSel) langSel.value = state.lang;

  const activeTagBar = $('#ossActiveTagChip');
  if (activeTagBar) {
    if (state.tag) {
      activeTagBar.style.display = 'inline-flex';
      activeTagBar.innerHTML = `#${escapeHtml(state.tag)} <button type="button" class="oss-tag-clear-x" id="ossClearTagBtn" aria-label="清除标签筛选">×</button>`;
    } else {
      activeTagBar.style.display = 'none';
      activeTagBar.innerHTML = '';
    }
  }
}

/* ==================== 渲染统计、分类芯片与语言下拉 ==================== */
function renderHeaderAndFacets() {
  const isAdmin = getUserFn()?.role === 'admin';
  const addBtn = $('#ossAddProjectBtn');
  if (addBtn) addBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const facets = state.facets;
  const statsEl = $('#ossHeaderStats');
  if (statsEl && facets) {
    statsEl.textContent = `${facets.totalAll || 0} 个精选项目 · 累计 ★ ${formatStars(facets.totalStars || 0)}`;
  }

  const catBar = $('#ossCategoryChips');
  if (catBar && facets) {
    const chips = [
      `<button type="button" class="chip-btn oss-cat-chip ${state.category === '' ? 'active' : ''}" data-oss-cat="">全部 <span>${facets.totalAll || 0}</span></button>`,
    ];
    for (const c of facets.categories || []) {
      chips.push(
        `<button type="button" class="chip-btn oss-cat-chip ${state.category === c.name ? 'active' : ''}" data-oss-cat="${escapeHtml(c.name)}">${escapeHtml(c.name)} <span>${c.count || 0}</span></button>`
      );
    }
    catBar.innerHTML = chips.join('');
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

/* ==================== 项目卡片网格渲染 ==================== */
function buildProjectCardHtml(p, isAdmin) {
  const safeCover = sanitizeLocalImg(p.cover_url);
  const safeRepo = sanitizeSafeExternalUrl(p.repo_url);
  const shortPath = extractRepoShortPath(p.repo_url, p.repo_path);
  const tone = getLangTone(p.language);
  const tagsHtml = (p.tags || [])
    .slice(0, 3)
    .map(
      (t) =>
        `<button type="button" class="oss-tag-pill" data-oss-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
    )
    .join('');

  const coverMediaHtml = safeCover
    ? `<img class="oss-card-img" src="${escapeHtml(safeCover)}" alt="${escapeHtml(p.name)}" loading="lazy" decoding="async" />`
    : `
      <div class="oss-cover-terminal" data-lang-tone="${escapeHtml(tone)}">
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

  const adminMenuHtml = isAdmin
    ? `
      <div class="oss-admin-menu-wrap dropdown-wrap">
        <button type="button" class="icon-act-btn oss-admin-menu-btn" data-oss-admin-trigger="${p.id}" aria-label="站长管理菜单" title="编辑或删除">⋯</button>
        <div class="cyber-dropdown oss-admin-dropdown ${openAdminMenuId === p.id ? 'open' : ''}" data-oss-admin-menu="${p.id}">
          <button type="button" class="dropdown-item" data-oss-edit="${p.id}">✎ 编辑项目</button>
          <button type="button" class="dropdown-item danger" data-oss-delete="${p.id}">🗑 软删除</button>
        </div>
      </div>
    `
    : '';

  return `
    <article class="oss-card deck-card ${p.featured ? 'is-featured' : ''}" data-oss-card="${p.id}" data-oss-slug="${escapeHtml(p.slug)}">
      <div class="oss-card-cover" data-oss-open="${escapeHtml(p.slug)}" role="button" tabindex="0" aria-label="查看 ${escapeHtml(p.name)} 详情">
        ${coverMediaHtml}
        <span class="oss-cat-badge">${escapeHtml(p.category)}</span>
        ${p.featured ? '<span class="oss-featured-badge">★ 精选</span>' : ''}
        <span class="oss-star-chip" title="GitHub Stars">★ ${escapeHtml(formatStars(p.stars_count))}</span>
      </div>

      <div class="oss-card-body">
        <div class="oss-card-head">
          <h3 class="oss-card-title" data-oss-open="${escapeHtml(p.slug)}" role="button" tabindex="0">${escapeHtml(p.name)}</h3>
          ${adminMenuHtml}
        </div>

        <div class="oss-meta-line">
          ${
            p.language
              ? `<span class="oss-lang-pill"><i class="oss-lang-dot" data-lang-tone="${escapeHtml(tone)}" aria-hidden="true"></i>${escapeHtml(p.language)}</span>`
              : ''
          }
          ${p.license ? `<span class="oss-license-pill">${escapeHtml(p.license)}</span>` : ''}
          <span class="oss-views-pill" title="浏览量">👁 ${Number(p.views || 0)}</span>
        </div>

        <p class="oss-card-tagline">${escapeHtml(p.tagline || '精选开源项目，点击查看详细介绍与部署指南。')}</p>

        <div class="oss-tags-row">${tagsHtml}</div>
      </div>

      <div class="oss-card-foot">
        <button type="button" class="like-btn oss-like-btn ${p.liked_by_me ? 'liked' : ''}" data-oss-like="${p.id}" title="点赞推荐">♥ <span>${Number(p.likes || 0)}</span></button>
        <div class="oss-card-links">
          <button type="button" class="btn btn-sm btn-ghost" data-oss-open="${escapeHtml(p.slug)}">查看详情</button>
          ${
            safeRepo
              ? `<a class="btn btn-sm btn-ghost-accent" href="${escapeHtml(safeRepo)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
              : ''
          }
        </div>
      </div>
    </article>
  `;
}

function renderGrid() {
  const grid = $('#ossProjectsGrid');
  const loadMoreWrap = $('#ossLoadMoreWrap');
  if (!grid) return;

  const isAdmin = getUserFn()?.role === 'admin';
  if (!state.items.length) {
    const hasFilter = Boolean(state.category || state.lang || state.tag || state.q);
    grid.innerHTML = `
      <div class="cyber-card oss-empty-state">
        <div class="section-kicker">RADAR_EMPTY // 暂无匹配项</div>
        <p>${hasFilter ? '当前筛选条件下未找到开源项目，可以清空筛选后再试。' : '开源兵器库尚未收录项目，站长可点击右上角「+ 推荐项目」一键抓取 GitHub 仓库入库。'}</p>
        ${hasFilter ? '<button type="button" class="btn btn-sm btn-ghost" id="ossResetFiltersBtn">重置全部筛选</button>' : ''}
      </div>
    `;
  } else {
    grid.innerHTML = state.items.map((p) => buildProjectCardHtml(p, isAdmin)).join('');
  }

  if (loadMoreWrap) {
    loadMoreWrap.style.display = state.hasMore ? 'flex' : 'none';
  }
}

async function fetchProjects({ append = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  const loadMoreBtn = $('#ossLoadMoreBtn');
  if (loadMoreBtn) loadMoreBtn.disabled = true;

  try {
    const params = new URLSearchParams();
    if (state.category) params.set('category', state.category);
    if (state.lang) params.set('lang', state.lang);
    if (state.tag) params.set('tag', state.tag);
    if (state.q) params.set('q', state.q);
    params.set('sort', state.sort);
    params.set('limit', String(PAGE_LIMIT));
    params.set('offset', String(append ? state.offset : 0));

    const res = await api(`/api/oss?${params.toString()}`);
    const list = res.projects || [];
    state.items = append ? [...state.items, ...list] : list;
    state.offset = state.items.length;
    state.total = Number(res.total || 0);
    state.hasMore = Boolean(res.hasMore);
    state.facets = res.facets || state.facets;

    renderHeaderAndFacets();
    syncToolbarControls();
    renderGrid();
  } catch (err) {
    showToast(err.message || '加载开源项目失败', 'err');
  } finally {
    state.loading = false;
    if (loadMoreBtn) loadMoreBtn.disabled = false;
  }
}

/* ==================== 项目详情检视弹窗（支持 #oss/<slug> 深链） ==================== */
function renderDetailGallery() {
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

function openOssLightbox(idx) {
  if (!state.detailImages.length) return;
  state.detailImgIdx = (idx + state.detailImages.length) % state.detailImages.length;
  const img = $('#ossLightboxImg');
  const counter = $('#ossLightboxCounter');
  if (img) img.src = state.detailImages[state.detailImgIdx];
  if (counter) counter.textContent = `${state.detailImgIdx + 1} / ${state.detailImages.length}`;
  openModal('ossLightboxModal');
}

function renderDetailModal(project) {
  state.activeDetail = project;
  const isAdmin = getUserFn()?.role === 'admin';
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

export async function openOssDetail(idOrSlug, { updateHash = true } = {}) {
  try {
    const { project } = await api(`/api/oss/${encodeURIComponent(idOrSlug)}`);
    if (!project) return;
    renderDetailModal(project);

    // 同步列表中的浏览量
    const idx = state.items.findIndex((it) => it.id === project.id);
    if (idx >= 0) {
      state.items[idx] = { ...state.items[idx], views: project.views, likes: project.likes, liked_by_me: project.liked_by_me };
      renderGrid();
    }

    if (!detailModalParticlesPaused) {
      pauseParticlesForModal();
      detailModalParticlesPaused = true;
    }
    openModal('ossDetailModal');

    if (updateHash && project.slug) {
      const targetHash = `#oss/${project.slug}`;
      if (window.location.hash !== targetHash) {
        history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
      }
    }
  } catch (err) {
    showToast(err.message || '项目不存在或加载失败', 'err');
  }
}

function closeOssDetail() {
  state.activeDetail = null;
  closeModal('ossLightboxModal');
  closeModal('ossDetailModal');
  if (detailModalParticlesPaused) {
    resumeParticlesAfterModal();
    detailModalParticlesPaused = false;
  }
  if (window.location.hash.startsWith('#oss/')) {
    const target = buildFilterHash();
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

/* ==================== 站长 560px 管理抽屉 ==================== */
function renderDrawerImages() {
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

function switchDrawerMdTab(mode) {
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

function resetDrawerForm() {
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

  switchDrawerMdTab('edit');
  renderDrawerImages();
}

export async function openOssPublishDrawer(editId = null) {
  if (getUserFn()?.role !== 'admin') return;
  resetDrawerForm();

  if (editId) {
    try {
      const { project } = await api(`/api/oss/${encodeURIComponent(editId)}`);
      state.editingId = project.id;
      state.drawerSlugTouched = true;
      state.drawerCoverUrl = sanitizeLocalImg(project.cover_url);
      state.drawerGallery = (project.gallery || []).map(sanitizeLocalImg).filter(Boolean).slice(0, 6);

      $('#ossDrawerHeading').textContent = `编辑开源项目 #${project.id}`;
      $('#ossDrawerSubmitBtn').textContent = '保存修改';
      $('#ossFetchUrlInput').value = project.repo_url || '';
      $('#ossFormName').value = project.name || '';
      $('#ossFormSlug').value = project.slug || '';
      $('#ossFormCategory').value = OSS_CATEGORIES.includes(project.category) ? project.category : '开发效率';
      $('#ossFormRepoUrl').value = project.repo_url || '';
      $('#ossFormHomepageUrl').value = project.homepage_url || '';
      $('#ossFormLanguage').value = project.language || '';
      $('#ossFormLicense').value = project.license || '';
      $('#ossFormStars').value = String(project.stars_count || 0);
      $('#ossFormSortOrder').value = String(project.sort_order ?? 100);
      $('#ossFormTags').value = (project.tags || []).join(', ');
      $('#ossFormTagline').value = project.tagline || '';
      $('#ossFormDescMd').value = project.description_md || '';
      $('#ossFormFeatured').checked = Boolean(project.featured);
      renderDrawerImages();
    } catch (err) {
      showToast(err.message || '加载项目编辑数据失败', 'err');
      return;
    }
  }

  openModal('ossPublishDrawer');
}

function closeOssPublishDrawer() {
  closeModal('ossPublishDrawer');
}

async function uploadImageFile(file, targetRole = 'auto') {
  if (!file || !file.type?.startsWith('image/')) {
    throw new Error('请选择有效的图片文件（PNG / JPG / WebP / GIF）');
  }
  const dataUrl = await readFileAsDataUrl(file, 1920);
  const res = await api('/api/oss/upload-image', {
    method: 'POST',
    body: JSON.stringify({ imageData: dataUrl }),
  });
  const url = sanitizeLocalImg(res.url);
  if (!url) throw new Error('上传返回地址异常');

  if (targetRole === 'cover' || (targetRole === 'auto' && !state.drawerCoverUrl)) {
    state.drawerCoverUrl = url;
  } else {
    if (state.drawerGallery.length >= 6) {
      throw new Error('最多只能上传 6 张项目截图');
    }
    state.drawerGallery.push(url);
  }
  renderDrawerImages();
}

async function handleImageFiles(files, targetRole = 'auto') {
  const arr = Array.from(files || []).filter((f) => f && f.type?.startsWith('image/'));
  if (!arr.length) return;
  setNotice('#ossDrawerNotice', `正在安全处理并上传 ${arr.length} 张图片（剥离 EXIF）…`);
  try {
    for (const f of arr) {
      await uploadImageFile(f, targetRole);
    }
    setNotice('#ossDrawerNotice', '✅ 图片上传并校验完成', 'ok');
  } catch (err) {
    setNotice('#ossDrawerNotice', err.message, 'err');
  }
}

/* ==================== 点赞与软删除 ==================== */
async function handleLike(id) {
  try {
    const res = await api(`/api/oss/${id}/like`, { method: 'POST' });
    const item = state.items.find((p) => p.id === id);
    if (item) {
      item.likes = res.likes;
      item.liked_by_me = true;
    }
    if (state.activeDetail?.id === id) {
      state.activeDetail.likes = res.likes;
      state.activeDetail.liked_by_me = true;
    }
    $$(`[data-oss-like="${id}"]`).forEach((btn) => {
      btn.classList.add('liked');
      const span = btn.querySelector('span');
      if (span) span.textContent = String(res.likes);
    });
    if (res.alreadyLiked) {
      showToast('你已经推荐点亮过这个项目啦', 'ok');
    } else {
      showToast('♥ 感谢推荐！', 'ok');
    }
  } catch (err) {
    showToast(err.message || '点赞失败', 'err');
  }
}

async function handleSoftDelete(id) {
  try {
    const res = await api(`/api/oss/${id}`, { method: 'DELETE' });
    openAdminMenuId = null;
    if (state.activeDetail?.id === id) closeOssDetail();
    await fetchProjects({ append: false });
    showUndoToast('开源项目', res.undoKind || 'oss', res.undoId || id, () => fetchProjects({ append: false }));
  } catch (err) {
    showToast(err.message || '删除失败', 'err');
  }
}

/* ==================== 初始化事件绑定 ==================== */
export function initOss(getUser) {
  getUserFn = getUser;
  if (initialized) return;
  initialized = true;

  // 分类芯片筛选
  $('#ossCategoryChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-cat]');
    if (!btn) return;
    state.category = btn.dataset.ossCat || '';
    syncFilterHashToUrl();
    fetchProjects({ append: false });
  });

  // 搜索（300ms 防抖）
  $('#ossSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      state.q = String(e.target.value || '').trim();
      syncFilterHashToUrl();
      fetchProjects({ append: false });
    }, 300);
  });

  // 语言 & 排序
  $('#ossLangSelect')?.addEventListener('change', (e) => {
    state.lang = String(e.target.value || '').trim();
    syncFilterHashToUrl();
    fetchProjects({ append: false });
  });
  $('#ossSortSelect')?.addEventListener('change', (e) => {
    const v = String(e.target.value || 'featured');
    state.sort = VALID_SORTS.has(v) ? v : 'featured';
    syncFilterHashToUrl();
    fetchProjects({ append: false });
  });

  // 清除标签筛选
  $('#ossActiveTagChip')?.addEventListener('click', (e) => {
    if (!e.target.closest('#ossClearTagBtn')) return;
    state.tag = '';
    syncFilterHashToUrl();
    fetchProjects({ append: false });
  });

  // 加载更多
  $('#ossLoadMoreBtn')?.addEventListener('click', () => {
    fetchProjects({ append: true });
  });

  // 站长新增按钮
  $('#ossAddProjectBtn')?.addEventListener('click', () => openOssPublishDrawer(null));

  // 项目网格事件委托
  $('#ossProjectsGrid')?.addEventListener('click', (e) => {
    const resetBtn = e.target.closest('#ossResetFiltersBtn');
    if (resetBtn) {
      state.category = '';
      state.lang = '';
      state.tag = '';
      state.q = '';
      state.sort = 'featured';
      syncFilterHashToUrl();
      fetchProjects({ append: false });
      return;
    }

    const adminTrigger = e.target.closest('[data-oss-admin-trigger]');
    if (adminTrigger) {
      e.stopPropagation();
      const id = Number(adminTrigger.dataset.ossAdminTrigger);
      openAdminMenuId = openAdminMenuId === id ? null : id;
      renderGrid();
      return;
    }

    const editBtn = e.target.closest('[data-oss-edit]');
    if (editBtn) {
      e.stopPropagation();
      openAdminMenuId = null;
      openOssPublishDrawer(Number(editBtn.dataset.ossEdit));
      return;
    }

    const delBtn = e.target.closest('[data-oss-delete]');
    if (delBtn) {
      e.stopPropagation();
      handleSoftDelete(Number(delBtn.dataset.ossDelete));
      return;
    }

    const likeBtn = e.target.closest('[data-oss-like]');
    if (likeBtn) {
      e.stopPropagation();
      handleLike(Number(likeBtn.dataset.ossLike));
      return;
    }

    const tagBtn = e.target.closest('[data-oss-tag]');
    if (tagBtn) {
      e.stopPropagation();
      state.tag = tagBtn.dataset.ossTag || '';
      syncFilterHashToUrl();
      fetchProjects({ append: false });
      return;
    }

    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  $('#ossProjectsGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      e.preventDefault();
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  // 点击空白关闭卡片管理下拉
  document.addEventListener('click', (e) => {
    if (openAdminMenuId !== null && !e.target.closest('.oss-admin-menu-wrap')) {
      openAdminMenuId = null;
      $$('.oss-admin-dropdown.open').forEach((d) => d.classList.remove('open'));
    }
  });

  // 详情弹窗事件
  $('#ossDetailCloseBtn')?.addEventListener('click', closeOssDetail);
  $('#ossDetailModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      closeOssDetail();
      return;
    }

    const thumb = e.target.closest('[data-oss-thumb-idx]');
    if (thumb) {
      state.detailImgIdx = Number(thumb.dataset.ossThumbIdx);
      renderDetailGallery();
      return;
    }

    if (e.target.closest('#ossDetailMainImgBtn')) {
      openOssLightbox(state.detailImgIdx);
      return;
    }

    if (e.target.closest('#ossDetailCopyShareBtn') && state.activeDetail?.slug) {
      const shareUrl = `${window.location.origin}/#oss/${state.activeDetail.slug}`;
      navigator.clipboard
        ?.writeText(shareUrl)
        .then(() => showToast('✅ 分享链接已复制到剪贴板', 'ok'))
        .catch(() => showToast(shareUrl, 'ok'));
      return;
    }

    const likeBtn = e.target.closest('[data-oss-like]');
    if (likeBtn) {
      handleLike(Number(likeBtn.dataset.ossLike));
      return;
    }

    const editBtn = e.target.closest('[data-oss-edit]');
    if (editBtn) {
      const id = Number(editBtn.dataset.ossEdit);
      closeOssDetail();
      openOssPublishDrawer(id);
      return;
    }

    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.oss-code-block')?.querySelector('pre code');
      if (codeEl) {
        navigator.clipboard
          ?.writeText(codeEl.textContent || '')
          .then(() => showToast('✅ 代码已复制', 'ok'))
          .catch(() => showToast('复制失败，请手动选中复制', 'err'));
      }
    }
  });

  // 详情灯箱事件
  $('#ossLightboxCloseBtn')?.addEventListener('click', () => closeModal('ossLightboxModal'));
  $('#ossLightboxPrevBtn')?.addEventListener('click', () => openOssLightbox(state.detailImgIdx - 1));
  $('#ossLightboxNextBtn')?.addEventListener('click', () => openOssLightbox(state.detailImgIdx + 1));

  // 站长抽屉事件
  $('#ossDrawerCloseBtn')?.addEventListener('click', closeOssPublishDrawer);
  $('#ossDrawerCancelBtn')?.addEventListener('click', closeOssPublishDrawer);
  $('#ossPublishDrawer')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeOssPublishDrawer();
  });

  // 名称变化自动生成 slug（仅新增且未手动改过 slug）
  $('#ossFormName')?.addEventListener('input', (e) => {
    if (!state.editingId && !state.drawerSlugTouched) {
      $('#ossFormSlug').value = slugifyName(e.target.value);
    }
  });
  $('#ossFormSlug')?.addEventListener('input', () => {
    state.drawerSlugTouched = true;
  });

  // GitHub 一键抓取
  $('#ossFetchGithubBtn')?.addEventListener('click', async () => {
    const repoUrl = String($('#ossFetchUrlInput')?.value || '').trim();
    if (!repoUrl) {
      setNotice('#ossFetchNotice', '请先粘贴 GitHub 仓库地址', 'err');
      return;
    }
    const btn = $('#ossFetchGithubBtn');
    if (btn) btn.disabled = true;
    setNotice('#ossFetchNotice', '⚡ 正在从 GitHub API 抓取仓库元数据…');
    try {
      const { meta } = await api('/api/oss/fetch-github', {
        method: 'POST',
        body: JSON.stringify({ repoUrl }),
      });
      if (meta) {
        $('#ossFormName').value = meta.name || '';
        if (!state.editingId || !$('#ossFormSlug').value.trim()) {
          $('#ossFormSlug').value = meta.slug || '';
        }
        $('#ossFormTagline').value = meta.tagline || '';
        $('#ossFormRepoUrl').value = meta.repo_url || repoUrl;
        if (meta.homepage_url) $('#ossFormHomepageUrl').value = meta.homepage_url;
        $('#ossFormLanguage').value = meta.language || '';
        $('#ossFormLicense').value = meta.license || '';
        $('#ossFormStars').value = String(meta.stars_count || 0);
        if (Array.isArray(meta.tags) && meta.tags.length) {
          $('#ossFormTags').value = meta.tags.join(', ');
        }
      }
      setNotice('#ossFetchNotice', '✅ 已抓取并回填 GitHub 元数据！可补充推荐理由与截图后发布。', 'ok');
    } catch (err) {
      setNotice('#ossFetchNotice', err.message || '抓取失败，请手动填写', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Markdown 编辑 / 实时预览切换
  $$('[data-oss-md-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchDrawerMdTab(btn.dataset.ossMdTab));
  });

  // 图片上传：点击 / 拖放 / Ctrl+V 粘贴
  $('#ossCoverFileInput')?.addEventListener('change', (e) => {
    handleImageFiles(e.target.files, 'cover');
    e.target.value = '';
  });
  $('#ossGalleryFileInput')?.addEventListener('change', (e) => {
    handleImageFiles(e.target.files, 'gallery');
    e.target.value = '';
  });

  const dropzone = $('#ossUploadDropzone');
  if (dropzone) {
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      handleImageFiles(e.dataTransfer?.files, 'auto');
    });
  }

  document.addEventListener('paste', (e) => {
    if (!$('#ossPublishDrawer')?.classList.contains('open')) return;
    const files = [];
    for (const item of e.clipboardData?.items || []) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      handleImageFiles(files, 'auto');
    }
  });

  $('#ossPublishDrawer')?.addEventListener('click', (e) => {
    if (e.target.closest('#ossClearCoverBtn')) {
      state.drawerCoverUrl = '';
      renderDrawerImages();
      return;
    }
    const delGal = e.target.closest('[data-oss-del-gal]');
    if (delGal) {
      state.drawerGallery.splice(Number(delGal.dataset.ossDelGal), 1);
      renderDrawerImages();
      return;
    }
    const setCover = e.target.closest('[data-oss-set-cover]');
    if (setCover) {
      const idx = Number(setCover.dataset.ossSetCover);
      const chosen = state.drawerGallery[idx];
      if (chosen) {
        const prevCover = state.drawerCoverUrl;
        state.drawerCoverUrl = chosen;
        state.drawerGallery.splice(idx, 1);
        if (prevCover && !state.drawerGallery.includes(prevCover) && state.drawerGallery.length < 6) {
          state.drawerGallery.unshift(prevCover);
        }
        renderDrawerImages();
      }
    }
  });

  // 表单提交保存
  $('#ossPublishForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#ossDrawerNotice', '正在保存项目…');
    const body = {
      name: $('#ossFormName').value.trim(),
      slug: $('#ossFormSlug').value.trim(),
      category: $('#ossFormCategory').value,
      repo_url: $('#ossFormRepoUrl').value.trim(),
      homepage_url: $('#ossFormHomepageUrl').value.trim(),
      language: $('#ossFormLanguage').value.trim(),
      license: $('#ossFormLicense').value.trim(),
      stars_count: Number($('#ossFormStars').value || 0),
      sort_order: Number($('#ossFormSortOrder').value || 100),
      tags: $('#ossFormTags').value.trim(),
      tagline: $('#ossFormTagline').value.trim(),
      description_md: $('#ossFormDescMd').value,
      featured: $('#ossFormFeatured').checked ? 1 : 0,
      cover_url: state.drawerCoverUrl,
      gallery: state.drawerGallery,
    };

    try {
      if (state.editingId) {
        await api(`/api/oss/${state.editingId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        showToast('✅ 开源项目已更新', 'ok');
      } else {
        await api('/api/oss', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        showToast('✅ 开源项目已发布推荐', 'ok');
      }
      closeOssPublishDrawer();
      await fetchProjects({ append: false });
    } catch (err) {
      setNotice('#ossDrawerNotice', err.message || '保存失败', 'err');
    }
  });

  // Esc 清理详情模态粒子暂停态
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#ossLightboxModal')?.classList.contains('open')) {
        closeModal('ossLightboxModal');
      } else if ($('#ossDetailModal')?.classList.contains('open')) {
        closeOssDetail();
      }
    } else if ($('#ossLightboxModal')?.classList.contains('open')) {
      if (e.key === 'ArrowLeft') openOssLightbox(state.detailImgIdx - 1);
      if (e.key === 'ArrowRight') openOssLightbox(state.detailImgIdx + 1);
    }
  });
}

export async function loadOss(_user, options = {}) {
  if (options.reset !== true) {
    readFiltersFromHash();
  }
  await fetchProjects({ append: false });
  if (options.deepLinkSlug) {
    await openOssDetail(options.deepLinkSlug, { updateHash: false });
  }
}
