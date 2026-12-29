import {
  $,
  $$,
  api,
  closeModal,
  openModal,
  readFileAsDataUrl,
  setNotice,
  showToast,
  showUndoToast,
} from '../../api.js';
import { pauseParticlesForModal, resumeParticlesAfterModal } from '../fx.js';
import {
  OSS_CATEGORIES,
  state,
  runtime,
  sanitizeLocalImg,
  buildFilterHash,
  syncFilterHashToUrl,
} from './state.js';
import {
  renderFeaturedStage,
  renderHeaderAndFacets,
  syncToolbarControls,
  renderGrid,
  renderHoverPreview,
  renderDetailModal,
  renderDrawerImages,
  resetDrawerForm,
} from './render.js';

export async function fetchProjects({ resetPage = false } = {}) {
  if (state.loading) return;
  if (resetPage) state.page = 1;
  state.loading = true;

  try {
    const offset = Math.max(0, (state.page - 1) * state.pageSize);
    const params = new URLSearchParams();
    if (state.category) params.set('category', state.category);
    if (state.lang) params.set('lang', state.lang);
    if (state.tag) params.set('tag', state.tag);
    if (state.q) params.set('q', state.q);
    if (state.statusFilter === 'draft' && runtime.getUserFn()?.role === 'admin') {
      params.set('status', 'draft');
    }
    params.set('sort', state.sort);
    params.set('limit', String(state.pageSize));
    params.set('offset', String(offset));

    const res = await api(`/api/oss?${params.toString()}`);
    const total = Number(res.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    if (state.page > totalPages && total > 0) {
      state.page = totalPages;
      state.loading = false;
      syncFilterHashToUrl();
      return fetchProjects({ resetPage: false });
    }

    state.items = res.projects || [];
    state.featuredTop = res.featuredTop || state.featuredTop;
    state.total = total;
    state.hasMore = Boolean(res.hasMore);
    state.facets = res.facets || state.facets;

    renderFeaturedStage(true);
    renderHeaderAndFacets();
    syncToolbarControls();
    renderGrid();
  } catch (err) {
    showToast(err.message || '加载开源项目失败', 'err');
  } finally {
    state.loading = false;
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

    if (!runtime.detailModalParticlesPaused) {
      pauseParticlesForModal();
      runtime.detailModalParticlesPaused = true;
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

export function closeOssDetail() {
  state.activeDetail = null;
  closeModal('ossLightboxModal');
  closeModal('ossDetailModal');
  if (runtime.detailModalParticlesPaused) {
    resumeParticlesAfterModal();
    runtime.detailModalParticlesPaused = false;
  }
  if (window.location.hash.startsWith('#oss/')) {
    const target = buildFilterHash();
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  }
}

export async function openOssPublishDrawer(editId = null) {
  if (runtime.getUserFn()?.role !== 'admin') return;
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
      const statusSel = $('#ossFormStatus');
      if (statusSel) statusSel.value = project.status === 'draft' ? 'draft' : 'published';
      renderDrawerImages();
    } catch (err) {
      showToast(err.message || '加载项目编辑数据失败', 'err');
      return;
    }
  }

  openModal('ossPublishDrawer');
}

export function closeOssPublishDrawer() {
  closeModal('ossPublishDrawer');
}

export async function uploadImageFile(file, targetRole = 'auto') {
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

export async function handleImageFiles(files, targetRole = 'auto') {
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
export async function handleLike(id) {
  try {
    const res = await api(`/api/oss/${id}/like`, { method: 'POST' });
    const item = state.items.find((p) => p.id === id);
    if (item) {
      item.likes = res.likes;
      item.liked_by_me = true;
    }
    const feat = state.featuredTop.find((p) => p.id === id);
    if (feat) {
      feat.likes = res.likes;
      feat.liked_by_me = true;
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
    if (item && state.previewSlug === item.slug) {
      renderHoverPreview(state.previewSlug);
    }
    if (res.alreadyLiked) {
      showToast('你已经推荐点亮过这个项目啦', 'ok');
    } else {
      showToast('♥ 感谢推荐！', 'ok');
    }
  } catch (err) {
    showToast(err.message || '点赞失败', 'err');
  }
}

export async function handlePublishDraft(id) {
  try {
    await api(`/api/oss/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ status: 'published' }),
    });
    showToast('🚀 已公开上线，所有访客现可浏览！', 'ok');
    if (state.activeDetail?.id === id) {
      closeOssDetail();
    }
    await fetchProjects({ resetPage: false });
  } catch (err) {
    showToast(err.message || '公开上线失败', 'err');
  }
}

export async function handleSoftDelete(id) {
  try {
    const res = await api(`/api/oss/${id}`, { method: 'DELETE' });
    runtime.openAdminMenuId = null;
    if (state.activeDetail?.id === id) closeOssDetail();
    await fetchProjects({ resetPage: false });
    showUndoToast('开源项目', res.undoKind || 'oss', res.undoId || id, () => fetchProjects({ resetPage: false }));
  } catch (err) {
    showToast(err.message || '删除失败', 'err');
  }
}
