import { api } from '../api.js';

const IDB_NAME = 'neon_offline_db';
const IDB_VERSION = 1;
const STORE_NAME = 'spark_queue';
const FALLBACK_LS_KEY = 'neon_spark_queue_fallback_v1';

let dbPromise = null;
let syncInFlight = null;

export function generateSparkClientId() {
  const ts = Date.now().toString(36);
  let rand = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      rand = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    } else if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const arr = new Uint8Array(8);
      crypto.getRandomValues(arr);
      rand = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  if (!rand) {
    rand = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
  }
  return `spk_${ts}_${rand}`.slice(0, 60);
}

export function isNetworkOfflineError(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err) return false;
  if (typeof err.status === 'number' && err.status > 0) return false;
  const msg = String(err.message || '');
  return (
    err.name === 'TypeError' ||
    /failed to fetch|networkerror|load failed|network request failed|offline|网络连接异常/i.test(msg)
  );
}

function openQueueDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'client_id' });
          store.createIndex('user_id', 'user_id', { unique: false });
          store.createIndex('created_at', 'created_at', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function readFallbackList() {
  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFallbackList(list) {
  try {
    localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(list));
  } catch {
    // ignore quota error
  }
}

function emitQueueChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('neon:spark-queue-changed'));
  }
}

async function putRecord(record) {
  const db = await openQueueDb();
  if (!db) {
    const list = readFallbackList().filter((it) => it.client_id !== record.client_id);
    list.push(record);
    writeFallbackList(list);
    return record;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('写入本地离线队列失败'));
  });
}

async function getAllRecords() {
  const db = await openQueueDb();
  if (!db) return readFallbackList();
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => resolve([]);
  });
}

async function deleteRecord(clientId) {
  const db = await openQueueDb();
  if (!db) {
    writeFallbackList(readFallbackList().filter((it) => it.client_id !== clientId));
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(clientId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function enqueueOfflineSpark({
  client_id,
  user_id,
  content,
  color = 'cyan',
  imageData = '',
}) {
  const cleanContent = String(content || '').trim();
  if (!cleanContent) {
    throw new Error('灵感内容不能为空');
  }
  const nowStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const record = {
    client_id: client_id || generateSparkClientId(),
    user_id: Number(user_id || 0),
    content: cleanContent,
    color: String(color || 'cyan'),
    imageData: String(imageData || ''),
    created_at: nowStr,
    created_ms: Date.now(),
    status: 'pending',
    last_error: '',
    retry_count: 0,
  };
  await putRecord(record);
  emitQueueChanged();
  return record;
}

export async function listQueuedSparks(userId) {
  const uid = Number(userId || 0);
  if (!uid) return [];
  const all = await getAllRecords();
  return all
    .filter((item) => Number(item.user_id) === uid)
    .sort((a, b) => Number(b.created_ms || 0) - Number(a.created_ms || 0));
}

export async function removeQueuedSpark(clientId) {
  if (!clientId) return;
  await deleteRecord(clientId);
  emitQueueChanged();
}

export async function submitSparkWithOfflineFallback({
  user,
  content,
  color = 'cyan',
  imageData = '',
  existingClientId = '',
}) {
  const cleanContent = String(content || '').trim();
  if (!cleanContent) {
    throw new Error('灵感内容不能为空');
  }
  const client_id = existingClientId || generateSparkClientId();
  const uid = Number(user?.id || 0);

  if (uid > 0 && typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queuedItem = await enqueueOfflineSpark({
      client_id,
      user_id: uid,
      content: cleanContent,
      color,
      imageData,
    });
    return { queued: true, item: queuedItem };
  }

  try {
    const res = await api('/api/sparks', {
      method: 'POST',
      body: JSON.stringify({
        content: cleanContent,
        color,
        imageData,
        client_id,
      }),
    });
    return {
      queued: false,
      spark: res.spark,
      deduplicated: Boolean(res.deduplicated),
    };
  } catch (err) {
    if (uid > 0 && isNetworkOfflineError(err)) {
      const queuedItem = await enqueueOfflineSpark({
        client_id,
        user_id: uid,
        content: cleanContent,
        color,
        imageData,
      });
      return { queued: true, item: queuedItem };
    }
    throw err;
  }
}

export async function syncOfflineSparks(getUser, { clientId = '' } = {}) {
  const user = typeof getUser === 'function' ? getUser() : null;
  if (!user?.id) return { syncedCount: 0, failedCount: 0, remaining: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const pending = await listQueuedSparks(user.id);
    return { syncedCount: 0, failedCount: 0, remaining: pending.length };
  }

  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const uid = Number(user.id);
    const all = await getAllRecords();
    const targets = all
      .filter((item) => Number(item.user_id) === uid && (!clientId || item.client_id === clientId))
      .sort((a, b) => Number(a.created_ms || 0) - Number(b.created_ms || 0));

    if (!targets.length) {
      return { syncedCount: 0, failedCount: 0, remaining: 0 };
    }

    let syncedCount = 0;
    let failedCount = 0;

    for (const item of targets) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
      try {
        await api('/api/sparks', {
          method: 'POST',
          body: JSON.stringify({
            content: item.content,
            color: item.color || 'cyan',
            imageData: item.imageData || '',
            client_id: item.client_id,
          }),
        });
        await deleteRecord(item.client_id);
        syncedCount += 1;
      } catch (err) {
        // 登录态过期时暂不标红失败，等待用户重新登录后再补交
        if (err?.status === 401) {
          break;
        }
        failedCount += 1;
        await putRecord({
          ...item,
          status: 'failed',
          last_error: String(err?.message || '同步失败，请稍后重试').slice(0, 160),
          retry_count: Number(item.retry_count || 0) + 1,
        });
        // 网络再次断开时中断本轮循环
        if (isNetworkOfflineError(err)) break;
      }
    }

    const remainingList = await listQueuedSparks(uid);
    emitQueueChanged();
    if (syncedCount > 0 && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('neon:sparks-synced', {
          detail: { syncedCount, failedCount, remaining: remainingList.length },
        })
      );
    }
    return { syncedCount, failedCount, remaining: remainingList.length };
  })();

  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}
