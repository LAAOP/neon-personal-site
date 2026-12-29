import {
  $,
  $$,
  api,
  closeModal,
  openModal,
  setNotice,
  showToast,
} from '../../api.js';
import {
  OSS_CATEGORIES,
  VALID_SORTS,
  OSS_PAGE_SIZE_KEY,
  VALID_OSS_PAGE_SIZES,
  state,
  runtime,
  slugifyName,
  prefersReducedMotionOrLowFx,
  readFiltersFromHash,
  syncFilterHashToUrl,
} from './state.js';
import {
  renderFeaturedStage,
  renderHeaderAndFacets,
  syncToolbarControls,
  renderGrid,
  renderHoverPreview,
  updatePreviewSelection,
  renderDetailGallery,
  openOssLightbox,
  renderDrawerImages,
  switchDrawerMdTab,
} from './render.js';
import {
  fetchProjects,
  openOssDetail,
  closeOssDetail,
  openOssPublishDrawer,
  closeOssPublishDrawer,
  handleImageFiles,
  handleLike,
  handlePublishDraft,
  handleSoftDelete,
} from './api.js';

/* ==================== 初始化事件绑定 ==================== */
export function initOss(getUser) {
  runtime.getUserFn = getUser;
  if (runtime.initialized) return;
  runtime.initialized = true;

  // 顶部精选大横幅交互（悬停暂停、左右切换、缩略图、筛选、打开详情）
  const featStage = $('#ossFeaturedStage');
  if (featStage) {
    featStage.addEventListener('pointerenter', () => {
      state.featuredPaused = true;
    });
    featStage.addEventListener('pointerleave', () => {
      state.featuredPaused = false;
    });
    featStage.addEventListener('click', (e) => {
      const stepBtn = e.target.closest('[data-oss-hero-step]');
      if (stepBtn && state.featuredTop.length > 1) {
        e.stopPropagation();
        const delta = Number(stepBtn.dataset.ossHeroStep) || 1;
        state.featuredIndex = (state.featuredIndex + delta + state.featuredTop.length) % state.featuredTop.length;
        renderFeaturedStage(true);
        return;
      }
      const thumb = e.target.closest('[data-oss-hero-idx]');
      if (thumb) {
        e.stopPropagation();
        const idx = Number(thumb.dataset.ossHeroIdx);
        if (idx >= 0 && idx < state.featuredTop.length) {
          state.featuredIndex = idx;
          renderFeaturedStage(true);
        }
        return;
      }
      const tagBtn = e.target.closest('[data-oss-tag]');
      if (tagBtn) {
        e.stopPropagation();
        const nextTag = tagBtn.dataset.ossTag || '';
        state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
        state.page = 1;
        syncFilterHashToUrl();
        fetchProjects({ resetPage: true });
        return;
      }
      const langBtn = e.target.closest('[data-oss-lang-pick]');
      if (langBtn) {
        e.stopPropagation();
        const nextLang = langBtn.dataset.ossLangPick || '';
        state.lang = state.lang.toLowerCase() === nextLang.toLowerCase() ? '' : nextLang;
        state.page = 1;
        syncFilterHashToUrl();
        fetchProjects({ resetPage: true });
        return;
      }
      if (e.target.closest('[data-stop-open]')) return;
      const openEl = e.target.closest('[data-oss-open]');
      if (openEl) {
        openOssDetail(openEl.dataset.ossOpen);
      }
    });
  }

  // Steam 排序分栏 Tab
  $('#ossSortTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-sort]');
    if (!btn) return;
    const v = btn.dataset.ossSort || 'featured';
    state.sort = VALID_SORTS.has(v) ? v : 'featured';
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 分类芯片筛选、草稿快捷筛选 & 更多分类展开
  $('#ossCategoryChips')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-oss-toggle-cats]')) {
      state.showAllCats = !state.showAllCats;
      renderHeaderAndFacets();
      return;
    }
    const draftBtn = e.target.closest('[data-oss-draft-filter]');
    if (draftBtn) {
      state.statusFilter = state.statusFilter === 'draft' ? '' : 'draft';
      state.category = '';
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }
    const btn = e.target.closest('[data-oss-cat]');
    if (!btn) return;
    state.category = btn.dataset.ossCat || '';
    if (state.category === '') state.statusFilter = '';
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 热门标签筛选 & 展开
  $('#ossHotTagsBar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-oss-toggle-tags]')) {
      state.showAllTags = !state.showAllTags;
      renderHeaderAndFacets();
      return;
    }
    const btn = e.target.closest('[data-oss-tag]');
    if (!btn) return;
    const nextTag = btn.dataset.ossTag || '';
    state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 搜索（300ms 防抖）
  $('#ossSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(runtime.searchDebounceTimer);
    runtime.searchDebounceTimer = setTimeout(() => {
      state.q = String(e.target.value || '').trim();
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
    }, 300);
  });

  // 语言筛选
  $('#ossLangSelect')?.addEventListener('change', (e) => {
    state.lang = String(e.target.value || '').trim();
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 已选筛选条件胶囊一键移除
  $('#ossActiveFiltersBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-clear]');
    if (!btn) return;
    const kind = btn.dataset.ossClear;
    if (kind === 'category') state.category = '';
    else if (kind === 'tag') state.tag = '';
    else if (kind === 'lang') state.lang = '';
    else if (kind === 'status') state.statusFilter = '';
    else {
      state.category = '';
      state.tag = '';
      state.lang = '';
      state.q = '';
      state.statusFilter = '';
    }
    state.page = 1;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 分页条（页码切换 + 每页数量切换）
  $('#ossPaginationBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-oss-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.ossPage);
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (!Number.isInteger(next) || next < 1 || next > totalPages || next === state.page) return;
    state.page = next;
    syncFilterHashToUrl();
    fetchProjects({ resetPage: false }).then(() => {
      $('#ossSortTabs')?.scrollIntoView({ behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth', block: 'start' });
    });
  });

  $('#ossPaginationBar')?.addEventListener('change', (e) => {
    if (e.target.id !== 'ossPageSizeSelect') return;
    const nextSize = Number(e.target.value);
    if (!VALID_OSS_PAGE_SIZES.includes(nextSize)) return;
    state.pageSize = nextSize;
    state.page = 1;
    try {
      localStorage.setItem(OSS_PAGE_SIZE_KEY, String(state.pageSize));
    } catch {
      // ignore
    }
    syncFilterHashToUrl();
    fetchProjects({ resetPage: true });
  });

  // 站长新增按钮
  $('#ossAddProjectBtn')?.addEventListener('click', () => openOssPublishDrawer(null));

  // 左侧条目悬停 / 聚焦联动右侧预览面板
  $('#ossProjectsGrid')?.addEventListener('pointerover', (e) => {
    const row = e.target.closest('.oss-row[data-oss-row-slug]');
    if (row) updatePreviewSelection(row.dataset.ossRowSlug);
  });
  $('#ossProjectsGrid')?.addEventListener('focusin', (e) => {
    const row = e.target.closest('.oss-row[data-oss-row-slug]');
    if (row) updatePreviewSelection(row.dataset.ossRowSlug);
  });

  // 右侧悬停预览面板交互
  $('#ossHoverPreview')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('[data-oss-tag]');
    if (tagBtn) {
      const nextTag = tagBtn.dataset.ossTag || '';
      state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }
    const langBtn = e.target.closest('[data-oss-lang-pick]');
    if (langBtn) {
      const nextLang = langBtn.dataset.ossLangPick || '';
      state.lang = state.lang.toLowerCase() === nextLang.toLowerCase() ? '' : nextLang;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }
    const openEl = e.target.closest('[data-oss-open]');
    if (openEl) {
      openOssDetail(openEl.dataset.ossOpen);
    }
  });

  // 项目条目列表事件委托
  $('#ossProjectsGrid')?.addEventListener('click', (e) => {
    const resetBtn = e.target.closest('#ossResetFiltersBtn');
    if (resetBtn) {
      state.category = '';
      state.lang = '';
      state.tag = '';
      state.q = '';
      state.sort = 'featured';
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }

    const adminTrigger = e.target.closest('[data-oss-admin-trigger]');
    if (adminTrigger) {
      e.stopPropagation();
      const id = Number(adminTrigger.dataset.ossAdminTrigger);
      runtime.openAdminMenuId = runtime.openAdminMenuId === id ? null : id;
      renderGrid();
      return;
    }

    const editBtn = e.target.closest('[data-oss-edit]');
    if (editBtn) {
      e.stopPropagation();
      runtime.openAdminMenuId = null;
      openOssPublishDrawer(Number(editBtn.dataset.ossEdit));
      return;
    }

    const pubBtn = e.target.closest('[data-oss-publish]');
    if (pubBtn) {
      e.stopPropagation();
      handlePublishDraft(Number(pubBtn.dataset.ossPublish));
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
      const nextTag = tagBtn.dataset.ossTag || '';
      state.tag = state.tag.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag;
      state.page = 1;
      syncFilterHashToUrl();
      fetchProjects({ resetPage: true });
      return;
    }

    if (e.target.closest('[data-stop-open]')) return;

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
    if (runtime.openAdminMenuId !== null && !e.target.closest('.oss-admin-menu-wrap')) {
      runtime.openAdminMenuId = null;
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
      const shareUrl = `${window.location.origin}/o/${encodeURIComponent(state.activeDetail.slug)}`;
      navigator.clipboard
        ?.writeText(shareUrl)
        .then(() => showToast('✅ 分享短链已复制到剪贴板', 'ok'))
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

    const pubBtn = e.target.closest('[data-oss-publish]');
    if (pubBtn) {
      handlePublishDraft(Number(pubBtn.dataset.ossPublish));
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
      status: $('#ossFormStatus')?.value || 'published',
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
      await fetchProjects({ resetPage: false });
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
  } else {
    state.page = 1;
  }
  await fetchProjects({ resetPage: false });
  if (options.deepLinkSlug) {
    await openOssDetail(options.deepLinkSlug, { updateHash: false });
  }
}

