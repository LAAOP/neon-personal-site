import { $, $$, api, closeModal, escapeHtml, openModal, readFileAsDataUrl, setNotice } from './api.js';
import { initCyberParticles, initAmbientSynth } from './modules/fx.js';
import { initTodos, loadTodos } from './modules/todos.js';
import { initSparks, loadSparks } from './modules/sparks.js';
import { initChat, loadChat } from './modules/chat.js';
import { initTrpg, loadTrpgLobby, enterRoomById } from './modules/trpg.js';

let currentUser = null;
let currentView = 'home';
let currentProfile = null;

// 轮播状态
let slides = [];
let slideIndex = 0;
let autoPlay = true;
let progressVal = 0;
let carouselTick = null;
const SLIDE_DURATION_MS = 6000;

const getUser = () => currentUser;

/* ==================== 1. 实时 HUD 时钟 ==================== */
function startHudClock() {
  const tick = () => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    $('#hudClock').textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} CST`;
  };
  tick();
  setInterval(tick, 1000);
}

/* ==================== 2. 精选照片轮播 + 特效 + 全屏灯箱 ==================== */
function syncLightbox() {
  const s = slides[slideIndex];
  if (!s) return;
  $('#lbTitle').textContent = s.title;
  const metaParts = [s.tag, s.location, s.shot_date].filter(Boolean);
  $('#lbMeta').textContent = metaParts.join(' · ');
  $('#lbImage').src = s.image_url;
  $('#lbSubtitle').textContent = s.subtitle || '';
}

function showSlide(idx) {
  if (!slides.length) return;
  slideIndex = (idx + slides.length) % slides.length;
  progressVal = 0;

  $$('.hero-slide').forEach((el, i) => el.classList.toggle('active', i === slideIndex));
  $$('.hero-thumb').forEach((el, i) => el.classList.toggle('active', i === slideIndex));

  const s = slides[slideIndex];
  const pad = (n) => String(n).padStart(2, '0');
  $('#heroSlideCounter').textContent = `GALLERY // ${pad(slideIndex + 1)} / ${pad(slides.length)}`;
  $('#heroSlideTag').textContent = s.tag || 'FEATURED';
  $('#heroSlideTitle').textContent = s.title;
  $('#heroSlideSubtitle').textContent = s.subtitle || '';
  const metaText = [s.location ? `📍 ${s.location}` : '', s.shot_date ? `🗓 ${s.shot_date}` : '']
    .filter(Boolean)
    .join('   ');
  $('#heroSlideMeta').textContent = metaText;
  $('#heroProgressFill').style.width = '0%';

  if ($('#lightboxModal')?.classList.contains('open')) {
    syncLightbox();
  }
}

function startCarouselLoop() {
  if (carouselTick) clearInterval(carouselTick);
  carouselTick = setInterval(() => {
    if (!autoPlay || slides.length <= 1 || currentView !== 'home') return;
    if ($('#lightboxModal')?.classList.contains('open')) return;
    progressVal += 100;
    const pct = Math.min((progressVal / SLIDE_DURATION_MS) * 100, 100);
    $('#heroProgressFill').style.width = `${pct}%`;
    if (progressVal >= SLIDE_DURATION_MS) {
      showSlide(slideIndex + 1);
    }
  }, 100);
}

async function loadSlides() {
  const res = await api('/api/slides');
  slides = res.slides || [];
  const track = $('#heroSlidesTrack');
  const thumbs = $('#heroThumbs');

  if (!slides.length) {
    track.innerHTML = '';
    thumbs.innerHTML = '';
    $('#heroSlideTitle').textContent = '暂未上传精选照片';
    return;
  }

  track.innerHTML = slides
    .map(
      (s, i) => `
      <div class="hero-slide ${i === 0 ? 'active' : ''}">
        <img src="${escapeHtml(s.image_url)}" alt="${escapeHtml(s.title)}" />
      </div>
    `
    )
    .join('');

  thumbs.innerHTML = slides
    .map(
      (s, i) => `
      <button class="hero-thumb ${i === 0 ? 'active' : ''}" data-slide-idx="${i}" type="button" title="${escapeHtml(s.title)}">
        <img src="${escapeHtml(s.image_url)}" alt="${escapeHtml(s.title)}" />
      </button>
    `
    )
    .join('');

  showSlide(Math.min(slideIndex, slides.length - 1));
  startCarouselLoop();
  renderAdminSlidesList();
}

function renderAdminSlidesList() {
  const el = $('#adminSlidesList');
  if (!el) return;
  el.innerHTML = slides
    .map(
      (s, i) => `
      <div class="todo-item" style="align-items:center;">
        <div style="display:flex;gap:12px;align-items:center;min-width:0;">
          <img src="${escapeHtml(s.image_url)}" alt="" style="width:72px;height:44px;object-fit:cover;border:1px solid var(--border);flex-shrink:0;" />
          <div style="min-width:0;">
            <strong>${escapeHtml(s.title)}</strong>
            <div class="gb-time">${escapeHtml(s.tag)} ${s.location ? `· ${escapeHtml(s.location)}` : ''} ${s.shot_date ? `· ${escapeHtml(s.shot_date)}` : ''}</div>
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          ${i > 0 ? `<button class="btn btn-sm" data-move-slide="${i}" data-dir="-1" type="button" title="上移">↑</button>` : ''}
          ${i < slides.length - 1 ? `<button class="btn btn-sm" data-move-slide="${i}" data-dir="1" type="button" title="下移">↓</button>` : ''}
          <button class="btn btn-sm btn-danger" data-del-slide="${s.id}" type="button">移除</button>
        </div>
      </div>
    `
    )
    .join('');
}

/* ==================== 3. 个人主页资料、实时状态、统计、留言板 ==================== */
function renderLiveStatus(profile) {
  if (!profile) return;
  const color = profile.status_color || '#00ff9d';
  const emoji = profile.status_emoji || '⚡';
  const text = profile.status_text || '正在构建赛博空间';
  const pill = $('#liveStatusPill');
  const dot = $('#liveStatusDot');
  $('#liveStatusText').textContent = `${emoji} ${text}`;
  if (dot) {
    dot.style.background = color;
    dot.style.boxShadow = `0 0 10px ${color}`;
  }
  if (pill) {
    pill.style.borderColor = color;
  }
}

async function loadProfileAndStats(countVisit = false) {
  const [{ profile }, { stats }] = await Promise.all([
    api('/api/profile'),
    api(`/api/stats${countVisit ? '?visit=1' : ''}`),
  ]);

  if (profile) {
    currentProfile = profile;
    document.title = profile.site_title;
    $('#navSiteTitle').textContent = profile.site_title;
    $('#navSiteTitle').dataset.text = profile.site_title;
    $('#profileName').textContent = profile.display_name;
    $('#profileTagline').textContent = profile.tagline;
    $('#profileBio').textContent = profile.bio;
    $('#profileAvatar').textContent = (profile.display_name || 'N').slice(0, 1).toUpperCase();
    $('#footerCopy').textContent = `© ${new Date().getFullYear()} ${profile.display_name} // ${profile.site_title}`;
    renderLiveStatus(profile);

    const pills = [];
    if (profile.location) pills.push(`<span class="chip">📍 ${escapeHtml(profile.location)}</span>`);
    if (profile.email) pills.push(`<a class="chip" href="mailto:${escapeHtml(profile.email)}">✉ ${escapeHtml(profile.email)}</a>`);
    if (profile.github_url) pills.push(`<a class="chip chip-magenta" href="${escapeHtml(profile.github_url)}" target="_blank" rel="noopener">↗ GITHUB / LINK</a>`);
    $('#profileMetaPills').innerHTML = pills.join('');

    $('#spTitle').value = profile.site_title || '';
    $('#spName').value = profile.display_name || '';
    $('#spTagline').value = profile.tagline || '';
    $('#spBio').value = profile.bio || '';
    $('#spLocation').value = profile.location || '';
    $('#spEmail').value = profile.email || '';
    $('#spGithub').value = profile.github_url || '';
  }

  if (stats) {
    $('#statVisits').textContent = stats.totalVisits;
    $('#statUsers').textContent = stats.usersCount;
    $('#statRooms').textContent = stats.roomsCount;
    $('#statMessages').textContent = stats.guestbookCount;
  }
}

async function loadGuestbook() {
  const { messages } = await api('/api/guestbook');
  const list = $('#guestbookList');
  if (!messages.length) {
    list.innerHTML = '<div class="cyber-card"><p style="margin:0;color:var(--text-muted);">还没有访客信号，来做第一个留言的人吧！</p></div>';
    return;
  }
  const isAdmin = currentUser?.role === 'admin';
  list.innerHTML = messages
    .map(
      (m) => `
      <div class="gb-item">
        <div class="gb-item-head">
          <span class="gb-author">
            <span style="width:9px;height:9px;display:inline-block;background:${escapeHtml(m.avatar_color || '#00f0ff')};"></span>
            ${escapeHtml(m.nickname)}
            <span class="chip" style="padding:0 6px;font-size:0.7rem;">${escapeHtml(m.mood || '👋 路过')}</span>
            ${m.user_role === 'admin' ? '<span class="role-pill">ADMIN</span>' : m.user_id ? '<span class="chip chip-magenta" style="padding:0 5px;font-size:0.66rem;">USER</span>' : ''}
          </span>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="gb-time">${escapeHtml(m.created_at)}</span>
            <button class="like-btn" data-like-gb="${m.id}" type="button">⚡ ${m.likes || 0}</button>
            ${isAdmin ? `<button class="btn btn-sm btn-danger" data-del-gb="${m.id}" type="button" style="padding:2px 8px;">删除</button>` : ''}
          </div>
        </div>
        <p class="gb-body">${escapeHtml(m.message)}</p>
      </div>
    `
    )
    .join('');
}

/* ==================== 4. 用户系统 UI 同步 ==================== */
function openAuthLoginModal() {
  $('#loginForm').style.display = 'block';
  $('#registerForm').style.display = 'none';
  $('#switchLoginTab').classList.add('btn-primary');
  $('#switchRegisterTab').classList.remove('btn-primary');
  openModal('authModal');
}

function syncAuthUI() {
  const slot = $('#authHeaderSlot');
  const adminBtn = $('#adminConsoleBtn');
  const slidesQuickBtn = $('#manageSlidesQuickBtn');
  const gbNickField = $('#gbNickField');

  if (currentUser) {
    const initial = (currentUser.nickname || currentUser.username).slice(0, 1).toUpperCase();
    slot.innerHTML = `
      <button class="user-chip" id="openAccountBtn" type="button">
        <span class="user-avatar-dot" style="background:${escapeHtml(currentUser.avatar_color || '#00f0ff')};">${escapeHtml(initial)}</span>
        <span>${escapeHtml(currentUser.nickname)}</span>
        ${currentUser.role === 'admin' ? '<span class="role-pill">ADMIN</span>' : ''}
      </button>
    `;
    $('#openAccountBtn').addEventListener('click', () => {
      $('#accNickname').value = currentUser.nickname;
      $('#accBio').value = currentUser.bio || '';
      $('#accColor').value = currentUser.avatar_color || '#00f0ff';
      openModal('accountModal');
    });

    const isAdmin = currentUser.role === 'admin';
    adminBtn.style.display = isAdmin ? 'inline-flex' : 'none';
    slidesQuickBtn.style.display = isAdmin ? 'inline-flex' : 'none';
    gbNickField.style.display = 'none';
  } else {
    slot.innerHTML = '<button class="btn btn-primary btn-sm" id="openAuthBtn" type="button">登录 / 注册</button>';
    $('#openAuthBtn').addEventListener('click', openAuthLoginModal);
    adminBtn.style.display = 'none';
    slidesQuickBtn.style.display = 'none';
    gbNickField.style.display = 'flex';
  }
}

async function refreshCurrentView() {
  if (currentView === 'home') {
    await Promise.all([loadProfileAndStats(false), loadGuestbook()]);
  } else if (currentView === 'todos') {
    await loadTodos(currentUser);
  } else if (currentView === 'chat') {
    await loadChat(currentUser);
  } else if (currentView === 'sparks') {
    await loadSparks(currentUser);
  } else if (currentView === 'trpg') {
    await loadTrpgLobby();
  }
}

export function switchView(view) {
  const valid = ['home', 'todos', 'chat', 'sparks', 'trpg'];
  currentView = valid.includes(view) ? view : 'home';

  $$('.view-section').forEach((el) => el.classList.toggle('active', el.id === `view-${currentView}`));
  $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.nav === currentView));

  if (window.location.hash !== `#${currentView}`) {
    history.replaceState(null, '', `#${currentView}`);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
  refreshCurrentView().catch((err) => console.error(err));
}

/* ==================== 5. 事件绑定 ==================== */
function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    const navTarget = e.target.closest('[data-nav]');
    if (navTarget) {
      switchView(navTarget.dataset.nav);
      return;
    }
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }
    const openAuth = e.target.closest('[data-open-auth]');
    if (openAuth) {
      openAuthLoginModal();
      return;
    }
    if (e.target.classList.contains('modal-backdrop')) {
      e.target.classList.remove('open');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
    }
    if ($('#lightboxModal')?.classList.contains('open')) {
      if (e.key === 'ArrowLeft') showSlide(slideIndex - 1);
      if (e.key === 'ArrowRight') showSlide(slideIndex + 1);
    }
  });

  // 轮播控制 + 转场特效 + 全屏灯箱
  const savedFx = localStorage.getItem('hero_fx') || 'fade';
  $('#heroTransitionSelect').value = savedFx;
  $('#heroShowcase').className = `hero-showcase fx-${savedFx}`;

  $('#heroTransitionSelect').addEventListener('change', (e) => {
    const mode = e.target.value;
    localStorage.setItem('hero_fx', mode);
    $('#heroShowcase').className = `hero-showcase fx-${mode}`;
  });

  $('#heroLightboxBtn').addEventListener('click', () => {
    if (!slides.length) return;
    syncLightbox();
    openModal('lightboxModal');
  });

  $('#lbPrevBtn').addEventListener('click', () => showSlide(slideIndex - 1));
  $('#lbNextBtn').addEventListener('click', () => showSlide(slideIndex + 1));
  $('#heroPrevBtn').addEventListener('click', () => showSlide(slideIndex - 1));
  $('#heroNextBtn').addEventListener('click', () => showSlide(slideIndex + 1));
  $('#heroToggleAuto').addEventListener('click', () => {
    autoPlay = !autoPlay;
    $('#heroToggleAuto').textContent = autoPlay ? '暂停轮播' : '恢复轮播';
  });
  $('#heroThumbs').addEventListener('click', (e) => {
    const thumb = e.target.closest('[data-slide-idx]');
    if (thumb) showSlide(Number(thumb.dataset.slideIdx));
  });

  // 站长实时状态切换
  $('#liveStatusPill').addEventListener('click', () => {
    if (currentUser?.role !== 'admin') return;
    $('#stEmoji').value = currentProfile?.status_emoji || '⚡';
    $('#stText').value = currentProfile?.status_text || '';
    $('#stColor').value = currentProfile?.status_color || '#00ff9d';
    openModal('statusModal');
  });

  $$('[data-preset-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [emoji, text, color] = btn.dataset.presetStatus.split('|');
      $('#stEmoji').value = emoji;
      $('#stText').value = text;
      $('#stColor').value = color;
    });
  });

  $('#liveStatusForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { profile } = await api('/api/profile/status', {
        method: 'PUT',
        body: JSON.stringify({
          status_emoji: $('#stEmoji').value,
          status_text: $('#stText').value,
          status_color: $('#stColor').value,
        }),
      });
      currentProfile = profile;
      renderLiveStatus(profile);
      setNotice('#statusNotice', '✅ 状态已实时广播', 'ok');
      setTimeout(() => closeModal('statusModal'), 500);
    } catch (err) {
      setNotice('#statusNotice', err.message, 'err');
    }
  });

  // 留言板（含心情 + 点赞）
  $('#guestbookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#gbNotice', '发射信号中...');
    try {
      await api('/api/guestbook', {
        method: 'POST',
        body: JSON.stringify({
          nickname: currentUser ? currentUser.nickname : $('#gbNickname').value,
          mood: $('#gbMood').value,
          email: $('#gbEmail').value,
          message: $('#gbMessage').value,
        }),
      });
      $('#gbMessage').value = '';
      setNotice('#gbNotice', '✅ 信号已写入留言板！', 'ok');
      await Promise.all([loadGuestbook(), loadProfileAndStats(false)]);
    } catch (err) {
      setNotice('#gbNotice', err.message, 'err');
    }
  });

  $('#guestbookList').addEventListener('click', async (e) => {
    const likeBtn = e.target.closest('[data-like-gb]');
    if (likeBtn) {
      const res = await api(`/api/guestbook/${likeBtn.dataset.likeGb}/like`, { method: 'POST' });
      likeBtn.textContent = `⚡ ${res.likes}`;
      return;
    }
    const delBtn = e.target.closest('[data-del-gb]');
    if (!delBtn || !confirm('确定删除这条留言吗？')) return;
    await api(`/api/guestbook/${delBtn.dataset.delGb}`, { method: 'DELETE' });
    await Promise.all([loadGuestbook(), loadProfileAndStats(false)]);
  });

  // 登录 / 注册
  $('#switchLoginTab').addEventListener('click', () => {
    $('#loginForm').style.display = 'block';
    $('#registerForm').style.display = 'none';
    $('#switchLoginTab').classList.add('btn-primary');
    $('#switchRegisterTab').classList.remove('btn-primary');
  });

  $('#switchRegisterTab').addEventListener('click', () => {
    $('#loginForm').style.display = 'none';
    $('#registerForm').style.display = 'block';
    $('#switchRegisterTab').classList.add('btn-primary');
    $('#switchLoginTab').classList.remove('btn-primary');
  });

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#loginNotice', '验证神经凭证...');
    try {
      const { user } = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#loginUsername').value,
          password: $('#loginPassword').value,
        }),
      });
      currentUser = user;
      $('#loginPassword').value = '';
      setNotice('#loginNotice', '');
      closeModal('authModal');
      syncAuthUI();
      await refreshCurrentView();
    } catch (err) {
      setNotice('#loginNotice', err.message, 'err');
    }
  });

  $('#registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#registerNotice', '正在写入新节点...');
    try {
      const { user } = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: $('#regUsername').value,
          nickname: $('#regNickname').value,
          password: $('#regPassword').value,
        }),
      });
      currentUser = user;
      $('#regPassword').value = '';
      setNotice('#registerNotice', '');
      closeModal('authModal');
      syncAuthUI();
      await loadProfileAndStats(false);
      await refreshCurrentView();
    } catch (err) {
      setNotice('#registerNotice', err.message, 'err');
    }
  });

  // 账号中心
  $('#accountProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { user } = await api('/api/auth/me', {
        method: 'PUT',
        body: JSON.stringify({
          nickname: $('#accNickname').value,
          bio: $('#accBio').value,
          avatar_color: $('#accColor').value,
        }),
      });
      currentUser = user;
      syncAuthUI();
      setNotice('#accProfileNotice', '个人资料已更新', 'ok');
    } catch (err) {
      setNotice('#accProfileNotice', err.message, 'err');
    }
  });

  $('#accountPwdForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: $('#accOldPwd').value,
          newPassword: $('#accNewPwd').value,
        }),
      });
      $('#accOldPwd').value = '';
      $('#accNewPwd').value = '';
      setNotice('#accPwdNotice', '✅ 密码修改成功', 'ok');
    } catch (err) {
      setNotice('#accPwdNotice', err.message, 'err');
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    currentUser = null;
    closeModal('accountModal');
    syncAuthUI();
    await refreshCurrentView();
  });

  // 站长控制台
  const openAdminWithTab = async (tab) => {
    openModal('adminModal');
    $$('[data-admin-tab]').forEach((b) => {
      b.classList.toggle('btn-primary', b.dataset.adminTab === tab);
    });
    ['slides', 'site', 'llm'].forEach((t) => {
      $(`#adminTab-${t}`).style.display = t === tab ? 'block' : 'none';
    });
    if (tab === 'llm') {
      const { config } = await api('/api/chat/llm-config');
      $('#llmApiUrl').value = config.apiUrl || '';
      $('#llmModel').value = config.model || '';
      $('#llmKeyStatus').textContent = config.hasApiKey ? '已配置密钥' : '未配置密钥';
    }
  };

  $('#adminConsoleBtn').addEventListener('click', () => openAdminWithTab('slides'));
  $('#manageSlidesQuickBtn').addEventListener('click', () => openAdminWithTab('slides'));

  $$('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openAdminWithTab(btn.dataset.adminTab));
  });

  $('#slideUploadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setNotice('#slideNotice', '上传处理中...');
    try {
      const file = $('#slideFile').files?.[0];
      let imageData = '';
      if (file) {
        imageData = await readFileAsDataUrl(file);
      }
      await api('/api/slides', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#slideTitle').value,
          tag: $('#slideTag').value,
          subtitle: $('#slideSubtitle').value,
          location: $('#slideLocation').value,
          shot_date: $('#slideShotDate').value,
          image_url: $('#slideUrl').value,
          imageData,
        }),
      });
      $('#slideTitle').value = '';
      $('#slideSubtitle').value = '';
      $('#slideLocation').value = '';
      $('#slideShotDate').value = '';
      $('#slideUrl').value = '';
      $('#slideFile').value = '';
      setNotice('#slideNotice', '✅ 已添加到精选轮播！', 'ok');
      await loadSlides();
    } catch (err) {
      setNotice('#slideNotice', err.message, 'err');
    }
  });

  $('#adminSlidesList').addEventListener('click', async (e) => {
    const moveBtn = e.target.closest('[data-move-slide]');
    if (moveBtn) {
      const idx = Number(moveBtn.dataset.moveSlide);
      const dir = Number(moveBtn.dataset.dir);
      const target = idx + dir;
      if (target < 0 || target >= slides.length) return;
      const reordered = slides.map((s) => s.id);
      [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
      await api('/api/slides/reorder', {
        method: 'PUT',
        body: JSON.stringify({ ids: reordered }),
      });
      await loadSlides();
      return;
    }

    const delBtn = e.target.closest('[data-del-slide]');
    if (!delBtn || !confirm('确定从轮播中移除这张照片吗？')) return;
    await api(`/api/slides/${delBtn.dataset.delSlide}`, { method: 'DELETE' });
    await loadSlides();
  });

  $('#siteProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          site_title: $('#spTitle').value,
          display_name: $('#spName').value,
          tagline: $('#spTagline').value,
          bio: $('#spBio').value,
          location: $('#spLocation').value,
          email: $('#spEmail').value,
          github_url: $('#spGithub').value,
        }),
      });
      setNotice('#siteProfileNotice', '✅ 站点信息已保存', 'ok');
      await loadProfileAndStats(false);
    } catch (err) {
      setNotice('#siteProfileNotice', err.message, 'err');
    }
  });

  $('#llmConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/chat/llm-config', {
        method: 'PUT',
        body: JSON.stringify({
          apiUrl: $('#llmApiUrl').value,
          model: $('#llmModel').value,
          apiKey: $('#llmApiKey').value,
        }),
      });
      $('#llmApiKey').value = '';
      setNotice('#llmNotice', '✅ 模型配置已更新', 'ok');
      await openAdminWithTab('llm');
      if (currentView === 'chat') {
        await loadChat(currentUser);
      }
    } catch (err) {
      setNotice('#llmNotice', err.message, 'err');
    }
  });
}

/* ==================== 6. 启动入口 ==================== */
async function bootstrap() {
  startHudClock();
  initCyberParticles();
  initAmbientSynth();
  bindGlobalEvents();
  initTodos(getUser);
  initSparks(getUser, () => switchView('todos'));
  initChat(getUser, (roomId) => {
    if (roomId) {
      currentView = 'trpg';
      $$('.view-section').forEach((el) => el.classList.toggle('active', el.id === 'view-trpg'));
      $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.nav === 'trpg'));
      history.replaceState(null, '', '#trpg');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      enterRoomById(roomId, getUser).catch(() => loadTrpgLobby());
    } else {
      switchView('trpg');
    }
  });
  initTrpg(getUser, () => openModal('authModal'));

  const me = await api('/api/auth/me');
  currentUser = me.authenticated ? me.user : null;
  syncAuthUI();

  await Promise.all([loadSlides(), loadProfileAndStats(true), loadGuestbook()]);

  const hashView = window.location.hash.replace('#', '');
  if (hashView && hashView !== 'home') {
    switchView(hashView);
  }
}

bootstrap().catch((err) => console.error(err));
