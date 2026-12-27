import { $, $$, api, showToast } from '../../api.js';
import { syncSceneWithActivity } from '../fx.js';
import { st, isSafeImagePath, stopCinemaAutoplay, syncLeftTabsUI } from './state.js';
import {
  renderAiTypingStatus,
  renderSceneStage,
  renderAiTopbarState,
  renderLobbyCards,
  renderPresetCards,
  renderActs,
  appendLogs,
  renderStationImagePicker,
  renderRoomSide,
} from './render.js';

export function closeRoomStream() {
  if (st.roomEventSource) {
    st.roomEventSource.close();
    st.roomEventSource = null;
  }
  const banner = $('#trpgStreamBanner');
  if (banner) banner.style.display = 'none';
  renderAiTypingStatus({ busy: false });
}

export async function loadTrpgLobby() {
  closeRoomStream();
  stopCinemaAutoplay();
  st.currentRoomId = null;
  st.currentRoomData = null;
  $('#trpgLobby').style.display = 'block';
  $('#trpgRoomView').style.display = 'none';

  const [roomsRes, presetsRes] = await Promise.all([
    api('/api/trpg/rooms'),
    api('/api/trpg/presets').catch(() => ({ presets: [] })),
  ]);
  st.cachedRooms = roomsRes.rooms || [];
  st.cachedPresets = presetsRes.presets || [];
  renderPresetCards(true);
  renderLobbyCards();
}

export async function loadStationGalleryImages() {
  try {
    const res = await api('/api/works?kind=image&limit=18');
    const items = Array.isArray(res?.items) ? res.items : [];
    st.stationGalleryItems = items
      .filter((w) => isSafeImagePath(w.cover_url))
      .map((w) => ({
        title: String(w.title || '作品图像').slice(0, 40),
        url: w.cover_url,
        desc: String(w.summary || '').slice(0, 140),
      }));
  } catch {
    st.stationGalleryItems = [];
  }
  renderStationImagePicker();
}

export async function syncRoomStateOnly(getUser, options = {}) {
  if (!st.currentRoomId) return;
  const fresh = await api(`/api/trpg/rooms/${st.currentRoomId}?after=${st.lastLogId}`);
  st.currentRoomData = fresh;
  renderActs(fresh.room, fresh.isHost);
  renderSceneStage(fresh.room, Boolean(options.animateScene));
  renderAiTypingStatus(fresh.aiState);
  renderRoomSide(fresh, getUser());
  appendLogs(fresh.logs, false);
}

export function connectRoomSse(roomId, getUser) {
  closeRoomStream();
  const banner = $('#trpgStreamBanner');
  const es = new EventSource(`/api/trpg/rooms/${roomId}/stream?after=${st.lastLogId}`);
  st.roomEventSource = es;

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
        st.activeLeftTab = 'polls';
        syncLeftTabsUI();
      }
      syncRoomStateOnly(getUser, { animateScene: payload.reason === 'scene' }).catch(() => {});
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    if (banner && st.currentRoomId === roomId) {
      banner.style.display = 'block';
    }
  };
}

export async function enterRoomById(roomId, getUser) {
  closeRoomStream();
  stopCinemaAutoplay();
  st.currentRoomId = roomId;
  st.activeClueCat = '';
  st.activeLeftTab = 'chars';
  st.sceneCollapsed = false;
  syncLeftTabsUI();
  $$('#clueCatFilter button').forEach((b) => b.classList.toggle('active', b.dataset.clueCat === ''));

  $('#trpgLobby').style.display = 'none';
  $('#trpgRoomView').style.display = 'flex';

  const user = getUser();
  const data = await api(`/api/trpg/rooms/${roomId}`);
  st.currentRoomData = data;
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
