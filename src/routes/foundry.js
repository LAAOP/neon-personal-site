import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAdmin } from '../middleware/auth.js';
import { checkIpRateLimit, getClientIp } from '../utils/security.js';
import {
  FOUNDRY_KINDS,
  FOUNDRY_KIND_SET,
  validateFoundryDraftItem,
  validatePayloadByKind,
} from '../utils/foundrySchemas.js';
import { publishFoundryDraft } from '../utils/foundryPublishers.js';

const router = Router();

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_MIN = 60;
const AUTH_FAIL_MAX_PER_MIN = 30;

const tokenRateMap = new Map();
const authFailureIpMap = new Map();

export function getConfiguredFoundryToken() {
  const token = String(process.env.FOUNDRY_TOKEN || '').trim();
  return Buffer.byteLength(token, 'utf8') >= 32 ? token : '';
}

export function foundryEnabledGuard(_req, res, next) {
  if (!getConfiguredFoundryToken()) {
    return res.status(404).json({ error: 'Foundry 功能未启用' });
  }
  return next();
}

export function foundryJsonErrorHandler(err, _req, res, next) {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: '请求体过大，单次请控制在 512 KB 以内' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: '请求体 JSON 格式无效' });
  }
  return next(err);
}

function sha256Digest(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest();
}

function requireFoundryToken(req, res, next) {
  const configured = getConfiguredFoundryToken();
  if (!configured) {
    return res.status(404).json({ error: 'Foundry 功能未启用' });
  }

  const clientIp = getClientIp(req);
  const ipCheck = checkIpRateLimitReadOnly(authFailureIpMap, clientIp, AUTH_FAIL_MAX_PER_MIN, RATE_WINDOW_MS);
  if (!ipCheck.allowed) {
    res.setHeader('Retry-After', String(ipCheck.waitSec));
    return res.status(429).json({ error: '令牌验证失败次数过多，请稍后再试' });
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const incomingToken = match ? match[1].trim() : '';

  const expectedBuf = sha256Digest(configured);
  const incomingBuf = sha256Digest(incomingToken);

  if (!incomingToken || !crypto.timingSafeEqual(expectedBuf, incomingBuf)) {
    checkIpRateLimit(authFailureIpMap, clientIp, AUTH_FAIL_MAX_PER_MIN, RATE_WINDOW_MS);
    return res.status(401).json({ error: '无效的 Foundry 访问令牌' });
  }

  // 鉴权成功后再按有效令牌指纹限流（60 次/分钟，不以无效令牌作为 Map key）
  const tokenFingerprint = expectedBuf.toString('hex');
  const now = Date.now();
  let timestamps = tokenRateMap.get(tokenFingerprint);
  if (!timestamps) {
    timestamps = [];
    if (tokenRateMap.size > 200) tokenRateMap.clear();
    tokenRateMap.set(tokenFingerprint, timestamps);
  }
  while (timestamps.length > 0 && now - timestamps[0] >= RATE_WINDOW_MS) {
    timestamps.shift();
  }
  if (timestamps.length >= RATE_MAX_PER_MIN) {
    const waitSec = Math.max(1, Math.ceil((timestamps[0] + RATE_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(waitSec));
    return res.status(429).json({
      error: `请求过于频繁，每分钟最多允许 ${RATE_MAX_PER_MIN} 次请求，请 ${waitSec} 秒后再试`,
      retryAfterSec: waitSec,
    });
  }
  timestamps.push(now);
  return next();
}

function checkIpRateLimitReadOnly(storeMap, ipKey, maxCount, windowMs) {
  const now = Date.now();
  const rec = storeMap.get(ipKey);
  if (!rec || now > rec.resetAt) return { allowed: true };
  if (rec.count >= maxCount) {
    return { allowed: false, waitSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function formatDraftRow(row) {
  if (!row) return null;
  const payload = safeJsonParse(row.payload_json, {});
  const originalPayload = row.original_payload_json ? safeJsonParse(row.original_payload_json, null) : null;
  const source = safeJsonParse(row.source_json, {});
  const scores = safeJsonParse(row.scores_json, {});
  return {
    id: Number(row.id),
    kind: row.kind,
    target: row.target || '',
    title: row.title,
    payload,
    source,
    scores,
    dedupe_key: row.dedupe_key,
    status: row.status,
    reject_reason: row.reject_reason || '',
    published_ref: row.published_ref || '',
    has_edits: Boolean(row.original_payload_json && row.payload_json !== row.original_payload_json),
    original_payload: originalPayload,
    created_at: row.created_at,
    reviewed_at: row.reviewed_at || null,
  };
}

function diffPayloadFields(origObj, currObj) {
  if (!origObj || !currObj || typeof origObj !== 'object' || typeof currObj !== 'object') {
    return [];
  }
  const keys = new Set([...Object.keys(origObj), ...Object.keys(currObj)]);
  const diffs = [];
  for (const k of keys) {
    if (JSON.stringify(origObj[k]) !== JSON.stringify(currObj[k])) {
      diffs.push({
        field: k,
        before: origObj[k] === undefined ? null : origObj[k],
        after: currObj[k] === undefined ? null : currObj[k],
      });
    }
  }
  return diffs;
}

/* ==========================================================================
   1. 机器接入接口（Token 鉴权 + 60次/分钟限流）
   ========================================================================== */
router.post('/drafts', requireFoundryToken, (req, res) => {
  const items = Array.isArray(req.body) ? req.body : req.body?.items;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: '请提供非空草稿数组 items' });
  }
  if (items.length > 50) {
    return res.status(400).json({ error: '单次批量导入最多支持 50 条草稿' });
  }

  const db = getDb();
  const findByDedupe = db.prepare('SELECT id FROM foundry_drafts WHERE dedupe_key = ? LIMIT 1');
  const insertStmt = db.prepare(
    `INSERT INTO foundry_drafts
      (kind, target, title, payload_json, original_payload_json, source_json, scores_json, dedupe_key, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
  );

  const results = [];
  let inserted = 0;
  let duplicates = 0;
  let failed = 0;

  for (let i = 0; i < items.length; i += 1) {
    let clean;
    try {
      clean = validateFoundryDraftItem(items[i]);
    } catch (err) {
      failed += 1;
      results.push({ index: i, ok: false, error: err?.message || 'Schema 校验失败' });
      continue;
    }

    const existing = findByDedupe.get(clean.dedupe_key);
    if (existing) {
      duplicates += 1;
      results.push({ index: i, ok: true, duplicate: true, id: Number(existing.id) });
      continue;
    }

    const payloadJson = JSON.stringify(clean.payload);
    const sourceJson = JSON.stringify(clean.source || {});
    const scoresJson = JSON.stringify(clean.scores || {});

    try {
      const info = insertStmt.run(
        clean.kind,
        clean.target || '',
        clean.title,
        payloadJson,
        payloadJson,
        sourceJson,
        scoresJson,
        clean.dedupe_key
      );
      inserted += 1;
      results.push({ index: i, ok: true, duplicate: false, id: Number(info.lastInsertRowid) });
    } catch (err) {
      if (String(err?.message || '').includes('UNIQUE')) {
        const dupRow = findByDedupe.get(clean.dedupe_key);
        duplicates += 1;
        results.push({ index: i, ok: true, duplicate: true, id: Number(dupRow?.id || 0) });
      } else {
        failed += 1;
        results.push({ index: i, ok: false, error: '数据库写入失败' });
      }
    }
  }

  return res.status(inserted > 0 && failed === 0 ? 201 : 200).json({
    ok: true,
    inserted,
    duplicates,
    failed,
    results,
  });
});

router.get('/feedback', requireFoundryToken, (req, res) => {
  const kind = String(req.query.kind || '').trim();
  if (kind && !FOUNDRY_KIND_SET.has(kind)) {
    return res.status(400).json({ error: '无效的 kind 参数' });
  }
  const since = String(req.query.since || '').trim().slice(0, 32);

  const db = getDb();
  const rejConds = ["status = 'rejected'"];
  const rejParams = [];
  if (kind) {
    rejConds.push('kind = ?');
    rejParams.push(kind);
  }
  if (since) {
    rejConds.push('COALESCE(reviewed_at, created_at) >= ?');
    rejParams.push(since);
  }

  const rejectedRows = db
    .prepare(
      `SELECT id, kind, title, reject_reason, source_json, reviewed_at
       FROM foundry_drafts
       WHERE ${rejConds.join(' AND ')}
       ORDER BY reviewed_at DESC, id DESC
       LIMIT 50`
    )
    .all(...rejParams);

  const rejected = rejectedRows.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    title: r.title,
    reject_reason: r.reject_reason || '',
    source: safeJsonParse(r.source_json, {}),
    reviewed_at: r.reviewed_at || null,
  }));

  const editConds = [
    "status IN ('approved', 'published')",
    "original_payload_json != ''",
    'payload_json != original_payload_json',
  ];
  const editParams = [];
  if (kind) {
    editConds.push('kind = ?');
    editParams.push(kind);
  }
  if (since) {
    editConds.push('COALESCE(reviewed_at, created_at) >= ?');
    editParams.push(since);
  }

  const editedRows = db
    .prepare(
      `SELECT id, kind, title, payload_json, original_payload_json, source_json, reviewed_at
       FROM foundry_drafts
       WHERE ${editConds.join(' AND ')}
       ORDER BY reviewed_at DESC, id DESC
       LIMIT 50`
    )
    .all(...editParams);

  const edited = editedRows.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    title: r.title,
    editedFields: diffPayloadFields(
      safeJsonParse(r.original_payload_json, {}),
      safeJsonParse(r.payload_json, {})
    ),
    source: safeJsonParse(r.source_json, {}),
    reviewed_at: r.reviewed_at || null,
  }));

  return res.json({ rejected, edited });
});

router.get('/context/:kind', requireFoundryToken, (req, res) => {
  const kind = String(req.params.kind || '').trim();
  if (!FOUNDRY_KIND_SET.has(kind)) {
    return res.status(400).json({ error: '不支持的草稿类型' });
  }

  const db = getDb();
  const dedupeRows = db
    .prepare('SELECT dedupe_key, title FROM foundry_drafts WHERE kind = ? ORDER BY id DESC LIMIT 500')
    .all(kind);

  const dedupeKeys = dedupeRows.map((r) => r.dedupe_key);
  const existingTitles = dedupeRows.slice(0, 200).map((r) => r.title);

  const extra = {};

  if (kind === 'intel_card') {
    const publicSparks = db
      .prepare(
        `SELECT s.tags, s.content
         FROM sparks s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.is_public = 1 AND s.deleted_at IS NULL AND u.role = 'admin'
         ORDER BY s.id DESC
         LIMIT 500`
      )
      .all();
    const tagCountMap = new Map();
    const recentPublicTitles = [];
    for (const s of publicSparks) {
      String(s.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .forEach((t) => tagCountMap.set(t, (tagCountMap.get(t) || 0) + 1));
      if (recentPublicTitles.length < 50) {
        const firstLine = String(s.content || '')
          .split(/\r?\n/)
          .find((l) => l.trim());
        if (firstLine) {
          recentPublicTitles.push(Array.from(firstLine.replace(/[*_`>#]/g, '').trim()).slice(0, 80).join(''));
        }
      }
    }
    extra.existingTags = Array.from(tagCountMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 100);
    extra.recentPublicTitles = recentPublicTitles;
  } else if (kind === 'oss_candidate') {
    extra.existingOssRepos = db
      .prepare('SELECT slug, name, repo_url FROM oss_projects WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 500')
      .all();
  } else if (kind === 'game_pack' || kind === 'lab_game') {
    extra.existingGameSlugs = db
      .prepare("SELECT slug, title, genre FROM games WHERE deleted_at IS NULL AND status = 'published' ORDER BY sort_order ASC, id DESC LIMIT 200")
      .all();
  } else if (kind === 'trpg_script') {
    extra.existingRoomTitles = db
      .prepare('SELECT title, room_type FROM trpg_rooms ORDER BY id DESC LIMIT 100')
      .all();
  }

  return res.json({
    kind,
    dedupeKeys,
    existingTitles,
    ...extra,
  });
});

/* ==========================================================================
   2. 站长控制台管理接口（requireAdmin）
   ========================================================================== */
function buildAdminStats(db) {
  const todayAdded = Number(
    db
      .prepare("SELECT COUNT(*) AS c FROM foundry_drafts WHERE substr(created_at, 1, 10) = date('now', '+8 hours')")
      .get()?.c || 0
  );
  const pendingCount = Number(
    db.prepare("SELECT COUNT(*) AS c FROM foundry_drafts WHERE status = 'pending'").get()?.c || 0
  );
  const totalCount = Number(db.prepare('SELECT COUNT(*) AS c FROM foundry_drafts').get()?.c || 0);

  const groupedRows = db
    .prepare('SELECT kind, status, COUNT(*) AS c FROM foundry_drafts GROUP BY kind, status')
    .all();

  const kindStatsMap = new Map();
  for (const k of FOUNDRY_KINDS) {
    kindStatsMap.set(k, {
      kind: k,
      total: 0,
      pending: 0,
      approved: 0,
      published: 0,
      rejected: 0,
      reviewed: 0,
      approvalRate: 0,
    });
  }
  for (const r of groupedRows) {
    const entry = kindStatsMap.get(r.kind);
    if (!entry) continue;
    const cnt = Number(r.c || 0);
    entry.total += cnt;
    if (r.status === 'pending') entry.pending += cnt;
    else if (r.status === 'approved') entry.approved += cnt;
    else if (r.status === 'published') entry.published += cnt;
    else if (r.status === 'rejected') entry.rejected += cnt;
  }

  let totalPassed = 0;
  let totalReviewed = 0;
  const byKind = [];
  for (const entry of kindStatsMap.values()) {
    const passed = entry.approved + entry.published;
    const reviewed = passed + entry.rejected;
    entry.reviewed = reviewed;
    entry.approvalRate = reviewed > 0 ? Math.round((passed / reviewed) * 1000) / 10 : 0;
    totalPassed += passed;
    totalReviewed += reviewed;
    byKind.push(entry);
  }
  const overallApprovalRate = totalReviewed > 0 ? Math.round((totalPassed / totalReviewed) * 1000) / 10 : 0;

  const addedRows = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS c
       FROM foundry_drafts
       WHERE substr(created_at, 1, 10) >= date('now', '+8 hours', '-6 days')
       GROUP BY day`
    )
    .all();
  const approvedRows = db
    .prepare(
      `SELECT substr(reviewed_at, 1, 10) AS day, COUNT(*) AS c
       FROM foundry_drafts
       WHERE status IN ('approved', 'published')
         AND reviewed_at IS NOT NULL
         AND substr(reviewed_at, 1, 10) >= date('now', '+8 hours', '-6 days')
       GROUP BY day`
    )
    .all();

  const addedMap = new Map(addedRows.map((r) => [r.day, Number(r.c || 0)]));
  const approvedMap = new Map(approvedRows.map((r) => [r.day, Number(r.c || 0)]));

  const trend7d = [];
  const nowShMs = Date.now() + 8 * 3600 * 1000;
  for (let i = 6; i >= 0; i -= 1) {
    const day = new Date(nowShMs - i * 86400 * 1000).toISOString().slice(0, 10);
    trend7d.push({
      day,
      added: addedMap.get(day) || 0,
      approved: approvedMap.get(day) || 0,
    });
  }

  return {
    todayAdded,
    pendingCount,
    totalCount,
    overallApprovalRate,
    byKind,
    trend7d,
  };
}

router.get('/admin/drafts', requireAdmin, (req, res) => {
  const db = getDb();
  const kind = String(req.query.kind || '').trim();
  const status = String(req.query.status || '').trim();
  const minStarsRaw = Number.parseInt(String(req.query.minStars || ''), 10);
  const q = String(req.query.q || '').trim().toLowerCase();
  const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
  const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '20'), 10) || 20, 1), 50);

  const conds = [];
  const params = [];

  if (kind && FOUNDRY_KIND_SET.has(kind)) {
    conds.push('kind = ?');
    params.push(kind);
  }
  if (status && ['pending', 'approved', 'rejected', 'published'].includes(status)) {
    conds.push('status = ?');
    params.push(status);
  }
  if (Number.isInteger(minStarsRaw) && minStarsRaw >= 1 && minStarsRaw <= 5) {
    conds.push(
      "(CAST(COALESCE(json_extract(scores_json, '$.stars'), json_extract(payload_json, '$.stars'), 0) AS INTEGER) >= ?)"
    );
    params.push(minStarsRaw);
  }
  if (q) {
    conds.push('(LOWER(title) LIKE ? OR LOWER(dedupe_key) LIKE ? OR LOWER(payload_json) LIKE ?)');
    const pat = `%${q}%`;
    params.push(pat, pat, pat);
  }

  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM foundry_drafts ${whereSql}`).get(...params)?.c || 0);
  const offset = (page - 1) * limit;

  const rows = db
    .prepare(
      `SELECT * FROM foundry_drafts
       ${whereSql}
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const drafts = rows.map(formatDraftRow);
  const stats = buildAdminStats(db);

  return res.json({
    drafts,
    pagination: {
      page,
      limit,
      total,
      hasMore: offset + drafts.length < total,
    },
    stats,
  });
});

router.patch('/admin/drafts/:id', requireAdmin, (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的草稿 ID' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM foundry_drafts WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: '草稿不存在' });
  }
  if (existing.status === 'published') {
    return res.status(400).json({ error: '已发布的草稿不可修改' });
  }

  const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
  if (!nextTitle || Array.from(nextTitle).length > 160) {
    return res.status(400).json({ error: '标题必填且不超过 160 字' });
  }

  const rawPayload = req.body?.payload !== undefined ? req.body.payload : safeJsonParse(existing.payload_json, {});
  let cleanPayload;
  try {
    cleanPayload = validatePayloadByKind(existing.kind, rawPayload);
  } catch (err) {
    return res.status(400).json({ error: err?.message || '草稿内容校验未通过' });
  }

  const nextTarget =
    req.body?.target !== undefined ? String(req.body.target || '').trim().slice(0, 64) : existing.target;

  // 保留 original_payload_json 不变，以便 /feedback 对比站长修改过的字段
  db.prepare(
    `UPDATE foundry_drafts
     SET title = ?, target = ?, payload_json = ?
     WHERE id = ?`
  ).run(nextTitle, nextTarget, JSON.stringify(cleanPayload), id);

  const updated = db.prepare('SELECT * FROM foundry_drafts WHERE id = ?').get(id);
  return res.json({ draft: formatDraftRow(updated) });
});

router.post('/admin/drafts/batch', requireAdmin, async (req, res) => {
  const rawIds = req.body?.ids;
  const action = String(req.body?.action || '').trim();
  const rejectReason = String(req.body?.reject_reason || '').trim();

  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return res.status(400).json({ error: '请选择至少一条草稿' });
  }
  const ids = Array.from(
    new Set(rawIds.map((v) => Number.parseInt(String(v), 10)).filter((n) => Number.isInteger(n) && n > 0))
  ).slice(0, 50);

  if (!ids.length) {
    return res.status(400).json({ error: '未包含有效的草稿 ID' });
  }
  if (action !== 'approve' && action !== 'reject') {
    return res.status(400).json({ error: '无效的批量操作类型' });
  }
  if (action === 'reject') {
    if (!rejectReason || Array.from(rejectReason).length > 300) {
      return res.status(400).json({ error: '驳回时必须选择或填写驳回理由（1–300 字）' });
    }
  }

  const db = getDb();
  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (const id of ids) {
    try {
      const draft = db.prepare('SELECT * FROM foundry_drafts WHERE id = ?').get(id);
      if (!draft) {
        failed += 1;
        results.push({ id, ok: false, error: '草稿不存在' });
        continue;
      }

      if (action === 'reject') {
        if (draft.status === 'published') {
          failed += 1;
          results.push({ id, ok: false, error: '已发布记录不可驳回' });
          continue;
        }
        db.prepare(
          `UPDATE foundry_drafts
           SET status = 'rejected', reject_reason = ?, reviewed_at = datetime('now', '+8 hours')
           WHERE id = ?`
        ).run(rejectReason, id);
        succeeded += 1;
        results.push({ id, ok: true, status: 'rejected' });
        continue;
      }

      // action === 'approve'
      if (draft.status === 'published') {
        succeeded += 1;
        results.push({
          id,
          ok: true,
          status: 'published',
          published_ref: draft.published_ref || '',
          alreadyPublished: true,
        });
        continue;
      }

      const pubRes = await publishFoundryDraft(db, draft, req.admin);
      db.prepare(
        `UPDATE foundry_drafts
         SET status = ?, published_ref = ?, reject_reason = '', reviewed_at = datetime('now', '+8 hours')
         WHERE id = ?`
      ).run(pubRes.status, pubRes.published_ref || '', id);

      succeeded += 1;
      results.push({
        id,
        ok: true,
        status: pubRes.status,
        published_ref: pubRes.published_ref || '',
        note: pubRes.note || '',
      });
    } catch (err) {
      failed += 1;
      results.push({ id, ok: false, error: err?.message || '处理失败' });
    }
  }

  return res.json({
    ok: true,
    action,
    succeeded,
    failed,
    results,
  });
});

export default router;
