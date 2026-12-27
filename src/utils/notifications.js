/**
 * 站内通知中心核心服务（持久化 + 每用户最多 200 条 + SSE 实时单播，每用户最多 3 条连接）
 * 隐私铁律：仅向目标 user_id 推送，密语/私密线索正文绝不写入通知。
 */

export const MAX_NOTIFICATIONS_PER_USER = 200;
export const MAX_SSE_CONNS_PER_USER = 3;

// Map<userId, Set<http.ServerResponse>>
const userStreams = new Map();

function sanitizeLink(raw) {
  const s = String(raw || '').trim().slice(0, 200);
  if (!s) return '';
  if (s.startsWith('#') || (s.startsWith('/') && !s.startsWith('//'))) {
    return s;
  }
  return '';
}

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function sendSseEvent(res, event, data, id = null) {
  if (!res || res.writableEnded) return;
  try {
    if (id !== null && id !== undefined) {
      res.write(`id: ${id}\n`);
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // 忽略已断开连接
  }
}

export function formatNotificationRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    kind: String(row.kind || ''),
    title: String(row.title || ''),
    body: String(row.body || ''),
    link: String(row.link || ''),
    payload: safeJsonParse(row.payload_json, {}),
    read_at: row.read_at || null,
    created_at: row.created_at,
  };
}

export function getUnreadCount(db, userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return 0;
  return (
    db
      .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(uid)?.c || 0
  );
}

export function registerNotificationStream(userId, res) {
  const uid = Number(userId);
  let set = userStreams.get(uid);
  if (!set) {
    set = new Set();
    userStreams.set(uid, set);
  }
  // 清理已关闭的僵尸连接
  for (const existing of Array.from(set)) {
    if (existing.writableEnded || existing.destroyed) {
      set.delete(existing);
    }
  }
  if (set.size >= MAX_SSE_CONNS_PER_USER) {
    return { ok: false, activeCount: set.size };
  }
  set.add(res);
  return {
    ok: true,
    activeCount: set.size,
    unregister() {
      const s = userStreams.get(uid);
      if (!s) return;
      s.delete(res);
      if (s.size === 0) {
        userStreams.delete(uid);
      }
    },
  };
}

export function broadcastUnreadCount(userId, unreadCount) {
  const set = userStreams.get(Number(userId));
  if (!set || set.size === 0) return;
  for (const res of Array.from(set)) {
    sendSseEvent(res, 'unread', { unreadCount: Number(unreadCount || 0) });
  }
}

/**
 * 写入并实时推送一条站内通知（仅推给目标 userId；自动裁剪保留最近 200 条）
 */
export function notifyUser(db, { userId, kind, title, body = '', link = '', payload = {} } = {}) {
  const uid = Number(userId);
  if (!db || !Number.isInteger(uid) || uid <= 0) return null;

  const cleanKind = String(kind || 'system').trim().slice(0, 40) || 'system';
  const cleanTitle = String(title || '').trim().slice(0, 100);
  if (!cleanTitle) return null;
  const cleanBody = String(body || '').trim().slice(0, 240);
  const cleanLink = sanitizeLink(link);
  let payloadJson = '{}';
  try {
    payloadJson = JSON.stringify(payload && typeof payload === 'object' ? payload : {}).slice(0, 1000);
  } catch {
    payloadJson = '{}';
  }

  const info = db
    .prepare(
      `INSERT INTO notifications (user_id, kind, title, body, link, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(uid, cleanKind, cleanTitle, cleanBody, cleanLink, payloadJson);

  // 每用户仅保留最近 200 条
  db.prepare(
    `DELETE FROM notifications
     WHERE user_id = ?
       AND id NOT IN (
         SELECT id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?
       )`
  ).run(uid, uid, MAX_NOTIFICATIONS_PER_USER);

  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  const notification = formatNotificationRow(row);
  const unreadCount = getUnreadCount(db, uid);

  const set = userStreams.get(uid);
  if (set && set.size > 0) {
    for (const res of Array.from(set)) {
      sendSseEvent(res, 'notification', { notification, unreadCount }, notification.id);
    }
  }

  return notification;
}
