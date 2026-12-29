/* ==========================================================================
   NEON RETRO POD // 服务端房间 REST & SSE 信令客户端
   ========================================================================== */

import { api } from '../../api.js';
import { rst } from './state.js';

export async function fetchRetroIceConfig() {
  return api('/api/arcade/retro/ice-config');
}

export async function fetchPublicRetroRooms() {
  try {
    const res = await api('/api/arcade/retro/rooms');
    return res.rooms || [];
  } catch {
    return [];
  }
}

export async function createRetroRoom({
  platform = 'nes',
  maxPlayers = 2,
  fourScore = false,
  syncMode = 'stream',
  inputDelay = 3,
  catalogId = '',
  isPrivate = false,
  romMeta = null,
} = {}) {
  return api('/api/arcade/retro/rooms', {
    method: 'POST',
    body: JSON.stringify({
      platform,
      maxPlayers,
      fourScore: Boolean(fourScore),
      syncMode,
      inputDelay,
      catalogId,
      isPrivate: Boolean(isPrivate),
      romMeta: romMeta || null,
    }),
  });
}

export async function getRetroRoom(code) {
  return api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}`);
}

export async function joinRetroRoom(code) {
  return api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: '{}',
  });
}

export async function leaveRetroRoomApi(code) {
  return api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}/leave`, {
    method: 'POST',
    body: '{}',
  });
}

export async function updateRetroRoomMeta(code, patch) {
  return api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}/meta`, {
    method: 'PATCH',
    body: JSON.stringify(patch || {}),
  });
}

export async function sendRetroSignalApi(code, { toSeat, kind, payload }) {
  return api(`/api/arcade/retro/rooms/${encodeURIComponent(code)}/signal`, {
    method: 'POST',
    body: JSON.stringify({ toSeat, kind, payload }),
  });
}

export async function createRetroGuestSession(nickname) {
  return api('/api/auth/guest', {
    method: 'POST',
    body: JSON.stringify({ nickname }),
  });
}

export function disconnectRetroStream() {
  if (rst.sseReconnectTimer) {
    clearTimeout(rst.sseReconnectTimer);
    rst.sseReconnectTimer = null;
  }
  if (rst.sse) {
    try {
      rst.sse.close();
    } catch {
      // ignore
    }
    rst.sse = null;
  }
  rst.sseDisconnected = false;
}

export function connectRetroStream(code, handlers = {}) {
  disconnectRetroStream();
  if (!code) return null;

  const url = `/api/arcade/retro/rooms/${encodeURIComponent(code)}/stream`;
  const es = new EventSource(url, { withCredentials: true });
  rst.sse = es;

  es.onopen = () => {
    const wasDisconnected = rst.sseDisconnected;
    rst.sseDisconnected = false;
    handlers.onOpen?.(wasDisconnected);
  };

  es.addEventListener('room_state', (e) => {
    try {
      const data = JSON.parse(e.data);
      handlers.onRoomState?.(data);
    } catch {
      // ignore parse error
    }
  });

  es.addEventListener('rtc_signal', (e) => {
    try {
      const data = JSON.parse(e.data);
      handlers.onSignal?.(data);
    } catch {
      // ignore
    }
  });

  es.addEventListener('room_closed', (e) => {
    try {
      const data = JSON.parse(e.data);
      disconnectRetroStream();
      handlers.onRoomClosed?.(data);
    } catch {
      disconnectRetroStream();
      handlers.onRoomClosed?.({ reason: 'closed' });
    }
  });

  es.onerror = () => {
    if (rst.sse !== es) return;
    rst.sseDisconnected = true;
    handlers.onDisconnect?.();
  };

  return es;
}
