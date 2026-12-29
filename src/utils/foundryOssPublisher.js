import {
  OSS_CATEGORY_SET,
  fetchGithubRepoMeta,
  normalizeSlug,
  parseGithubRepoUrl,
  parseOssTags,
  sliceChars,
  validateSafeHttpUrl,
} from './oss.js';
import { validatePayloadByKind } from './foundrySchemas.js';

function resolveUniqueSlug(db, baseSlug) {
  const cleanBase = normalizeSlug(baseSlug, 'oss-candidate') || 'oss-candidate';
  let candidate = cleanBase;
  let seq = 2;
  const checkStmt = db.prepare('SELECT id FROM oss_projects WHERE slug = ? LIMIT 1');
  while (checkStmt.get(candidate)) {
    const suffix = `-${seq}`;
    candidate = `${cleanBase.slice(0, Math.max(2, 60 - suffix.length))}${suffix}`;
    seq += 1;
  }
  return candidate;
}

function buildDraftDescriptionMd(payload, draft) {
  const parts = [];
  if (payload.reason) {
    parts.push('## AI 情报站推荐理由', '', payload.reason);
  }
  if (payload.tagline) {
    parts.push('', '## 项目简介', '', payload.tagline);
  }
  let source = {};
  try {
    source = JSON.parse(draft?.source_json || '{}');
  } catch {
    source = {};
  }
  const metaBits = [];
  if (payload.stars) metaBits.push(`推荐星级：${'★'.repeat(Math.min(5, Math.max(1, Number(payload.stars))))}`);
  if (source.model) metaBits.push(`初筛模型：${source.model}`);
  if (metaBits.length) {
    parts.push('', '---', metaBits.join(' · '));
  }
  return sliceChars(parts.join('\n'), 12000);
}

/**
 * 将 oss_candidate 草稿导入 oss_projects 作为草稿态项目（status = 'draft'），
 * 仅在站长于 OSS 抽屉补图并切换为公开后才对普通访客可见。
 * 兼容 3 参 (db, draft, adminUser) 与 4 参 (db, draft, payload, adminUser) 调用。
 */
export async function publishOssCandidate(db, draft, payloadOrAdmin = null, maybeAdmin = null) {
  let payload = null;
  let adminUser = null;

  if (maybeAdmin !== undefined && maybeAdmin !== null) {
    payload = payloadOrAdmin;
    adminUser = maybeAdmin;
  } else if (
    payloadOrAdmin &&
    typeof payloadOrAdmin === 'object' &&
    ('repo_url' in payloadOrAdmin || 'name' in payloadOrAdmin)
  ) {
    payload = payloadOrAdmin;
  } else {
    adminUser = payloadOrAdmin;
  }

  if (!payload) {
    let raw = {};
    try {
      raw = JSON.parse(draft?.payload_json || '{}');
    } catch {
      const err = new Error('草稿 payload_json 解析失败');
      err.statusCode = 400;
      throw err;
    }
    payload = validatePayloadByKind('oss_candidate', raw);
  } else {
    payload = validatePayloadByKind('oss_candidate', payload);
  }

  const parsedGh = parseGithubRepoUrl(payload.repo_url);
  if (!parsedGh) {
    const err = new Error('无效的 GitHub 仓库地址');
    err.statusCode = 400;
    throw err;
  }

  // 幂等关联：若已存在同 repo_url 的未删除项目（草稿或已发布），直接关联
  const existingByRepo = db
    .prepare(
      `SELECT id, slug, status FROM oss_projects
       WHERE deleted_at IS NULL AND LOWER(repo_url) = LOWER(?)
       ORDER BY id ASC LIMIT 1`
    )
    .get(parsedGh.canonicalUrl);
  if (existingByRepo) {
    const ref = `oss:${existingByRepo.id}`;
    return {
      status: 'published',
      published_ref: ref,
      publishedRef: ref,
      note: `已关联现有 OSS 项目（#${existingByRepo.id}，状态：${existingByRepo.status || 'published'}）`,
    };
  }

  // 尝试安全抓取 GitHub 元数据；若网络不可达或触发限流，则使用草稿内元数据兜底，绝不绕过安全校验
  let ghMeta = null;
  try {
    const fetched = await fetchGithubRepoMeta(parsedGh.canonicalUrl, { timeoutMs: 6000 });
    if (fetched.ok && fetched.meta) {
      ghMeta = fetched.meta;
    }
  } catch {
    ghMeta = null;
  }

  const name = sliceChars(payload.name || ghMeta?.name || parsedGh.repo, 80);
  const slug = resolveUniqueSlug(db, ghMeta?.slug || payload.name || `${parsedGh.owner}-${parsedGh.repo}`);
  const tagline = sliceChars(payload.tagline || ghMeta?.tagline || '', 160);
  const description_md = buildDraftDescriptionMd(payload, draft);

  let homepage_url = '';
  const rawHome = payload.homepage_url || ghMeta?.homepage_url || '';
  if (rawHome) {
    try {
      homepage_url = validateSafeHttpUrl(rawHome, { required: false, label: '官网地址' });
    } catch {
      homepage_url = '';
    }
  }

  const category = OSS_CATEGORY_SET.has(payload.category) ? payload.category : 'AI 工具';
  const mergedTags = parseOssTags([...(payload.tags || []), ...(ghMeta?.tags || [])]);
  const language = sliceChars(ghMeta?.language || '', 40);
  const license = sliceChars(ghMeta?.license || '', 40);
  const stars_count = Math.max(0, Number(ghMeta?.stars_count || 0));

  const info = db
    .prepare(
      `INSERT INTO oss_projects (
         slug, name, tagline, description_md, repo_url, homepage_url, cover_url,
         gallery_json, category, tags, language, license, stars_count,
         featured, sort_order, status
       ) VALUES (?, ?, ?, ?, ?, ?, '', '[]', ?, ?, ?, ?, ?, 0, 100, 'draft')`
    )
    .run(
      slug,
      name,
      tagline,
      description_md,
      parsedGh.canonicalUrl,
      homepage_url,
      category,
      JSON.stringify(mergedTags),
      language,
      license,
      stars_count
    );

  const ossId = Number(info.lastInsertRowid);
  const ref = `oss:${ossId}`;
  void adminUser;
  return {
    status: 'published',
    published_ref: ref,
    publishedRef: ref,
    note: '已生成 OSS 草稿项目（仅站长可见，请在开源推荐抽屉补图后公开）',
  };
}
