import { checkSensitiveWords } from './loungeGuard.js';
import { validatePayloadByKind } from './foundrySchemas.js';

function collectPlainStrings(val, out = [], depth = 0) {
  if (depth > 8 || val === null || val === undefined) return out;
  if (typeof val === 'string') {
    out.push(val);
    return out;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectPlainStrings(item, out, depth + 1);
    return out;
  }
  if (typeof val === 'object') {
    for (const v of Object.values(val)) collectPlainStrings(v, out, depth + 1);
  }
  return out;
}

function buildOrderedIntelTags(payload) {
  const isWeekly =
    Boolean(payload.is_weekly) ||
    (Array.isArray(payload.tags) && payload.tags.some((t) => String(t).trim().toLowerCase() === 'weekly'));

  const rawCandidates = [
    '情报',
    ...(isWeekly ? ['weekly'] : []),
    payload.category || '',
    ...(Array.isArray(payload.tags) ? payload.tags : []),
  ];

  const seen = new Set();
  const out = [];
  for (const raw of rawCandidates) {
    const clean = String(raw || '')
      .replace(/^#+/, '')
      .replace(/[,，\s]+/g, '')
      .trim()
      .slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out.join(',');
}

function formatIntelCardMarkdown(payload) {
  const stars = Math.min(5, Math.max(1, Number(payload.stars) || 3));
  const starsStr = `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}`;
  const lines = [
    `**${payload.title}** · ${starsStr} (${payload.category})`,
    '',
    payload.one_liner,
    '',
    `**为什么重要**：${payload.why_it_matters}`,
    '',
    '**核心要点**：',
    ...(payload.key_points || []).map((pt) => `- ${pt}`),
  ];

  if (payload.how_to_try) {
    lines.push('', `**如何体验**：${payload.how_to_try}`);
  }
  if (Array.isArray(payload.quotes) && payload.quotes.length > 0) {
    lines.push('', '**原文摘录**：');
    for (const q of payload.quotes) {
      lines.push(`- "${q.text}" —— ${q.from}`);
    }
  }
  lines.push('', `**原文出处**：${payload.source_url}`);

  return Array.from(lines.join('\n')).slice(0, 3000).join('');
}

export async function publishFoundryDraft(db, draft, adminUser) {
  if (!draft) {
    const err = new Error('草稿记录不存在');
    err.statusCode = 404;
    throw err;
  }

  let rawPayload;
  try {
    rawPayload = JSON.parse(draft.payload_json || '{}');
  } catch {
    const err = new Error('草稿 payload_json 解析失败');
    err.statusCode = 400;
    throw err;
  }

  const payload = validatePayloadByKind(draft.kind, rawPayload);

  // 发布前读取站内自定义敏感词，过一遍 loungeGuard
  const customBlocked =
    db.prepare("SELECT value FROM site_settings WHERE key = 'lounge_blocked_words'").get()?.value || '';
  const textToCheck = [draft.title, ...collectPlainStrings(payload)].join('\n');
  const guardResult = checkSensitiveWords(textToCheck, customBlocked);
  if (guardResult.blocked) {
    const err = new Error('内容命中站内敏感词过滤规则，已阻止发布');
    err.statusCode = 400;
    throw err;
  }

  const resolvedAdminId =
    Number(adminUser?.id) ||
    Number(db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get()?.id);

  if (draft.kind === 'intel_card') {
    if (!resolvedAdminId) {
      const err = new Error('未找到有效的站长账号，无法写入数字花园');
      err.statusCode = 500;
      throw err;
    }
    const content = formatIntelCardMarkdown(payload);
    const tags = buildOrderedIntelTags(payload);
    const color = payload.is_weekly ? 'yellow' : 'cyan';

    const info = db
      .prepare(
        `INSERT INTO sparks (user_id, content, tags, color, is_public)
         VALUES (?, ?, ?, ?, 1)`
      )
      .run(resolvedAdminId, content, tags, color);

    const sparkId = Number(info.lastInsertRowid);
    return {
      status: 'published',
      published_ref: `spark:${sparkId}`,
      note: '已发布到数字花园',
    };
  }

  if (draft.kind === 'oss_candidate') {
    try {
      const mod = await import('./foundryOssPublisher.js');
      if (typeof mod?.publishOssCandidate === 'function') {
        return await mod.publishOssCandidate(db, draft, payload, adminUser);
      }
    } catch (err) {
      if (
        err?.code !== 'ERR_MODULE_NOT_FOUND' &&
        !String(err?.message || '').includes('Cannot find module')
      ) {
        throw err;
      }
    }
    return {
      status: 'approved',
      published_ref: '',
      note: '已审核标记（OSS 发布器待后续接入）',
    };
  }

  return {
    status: 'approved',
    published_ref: '',
    note: '已审核标记（对应流水线发布器待后续接入）',
  };
}
