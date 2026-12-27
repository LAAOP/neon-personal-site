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
import { syncSceneWithActivity, triggerGlitchFlash } from './fx.js';

let currentRoomId = null;
let currentRoomData = null;
let lastLogId = 0;
let roomEventSource = null;
let myCharacter = null;
let activeClueCat = '';
let activeLeftTab = 'chars'; // 'chars' | 'ai' | 'polls'
let activeLobbyFilter = 'all'; // 'all' | 'mine' | 'recruiting'
let activePresetCat = 'all'; // 'all' | '剧本杀' | '跑团'
let activePresetIndex = 0;
let cinemaTimer = null;
let cinemaPaused = false;
let lobbyRoomsSearch = '';
let lobbyRoomsPage = 1;
let lobbyRoomsPageSize = 6;
let cachedRooms = [];
let cachedPresets = [];
let cachedLogs = [];
let seenLogIds = new Set();
let onlineUserSet = new Set();
let pendingClueImgData = '';
let pendingAssetImgData = '';
let selectedMsgType = 'ic';
let sceneCollapsed = false;
let editingNpcId = null;
let selectedNpcColor = '#b26bff';
let selectedNpcMode = 'mention';
let selectedSummonPrivate = false;
let selectedSummonIntent = '';
let selectedCfgKpMode = 'manual';
let mentionItems = [];
let mentionIndex = 0;
let mentionOpen = false;
let mentionAtStart = -1;
let stationGalleryItems = [];
let initialized = false;

const SCENE_MOOD_LABELS = {
  rain: '🌧 雨夜低语',
  synth: '⚡ 霓虹脉冲',
  orbit: '🌌 深空孤寂',
  lofi: '🎧 深夜余温',
};

const BUILTIN_STATION_IMAGES = [
  { title: '雨夜霓虹天际线', url: '/images/hero-1.jpg', desc: '潮湿反光的赛博摩天楼与全息广告街景' },
  { title: '神经中枢数据廊道', url: '/images/hero-2.jpg', desc: '冷蓝光线交错的未来地下实验室与终端通道' },
  { title: '暗巷黑市夜色', url: '/images/hero-3.jpg', desc: '低矮霓虹招牌、雾气与神秘后巷入口' },
];

function safeParseMeta(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isSafeImagePath(url) {
  const s = String(url || '').trim();
  return /^\/(uploads|images|media\/works)\/[^\s"'<>]+$/.test(s);
}

function openTrpgLightbox(url, caption = '图片预览') {
  if (!isSafeImagePath(url)) return;
  const img = $('#trpgLbImg');
  const cap = $('#trpgLbCaption');
  if (img) img.src = url;
  if (cap) cap.textContent = caption || '图片预览';
  openModal('trpgImageLightboxModal');
}

function renderAiTypingStatus(aiState) {
  const bar = $('#trpgAiTypingBar');
  const textEl = $('#trpgAiTypingText');
  if (!bar || !textEl) return;
  if (aiState && aiState.busy) {
    const actor = aiState.actorName || (aiState.actorKind === 'ai_kp' ? 'AI KP' : 'AI NPC');
    textEl.textContent = `⚡ ${actor} 正在神经推演中…`;
    bar.style.display = 'flex';
  } else {
    bar.style.display = 'none';
  }
}

function renderSceneStage(room, animateTransition = false) {
  const stage = $('#trpgSceneStage');
  const thumbBtn = $('#trpgSceneThumbBtn');
  const thumbImg = $('#trpgSceneThumbImg');
  const titleRow = $('#trpgSceneTitleRow');
  const titleEl = $('#trpgSceneTitle');
  const moodBadge = $('#trpgSceneMoodBadge');
  const textEl = $('#roomSynopsisText');
  const toggleBtn = $('#toggleSynopsisBtn');
  if (!stage || !textEl) return;

  const sceneImg = isSafeImagePath(room?.current_scene_image) ? room.current_scene_image : '';
  const sceneTitle = String(room?.current_scene_title || '').trim();
  const sceneDesc = String(room?.current_scene_desc || '').trim();
  const hasScene = Boolean(sceneImg || sceneTitle || sceneDesc);
  const moodKey = SCENE_MOOD_LABELS[room?.current_scene_mood] ? room.current_scene_mood : 'rain';

  stage.classList.toggle('has-scene', hasScene);
  stage.classList.toggle('is-collapsed', sceneCollapsed);

  if (thumbBtn && thumbImg) {
    if (sceneImg && !sceneCollapsed) {
      thumbImg.src = sceneImg;
      thumbBtn.dataset.openLb = sceneImg;
      thumbBtn.dataset.lbCaption = sceneTitle || '当前场景画面';
      thumbBtn.style.display = 'block';
    } else {
      thumbBtn.style.display = 'none';
    }
  }

  if (titleRow && titleEl && moodBadge) {
    if (hasScene) {
      titleRow.style.display = 'flex';
      titleEl.textContent = sceneTitle || '当前场景';
      moodBadge.textContent = SCENE_MOOD_LABELS[moodKey];
    } else {
      titleRow.style.display = 'none';
    }
  }

  textEl.textContent = sceneDesc || room?.synopsis || '房主暂未填写开场导言。';
  textEl.style.display = sceneCollapsed ? 'none' : 'block';

  if (toggleBtn) {
    if (hasScene) {
      toggleBtn.textContent = sceneCollapsed ? '展开场景 ▼' : '收起场景 ▲';
    } else {
      toggleBtn.textContent = sceneCollapsed ? '展开导言 ▼' : '收起导言 ▲';
    }
  }

  if (animateTransition) {
    stage.classList.remove('scene-scanning');
    void stage.offsetWidth;
    stage.classList.add('scene-scanning');
    setTimeout(() => stage.classList.remove('scene-scanning'), 1100);
    syncSceneWithActivity(moodKey);
  }
}

function renderAiTopbarState(room, isHost) {
  const autoBtn = $('#toggleAiAutoBtn');
  const autoLabel = $('#toggleAiAutoLabel');
  if (autoBtn && autoLabel) {
    const paused = Number(room?.ai_auto_paused) === 1;
    autoBtn.classList.toggle('is-paused', paused);
    autoLabel.textContent = paused ? '⏸ AI 接话：已静音' : '🤖 AI 接话：开';
    autoBtn.setAttribute('aria-pressed', String(!paused));
  }

  const cfgBtn = $('#openAiKpConfigBtn');
  if (cfgBtn) cfgBtn.style.display = isHost ? 'inline-flex' : 'none';
  const menuCfgBtn = $('#roomMenuAiConfigBtn');
  if (menuCfgBtn) menuCfgBtn.style.display = isHost ? 'block' : 'none';
  const paneCfgBtn = $('#paneAiConfigBtn');
  if (paneCfgBtn) paneCfgBtn.style.display = isHost ? 'inline-flex' : 'none';
}

function closeRoomStream() {
  if (roomEventSource) {
    roomEventSource.close();
    roomEventSource = null;
  }
  const banner = $('#trpgStreamBanner');
  if (banner) banner.style.display = 'none';
  renderAiTypingStatus({ busy: false });
}

function stopCinemaAutoplay() {
  if (cinemaTimer) {
    clearInterval(cinemaTimer);
    cinemaTimer = null;
  }
}

function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

function getFilteredPresets() {
  return activePresetCat === 'all'
    ? cachedPresets
    : cachedPresets.filter((p) => p.category === activePresetCat);
}

function startCinemaAutoplay() {
  stopCinemaAutoplay();
  const list = getFilteredPresets();
  if (list.length <= 1 || cinemaPaused || currentRoomId || prefersReducedMotionOrLowFx()) {
    return;
  }
  cinemaTimer = setInterval(() => {
    const viewEl = $('#view-trpg');
    if (cinemaPaused || currentRoomId || !viewEl?.classList.contains('active') || document.hidden) {
      return;
    }
    const items = getFilteredPresets();
    if (items.length <= 1) return;
    activePresetIndex = (activePresetIndex + 1) % items.length;
    renderPresetCards(false);
  }, 7000);
}

function updateLobbyTelemetry() {
  const el = $('#trpgLobbyTelemetry');
  if (!el) return;
  const totalOnline = cachedRooms.reduce((sum, r) => sum + Number(r.online_count || 0), 0);
  el.textContent = `${cachedPresets.length} 部精选剧本 · ${cachedRooms.length} 场战局${totalOnline > 0 ? ` · 🟢 ${totalOnline} 人在线` : ''}`;
}

function renderRoomsPagination(totalFiltered) {
  const bar = $('#trpgRoomsPagination');
  if (!bar) return;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / lobbyRoomsPageSize));
  if (totalFiltered <= lobbyRoomsPageSize) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  if (lobbyRoomsPage > totalPages) lobbyRoomsPage = totalPages;
  if (lobbyRoomsPage < 1) lobbyRoomsPage = 1;

  const startIdx = (lobbyRoomsPage - 1) * lobbyRoomsPageSize + 1;
  const endIdx = Math.min(totalFiltered, lobbyRoomsPage * lobbyRoomsPageSize);
  const nums = Array.from({ length: totalPages }, (_, i) => i + 1);

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 场 · 共 <strong>${totalFiltered}</strong> 场战局</span>
    </div>
    <div class="steam-page-btns" role="navigation" aria-label="联机战局分页">
      <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-trpg-page="${lobbyRoomsPage - 1}" ${lobbyRoomsPage <= 1 ? 'disabled' : ''}>‹ 上一页</button>
      ${nums
        .map(
          (n) =>
            `<button class="btn btn-sm ${n === lobbyRoomsPage ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-trpg-page="${n}" ${n === lobbyRoomsPage ? 'aria-current="page"' : ''}>${n}</button>`
        )
        .join('')}
      <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-trpg-page="${lobbyRoomsPage + 1}" ${lobbyRoomsPage >= totalPages ? 'disabled' : ''}>下一页 ›</button>
    </div>
  `;
}

function renderLobbyCards() {
  const grid = $('#trpgRoomsGrid');
  if (!grid) return;

  let list = cachedRooms;
  if (activeLobbyFilter === 'mine') {
    list = list.filter((r) => r.joined_by_me);
  } else if (activeLobbyFilter === 'recruiting') {
    list = list.filter((r) => r.player_count < r.max_players);
  }
  if (lobbyRoomsSearch) {
    const q = lobbyRoomsSearch.toLowerCase();
    list = list.filter((r) =>
      `${r.title || ''} ${r.synopsis || ''} ${r.room_type || ''} ${r.creator_name || ''}`.toLowerCase().includes(q)
    );
  }

  updateLobbyTelemetry();

  if (!list.length) {
    renderRoomsPagination(0);
    grid.innerHTML = `
      <div class="cyber-card trpg-live-empty">
        <div class="section-kicker">NO_ACTIVE_SIGNAL // 暂无匹配战局</div>
        <p>${lobbyRoomsSearch || activeLobbyFilter !== 'all' ? '当前筛选下暂无进行中的联机战局，可以切换筛选或点上方精选剧本秒开一局。' : '大厅暂时空置，点上方精选剧本或「一分钟定制原创剧本」开启第一场推演吧！'}</p>
      </div>
    `;
    return;
  }

  const totalPages = Math.max(1, Math.ceil(list.length / lobbyRoomsPageSize));
  if (lobbyRoomsPage > totalPages) lobbyRoomsPage = totalPages;
  if (lobbyRoomsPage < 1) lobbyRoomsPage = 1;
  const start = (lobbyRoomsPage - 1) * lobbyRoomsPageSize;
  const pageList = list.slice(start, start + lobbyRoomsPageSize);

  const fallbackImgs = ['/images/hero-1.jpg', '/images/hero-2.jpg', '/images/hero-3.jpg'];

  grid.innerHTML = pageList
    .map((r) => {
      const acts = Array.isArray(r.acts) && r.acts.length ? r.acts : ['第一幕', '第二幕', '第三幕', '最终幕'];
      const curAct = Math.min(Math.max(Number(r.current_act || 1), 1), acts.length);
      const statusText = curAct > 1 ? '推演进行中' : '招募入座中';
      const statusCls = curAct > 1 ? 'badge-primary' : 'badge-success';
      const sceneCover = isSafeImagePath(r.current_scene_image)
        ? r.current_scene_image
        : fallbackImgs[Number(r.id || 0) % fallbackImgs.length];
      const avatars = (r.players || [])
        .map(
          (p) =>
            `<span class="mini-avatar" style="background:${escapeHtml(p.avatar_color || '#00f0ff')};" title="${escapeHtml(p.char_name)}">${escapeHtml((p.char_name || 'P').slice(0, 1))}</span>`
        )
        .join('');
      const actSegments = acts
        .map((label, idx) => {
          const num = idx + 1;
          const cls = num === curAct ? 'current' : num < curAct ? 'passed' : '';
          return `<span class="trpg-live-act-seg ${cls}" title="${escapeHtml(label)}"></span>`;
        })
        .join('');

      return `
        <article class="trpg-live-card cyber-card ${r.online_count ? 'is-online' : ''}" data-enter-room="${r.id}">
          <div class="trpg-live-act-track" aria-label="剧本进度：第 ${curAct}/${acts.length} 幕">
            ${actSegments}
          </div>

          <div class="trpg-live-card-inner">
            <div class="trpg-live-thumb">
              <img src="${escapeHtml(sceneCover)}" alt="${escapeHtml(r.title)}" loading="lazy" decoding="async" />
              <span class="trpg-live-type-pill">${escapeHtml(r.room_type)}</span>
              ${
                r.online_count
                  ? `<span class="trpg-live-online-pill"><i class="trpg-live-dot" aria-hidden="true"></i>${r.online_count} 在线</span>`
                  : ''
              }
            </div>

            <div class="trpg-live-body">
              <div class="trpg-live-top-badges">
                <span class="badge ${statusCls}">${statusText}</span>
                <span class="badge">第 ${curAct}/${acts.length} 幕</span>
                ${Number(r.ai_kp_enabled) !== 0 ? '<span class="badge badge-accent">🤖 AI KP</span>' : ''}
                <span class="gb-time trpg-live-seats">角色 ${r.player_count}/${r.max_players}</span>
              </div>

              <h3 class="trpg-live-card-title">${escapeHtml(r.title)}</h3>
              <p class="trpg-live-card-synopsis">${escapeHtml(r.synopsis || '暂无剧情简介，进入桌面查看最新推演日志。')}</p>

              <div class="trpg-live-foot">
                <div class="trpg-live-kp-info">
                  ${avatars ? `<div class="avatar-stack">${avatars}</div>` : ''}
                  <span class="gb-time">KP: ${escapeHtml(r.creator_name)}${r.last_active_at ? ` · ${timeTagHtml(r.last_active_at)}` : ''}</span>
                </div>
                <div class="trpg-live-card-actions" data-stop-enter="1" data-pet-avoid="1">
                  <button class="btn btn-sm btn-ghost" data-copy-invite="${r.id}" type="button" title="复制邀请链接给朋友">🔗 邀请</button>
                  <button class="btn btn-sm btn-ghost-accent" data-enter-room="${r.id}" type="button">${r.joined_by_me ? '回到桌面 →' : '入座 / 旁观 →'}</button>
                </div>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  renderRoomsPagination(list.length);
}

function renderPresetCards(restartTimer = true) {
  const section = $('#trpgPresetsSection');
  const showcase = $('#trpgCinemaShowcase');
  const shelf = $('#trpgPresetsGrid');
  if (!section || !showcase || !shelf) return;

  if (!cachedPresets.length) {
    section.style.display = 'none';
    stopCinemaAutoplay();
    return;
  }

  section.style.display = 'block';
  const list = getFilteredPresets();

  if (!list.length) {
    stopCinemaAutoplay();
    showcase.innerHTML = `<div class="cyber-card"><p style="margin:0;color:var(--fg-2);">当前分类下暂无精选剧本。</p></div>`;
    shelf.innerHTML = '';
    return;
  }

  if (activePresetIndex < 0 || activePresetIndex >= list.length) {
    activePresetIndex = 0;
  }

  const p = list[activePresetIndex];
  const isMurder = p.category === '剧本杀';
  const catBadgeCls = isMurder ? 'badge-accent' : 'badge-primary';
  const catLabel = isMurder ? '🕵️ 剧本杀' : '🎲 TRPG跑团';
  const coverSrc = isSafeImagePath(p.cover_url) ? p.cover_url : '/images/hero-1.jpg';
  const tagsHtml = (Array.isArray(p.tags) ? p.tags : [])
    .slice(0, 4)
    .map((t) => `<span class="arcade-tag-chip">#${escapeHtml(t)}</span>`)
    .join('');

  const castHtml = (p.npcs_preview || [])
    .slice(0, 4)
    .map(
      (n) => `
        <div class="trpg-cast-chip" title="${escapeHtml(`${n.name} · ${n.role}`)}">
          <span class="trpg-cast-dot" style="background:${escapeHtml(n.avatar_color || '#00f0ff')};">${escapeHtml((n.name || 'N').slice(0, 1))}</span>
          <div class="trpg-cast-text">
            <strong>${escapeHtml(n.name)}</strong>
            <span>${escapeHtml(n.role)}</span>
          </div>
        </div>
      `
    )
    .join('');

  // 1. Steam 影院分屏主舞台（左 62% 巨幕剧照 + 右 38% 卷宗情报与 AI NPC 阵容）
  showcase.innerHTML = `
    <div class="trpg-cinema-stage">
      <div class="trpg-cinema-screen">
        <img class="trpg-cinema-img" src="${escapeHtml(coverSrc)}" alt="${escapeHtml(p.title)}" decoding="async" />
        <div class="trpg-cinema-vignette" aria-hidden="true"></div>
        <span class="arcade-hud-corner tl" aria-hidden="true"></span>
        <span class="arcade-hud-corner tr" aria-hidden="true"></span>
        <span class="arcade-hud-corner bl" aria-hidden="true"></span>
        <span class="arcade-hud-corner br" aria-hidden="true"></span>

        <div class="trpg-cinema-top-pills">
          <span class="arcade-rank-pill">🎬 主打剧目 #${activePresetIndex + 1}</span>
          <span class="badge ${catBadgeCls}">${catLabel}</span>
          <span class="trpg-cinema-counter">${String(activePresetIndex + 1).padStart(2, '0')} / ${String(list.length).padStart(2, '0')}</span>
        </div>

        ${
          list.length > 1
            ? `
              <button class="arcade-hero-nav prev" type="button" data-cinema-step="-1" aria-label="上一部剧本">‹</button>
              <button class="arcade-hero-nav next" type="button" data-cinema-step="1" aria-label="下一部剧本">›</button>
            `
            : ''
        }

        ${
          p.scene_title
            ? `<div class="trpg-cinema-scene-bar"><span>📍 首幕场景</span><strong>${escapeHtml(p.scene_title)}</strong></div>`
            : ''
        }
      </div>

      <aside class="trpg-cinema-dossier">
        <div class="trpg-dossier-head">
          <span class="trpg-dossier-kicker">DOSSIER // 剧本卷宗</span>
          <span class="badge badge-success">🤖 含 AI KP 大纲</span>
        </div>

        <h2 class="trpg-dossier-title">${escapeHtml(p.title)}</h2>
        ${tagsHtml ? `<div class="trpg-dossier-tags">${tagsHtml}</div>` : ''}

        <div class="trpg-dossier-stats">
          <div><span>👥 建议人数</span><strong>2–${Number(p.max_players) || 6} 人</strong></div>
          <div><span>🎬 剧情结构</span><strong>${Number(p.acts_count) || 4} 幕推演</strong></div>
          <div><span>🤖 参演 NPC</span><strong>${Number(p.npc_count) || 0} 名 AI</strong></div>
          <div><span>🔎 预埋线索</span><strong>${Number(p.clue_count) || 0} 条证物</strong></div>
        </div>

        <p class="trpg-dossier-summary">${escapeHtml(p.summary || '')}</p>

        ${
          castHtml
            ? `
              <div class="trpg-dossier-cast">
                <div class="trpg-dossier-cast-label">CAST // 本剧可交互 AI NPC 阵容</div>
                <div class="trpg-cast-grid">${castHtml}</div>
              </div>
            `
            : ''
        }

        <div class="trpg-dossier-actions">
          <button class="btn btn-ghost-accent trpg-dossier-play-btn" type="button" data-launch-preset="${Number(p.work_id)}">🎲 一键开房开玩</button>
          <a class="btn btn-ghost trpg-dossier-guide-btn" href="#works/${Number(p.work_id)}" title="查看公开剧本导读">📖 剧本导读</a>
        </div>
      </aside>
    </div>
  `;

  // 2. 底部剧目海报片单（点击/悬停切主舞台 + 快速开房按钮）
  shelf.innerHTML = list
    .map((item, idx) => {
      const act = idx === activePresetIndex;
      const itemMurder = item.category === '剧本杀';
      const itemCover = isSafeImagePath(item.cover_url) ? item.cover_url : '/images/hero-1.jpg';
      return `
        <article class="trpg-poster-card ${act ? 'active' : ''}" role="option" aria-selected="${act}" tabindex="0" data-cinema-pick="${idx}">
          <div class="trpg-poster-media">
            <img src="${escapeHtml(itemCover)}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" />
            <span class="trpg-poster-cat ${itemMurder ? 'is-murder' : 'is-trpg'}">${itemMurder ? '剧本杀' : 'TRPG'}</span>
            <span class="trpg-poster-num">0${idx + 1}</span>
          </div>
          <div class="trpg-poster-foot">
            <strong class="trpg-poster-title">${escapeHtml(item.title)}</strong>
            <div class="trpg-poster-meta">
              <span>${Number(item.npc_count) || 0} NPC · ${Number(item.clue_count) || 0} 线索</span>
              <button class="trpg-poster-quick-btn" type="button" data-launch-preset="${Number(item.work_id)}" title="直接一键开房">⚡ 开房</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  if (restartTimer) startCinemaAutoplay();
}

export async function loadTrpgLobby() {
  closeRoomStream();
  stopCinemaAutoplay();
  currentRoomId = null;
  currentRoomData = null;
  $('#trpgLobby').style.display = 'block';
  $('#trpgRoomView').style.display = 'none';

  const [roomsRes, presetsRes] = await Promise.all([
    api('/api/trpg/rooms'),
    api('/api/trpg/presets').catch(() => ({ presets: [] })),
  ]);
  cachedRooms = roomsRes.rooms || [];
  cachedPresets = presetsRes.presets || [];
  renderPresetCards(true);
  renderLobbyCards();
}

function renderActs(room, isHost) {
  const acts = room.acts || [];
  const cur = room.current_act || 1;
  $('#roomActSteps').innerHTML = acts
    .map((label, idx) => {
      const num = idx + 1;
      const cls = num === cur ? 'current' : num < cur ? 'passed' : '';
      return `
        <button type="button" class="act-pill ${cls} ${isHost ? 'clickable' : ''}" data-set-act="${num}" ${isHost ? '' : 'disabled'} title="${escapeHtml(label)}">
          <span>${num}. ${escapeHtml(label.replace(/^第.幕[:：]?/, ''))}</span>
        </button>
      `;
    })
    .join('');

  const prevBtn = $('#prevActBtn');
  const nextBtn = $('#nextActBtn');
  if (prevBtn) {
    prevBtn.style.display = isHost && cur > 1 ? 'inline-flex' : 'none';
    prevBtn.dataset.targetAct = String(cur - 1);
  }
  if (nextBtn) {
    nextBtn.style.display = isHost && cur < acts.length ? 'inline-flex' : 'none';
    nextBtn.dataset.targetAct = String(cur + 1);
  }
}

function renderLogMetaHtml(log) {
  const meta = safeParseMeta(log.meta_json);
  if (!meta) return '';

  const parts = [];
  const isHost = Boolean(currentRoomData?.isHost);
  const currentAct = Number(currentRoomData?.room?.current_act || 1);

  // 1. 新线索芯片
  if (Array.isArray(meta.clues) && meta.clues.length) {
    const clueBtns = meta.clues
      .filter((cl) => cl && cl.title)
      .map(
        (cl) =>
          `<button class="trpg-meta-chip trpg-meta-clue" data-focus-clue="${Number(cl.id) || 0}" type="button" title="点击定位到右栏线索板">🔎 新线索已入板：《${escapeHtml(cl.title)}》</button>`
      )
      .join('');
    if (clueBtns) parts.push(`<div class="trpg-meta-row">${clueBtns}</div>`);
  }

  // 2. 场景图或线索图缩略卡片（去重）
  const thumbItems = [];
  const seenUrls = new Set();
  if (meta.scene && isSafeImagePath(meta.scene.image)) {
    seenUrls.add(meta.scene.image);
    thumbItems.push({
      url: meta.scene.image,
      label: `🌆 场景：${meta.scene.title || '新场景画面'}`,
    });
  }
  if (Array.isArray(meta.clues)) {
    for (const cl of meta.clues) {
      if (cl && isSafeImagePath(cl.imageUrl) && !seenUrls.has(cl.imageUrl)) {
        seenUrls.add(cl.imageUrl);
        thumbItems.push({
          url: cl.imageUrl,
          label: `🔎 线索图：${cl.title || '现场照片'}`,
        });
      }
    }
  }
  if (thumbItems.length) {
    const thumbsHtml = thumbItems
      .map(
        (t) => `
          <button class="trpg-meta-thumb" type="button" data-open-lb="${escapeHtml(t.url)}" data-lb-caption="${escapeHtml(t.label)}" title="点击查看大图">
            <img src="${escapeHtml(t.url)}" alt="${escapeHtml(t.label)}" loading="lazy" />
            <span>${escapeHtml(t.label)}</span>
          </button>
        `
      )
      .join('');
    parts.push(`<div class="trpg-meta-thumbs">${thumbsHtml}</div>`);
  }

  // 3. 检定建议按钮 & 房主采纳推进幕次按钮
  const actionBtns = [];
  if (meta.checkRequest && meta.checkRequest.skill) {
    const skill = String(meta.checkRequest.skill).trim();
    const reason = String(meta.checkRequest.reason || '').trim();
    actionBtns.push(
      `<button class="trpg-meta-action-btn" type="button" data-meta-roll-skill="${escapeHtml(skill)}" data-meta-roll-reason="${escapeHtml(reason)}">🎲 立即检定：${escapeHtml(skill)}${reason ? `（${escapeHtml(reason)}）` : ''}</button>`
    );
  }

  if (isHost && meta.suggestNextAct) {
    const nextAct =
      typeof meta.suggestNextAct === 'object'
        ? Number(meta.suggestNextAct.nextAct)
        : Number(meta.suggestNextAct);
    const label = typeof meta.suggestNextAct === 'object' ? String(meta.suggestNextAct.label || '') : '';
    if (Number.isFinite(nextAct) && nextAct > currentAct) {
      actionBtns.push(
        `<button class="trpg-meta-action-btn is-act" type="button" data-meta-next-act="${nextAct}">▶ 采纳建议：推进至第 ${nextAct} 幕${label ? `（${escapeHtml(label)}）` : ''}</button>`
      );
    }
  }

  if (actionBtns.length) {
    parts.push(`<div class="trpg-meta-row">${actionBtns.join('')}</div>`);
  }

  return parts.length ? `<div class="trpg-log-meta-cards">${parts.join('')}</div>` : '';
}

function appendLogs(logs, reset = false) {
  const box = $('#trpgLogBox');
  if (reset) {
    box.innerHTML = '';
    cachedLogs = [];
    seenLogIds = new Set();
    lastLogId = 0;
  }
  const freshLogs = (logs || []).filter((l) => {
    if (seenLogIds.has(l.id)) return false;
    seenLogIds.add(l.id);
    return true;
  });
  if (!freshLogs.length) return;

  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 70;
  const npcList = currentRoomData?.npcs || [];

  const html = freshLogs
    .map((l) => {
      if (l.id > lastLogId) lastLogId = l.id;
      cachedLogs.push(l);
      if (l.msg_type === 'act') {
        return `<div class="trpg-act-divider">${escapeHtml(l.content)}</div>`;
      }

      const actorKind = String(l.actor_kind || 'human');
      const extraCls =
        actorKind === 'ai_kp' ? 'type-ai-kp' : actorKind === 'ai_npc' ? 'type-ai-npc' : '';

      let npcStyle = '';
      if (actorKind === 'ai_npc' && l.actor_npc_id) {
        const matchedNpc = npcList.find((n) => Number(n.id) === Number(l.actor_npc_id));
        const rawColor = String(matchedNpc?.avatar_color || '').trim();
        if (/^#[0-9a-f]{3,6}$/i.test(rawColor)) {
          npcStyle = ` style="--npc-accent:${escapeHtml(rawColor)};"`;
        }
      }

      const actorBadge =
        actorKind === 'ai_kp'
          ? '<span class="badge trpg-badge-ai-kp">🎭 AI KP</span>'
          : actorKind === 'ai_npc'
            ? '<span class="badge trpg-badge-ai-npc">🤖 NPC</span>'
            : '';

      const speakerColor = l.is_secret
        ? 'var(--c-private)'
        : actorKind === 'ai_kp'
          ? 'var(--c-highlight)'
          : actorKind === 'ai_npc'
            ? 'var(--npc-accent, var(--c-private))'
            : 'var(--c-primary)';

      const metaHtml = renderLogMetaHtml(l);

      return `
        <div class="trpg-log-item type-${escapeHtml(l.msg_type)} ${extraCls}"${npcStyle}>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${actorBadge}
              <strong style="color:${speakerColor};font-size:0.84rem;">${escapeHtml(l.speaker)}</strong>
            </span>
            ${timeTagHtml(l.created_at)}
          </div>
          <div style="white-space:pre-wrap;word-break:break-word;font-size:0.9rem;">${escapeHtml(l.content)}</div>
          ${metaHtml}
        </div>
      `;
    })
    .join('');

  box.insertAdjacentHTML('beforeend', html);
  if (reset || atBottom) {
    box.scrollTop = box.scrollHeight;
  }
}

function syncWhisperAndSkillOptions(characters, user) {
  const sel = $('#trpgWhisperTarget');
  const clueSel = $('#clTargetUser');
  const skillSel = $('#diceSkillSelect');
  const prevVal = sel.value;

  const others = (characters || []).filter((c) => !user || c.user_id !== user.id);
  sel.innerHTML = [
    '<option value="all">🌐 全员公开</option>',
    '<option value="kp">🔒 密语给 KP</option>',
    ...others.map((c) => `<option value="${c.user_id}">🔒 密语 → ${escapeHtml(c.char_name)}</option>`),
  ].join('');
  if (Array.from(sel.options).some((o) => o.value === prevVal)) {
    sel.value = prevVal;
  }
  $('#trpgComposerWrap')?.classList.toggle('whisper-mode', sel.value !== 'all');

  if (clueSel && !$('#clueModal')?.classList.contains('open')) {
    clueSel.innerHTML = [
      '<option value="">🌐 全员公开</option>',
      ...(characters || []).map((c) => `<option value="${c.user_id}">🔒 仅发给 ${escapeHtml(c.char_name)}</option>`),
    ].join('');
  }

  if (skillSel) {
    const skills = myCharacter?.skills || {};
    const prevSkill = skillSel.value;
    skillSel.innerHTML = [
      '<option value="">自由检定项</option>',
      ...Object.entries(skills).map(
        ([k, v]) => `<option value="${escapeHtml(k)}">🎯 ${escapeHtml(k)} (${v})</option>`
      ),
    ].join('');
    if (Array.from(skillSel.options).some((o) => o.value === prevSkill)) {
      skillSel.value = prevSkill;
    }
  }
}

function renderAiPane(data, user) {
  const { room, npcs = [], isHost } = data;
  const activeNpcCount = npcs.filter((n) => Number(n.enabled) === 1 && n.trigger_mode !== 'off').length;
  const npcsBadge = $('#tabNpcsBadge');
  if (npcsBadge) {
    npcsBadge.textContent = String(activeNpcCount);
    npcsBadge.classList.toggle('badge-primary', activeNpcCount > 0);
  }

  // AI KP 控制卡
  const statusBadge = $('#aiKpStatusBadge');
  if (statusBadge) {
    const enabled = Number(room.ai_kp_enabled ?? 1) === 1;
    const mode = room.ai_kp_mode === 'hybrid' ? '智能辅助' : '仅召唤';
    statusBadge.textContent = enabled ? `启用 · ${mode}` : '已关闭';
    statusBadge.className = `badge ${enabled ? 'badge-primary' : 'badge-danger'}`;
  }

  const personaEl = $('#aiKpPersonaSummary');
  if (personaEl) {
    personaEl.textContent = room.ai_kp_persona
      ? `风格：${room.ai_kp_persona}`
      : '默认赛博克苏鲁冷峻悬疑风，可随时点击下方召唤推进。';
  }

  const genBtn = $('#generateNpcsBtn');
  if (genBtn) {
    genBtn.style.display = isHost || npcs.length === 0 ? 'inline-flex' : 'none';
  }

  // NPC 列表
  const listEl = $('#roomNpcsList');
  if (!listEl) return;
  if (!npcs.length) {
    listEl.innerHTML =
      '<div class="empty-hint">暂无在场 AI NPC。点击「+ 添加 NPC」自定义角色，或点「✨ AI 生成」一键创建 3 位贴合剧本的 NPC。</div>';
    return;
  }

  listEl.innerHTML = npcs
    .map((n) => {
      const color = /^#[0-9a-f]{3,6}$/i.test(String(n.avatar_color || '')) ? n.avatar_color : '#b26bff';
      const isOff = Number(n.enabled) === 0 || n.trigger_mode === 'off';
      const modeText = isOff
        ? '💤 暂离'
        : n.trigger_mode === 'auto'
          ? '🟢 自动接话'
          : '🎯 仅@点名';
      const modeCls = isOff ? '' : n.trigger_mode === 'auto' ? 'badge-success' : 'badge-primary';
      const canEdit = Boolean(n.can_edit || isHost || (user && Number(n.creator_id) === Number(user.id)));

      return `
        <article class="trpg-npc-card ${isOff ? 'is-off' : ''}" style="--npc-accent:${escapeHtml(color)};" data-npc-id="${n.id}">
          <div class="trpg-npc-head">
            <div class="trpg-npc-identity">
              <span class="trpg-npc-avatar" aria-hidden="true">${escapeHtml((n.name || 'N').slice(0, 1))}</span>
              <div style="min-width:0;">
                <strong class="trpg-npc-name">${escapeHtml(n.name)}</strong>
                <div class="gb-time" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(n.role || 'NPC')}</div>
              </div>
            </div>
            <span class="badge ${modeCls}">${modeText}</span>
          </div>
          ${n.public_bio ? `<p class="trpg-npc-bio">${escapeHtml(n.public_bio)}</p>` : ''}
          ${
            n.secret_info
              ? `<details class="trpg-npc-secret">
                   <summary>🔒 秘密设定（仅房主/创建者可见）</summary>
                   <p>${escapeHtml(n.secret_info)}</p>
                 </details>`
              : ''
          }
          <div class="trpg-npc-actions">
            <button class="btn btn-sm btn-ghost-accent" type="button" data-mention-npc="${escapeHtml(n.name)}" ${isOff ? 'disabled' : ''}>@ 搭话</button>
            ${
              canEdit
                ? `<button class="btn btn-sm btn-ghost" type="button" data-edit-npc="${n.id}">✎ 编辑</button>
                   <button class="icon-act-btn" type="button" data-toggle-npc="${n.id}" title="${isOff ? '恢复在场' : '设为暂离'}">${isOff ? '▶' : '💤'}</button>
                   <button class="icon-act-btn" type="button" data-del-npc="${n.id}" title="删除 NPC">🗑</button>`
                : ''
            }
          </div>
        </article>
      `;
    })
    .join('');
}

function renderAssetsGrid(assets = [], isHost = false, user = null) {
  const grid = $('#trpgAssetsGrid');
  const countEl = $('#trpgAssetsCountText');
  if (countEl) countEl.textContent = `共 ${assets.length} 张`;
  if (!grid) return;

  if (!assets.length) {
    grid.innerHTML = '<div class="empty-hint">暂无房间素材，可上传图片或点击上方站内图库一键引入。</div>';
    return;
  }

  const kindLabel = { scene: '场景', clue: '线索图', portrait: '立绘' };
  grid.innerHTML = assets
    .map((a) => {
      const canDel = isHost || (user && Number(a.uploader_id) === Number(user.id));
      const safeImg = isSafeImagePath(a.image_url) ? a.image_url : '';
      return `
        <article class="trpg-asset-card">
          <button class="trpg-asset-thumb" type="button" data-open-lb="${escapeHtml(safeImg)}" data-lb-caption="${escapeHtml(a.title)}">
            ${safeImg ? `<img src="${escapeHtml(safeImg)}" alt="${escapeHtml(a.title)}" loading="lazy" />` : ''}
            <span class="badge">${escapeHtml(kindLabel[a.kind] || a.kind)}</span>
          </button>
          <div class="trpg-asset-body">
            <strong class="trpg-asset-title">${escapeHtml(a.title)}</strong>
            ${a.description ? `<p class="gb-time trpg-asset-desc">${escapeHtml(a.description)}</p>` : ''}
            <div class="trpg-asset-foot">
              <span class="gb-time">#${a.id}</span>
              ${canDel ? `<button class="btn btn-sm btn-danger" type="button" data-del-asset="${a.id}">删除</button>` : ''}
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderStationImagePicker() {
  const wrap = $('#trpgStationImagePicker');
  if (!wrap) return;
  const items = [...BUILTIN_STATION_IMAGES, ...stationGalleryItems];
  wrap.innerHTML = items
    .map(
      (it, idx) => `
        <button class="trpg-station-item" type="button" data-pick-station-idx="${idx}" title="点击选中：${escapeHtml(it.title)}">
          <img src="${escapeHtml(it.url)}" alt="${escapeHtml(it.title)}" loading="lazy" />
          <span>${escapeHtml(it.title)}</span>
        </button>
      `
    )
    .join('');
}

async function loadStationGalleryImages() {
  try {
    const res = await api('/api/works?kind=image&limit=18');
    const items = Array.isArray(res?.items) ? res.items : [];
    stationGalleryItems = items
      .filter((w) => isSafeImagePath(w.cover_url))
      .map((w) => ({
        title: String(w.title || '作品图像').slice(0, 40),
        url: w.cover_url,
        desc: String(w.summary || '').slice(0, 140),
      }));
  } catch {
    stationGalleryItems = [];
  }
  renderStationImagePicker();
}

function renderRoomSide(data, user) {
  const { characters, clues, polls, isHost, room, assets } = data;
  onlineUserSet = new Set(data.onlineUserIds || []);
  myCharacter = user ? characters.find((c) => c.user_id === user.id) || null : null;
  syncWhisperAndSkillOptions(characters, user);
  renderAiTopbarState(room, isHost);
  renderAiPane(data, user);
  renderAssetsGrid(assets || [], isHost, user);

  // 更新左侧 Tab 角标（有进行中投票亮红点，无投票默认折叠在 Tab 内不占高度，评审 3.5 #14）
  const openPollsCount = (polls || []).filter((p) => p.status === 'open').length;
  $('#tabPollsBadge').textContent = openPollsCount > 0 ? `${openPollsCount}` : `${polls?.length || 0}`;
  $('#tabPollsBadge').classList.toggle('badge-accent', openPollsCount > 0);
  $('#tabCharsBadge').textContent = `${characters.length}/${room.max_players}`;

  // 1. 角色卡列表（空状态为大号入座 CTA，支持当前/上限比例血条、在线绿点、技能快捷掷骰）
  const charsEl = $('#roomCharsList');
  const joinCta = !myCharacter
    ? `<button class="btn btn-primary" id="inlineJoinCharBtn" type="button" style="width:100%;margin-bottom:10px;">🎭 创建我的角色入座</button>`
    : '';

  if (!characters.length) {
    charsEl.innerHTML =
      joinCta + '<div class="empty-hint">桌面虚位以待，创建你的第一张角色卡开始扮演吧。</div>';
  } else {
    charsEl.innerHTML =
      joinCta +
      characters
        .map((c) => {
          const isMine = user && c.user_id === user.id;
          const isOnline = onlineUserSet.has(c.user_id);
          const hpMax = Math.max(c.hp_max || 100, 1);
          const sanMax = Math.max(c.san_max || 80, 1);
          const hpPct = Math.min(100, Math.max(0, Math.round((c.hp / hpMax) * 100)));
          const sanPct = Math.min(100, Math.max(0, Math.round((c.san / sanMax) * 100)));
          const skillChips = isMine
            ? Object.entries(c.skills || {})
                .map(
                  ([k, v]) =>
                    `<button type="button" class="badge skill-roll-chip" data-quick-skill="${escapeHtml(k)}" title="点击掷 d100 检定 ${escapeHtml(k)}">${escapeHtml(k)} ${v}</button>`
                )
                .join('')
            : '';

          return `
            <div class="char-item">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <strong style="display:inline-flex;align-items:center;gap:6px;">
                  <i class="presence-dot ${isOnline ? 'online' : ''}" title="${isOnline ? '当前在线' : '离线'}"></i>
                  ${escapeHtml(c.char_name)}
                </strong>
                <span class="badge">${escapeHtml(c.char_role)}</span>
              </div>
              <div class="gb-time" style="margin-top:2px;">玩家：${escapeHtml(c.player_nickname)}${c.user_id === room.creator_id ? ' · KP' : ''}</div>

              <div class="stat-bar-row">
                <span style="color:var(--c-success);width:72px;">HP ${c.hp}/${hpMax}</span>
                <span class="stat-mini-bar"><i style="width:${hpPct}%;background:var(--c-success);"></i></span>
                ${isMine ? `<button class="icon-act-btn" data-stat-delta="hp:-5" type="button">-5</button><button class="icon-act-btn" data-stat-delta="hp:5" type="button">+5</button>` : ''}
              </div>
              <div class="stat-bar-row">
                <span style="color:${c.san <= 20 ? 'var(--c-danger)' : 'var(--c-highlight)'};width:72px;">SAN ${c.san}/${sanMax}</span>
                <span class="stat-mini-bar"><i style="width:${sanPct}%;background:${c.san <= 20 ? 'var(--c-danger)' : 'var(--c-highlight)'};"></i></span>
                ${isMine ? `<button class="icon-act-btn" data-stat-delta="san:-5" type="button">-5</button><button class="icon-act-btn" data-stat-delta="san:5" type="button">+5</button>` : ''}
              </div>

              ${skillChips ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">${skillChips}</div>` : ''}
              ${c.secret_note ? `<div class="secret-note-box">🔒 秘密底牌（仅本人与 KP 可见）：${escapeHtml(c.secret_note)}</div>` : ''}
            </div>
          `;
        })
        .join('');
  }

  // 2. 投票面板
  const pollsEl = $('#roomPollsList');
  if (!polls?.length) {
    pollsEl.innerHTML = '<div class="empty-hint">当前尚无投票议题，推理成熟时可点击上方「+ 发起投票」。</div>';
  } else {
    pollsEl.innerHTML = polls
      .map((p) => {
        const canClose = user && p.status === 'open' && isHost;
        const optsHtml = p.options
          .map((opt, idx) => {
            const cnt = p.counts[idx] || 0;
            const pct = p.totalVotes > 0 ? Math.round((cnt / p.totalVotes) * 100) : 0;
            return `
              <button type="button" class="poll-opt-btn ${p.myVote === idx ? 'voted' : ''}" data-vote-poll="${p.id}" data-vote-opt="${idx}" ${p.status !== 'open' ? 'disabled' : ''}>
                <div style="display:flex;justify-content:space-between;width:100%;">
                  <span>${p.myVote === idx ? '✓ ' : ''}${escapeHtml(opt)}</span>
                  <span class="gb-time">${cnt} 票 (${pct}%)</span>
                </div>
                <div class="poll-bar-track"><div class="poll-bar-fill" style="width:${pct}%"></div></div>
              </button>
            `;
          })
          .join('');

        return `
          <div class="poll-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="font-size:0.88rem;">${escapeHtml(p.question)}</strong>
              <span class="badge ${p.status === 'open' ? 'badge-success' : 'badge-danger'}">${p.status === 'open' ? '进行中' : '已封盘'}</span>
            </div>
            ${optsHtml}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
              <span class="gb-time">一人一票 · 共 ${p.totalVotes} 票</span>
              ${canClose ? `<button class="btn btn-sm btn-ghost-accent" data-close-poll="${p.id}" type="button">封盘公示</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  // 3. 右栏线索板（相对时间、悬停删除、按幕解锁标签、配图）
  const filteredClues = activeClueCat
    ? (clues || []).filter((cl) => (cl.category || '物证') === activeClueCat)
    : clues || [];
  const cluesEl = $('#roomCluesList');
  if (!filteredClues.length) {
    cluesEl.innerHTML = '<div class="empty-hint">当前分类暂无线索证据。</div>';
  } else {
    cluesEl.innerHTML = filteredClues
      .map((cl) => {
        const canDel = isHost || (user && cl.author === user.nickname);
        const lockedFuture = isHost && Number(cl.unlock_act || 1) > room.current_act;
        return `
          <div class="clue-item" data-clue-id="${cl.id}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
              <strong style="color:var(--fg-1);font-size:0.88rem;">${escapeHtml(cl.title)}</strong>
              <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                <span class="badge">${escapeHtml(cl.category || '物证')}</span>
                ${cl.target_user_id ? '<span class="badge badge-private">🔒 密档</span>' : ''}
                ${lockedFuture ? `<span class="badge badge-highlight" title="玩家将在该幕解锁">⏳ 第${cl.unlock_act}幕公开</span>` : ''}
                ${canDel ? `<button class="clue-hover-del" data-del-clue="${cl.id}" type="button" title="删除线索">🗑</button>` : ''}
              </div>
            </div>
            <p style="margin:6px 0;font-size:0.84rem;color:var(--fg-2);white-space:pre-wrap;">${escapeHtml(cl.detail)}</p>
            ${cl.image_url ? `<img src="${escapeHtml(cl.image_url)}" alt="线索配图" class="clue-img" data-zoom-clue="${escapeHtml(cl.image_url)}" data-lb-caption="${escapeHtml(cl.title)}" />` : ''}
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="gb-time">提交：${escapeHtml(cl.author)}</span>
              ${timeTagHtml(cl.created_at)}
            </div>
          </div>
        `;
      })
      .join('');
  }
}

async function syncRoomStateOnly(getUser, options = {}) {
  if (!currentRoomId) return;
  const fresh = await api(`/api/trpg/rooms/${currentRoomId}?after=${lastLogId}`);
  currentRoomData = fresh;
  renderActs(fresh.room, fresh.isHost);
  renderSceneStage(fresh.room, Boolean(options.animateScene));
  renderAiTypingStatus(fresh.aiState);
  renderRoomSide(fresh, getUser());
  appendLogs(fresh.logs, false);
}

function connectRoomSse(roomId, getUser) {
  closeRoomStream();
  const banner = $('#trpgStreamBanner');
  const es = new EventSource(`/api/trpg/rooms/${roomId}/stream?after=${lastLogId}`);
  roomEventSource = es;

  es.onopen = () => {
    if (banner) banner.style.display = 'none';
  };

  es.addEventListener('log', (ev) => {
    try {
      const { log } = JSON.parse(ev.data);
      if (log) appendLogs([log], false);
    } catch {
      // ignore
    }
  });

  es.addEventListener('ai_status', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      renderAiTypingStatus(payload);
    } catch {
      // ignore
    }
  });

  es.addEventListener('sync', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (payload.reason === 'act' && payload.currentAct) {
        // 幕次音景联动（评审 4.3.1）
        const actScenes = ['rain', 'synth', 'orbit', 'lofi'];
        syncSceneWithActivity(actScenes[(payload.currentAct - 1) % actScenes.length]);
      }
      if (payload.reason === 'poll') {
        activeLeftTab = 'polls';
        syncLeftTabsUI();
      }
      syncRoomStateOnly(getUser, { animateScene: payload.reason === 'scene' }).catch(() => {});
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    if (banner && currentRoomId === roomId) {
      banner.style.display = 'block';
    }
  };
}

function syncLeftTabsUI() {
  $$('[data-trpg-left-tab]').forEach((b) =>
    b.classList.toggle('active', b.dataset.trpgLeftTab === activeLeftTab)
  );
  $('#trpgLeftCharsPane').style.display = activeLeftTab === 'chars' ? 'block' : 'none';
  const aiPane = $('#trpgLeftAiPane');
  if (aiPane) aiPane.style.display = activeLeftTab === 'ai' ? 'block' : 'none';
  $('#trpgLeftPollsPane').style.display = activeLeftTab === 'polls' ? 'block' : 'none';
}

export async function enterRoomById(roomId, getUser) {
  closeRoomStream();
  stopCinemaAutoplay();
  currentRoomId = roomId;
  activeClueCat = '';
  activeLeftTab = 'chars';
  sceneCollapsed = false;
  syncLeftTabsUI();
  $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b.dataset.clueCat === ''));

  $('#trpgLobby').style.display = 'none';
  $('#trpgRoomView').style.display = 'flex';

  const user = getUser();
  const data = await api(`/api/trpg/rooms/${roomId}`);
  currentRoomData = data;
  $('#roomTypeBadge').textContent = data.room.room_type;
  $('#roomTitleHeading').textContent = data.room.title;
  $('#roomHostNameBadge').textContent = `KP: ${data.room.creator_name}`;
  $('#deleteRoomMenuBtn').style.display = data.isHost ? 'block' : 'none';
  const archiveWorkBtn = $('#archiveReportToWorkBtn');
  if (archiveWorkBtn) {
    archiveWorkBtn.style.display = data.isHost && user?.role === 'admin' ? 'block' : 'none';
  }

  renderActs(data.room, data.isHost);
  renderSceneStage(data.room, false);
  renderAiTypingStatus(data.aiState);
  renderRoomSide(data, user);
  appendLogs(data.logs, true);
  connectRoomSse(roomId, getUser);

  // 未登录受邀朋友进入房间时，在输入栏提示一键游客昵称入座（评审 2.3 & 3.5）
  const guestBar = $('#trpgGuestQuickJoinBar');
  if (guestBar) {
    guestBar.style.display = user ? 'none' : 'flex';
  }
}

function copyInviteLink(roomId) {
  const url = `${window.location.origin}/?inviteRoom=${roomId}#trpg`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url);
    showToast('🔗 已复制房间邀请链接，发给朋友即可一键免注册入座！', 'ok');
  } else {
    prompt('复制房间邀请链接：', url);
  }
}

function buildBattleReportMarkdown() {
  if (!currentRoomData) return '';
  const { room, characters, clues, polls } = currentRoomData;
  const lines = [
    `# ${room.title} — 剧本杀 / 跑团复盘战报`,
    '',
    `- **玩法类型**：${room.room_type}`,
    `- **主持人 (KP)**：${room.creator_name}`,
    `- **当前幕次**：${room.acts?.[room.current_act - 1] || `第 ${room.current_act} 幕`}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
    '',
    '## 一、背景简介',
    room.synopsis || '（无）',
    '',
    '## 二、参演角色表',
    ...(characters.length
      ? characters.map((c) => `- **${c.char_name}**（${c.char_role} / 玩家：${c.player_nickname}）— HP: ${c.hp}/${c.hp_max}, SAN: ${c.san}/${c.san_max}`)
      : ['- 暂无角色']),
    '',
    '## 三、线索证据清单',
    ...(clues.length
      ? clues.map((cl) => `- **[${cl.category || '物证'}] ${cl.title}**（${cl.author}）：${cl.detail}`)
      : ['- 暂无线索']),
    '',
    '## 四、投票结果记录',
    ...(polls?.length
      ? polls.map(
          (p) =>
            `- **${p.question}**（${p.status === 'open' ? '进行中' : '已封盘'}）：${p.options.map((o, i) => `${o} ${p.counts[i]}票`).join(' / ')}`
        )
      : ['- 暂无投票']),
    '',
    '## 五、完整推演日志',
    ...cachedLogs.map((l) => `- \`[${l.created_at}]\` **${l.speaker}**：${l.content}`),
  ];
  return lines.join('\n');
}

function exportBattleReport() {
  if (!currentRoomData) return;
  const md = buildBattleReportMarkdown();
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `trpg-report-room-${currentRoomData.room.id}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function initTrpg(getUser, promptLogin, onGuestLoggedIn, onArchiveToWork = null) {
  if (initialized) return;
  initialized = true;

  // 大厅过滤
  $$('[data-lobby-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLobbyFilter = btn.dataset.lobbyFilter;
      lobbyRoomsPage = 1;
      $$('[data-lobby-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderLobbyCards();
    });
  });

  // 联机战局搜索
  $('#trpgRoomsSearchInput')?.addEventListener('input', (e) => {
    lobbyRoomsSearch = String(e.target.value || '').trim();
    lobbyRoomsPage = 1;
    renderLobbyCards();
  });

  // 联机战局分页
  $('#trpgRoomsPagination')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-trpg-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.trpgPage);
    if (!Number.isInteger(next) || next < 1 || next === lobbyRoomsPage) return;
    lobbyRoomsPage = next;
    renderLobbyCards();
    $('.trpg-live-head')?.scrollIntoView({
      behavior: prefersReducedMotionOrLowFx() ? 'auto' : 'smooth',
      block: 'start',
    });
  });

  // 精选剧本库分类切换（全部 / 剧本杀 / TRPG跑团）
  $$('[data-preset-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activePresetCat = btn.dataset.presetCat;
      activePresetIndex = 0;
      $$('[data-preset-cat]').forEach((b) => b.classList.toggle('active', b === btn));
      renderPresetCards(true);
    });
  });

  // 精选剧本一键开房共用函数
  const launchPresetByBtn = async (btn) => {
    if (!btn || btn.disabled) return;
    if (!getUser()) return promptLogin();

    const workId = Number(btn.dataset.launchPreset);
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ 装配战局中…';
    try {
      const { room, seeded } = await api(`/api/trpg/rooms/from-preset/${workId}`, {
        method: 'POST',
      });
      const extra =
        seeded && (seeded.npcs || seeded.clues)
          ? `（已装配大纲、${seeded.npcs} 名 NPC 与 ${seeded.clues} 条线索）`
          : '';
      showToast(`🎲 已开房《${room.title}》${extra}！`, 'ok');
      await enterRoomById(room.id, getUser);
    } catch (err) {
      showToast(`开房失败：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  };

  // Steam 影院主舞台交互（悬停暂停轮播、左右切剧、一键开房）
  const presetSection = $('#trpgPresetsSection');
  if (presetSection) {
    presetSection.addEventListener('pointerenter', () => {
      cinemaPaused = true;
    });
    presetSection.addEventListener('pointerleave', () => {
      cinemaPaused = false;
    });
  }

  $('#trpgCinemaShowcase')?.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-cinema-step]');
    if (stepBtn) {
      const list = getFilteredPresets();
      if (list.length > 1) {
        const delta = Number(stepBtn.dataset.cinemaStep) || 1;
        activePresetIndex = (activePresetIndex + delta + list.length) % list.length;
        renderPresetCards(true);
      }
      return;
    }
    const launchBtn = e.target.closest('[data-launch-preset]');
    if (launchBtn) {
      launchPresetByBtn(launchBtn);
    }
  });

  // 底部海报片单：点击或悬停切换剧目 + 快捷「⚡ 开房」
  $('#trpgPresetsGrid')?.addEventListener('click', (e) => {
    const launchBtn = e.target.closest('[data-launch-preset]');
    if (launchBtn) {
      e.stopPropagation();
      launchPresetByBtn(launchBtn);
      return;
    }
    const pick = e.target.closest('[data-cinema-pick]');
    if (pick) {
      const idx = Number(pick.dataset.cinemaPick);
      const list = getFilteredPresets();
      if (idx >= 0 && idx < list.length) {
        activePresetIndex = idx;
        renderPresetCards(true);
      }
    }
  });

  $('#trpgPresetsGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const pick = e.target.closest('[data-cinema-pick]');
    if (pick && !e.target.closest('button')) {
      e.preventDefault();
      const idx = Number(pick.dataset.cinemaPick);
      const list = getFilteredPresets();
      if (idx >= 0 && idx < list.length) {
        activePresetIndex = idx;
        renderPresetCards(true);
      }
    }
  });

  // 联机战局卡片点击（复制邀请 / 进入桌面）
  $('#trpgRoomsGrid')?.addEventListener('click', (e) => {
    const inv = e.target.closest('[data-copy-invite]');
    if (inv) {
      e.stopPropagation();
      copyInviteLink(Number(inv.dataset.copyInvite));
      return;
    }
    const btn = e.target.closest('[data-enter-room]');
    if (!btn) return;
    enterRoomById(Number(btn.dataset.enterRoom), getUser).catch((err) => showToast(err.message, 'err'));
  });

  // AI 编剧导演台：一键灵感脑洞填充
  $('#trpgDirectorSeeds')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-ai-seed-theme]');
    if (!chip) return;
    const inp = $('#lobbyAiThemeInput');
    if (inp) {
      inp.value = chip.dataset.aiSeedTheme || '';
      inp.focus();
    }
  });

  // AI 编剧导演台：一分钟定制原创剧本战局提交（保留原 /newroom 链路）
  $('#lobbyAiRoomForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!getUser()) return promptLogin();
    const theme = $('#lobbyAiThemeInput')?.value?.trim() || '雨夜失联档案';
    const submitBtn = $('#lobbyAiRoomSubmitBtn');
    const prevText = submitBtn?.textContent || '⚡ 一分钟速开 →';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ 正在编剧建房…';
    }
    try {
      const { sessions } = await api('/api/chat/sessions');
      const sid = sessions[0]?.id;
      const res = await api(`/api/chat/sessions/${sid}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: `/newroom ${theme}` }),
      });
      if (res.meta?.createdRoomId) {
        if ($('#lobbyAiThemeInput')) $('#lobbyAiThemeInput').value = '';
        showToast('🎭 AI 剧本房间已生成！', 'ok');
        await enterRoomById(res.meta.createdRoomId, getUser);
      }
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
      }
    }
  });

  $('#backToLobbyBtn').addEventListener('click', () => loadTrpgLobby());

  // 房间右上角 ⋯ 更多菜单（收起导出、邀请与安全删除房间，评审 3.5 #14）
  $('#roomMoreMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('#roomMoreDropdown')?.classList.toggle('open');
  });

  $('#copyRoomInviteBtn')?.addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (currentRoomId) copyInviteLink(currentRoomId);
  });

  $('#exportReportBtn').addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    exportBattleReport();
  });

  $('#archiveReportToWorkBtn')?.addEventListener('click', () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!currentRoomData || !currentRoomData.isHost || getUser()?.role !== 'admin') return;
    const md = buildBattleReportMarkdown();
    if (onArchiveToWork) {
      onArchiveToWork({
        kind: 'script',
        title: `${currentRoomData.room.title}（复盘战报）`,
        summary: (currentRoomData.room.synopsis || '').slice(0, 200),
        body_md: md,
        tags: ['跑团复盘'],
        ai_tool: 'TRPG 联机战局',
        step: 3,
      });
    }
  });

  $('#saveReportToSparkBtn')?.addEventListener('click', async () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!getUser()) return promptLogin();
    if (!currentRoomData) return;
    const summary = `#剧本杀 ${currentRoomData.room.title} 战局记录（共 ${cachedLogs.length} 条推演日志）：\n${currentRoomData.room.synopsis || ''}`;
    await api('/api/sparks', {
      method: 'POST',
      body: JSON.stringify({ content: summary, color: 'magenta' }),
    });
    showToast('⚡ 已将战局摘要存入「灵感一闪」', 'ok');
  });

  // 高危删除房间：需输入房间名确认（评审 3.5 #14 & 3.6）
  $('#deleteRoomMenuBtn')?.addEventListener('click', async () => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!currentRoomId || !currentRoomData) return;
    const expected = currentRoomData.room.title;
    const typed = prompt(`高危操作：将永久删除此房间及全部角色与日志。\n请输入完整房间名「${expected}」以确认删除：`);
    if (typed !== expected) {
      if (typed !== null) showToast('房间名不匹配，已取消删除', 'err');
      return;
    }
    await api(`/api/trpg/rooms/${currentRoomId}`, { method: 'DELETE' });
    showToast('房间已永久关闭', 'ok');
    await loadTrpgLobby();
  });

  // 左栏 [角色] / [投票] Tab
  $$('[data-trpg-left-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLeftTab = btn.dataset.trpgLeftTab;
      syncLeftTabsUI();
    });
  });

  // 开场导言 / 场景视窗折叠与缩略图灯箱
  $('#toggleSynopsisBtn')?.addEventListener('click', () => {
    sceneCollapsed = !sceneCollapsed;
    if (currentRoomData?.room) {
      renderSceneStage(currentRoomData.room, false);
    }
  });

  $('#trpgSceneThumbBtn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn?.dataset?.openLb) {
      openTrpgLightbox(btn.dataset.openLb, btn.dataset.lbCaption || '当前场景画面');
    }
  });

  // 顶栏一键暂停 / 恢复 AI 自动接话
  $('#toggleAiAutoBtn')?.addEventListener('click', async () => {
    if (!getUser()) return promptLogin();
    if (!currentRoomId || !currentRoomData) return;
    try {
      const nextPaused = Number(currentRoomData.room?.ai_auto_paused) === 1 ? false : true;
      const res = await api(`/api/trpg/rooms/${currentRoomId}/ai/pause`, {
        method: 'PUT',
        body: JSON.stringify({ paused: nextPaused }),
      });
      currentRoomData.room.ai_auto_paused = res.ai_auto_paused;
      renderAiTopbarState(currentRoomData.room, currentRoomData.isHost);
      showToast(
        res.ai_auto_paused === 1
          ? '⏸ 已静音 AI 自动接话（仍可手动点击「召唤 KP」或 @点名）'
          : '🤖 已恢复 AI 自动接话',
        'ok'
      );
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 日志流底部 AI 推演停止按钮
  $('#trpgAiCancelBtn')?.addEventListener('click', async () => {
    if (!getUser() || !currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/ai/cancel`, { method: 'POST' });
      renderAiTypingStatus({ busy: false });
      showToast('⏹ 已中断当前 AI 推演', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 游客免注册一键昵称入座（评审 2.3 & 3.5）
  $('#trpgGuestJoinForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nick = $('#trpgGuestNickInput').value.trim();
    if (!nick) return;
    try {
      const { user } = await api('/api/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ nickname: nick }),
      });
      if (onGuestLoggedIn) onGuestLoggedIn(user);
      $('#trpgGuestQuickJoinBar').style.display = 'none';
      showToast(`🎉 欢迎入座，${user.nickname}！现在可以创建角色或直接发言了`, 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // 幕次推进与回退
  const setAct = async (actNum) => {
    if (!currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/act`, {
        method: 'PUT',
        body: JSON.stringify({ act: actNum }),
      });
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  $('#roomActSteps').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-set-act]');
    if (!btn || btn.disabled) return;
    setAct(Number(btn.dataset.setAct));
  });

  $('#prevActBtn')?.addEventListener('click', (e) => {
    const t = Number(e.currentTarget.dataset.targetAct);
    if (t) setAct(t);
  });

  $('#nextActBtn')?.addEventListener('click', (e) => {
    const t = Number(e.currentTarget.dataset.targetAct);
    if (t) setAct(t);
  });

  // 角色卡操作：入座、增减 HP/SAN、点击技能直接检定
  const openCharEditor = () => {
    if (!getUser()) return promptLogin();
    if (myCharacter) {
      $('#chName').value = myCharacter.char_name;
      $('#chRole').value = myCharacter.char_role;
      $('#chHp').value = myCharacter.hp;
      $('#chHpMax').value = myCharacter.hp_max || 100;
      $('#chSan').value = myCharacter.san;
      $('#chSanMax').value = myCharacter.san_max || 80;
      $('#chSecret').value = myCharacter.secret_note || '';
      const sk = myCharacter.skills || {};
      $('#chSkills').value = Object.entries(sk).map(([k, v]) => `${k}:${v}`).join(', ');
    } else {
      $('#chName').value = getUser().nickname;
      $('#chRole').value = '调查员';
      $('#chHp').value = 100;
      $('#chHpMax').value = 100;
      $('#chSan').value = 80;
      $('#chSanMax').value = 80;
      $('#chSecret').value = '';
      $('#chSkills').value = '侦查:65, 聆听:55, 说服:60, 潜行:50, 黑客:60';
    }
    openModal('charModal');
  };

  $('#openCharModalBtn').addEventListener('click', openCharEditor);

  $('#roomCharsList').addEventListener('click', async (e) => {
    if (e.target.closest('#inlineJoinCharBtn')) {
      openCharEditor();
      return;
    }
    const skillChip = e.target.closest('[data-quick-skill]');
    if (skillChip) {
      doRoll('1d100', skillChip.dataset.quickSkill);
      return;
    }
    const btn = e.target.closest('[data-stat-delta]');
    if (!btn || !currentRoomId) return;
    const [field, valStr] = btn.dataset.statDelta.split(':');
    const delta = Number(valStr);
    const body = field === 'hp' ? { hpDelta: delta } : { sanDelta: delta };
    await api(`/api/trpg/rooms/${currentRoomId}/character/stats`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  });

  // 线索筛选、配图与软删除撤销
  $('#clueCatFilter').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clue-cat]');
    if (!btn) return;
    activeClueCat = btn.dataset.clueCat || '';
    $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b === btn));
    if (currentRoomData) renderRoomSide(currentRoomData, getUser());
  });

  $('#roomCluesList').addEventListener('click', async (e) => {
    const zoom = e.target.closest('[data-zoom-clue]');
    if (zoom) {
      openTrpgLightbox(zoom.dataset.zoomClue, zoom.dataset.lbCaption || '线索配图');
      return;
    }
    const delBtn = e.target.closest('[data-del-clue]');
    if (!delBtn) return;
    const cid = Number(delBtn.dataset.delClue);
    await api(`/api/trpg/rooms/${currentRoomId}/clues/${cid}`, { method: 'DELETE' });
    await syncRoomStateOnly(getUser);
    showUndoToast('线索', 'clue', cid, () => syncRoomStateOnly(getUser));
  });

  $('#clImageFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    pendingClueImgData = await readFileAsDataUrl(file);
    showToast('📷 线索配图已就绪（已剥离 EXIF）', 'ok');
  });

  // 投票
  $('#openPollModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('pollModal');
  });

  $('#pollForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const options = $('#pollOptions')
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api(`/api/trpg/rooms/${currentRoomId}/polls`, {
        method: 'POST',
        body: JSON.stringify({ question: $('#pollQuestion').value, options }),
      });
      $('#pollQuestion').value = '';
      $('#pollOptions').value = '';
      setNotice('#pollNotice', '');
      closeModal('pollModal');
      activeLeftTab = 'polls';
      syncLeftTabsUI();
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#pollNotice', err.message, 'err');
    }
  });

  $('#roomPollsList').addEventListener('click', async (e) => {
    const voteBtn = e.target.closest('[data-vote-poll]');
    if (voteBtn) {
      if (!getUser()) return promptLogin();
      await api(`/api/trpg/rooms/${currentRoomId}/polls/${voteBtn.dataset.votePoll}/vote`, {
        method: 'POST',
        body: JSON.stringify({ option_index: Number(voteBtn.dataset.voteOpt) }),
      });
      return;
    }
    const closeBtn = e.target.closest('[data-close-poll]');
    if (closeBtn && confirm('确定封盘并向全员公示投票结果吗？')) {
      await api(`/api/trpg/rooms/${currentRoomId}/polls/${closeBtn.dataset.closePoll}/close`, {
        method: 'POST',
      });
    }
  });

  // 建房（人数步进器 + 自定义幕次）
  $('#openCreateRoomBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    openModal('createRoomModal');
  });

  $$('[data-rm-max-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = $('#rmMax');
      const next = Math.min(16, Math.max(2, (Number(inp.value) || 6) + Number(btn.dataset.rmMaxStep)));
      inp.value = String(next);
    });
  });

  $('#createRoomForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const actsRaw = ($('#rmActs')?.value || '')
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const { room } = await api('/api/trpg/rooms', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#rmTitle').value,
          room_type: $('#rmType').value,
          max_players: Number($('#rmMax').value) || 6,
          synopsis: $('#rmSynopsis').value,
          acts: actsRaw.length >= 2 ? actsRaw : undefined,
          ai_kp_enabled: $('#rmAiKpEnabled') ? $('#rmAiKpEnabled').checked : true,
          ai_kp_outline: $('#rmAiKpOutline')?.value || '',
        }),
      });
      $('#rmTitle').value = '';
      $('#rmSynopsis').value = '';
      if ($('#rmAiKpOutline')) $('#rmAiKpOutline').value = '';
      if ($('#rmAiKpEnabled')) $('#rmAiKpEnabled').checked = true;
      closeModal('createRoomModal');
      await enterRoomById(room.id, getUser);
    } catch (err) {
      setNotice('#createRoomNotice', err.message, 'err');
    }
  });

  // 保存角色卡
  $('#charForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const skillsObj = {};
      String($('#chSkills')?.value || '')
        .split(/[,，]/)
        .forEach((pair) => {
          const [k, v] = pair.split(/[:：]/);
          if (k?.trim()) skillsObj[k.trim()] = Number.parseInt(v, 10) || 50;
        });

      await api(`/api/trpg/rooms/${currentRoomId}/character`, {
        method: 'POST',
        body: JSON.stringify({
          char_name: $('#chName').value,
          char_role: $('#chRole').value,
          hp: Number($('#chHp').value),
          hp_max: Number($('#chHpMax').value),
          san: Number($('#chSan').value),
          san_max: Number($('#chSanMax').value),
          secret_note: $('#chSecret').value,
          skills: skillsObj,
        }),
      });
      closeModal('charModal');
      showToast('🎭 角色卡已保存', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#charNotice', err.message, 'err');
    }
  });

  // 发布线索
  $('#openClueModalBtn').addEventListener('click', () => {
    if (!getUser()) return promptLogin();
    pendingClueImgData = '';
    if ($('#clImageFile')) $('#clImageFile').value = '';
    openModal('clueModal');
  });

  $('#clueForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/clues`, {
        method: 'POST',
        body: JSON.stringify({
          category: $('#clCategory').value,
          target_user_id: $('#clTargetUser').value || null,
          unlock_act: Number($('#clUnlockAct')?.value || 1),
          title: $('#clTitle').value,
          detail: $('#clDetail').value,
          imageData: pendingClueImgData,
        }),
      });
      $('#clTitle').value = '';
      $('#clDetail').value = '';
      pendingClueImgData = '';
      closeModal('clueModal');
      showToast('🔎 线索已归档', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#clueNotice', err.message, 'err');
    }
  });

  // 掷骰（含技能绑定自动检定 + 暗骰大失败 Glitch 闪切）
  const doRoll = async (expr, explicitSkill = '', explicitReason = '') => {
    if (!getUser()) return promptLogin();
    const skill = explicitSkill || $('#diceSkillSelect')?.value || '';
    const reason = explicitReason || $('#customDiceReason').value;
    try {
      const { log, result } = await api(`/api/trpg/rooms/${currentRoomId}/roll`, {
        method: 'POST',
        body: JSON.stringify({
          expr,
          skill,
          reason,
          secret: $('#secretRollCheck').checked,
        }),
      });
      appendLogs([log], false);
      if (result?.isFumble) {
        triggerGlitchFlash();
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  };

  $$('[data-dice]').forEach((btn) => {
    btn.addEventListener('click', () => doRoll(btn.dataset.dice));
  });

  $('#rollCustomBtn').addEventListener('click', () => {
    doRoll($('#customDiceExpr').value.trim() || '1d100');
  });

  // 日志内嵌交互卡片事件委托（新线索跳转高亮 / 大图预览 / 一键检定 / 房主采纳推进幕次）
  $('#trpgLogBox')?.addEventListener('click', (e) => {
    const clueBtn = e.target.closest('[data-focus-clue]');
    if (clueBtn) {
      const cid = Number(clueBtn.dataset.focusClue);
      if (cid > 0) {
        if (activeClueCat) {
          activeClueCat = '';
          $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b.dataset.clueCat === ''));
          if (currentRoomData) renderRoomSide(currentRoomData, getUser());
        }
        const card = $(`#roomCluesList .clue-item[data-clue-id="${cid}"]`);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
          card.classList.remove('clue-highlight-flash');
          void card.offsetWidth;
          card.classList.add('clue-highlight-flash');
          setTimeout(() => card.classList.remove('clue-highlight-flash'), 1900);
        } else {
          showToast('该线索暂未解锁或已被移除', 'err');
        }
      }
      return;
    }

    const lbBtn = e.target.closest('[data-open-lb]');
    if (lbBtn) {
      openTrpgLightbox(lbBtn.dataset.openLb, lbBtn.dataset.lbCaption || '场景与线索预览');
      return;
    }

    const rollBtn = e.target.closest('[data-meta-roll-skill]');
    if (rollBtn) {
      doRoll('1d100', rollBtn.dataset.metaRollSkill, rollBtn.dataset.metaRollReason || '');
      return;
    }

    const actBtn = e.target.closest('[data-meta-next-act]');
    if (actBtn) {
      const nextAct = Number(actBtn.dataset.metaNextAct);
      if (nextAct) {
        actBtn.disabled = true;
        setAct(nextAct);
      }
    }
  });

  // ==================== 随时召唤 AI KP 弹窗 ====================
  const openSummonKpModal = () => {
    if (!getUser()) return promptLogin();
    if (!currentRoomId || !currentRoomData) return;
    if (Number(currentRoomData.room?.ai_kp_enabled ?? 1) === 0) {
      showToast('本房间已关闭 AI KP（房主可在「⚙ KP 设定」中重新开启）', 'err');
      return;
    }
    selectedSummonIntent = '';
    selectedSummonPrivate = false;
    $$('#summonIntentChips [data-kp-intent]').forEach((b) => b.classList.remove('active'));
    $$('#summonVisibilitySeg [data-kp-private]').forEach((b) =>
      b.classList.toggle('active', b.dataset.kpPrivate === '0')
    );
    if ($('#summonKpPrompt')) $('#summonKpPrompt').value = '';
    setNotice('#summonKpNotice', '');
    openModal('summonKpModal');
    setTimeout(() => $('#summonKpPrompt')?.focus(), 50);
  };

  $('#summonKpBtn')?.addEventListener('click', openSummonKpModal);
  $('#paneSummonKpBtn')?.addEventListener('click', openSummonKpModal);

  $('#summonIntentChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-intent]');
    if (!btn) return;
    selectedSummonIntent = btn.dataset.kpIntent || '';
    $$('#summonIntentChips [data-kp-intent]').forEach((b) => b.classList.toggle('active', b === btn));
    const input = $('#summonKpPrompt');
    if (input) {
      input.value = btn.dataset.kpPrompt || '';
      input.focus();
    }
  });

  $('#summonVisibilitySeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-private]');
    if (!btn) return;
    selectedSummonPrivate = btn.dataset.kpPrivate === '1';
    $$('#summonVisibilitySeg [data-kp-private]').forEach((b) => b.classList.toggle('active', b === btn));
  });

  $('#summonKpPrompt')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('#summonKpForm')?.requestSubmit();
    }
  });

  $('#summonKpForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!getUser()) return promptLogin();
    if (!currentRoomId) return;
    const submitBtn = $('#summonKpSubmitBtn');
    const promptText = ($('#summonKpPrompt')?.value || '').trim();
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⚡ 正在唤醒 AI KP…';
    }
    setNotice('#summonKpNotice', '');
    try {
      closeModal('summonKpModal');
      renderAiTypingStatus({ busy: true, actorName: '🎭 AI KP', actorKind: 'ai_kp' });
      const res = await api(`/api/trpg/rooms/${currentRoomId}/ai/summon-kp`, {
        method: 'POST',
        body: JSON.stringify({
          prompt: promptText,
          isPrivate: selectedSummonPrivate,
          intent: selectedSummonIntent,
        }),
      });
      if (res?.log) appendLogs([res.log], false);
      await syncRoomStateOnly(getUser, { animateScene: Boolean(res?.actions?.scene) });
    } catch (err) {
      showToast(err.message || '召唤 AI KP 失败', 'err');
    } finally {
      renderAiTypingStatus({ busy: false });
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '⚡ 召唤 KP 推演';
      }
    }
  });

  // ==================== @ 点名自动补全菜单 ====================
  const closeMentionMenu = () => {
    mentionOpen = false;
    mentionItems = [];
    mentionIndex = 0;
    mentionAtStart = -1;
    const menu = $('#trpgMentionMenu');
    if (menu) menu.style.display = 'none';
  };

  const applyMentionSelection = (item) => {
    const input = $('#trpgMsgInput');
    if (!input || !item) return;
    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const start = mentionAtStart >= 0 ? mentionAtStart : val.lastIndexOf('@', caret);
    if (start < 0) return;
    const insertion = `@${item.insert} `;
    input.value = val.slice(0, start) + insertion + val.slice(caret);
    const nextPos = start + insertion.length;
    input.setSelectionRange(nextPos, nextPos);
    input.focus();
    closeMentionMenu();
  };

  const renderMentionMenu = () => {
    const menu = $('#trpgMentionMenu');
    if (!menu) return;
    if (!mentionItems.length) {
      closeMentionMenu();
      return;
    }
    mentionOpen = true;
    menu.style.display = 'flex';
    menu.innerHTML = mentionItems
      .map(
        (it, idx) => `
          <button type="button" class="slash-item ${idx === mentionIndex ? 'is-active' : ''}" data-mention-idx="${idx}" role="option" aria-selected="${idx === mentionIndex}">
            <span><strong>${escapeHtml(it.icon)} @${escapeHtml(it.insert)}</strong></span>
            <span class="gb-time">${escapeHtml(it.desc)}</span>
          </button>
        `
      )
      .join('');
  };

  const updateMentionSuggestions = () => {
    const input = $('#trpgMsgInput');
    if (!input || !currentRoomData) return closeMentionMenu();
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return closeMentionMenu();

    const query = (m[1] || '').toLowerCase();
    mentionAtStart = before.lastIndexOf('@');

    const candidates = [];
    if (Number(currentRoomData.room?.ai_kp_enabled ?? 1) === 1) {
      candidates.push({
        icon: '🎭',
        insert: 'KP',
        desc: '召唤 AI KP 主持人推进剧情',
        search: 'kp 主持人 ai 推进',
      });
    }
    for (const npc of currentRoomData.npcs || []) {
      if (Number(npc.enabled) === 0 || npc.trigger_mode === 'off') continue;
      candidates.push({
        icon: '🤖',
        insert: npc.name,
        desc: `${npc.role || 'NPC'} · ${npc.trigger_mode === 'auto' ? '自动接话' : '仅@点名'}`,
        search: `${npc.name} ${npc.role || ''} ${npc.keywords || ''}`.toLowerCase(),
      });
    }

    mentionItems = query
      ? candidates.filter((c) => c.insert.toLowerCase().includes(query) || c.search.includes(query))
      : candidates;
    mentionIndex = 0;
    renderMentionMenu();
  };

  $('#trpgMsgInput')?.addEventListener('input', updateMentionSuggestions);
  $('#trpgMsgInput')?.addEventListener('click', updateMentionSuggestions);
  $('#trpgMsgInput')?.addEventListener('keydown', (e) => {
    if (!mentionOpen || !mentionItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      mentionIndex = (mentionIndex + 1) % mentionItems.length;
      renderMentionMenu();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      mentionIndex = (mentionIndex - 1 + mentionItems.length) % mentionItems.length;
      renderMentionMenu();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      applyMentionSelection(mentionItems[mentionIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMentionMenu();
    }
  });

  $('#trpgMentionMenu')?.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-mention-idx]');
    if (!btn) return;
    e.preventDefault();
    applyMentionSelection(mentionItems[Number(btn.dataset.mentionIdx)]);
  });

  document.addEventListener('click', (e) => {
    if (mentionOpen && !e.target.closest('.trpg-msg-form-rel')) {
      closeMentionMenu();
    }
  });

  // ==================== AI NPC 管理（创建 / 编辑 / 一键生成 / 切换 / 删除） ====================
  const syncNpcModalControls = () => {
    $$('#npcColorSwatches [data-npc-color]').forEach((b) =>
      b.classList.toggle('active', b.dataset.npcColor.toLowerCase() === selectedNpcColor.toLowerCase())
    );
    $$('#npcModeSeg [data-npc-mode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.npcMode === selectedNpcMode)
    );
  };

  const openNpcEditor = (npc = null) => {
    if (!getUser()) return promptLogin();
    if (!currentRoomId) return;
    editingNpcId = npc ? npc.id : null;
    $('#npcModalHeading').textContent = npc ? `✎ 编辑 AI NPC · ${npc.name}` : '🤖 添加 AI NPC 角色';
    $('#npcSubmitBtn').textContent = npc ? '保存 NPC 修改' : '创建并加入桌面';
    $('#npcName').value = npc?.name || '';
    $('#npcRole').value = npc?.role || '';
    $('#npcCooldown').value = npc?.cooldown_sec ?? 15;
    $('#npcKeywords').value = npc?.keywords || '';
    $('#npcPersonality').value = npc?.personality || '';
    $('#npcPublicBio').value = npc?.public_bio || '';
    $('#npcSecretInfo').value = npc?.secret_info || '';
    selectedNpcColor = npc?.avatar_color || '#b26bff';
    selectedNpcMode = npc?.trigger_mode || 'mention';
    syncNpcModalControls();
    setNotice('#npcNotice', '');
    openModal('npcModal');
  };

  $('#openNpcModalBtn')?.addEventListener('click', () => openNpcEditor(null));

  $('#npcColorSwatches')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-npc-color]');
    if (!b) return;
    selectedNpcColor = b.dataset.npcColor;
    syncNpcModalControls();
  });

  $('#npcModeSeg')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-npc-mode]');
    if (!b) return;
    selectedNpcMode = b.dataset.npcMode;
    syncNpcModalControls();
  });

  $('#npcForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentRoomId) return;
    const payload = {
      name: $('#npcName').value.trim(),
      role: $('#npcRole').value.trim(),
      avatar_color: selectedNpcColor,
      cooldown_sec: Number($('#npcCooldown').value) || 15,
      trigger_mode: selectedNpcMode,
      keywords: $('#npcKeywords').value.trim(),
      personality: $('#npcPersonality').value.trim(),
      public_bio: $('#npcPublicBio').value.trim(),
      secret_info: $('#npcSecretInfo').value.trim(),
      enabled: selectedNpcMode === 'off' ? 0 : 1,
    };
    try {
      if (editingNpcId) {
        await api(`/api/trpg/rooms/${currentRoomId}/npcs/${editingNpcId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('✅ NPC 档案已更新', 'ok');
      } else {
        await api(`/api/trpg/rooms/${currentRoomId}/npcs`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('🤖 新 NPC 已入场', 'ok');
      }
      closeModal('npcModal');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#npcNotice', err.message, 'err');
    }
  });

  $('#generateNpcsBtn')?.addEventListener('click', async () => {
    if (!getUser()) return promptLogin();
    if (!currentRoomId) return;
    const btn = $('#generateNpcsBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '✨ 生成中…';
    }
    try {
      const res = await api(`/api/trpg/rooms/${currentRoomId}/npcs/generate`, { method: 'POST' });
      showToast(`✨ 已生成 ${res?.npcs?.length || 3} 位剧本 NPC！`, 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '✨ AI 生成';
      }
    }
  });

  $('#roomNpcsList')?.addEventListener('click', async (e) => {
    const mentionBtn = e.target.closest('[data-mention-npc]');
    if (mentionBtn) {
      const name = mentionBtn.dataset.mentionNpc;
      const input = $('#trpgMsgInput');
      if (input && name) {
        const prefix = `@${name} `;
        input.value = input.value.trim() ? `${prefix}${input.value}` : prefix;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit-npc]');
    if (editBtn) {
      const npc = (currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(editBtn.dataset.editNpc));
      if (npc) openNpcEditor(npc);
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-npc]');
    if (toggleBtn && currentRoomId) {
      const npc = (currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(toggleBtn.dataset.toggleNpc));
      if (!npc) return;
      const currentlyOff = Number(npc.enabled) === 0 || npc.trigger_mode === 'off';
      const nextPayload = currentlyOff
        ? { enabled: 1, trigger_mode: npc.trigger_mode === 'off' ? 'mention' : npc.trigger_mode }
        : { enabled: 0, trigger_mode: 'off' };
      try {
        await api(`/api/trpg/rooms/${currentRoomId}/npcs/${npc.id}`, {
          method: 'PUT',
          body: JSON.stringify(nextPayload),
        });
        showToast(currentlyOff ? `▶ ${npc.name} 已回到桌面` : `💤 ${npc.name} 已暂离`, 'ok');
        await syncRoomStateOnly(getUser);
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const delBtn = e.target.closest('[data-del-npc]');
    if (delBtn && currentRoomId) {
      const npc = (currentRoomData?.npcs || []).find((n) => Number(n.id) === Number(delBtn.dataset.delNpc));
      if (!npc) return;
      if (!confirm(`确定移除 AI NPC「${npc.name}」吗？（其历史发言日志仍会保留）`)) return;
      try {
        await api(`/api/trpg/rooms/${currentRoomId}/npcs/${npc.id}`, { method: 'DELETE' });
        showToast(`🗑 已移除 NPC「${npc.name}」`, 'ok');
        await syncRoomStateOnly(getUser);
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  // ==================== 房主专用：AI KP 设定与素材库弹窗 ====================
  const switchKpConfigTab = (tab) => {
    $$('#aiKpConfigTabs [data-kp-cfg-tab]').forEach((b) =>
      b.classList.toggle('active', b.dataset.kpCfgTab === tab)
    );
    const sPane = $('#kpCfgPane-settings');
    const aPane = $('#kpCfgPane-assets');
    if (sPane) sPane.style.display = tab === 'settings' ? 'block' : 'none';
    if (aPane) aPane.style.display = tab === 'assets' ? 'block' : 'none';
    if (tab === 'assets') {
      loadStationGalleryImages();
      renderAssetsGrid(currentRoomData?.assets || [], Boolean(currentRoomData?.isHost), getUser());
    }
  };

  const openAiKpConfigModal = (initialTab = 'settings') => {
    $('#roomMoreDropdown')?.classList.remove('open');
    if (!currentRoomData?.isHost) {
      showToast('仅房主可修改 AI KP 设定与素材库', 'err');
      return;
    }
    const r = currentRoomData.room || {};
    if ($('#cfgAiKpEnabled')) $('#cfgAiKpEnabled').checked = Number(r.ai_kp_enabled ?? 1) === 1;
    if ($('#cfgAiKpAllowAct')) $('#cfgAiKpAllowAct').checked = Number(r.ai_kp_allow_act ?? 0) === 1;
    selectedCfgKpMode = r.ai_kp_mode === 'hybrid' ? 'hybrid' : 'manual';
    $$('#cfgAiKpModeSeg [data-cfg-kp-mode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.cfgKpMode === selectedCfgKpMode)
    );
    if ($('#cfgAiKpPersona')) $('#cfgAiKpPersona').value = r.ai_kp_persona || '';
    if ($('#cfgAiKpOutline')) $('#cfgAiKpOutline').value = r.ai_kp_outline || '';
    setNotice('#aiKpSettingsNotice', '');
    setNotice('#trpgAssetNotice', '');
    pendingAssetImgData = '';
    if ($('#assetFile')) $('#assetFile').value = '';
    switchKpConfigTab(initialTab);
    openModal('aiKpConfigModal');
  };

  $('#openAiKpConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));
  $('#roomMenuAiConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));
  $('#paneAiConfigBtn')?.addEventListener('click', () => openAiKpConfigModal('settings'));

  $('#aiKpConfigTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kp-cfg-tab]');
    if (btn) switchKpConfigTab(btn.dataset.kpCfgTab);
  });

  $('#cfgAiKpModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cfg-kp-mode]');
    if (!btn) return;
    selectedCfgKpMode = btn.dataset.cfgKpMode;
    $$('#cfgAiKpModeSeg [data-cfg-kp-mode]').forEach((b) => b.classList.toggle('active', b === btn));
  });

  $('#cfgPersonaPresets')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-persona-preset]');
    if (!btn) return;
    if ($('#cfgAiKpPersona')) $('#cfgAiKpPersona').value = btn.dataset.personaPreset || '';
  });

  $('#aiKpSettingsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/ai/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          ai_kp_enabled: $('#cfgAiKpEnabled')?.checked,
          ai_kp_allow_act: $('#cfgAiKpAllowAct')?.checked,
          ai_kp_mode: selectedCfgKpMode,
          ai_kp_persona: $('#cfgAiKpPersona')?.value || '',
          ai_kp_outline: $('#cfgAiKpOutline')?.value || '',
        }),
      });
      setNotice('#aiKpSettingsNotice', '');
      showToast('✅ AI KP 设定已保存', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#aiKpSettingsNotice', err.message, 'err');
    }
  });

  $('#loadStationGalleryBtn')?.addEventListener('click', () => {
    loadStationGalleryImages();
    showToast('已刷新站内图片列表', 'ok');
  });

  $('#trpgStationImagePicker')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-station-idx]');
    if (!btn) return;
    const items = [...BUILTIN_STATION_IMAGES, ...stationGalleryItems];
    const picked = items[Number(btn.dataset.pickStationIdx)];
    if (!picked) return;
    pendingAssetImgData = '';
    if ($('#assetFile')) $('#assetFile').value = '';
    if ($('#assetRefUrl')) $('#assetRefUrl').value = picked.url;
    if ($('#assetTitle') && !$('#assetTitle').value.trim()) $('#assetTitle').value = picked.title;
    if ($('#assetDesc') && !$('#assetDesc').value.trim()) $('#assetDesc').value = picked.desc;
    $$('#trpgStationImagePicker .trpg-station-item').forEach((el) => el.classList.toggle('active', el === btn));
  });

  $('#assetFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      pendingAssetImgData = await readFileAsDataUrl(file);
      if ($('#assetRefUrl')) $('#assetRefUrl').value = '';
      showToast('📷 本地素材已就绪（已剥离 EXIF）', 'ok');
    } catch (err) {
      showToast(err.message || '图片读取失败', 'err');
    }
  });

  $('#trpgAssetForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentRoomId) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/assets`, {
        method: 'POST',
        body: JSON.stringify({
          kind: $('#assetKind')?.value || 'scene',
          title: $('#assetTitle')?.value.trim() || '',
          description: $('#assetDesc')?.value.trim() || '',
          imageData: pendingAssetImgData,
          image_url: pendingAssetImgData ? '' : ($('#assetRefUrl')?.value || '').trim(),
        }),
      });
      pendingAssetImgData = '';
      if ($('#assetFile')) $('#assetFile').value = '';
      if ($('#assetRefUrl')) $('#assetRefUrl').value = '';
      if ($('#assetTitle')) $('#assetTitle').value = '';
      if ($('#assetDesc')) $('#assetDesc').value = '';
      setNotice('#trpgAssetNotice', '');
      showToast('🖼 已添加到房间素材库', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      setNotice('#trpgAssetNotice', err.message, 'err');
    }
  });

  $('#trpgAssetsGrid')?.addEventListener('click', async (e) => {
    const lbBtn = e.target.closest('[data-open-lb]');
    if (lbBtn) {
      openTrpgLightbox(lbBtn.dataset.openLb, lbBtn.dataset.lbCaption || '房间素材预览');
      return;
    }
    const delBtn = e.target.closest('[data-del-asset]');
    if (!delBtn || !currentRoomId) return;
    if (!confirm('确定从房间素材库移除这张图片吗？')) return;
    try {
      await api(`/api/trpg/rooms/${currentRoomId}/assets/${delBtn.dataset.delAsset}`, { method: 'DELETE' });
      showToast('🗑 素材已移除', 'ok');
      await syncRoomStateOnly(getUser);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  // IC | OOC | KP 分段按钮 & 密语紫框（评审 3.5 #15）
  $$('[data-msg-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMsgType = btn.dataset.msgMode;
      $$('[data-msg-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  $('#trpgWhisperTarget').addEventListener('change', (e) => {
    $('#trpgComposerWrap')?.classList.toggle('whisper-mode', e.target.value !== 'all');
  });

  $('#trpgMsgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    closeMentionMenu();
    if (!getUser()) return promptLogin();
    const content = $('#trpgMsgInput').value.trim();
    if (!content) return;
    try {
      const { log } = await api(`/api/trpg/rooms/${currentRoomId}/logs`, {
        method: 'POST',
        body: JSON.stringify({
          msg_type: selectedMsgType,
          target: $('#trpgWhisperTarget').value,
          content,
        }),
      });
      $('#trpgMsgInput').value = '';
      appendLogs([log], false);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}
