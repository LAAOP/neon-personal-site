import { $, $$, escapeHtml, timeTagHtml } from '../../api.js';
import { syncSceneWithActivity, triggerGlitchFlash } from '../fx.js';
import {
  st,
  SCENE_MOOD_LABELS,
  BUILTIN_STATION_IMAGES,
  safeParseMeta,
  isSafeImagePath,
  stopCinemaAutoplay,
  prefersReducedMotionOrLowFx,
  getFilteredPresets,
} from './state.js';

export function renderAiTypingStatus(aiState) {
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

export function renderSceneStage(room, animateTransition = false) {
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
  stage.classList.toggle('is-collapsed', st.sceneCollapsed);

  if (thumbBtn && thumbImg) {
    if (sceneImg && !st.sceneCollapsed) {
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
  textEl.style.display = st.sceneCollapsed ? 'none' : 'block';

  if (toggleBtn) {
    if (hasScene) {
      toggleBtn.textContent = st.sceneCollapsed ? '展开场景 ▼' : '收起场景 ▲';
    } else {
      toggleBtn.textContent = st.sceneCollapsed ? '展开导言 ▼' : '收起导言 ▲';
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

export function renderAiTopbarState(room, isHost) {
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

export function startCinemaAutoplay() {
  stopCinemaAutoplay();
  const list = getFilteredPresets();
  if (list.length <= 1 || st.cinemaPaused || st.currentRoomId || prefersReducedMotionOrLowFx()) {
    return;
  }
  st.cinemaTimer = setInterval(() => {
    const viewEl = $('#view-trpg');
    if (st.cinemaPaused || st.currentRoomId || !viewEl?.classList.contains('active') || document.hidden) {
      return;
    }
    const items = getFilteredPresets();
    if (items.length <= 1) return;
    st.activePresetIndex = (st.activePresetIndex + 1) % items.length;
    renderPresetCards(false);
  }, 7000);
}

export function updateLobbyTelemetry() {
  const el = $('#trpgLobbyTelemetry');
  if (!el) return;
  const totalOnline = st.cachedRooms.reduce((sum, r) => sum + Number(r.online_count || 0), 0);
  el.textContent = `${st.cachedPresets.length} 部精选剧本 · ${st.cachedRooms.length} 场战局${totalOnline > 0 ? ` · 🟢 ${totalOnline} 人在线` : ''}`;
}

export function renderRoomsPagination(totalFiltered) {
  const bar = $('#trpgRoomsPagination');
  if (!bar) return;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / st.lobbyRoomsPageSize));
  if (totalFiltered <= st.lobbyRoomsPageSize) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  if (st.lobbyRoomsPage > totalPages) st.lobbyRoomsPage = totalPages;
  if (st.lobbyRoomsPage < 1) st.lobbyRoomsPage = 1;

  const startIdx = (st.lobbyRoomsPage - 1) * st.lobbyRoomsPageSize + 1;
  const endIdx = Math.min(totalFiltered, st.lobbyRoomsPage * st.lobbyRoomsPageSize);
  const nums = Array.from({ length: totalPages }, (_, i) => i + 1);

  bar.style.display = 'flex';
  bar.innerHTML = `
    <div class="steam-page-summary">
      <span>显示第 <strong>${startIdx}–${endIdx}</strong> 场 · 共 <strong>${totalFiltered}</strong> 场战局</span>
    </div>
    <div class="steam-page-btns" role="navigation" aria-label="联机战局分页">
      <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-trpg-page="${st.lobbyRoomsPage - 1}" ${st.lobbyRoomsPage <= 1 ? 'disabled' : ''}>‹ 上一页</button>
      ${nums
        .map(
          (n) =>
            `<button class="btn btn-sm ${n === st.lobbyRoomsPage ? 'btn-ghost-accent active' : 'btn-ghost'} steam-page-num" type="button" data-trpg-page="${n}" ${n === st.lobbyRoomsPage ? 'aria-current="page"' : ''}>${n}</button>`
        )
        .join('')}
      <button class="btn btn-sm btn-ghost steam-page-btn" type="button" data-trpg-page="${st.lobbyRoomsPage + 1}" ${st.lobbyRoomsPage >= totalPages ? 'disabled' : ''}>下一页 ›</button>
    </div>
  `;
}

export function renderLobbyCards() {
  const grid = $('#trpgRoomsGrid');
  if (!grid) return;

  let list = st.cachedRooms;
  if (st.activeLobbyFilter === 'mine') {
    list = list.filter((r) => r.joined_by_me);
  } else if (st.activeLobbyFilter === 'recruiting') {
    list = list.filter((r) => r.player_count < r.max_players);
  }
  if (st.lobbyRoomsSearch) {
    const q = st.lobbyRoomsSearch.toLowerCase();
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
        <p>${st.lobbyRoomsSearch || st.activeLobbyFilter !== 'all' ? '当前筛选下暂无进行中的联机战局，可以切换筛选或点上方精选剧本秒开一局。' : '大厅暂时空置，点上方精选剧本或「一分钟定制原创剧本」开启第一场推演吧！'}</p>
      </div>
    `;
    return;
  }

  const totalPages = Math.max(1, Math.ceil(list.length / st.lobbyRoomsPageSize));
  if (st.lobbyRoomsPage > totalPages) st.lobbyRoomsPage = totalPages;
  if (st.lobbyRoomsPage < 1) st.lobbyRoomsPage = 1;
  const start = (st.lobbyRoomsPage - 1) * st.lobbyRoomsPageSize;
  const pageList = list.slice(start, start + st.lobbyRoomsPageSize);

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

export function renderPresetCards(restartTimer = true) {
  const section = $('#trpgPresetsSection');
  const showcase = $('#trpgCinemaShowcase');
  const shelf = $('#trpgPresetsGrid');
  if (!section || !showcase || !shelf) return;

  if (!st.cachedPresets.length) {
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

  if (st.activePresetIndex < 0 || st.activePresetIndex >= list.length) {
    st.activePresetIndex = 0;
  }

  const p = list[st.activePresetIndex];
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
          <span class="arcade-rank-pill">🎬 主打剧目 #${st.activePresetIndex + 1}</span>
          <span class="badge ${catBadgeCls}">${catLabel}</span>
          <span class="trpg-cinema-counter">${String(st.activePresetIndex + 1).padStart(2, '0')} / ${String(list.length).padStart(2, '0')}</span>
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
      const act = idx === st.activePresetIndex;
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

export function renderActs(room, isHost) {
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

export function renderLogMetaHtml(log) {
  const meta = safeParseMeta(log.meta_json);
  if (!meta) return '';

  const parts = [];
  const isHost = Boolean(st.currentRoomData?.isHost);
  const currentAct = Number(st.currentRoomData?.room?.current_act || 1);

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

export function appendLogs(logs, reset = false) {
  const box = $('#trpgLogBox');
  if (reset) {
    box.innerHTML = '';
    st.cachedLogs = [];
    st.seenLogIds = new Set();
    st.lastLogId = 0;
  }
  const freshLogs = (logs || []).filter((l) => {
    if (st.seenLogIds.has(l.id)) return false;
    st.seenLogIds.add(l.id);
    return true;
  });
  if (!freshLogs.length) return;

  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 70;
  const npcList = st.currentRoomData?.npcs || [];

  const html = freshLogs
    .map((l) => {
      if (l.id > st.lastLogId) st.lastLogId = l.id;
      st.cachedLogs.push(l);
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

export function syncWhisperAndSkillOptions(characters, user) {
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
    const skills = st.myCharacter?.skills || {};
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

export function renderAiPane(data, user) {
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

export function renderAssetsGrid(assets = [], isHost = false, user = null) {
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

export function renderStationImagePicker() {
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

export function renderRoomSide(data, user) {
  const { characters, clues, polls, isHost, room, assets } = data;
  st.onlineUserSet = new Set(data.onlineUserIds || []);
  st.myCharacter = user ? characters.find((c) => c.user_id === user.id) || null : null;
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
  const joinCta = !st.myCharacter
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
          const isOnline = st.onlineUserSet.has(c.user_id);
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
  const filteredClues = st.activeClueCat
    ? (clues || []).filter((cl) => (cl.category || '物证') === st.activeClueCat)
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
