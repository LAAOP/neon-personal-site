import { parseGithubRepoUrl } from './oss.js';

export const FOUNDRY_KINDS = Object.freeze([
  'intel_card',
  'oss_candidate',
  'arena_report',
  'game_pack',
  'lab_game',
  'lore_entry',
  'trpg_script',
  'ops_report',
  'pet_lines',
]);

export const FOUNDRY_KIND_SET = new Set(FOUNDRY_KINDS);

const LORE_TYPES = new Set(['faction', 'person', 'place', 'tech', 'event', 'artifact']);
const LORE_CANON_TYPES = new Set(['canon', 'rumor']);
const PET_AUDIENCES = new Set(['guest', 'user', 'admin', 'all']);

const DANGEROUS_PROTO_IN_TEXT_RE = /(?:javascript|vbscript|file)\s*:|data\s*:\s*(?:text|application|image\/svg|multipart)/i;
const DANGEROUS_MD_LINK_RE = /\]\(\s*(?:javascript|data|vbscript|file)\s*:/i;
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]/g;
const HTML_SCRIPT_TAG_RE = /<\s*script\b/i;
const INLINE_EVENT_HANDLER_RE = /\bon[a-z]{2,}\s*=/i;

function stripZeroWidth(str) {
  return String(str ?? '').replace(ZERO_WIDTH_RE, '');
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function charLen(str) {
  return Array.from(String(str ?? '')).length;
}

function assertCleanString(val, label, { min = 0, max = 500, required = true, forbidHtmlScript = false } = {}) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`${label} 必填`);
    return '';
  }
  if (typeof val !== 'string') {
    throw new Error(`${label} 必须为字符串`);
  }
  const trimmed = val.trim();
  const len = charLen(trimmed);
  if (required && len === 0) {
    throw new Error(`${label} 不能为空`);
  }
  if (len < min) {
    throw new Error(`${label} 长度不能少于 ${min} 个字符`);
  }
  if (len > max) {
    throw new Error(`${label} 长度不能超过 ${max} 个字符`);
  }
  const noZeroWidth = stripZeroWidth(trimmed);
  const compact = noZeroWidth.normalize('NFKC').replace(/\s+/g, '');
  if (
    DANGEROUS_PROTO_IN_TEXT_RE.test(trimmed) ||
    DANGEROUS_PROTO_IN_TEXT_RE.test(compact) ||
    DANGEROUS_MD_LINK_RE.test(trimmed) ||
    DANGEROUS_MD_LINK_RE.test(compact)
  ) {
    throw new Error(`${label} 包含不安全的协议内容`);
  }
  if (
    forbidHtmlScript &&
    (HTML_SCRIPT_TAG_RE.test(trimmed) ||
      HTML_SCRIPT_TAG_RE.test(noZeroWidth) ||
      INLINE_EVENT_HANDLER_RE.test(trimmed) ||
      INLINE_EVENT_HANDLER_RE.test(noZeroWidth))
  ) {
    throw new Error(`${label} 禁止包含脚本或内联事件处理器`);
  }
  return trimmed;
}

function assertStringArray(arr, label, { minItems = 0, maxItems = 20, maxItemLen = 200, required = true } = {}) {
  if (arr === undefined || arr === null) {
    if (required) throw new Error(`${label} 必填`);
    return [];
  }
  if (!Array.isArray(arr)) {
    throw new Error(`${label} 必须为数组`);
  }
  if (arr.length < minItems) {
    throw new Error(`${label} 至少需要 ${minItems} 项`);
  }
  if (arr.length > maxItems) {
    throw new Error(`${label} 最多允许 ${maxItems} 项`);
  }
  return arr.map((item, idx) =>
    assertCleanString(item, `${label}[${idx}]`, { min: 1, max: maxItemLen, required: true })
  );
}

function assertIntRange(val, label, { min = 0, max = 100, required = true } = {}) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`${label} 必填`);
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new Error(`${label} 必须为 ${min}–${max} 的整数`);
  }
  return val;
}

function assertSafeInlineSvg(svg, label, maxLen = 65536) {
  const s = assertCleanString(svg, label, { min: 1, max: maxLen, required: true });
  if (!/<svg[\s>]/i.test(s)) {
    throw new Error(`${label} 必须为合法 SVG`);
  }
  if (/<script\b/i.test(s) || /\bon[a-z]+\s*=/i.test(s)) {
    throw new Error(`${label} 禁止包含脚本或事件处理器`);
  }
  return s;
}

function scanObjectSafety(val, label = 'data', depth = 0) {
  if (depth > 8) {
    throw new Error(`${label} 嵌套层级过深`);
  }
  if (typeof val === 'string') {
    const compact = stripZeroWidth(val).normalize('NFKC').replace(/\s+/g, '');
    if (
      DANGEROUS_PROTO_IN_TEXT_RE.test(val) ||
      DANGEROUS_PROTO_IN_TEXT_RE.test(compact) ||
      DANGEROUS_MD_LINK_RE.test(val) ||
      DANGEROUS_MD_LINK_RE.test(compact)
    ) {
      throw new Error(`${label} 包含不安全的协议链接`);
    }
    return;
  }
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      scanObjectSafety(val[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (isPlainObject(val)) {
    for (const [k, v] of Object.entries(val)) {
      if (/url|href|link|src/i.test(k) && typeof v === 'string' && v.trim()) {
        validateSafeHttpUrl(v, { required: false, label: `${label}.${k}` });
      } else {
        scanObjectSafety(v, `${label}.${k}`, depth + 1);
      }
    }
  }
}

export function validateSafeHttpUrl(raw, { required = false, label = 'URL' } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) {
    if (required) throw new Error(`缺少必填链接：${label}`);
    return '';
  }
  if (s.length > 800) {
    throw new Error(`${label} 长度不能超过 800 字符`);
  }
  if (/[\x00-\x1f\s<>"]/.test(s)) {
    throw new Error(`${label} 包含非法字符`);
  }
  const compact = stripZeroWidth(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  if (/^(?:javascript|data|vbscript|file):/.test(compact)) {
    throw new Error(`${label} 协议不受安全策略允许，仅支持 http(s)://`);
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error(`${label} 格式无效，仅支持标准 http:// 或 https:// 链接`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} 协议不受支持，仅允许 http:// 或 https://`);
  }
  if (!parsed.hostname) {
    throw new Error(`${label} 缺少合法主机名`);
  }
  return parsed.toString();
}

export function validatePayloadByKind(kind, payload) {
  if (!FOUNDRY_KIND_SET.has(kind)) {
    throw new Error(`不支持的草稿类型: ${String(kind)}`);
  }
  if (!isPlainObject(payload)) {
    throw new Error('payload 必须为 JSON 对象');
  }

  if (kind === 'intel_card') {
    const title = assertCleanString(payload.title, 'payload.title', { min: 1, max: 120, required: true });
    const one_liner = assertCleanString(payload.one_liner, 'payload.one_liner', { min: 1, max: 240, required: true });
    const why_it_matters = assertCleanString(payload.why_it_matters, 'payload.why_it_matters', {
      min: 1,
      max: 600,
      required: true,
    });
    const key_points = assertStringArray(payload.key_points, 'payload.key_points', {
      minItems: 1,
      maxItems: 8,
      maxItemLen: 200,
      required: true,
    });
    const how_to_try = assertCleanString(payload.how_to_try, 'payload.how_to_try', {
      min: 0,
      max: 400,
      required: false,
    });
    const tags = assertStringArray(payload.tags, 'payload.tags', {
      minItems: 1,
      maxItems: 8,
      maxItemLen: 24,
      required: true,
    });
    const category = assertCleanString(payload.category, 'payload.category', {
      min: 1,
      max: 32,
      required: true,
    });
    const stars = assertIntRange(payload.stars, 'payload.stars', { min: 1, max: 5, required: true });
    const source_url = validateSafeHttpUrl(payload.source_url, { required: true, label: 'payload.source_url' });

    let quotes = [];
    if (payload.quotes !== undefined) {
      if (!Array.isArray(payload.quotes) || payload.quotes.length > 5) {
        throw new Error('payload.quotes 必须为最多 5 条引用数组');
      }
      quotes = payload.quotes.map((q, idx) => {
        if (!isPlainObject(q)) throw new Error(`payload.quotes[${idx}] 必须为对象`);
        return {
          text: assertCleanString(q.text, `payload.quotes[${idx}].text`, { min: 1, max: 400, required: true }),
          from: assertCleanString(q.from, `payload.quotes[${idx}].from`, { min: 1, max: 120, required: true }),
        };
      });
    }

    if (payload.is_weekly !== undefined && typeof payload.is_weekly !== 'boolean') {
      throw new Error('payload.is_weekly 必须为布尔值');
    }

    return {
      title,
      one_liner,
      why_it_matters,
      key_points,
      how_to_try,
      tags,
      category,
      stars,
      quotes,
      source_url,
      ...(payload.is_weekly !== undefined ? { is_weekly: payload.is_weekly } : {}),
    };
  }

  if (kind === 'oss_candidate') {
    const name = assertCleanString(payload.name, 'payload.name', { min: 1, max: 80, required: true });
    const rawRepoUrl = validateSafeHttpUrl(payload.repo_url, { required: true, label: 'payload.repo_url' });
    const parsedGh = parseGithubRepoUrl(rawRepoUrl);
    if (!parsedGh) {
      throw new Error('payload.repo_url 必须为合法的 GitHub 仓库地址（https://github.com/owner/repo）');
    }
    const tagline = assertCleanString(payload.tagline, 'payload.tagline', { min: 0, max: 160, required: false });
    const category = assertCleanString(payload.category, 'payload.category', { min: 0, max: 32, required: false });
    const tags = assertStringArray(payload.tags, 'payload.tags', {
      minItems: 0,
      maxItems: 10,
      maxItemLen: 24,
      required: false,
    });
    const reason = assertCleanString(payload.reason, 'payload.reason', { min: 0, max: 400, required: false });
    const stars = assertIntRange(payload.stars, 'payload.stars', { min: 1, max: 5, required: false });
    const homepage_url = payload.homepage_url
      ? validateSafeHttpUrl(payload.homepage_url, { required: false, label: 'payload.homepage_url' })
      : '';

    return {
      name,
      repo_url: parsedGh.canonicalUrl,
      tagline,
      ...(category ? { category } : {}),
      tags,
      ...(reason ? { reason } : {}),
      ...(stars !== undefined ? { stars } : {}),
      ...(homepage_url ? { homepage_url } : {}),
    };
  }

  if (kind === 'arena_report') {
    const period = assertCleanString(payload.period, 'payload.period', { min: 1, max: 40, required: true });
    const summary = assertCleanString(payload.summary, 'payload.summary', { min: 1, max: 2000, required: true });
    const title = assertCleanString(payload.title, 'payload.title', { min: 0, max: 120, required: false });
    if (!Array.isArray(payload.tracks) || payload.tracks.length < 1 || payload.tracks.length > 12) {
      throw new Error('payload.tracks 必须为 1–12 个赛道结果数组');
    }
    const tracks = payload.tracks.map((tr, idx) => {
      if (!isPlainObject(tr)) throw new Error(`payload.tracks[${idx}] 必须为对象`);
      const tName = assertCleanString(tr.name, `payload.tracks[${idx}].name`, { min: 1, max: 60, required: true });
      if (!Array.isArray(tr.rankings) || tr.rankings.length < 1 || tr.rankings.length > 40) {
        throw new Error(`payload.tracks[${idx}].rankings 必须为 1–40 项数组`);
      }
      scanObjectSafety(tr.rankings, `payload.tracks[${idx}].rankings`);
      return { name: tName, rankings: tr.rankings };
    });
    if (payload.recommendations !== undefined) {
      if (!isPlainObject(payload.recommendations)) {
        throw new Error('payload.recommendations 必须为对象');
      }
      scanObjectSafety(payload.recommendations, 'payload.recommendations');
    }
    if (payload.models !== undefined) {
      assertStringArray(payload.models, 'payload.models', { minItems: 0, maxItems: 40, maxItemLen: 80, required: false });
    }
    return {
      ...payload,
      period,
      summary,
      ...(title ? { title } : {}),
      tracks,
    };
  }

  if (kind === 'game_pack') {
    const game_slug = assertCleanString(payload.game_slug, 'payload.game_slug', { min: 2, max: 40, required: true });
    if (!/^[a-z0-9-]+$/.test(game_slug)) {
      throw new Error('payload.game_slug 格式无效');
    }
    const pack_key = assertCleanString(payload.pack_key, 'payload.pack_key', { min: 1, max: 60, required: true });
    if (!/^[a-z0-9_:-]+$/i.test(pack_key)) {
      throw new Error('payload.pack_key 仅允许字母、数字、下划线、冒号与短横线');
    }
    const title = assertCleanString(payload.title, 'payload.title', { min: 1, max: 80, required: true });
    if (payload.items !== undefined) {
      if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 200) {
        throw new Error('payload.items 必须为 1–200 项非空数组');
      }
      scanObjectSafety(payload.items, 'payload.items');
    } else if (isPlainObject(payload.data)) {
      if (Object.keys(payload.data).length === 0) {
        throw new Error('payload.data 不能为空对象');
      }
      scanObjectSafety(payload.data, 'payload.data');
    } else {
      throw new Error('payload.items 或 payload.data 必须提供至少一项有效内容包数据');
    }
    const difficulty = assertCleanString(payload.difficulty, 'payload.difficulty', { min: 0, max: 24, required: false });
    const serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    if (serializedBytes > 32 * 1024) {
      throw new Error('game_pack 单包体积不能超过 32 KB');
    }
    return {
      ...payload,
      game_slug,
      pack_key,
      title,
      ...(difficulty ? { difficulty } : {}),
    };
  }

  if (kind === 'lab_game') {
    const slug = assertCleanString(payload.slug, 'payload.slug', { min: 2, max: 40, required: true });
    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new Error('payload.slug 仅允许小写字母、数字和短横线');
    }
    const title = assertCleanString(payload.title, 'payload.title', { min: 1, max: 60, required: true });
    const summary = assertCleanString(payload.summary, 'payload.summary', {
      min: 1,
      max: 300,
      required: true,
      forbidHtmlScript: true,
    });
    const genre = assertCleanString(payload.genre, 'payload.genre', { min: 1, max: 32, required: true });
    let html;
    if (payload.html !== undefined) {
      html = assertCleanString(payload.html, 'payload.html', { min: 1, max: 512000, required: true });
      if (/<script[^>]+src\s*=\s*["']?\s*(?:https?:)?\/\//i.test(stripZeroWidth(html))) {
        throw new Error('payload.html 严禁引入外部脚本链接');
      }
    }
    let cover_svg;
    if (payload.cover_svg !== undefined) {
      cover_svg = assertSafeInlineSvg(payload.cover_svg, 'payload.cover_svg');
    }
    let demo_url;
    if (payload.demo_url !== undefined) {
      demo_url = validateSafeHttpUrl(payload.demo_url, { required: false, label: 'payload.demo_url' });
    }
    if (payload.manifest !== undefined) {
      if (!isPlainObject(payload.manifest)) throw new Error('payload.manifest 必须为对象');
      scanObjectSafety(payload.manifest, 'payload.manifest');
    }
    return {
      ...payload,
      slug,
      title,
      summary,
      genre,
      ...(html !== undefined ? { html } : {}),
      ...(cover_svg !== undefined ? { cover_svg } : {}),
      ...(demo_url ? { demo_url } : {}),
    };
  }

  if (kind === 'lore_entry') {
    const slug = assertCleanString(payload.slug, 'payload.slug', { min: 2, max: 60, required: true });
    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new Error('payload.slug 仅允许小写字母、数字和短横线');
    }
    const title = assertCleanString(payload.title, 'payload.title', { min: 1, max: 80, required: true });
    const type = assertCleanString(payload.type, 'payload.type', { min: 1, max: 20, required: true });
    if (!LORE_TYPES.has(type)) {
      throw new Error('payload.type 必须为 faction/person/place/tech/event/artifact 之一');
    }
    const summary = assertCleanString(payload.summary, 'payload.summary', {
      min: 1,
      max: 400,
      required: true,
      forbidHtmlScript: true,
    });
    const body_md = assertCleanString(payload.body_md, 'payload.body_md', {
      min: 1,
      max: 8000,
      required: true,
      forbidHtmlScript: true,
    });
    const era_date = assertCleanString(payload.era_date, 'payload.era_date', { min: 0, max: 40, required: false });
    const canon = payload.canon !== undefined ? assertCleanString(payload.canon, 'payload.canon', { min: 1, max: 16, required: true }) : 'canon';
    if (!LORE_CANON_TYPES.has(canon)) {
      throw new Error('payload.canon 必须为 canon 或 rumor');
    }
    const links = assertStringArray(payload.links, 'payload.links', {
      minItems: 0,
      maxItems: 50,
      maxItemLen: 60,
      required: false,
    });
    for (const l of links) {
      if (!/^[a-z0-9-]{2,60}$/.test(l)) {
        throw new Error(`payload.links 包含无效 slug: ${l}`);
      }
    }
    if (payload.sources !== undefined) {
      if (!Array.isArray(payload.sources) || payload.sources.length > 30) {
        throw new Error('payload.sources 必须为最多 30 项数组');
      }
      scanObjectSafety(payload.sources, 'payload.sources');
    }
    return {
      ...payload,
      slug,
      title,
      type,
      summary,
      body_md,
      ...(era_date ? { era_date } : {}),
      canon,
      links,
    };
  }

  if (kind === 'trpg_script') {
    const title = assertCleanString(payload.title, 'payload.title', { min: 1, max: 80, required: true });
    const synopsis = assertCleanString(payload.synopsis, 'payload.synopsis', { min: 1, max: 600, required: true });
    const acts = assertStringArray(payload.acts, 'payload.acts', {
      minItems: 1,
      maxItems: 10,
      maxItemLen: 120,
      required: true,
    });
    const room_type = assertCleanString(payload.room_type, 'payload.room_type', { min: 0, max: 24, required: false });
    const outline = assertCleanString(payload.outline, 'payload.outline', { min: 0, max: 4000, required: false });
    if (payload.clues !== undefined) {
      if (!Array.isArray(payload.clues) || payload.clues.length > 30) {
        throw new Error('payload.clues 必须为最多 30 项数组');
      }
      payload.clues.forEach((c, idx) => {
        if (!isPlainObject(c)) throw new Error(`payload.clues[${idx}] 必须为对象`);
        assertCleanString(c.title, `payload.clues[${idx}].title`, { min: 1, max: 80, required: true });
        assertCleanString(c.detail, `payload.clues[${idx}].detail`, { min: 1, max: 800, required: true });
        assertIntRange(c.unlock_act, `payload.clues[${idx}].unlock_act`, { min: 1, max: 10, required: false });
      });
    }
    if (payload.npcs !== undefined) {
      if (!Array.isArray(payload.npcs) || payload.npcs.length > 15) {
        throw new Error('payload.npcs 必须为最多 15 项数组');
      }
      payload.npcs.forEach((n, idx) => {
        if (!isPlainObject(n)) throw new Error(`payload.npcs[${idx}] 必须为对象`);
        assertCleanString(n.name, `payload.npcs[${idx}].name`, { min: 1, max: 40, required: true });
        assertCleanString(n.role, `payload.npcs[${idx}].role`, { min: 1, max: 40, required: true });
        assertCleanString(n.bio, `payload.npcs[${idx}].bio`, { min: 0, max: 400, required: false });
      });
    }
    return {
      ...payload,
      title,
      synopsis,
      acts,
      ...(room_type ? { room_type } : {}),
      ...(outline ? { outline } : {}),
    };
  }

  if (kind === 'ops_report') {
    const period = assertCleanString(payload.period, 'payload.period', { min: 1, max: 40, required: true });
    const summary = assertCleanString(payload.summary, 'payload.summary', { min: 1, max: 4000, required: true });
    const highlights = assertStringArray(payload.highlights, 'payload.highlights', {
      minItems: 0,
      maxItems: 20,
      maxItemLen: 300,
      required: false,
    });
    const anomalies = assertStringArray(payload.anomalies, 'payload.anomalies', {
      minItems: 0,
      maxItems: 20,
      maxItemLen: 300,
      required: false,
    });
    const suggestions = assertStringArray(payload.suggestions, 'payload.suggestions', {
      minItems: 0,
      maxItems: 10,
      maxItemLen: 300,
      required: false,
    });
    let charts_svg;
    if (payload.charts_svg !== undefined && payload.charts_svg !== '') {
      charts_svg = assertSafeInlineSvg(payload.charts_svg, 'payload.charts_svg');
    }
    return {
      ...payload,
      period,
      summary,
      highlights,
      anomalies,
      suggestions,
      ...(charts_svg !== undefined ? { charts_svg } : {}),
    };
  }

  if (kind === 'pet_lines') {
    const audience = assertCleanString(payload.audience, 'payload.audience', { min: 1, max: 16, required: true });
    if (!PET_AUDIENCES.has(audience)) {
      throw new Error('payload.audience 必须为 guest/user/admin/all 之一');
    }
    const lines = assertStringArray(payload.lines, 'payload.lines', {
      minItems: 1,
      maxItems: 50,
      maxItemLen: 160,
      required: true,
    });
    const mood = assertCleanString(payload.mood, 'payload.mood', { min: 0, max: 32, required: false });
    return {
      audience,
      lines,
      ...(mood ? { mood } : {}),
    };
  }

  throw new Error(`未知的草稿类型: ${kind}`);
}

export function validateFoundryDraftItem(item) {
  if (!isPlainObject(item)) {
    throw new Error('草稿条目必须为 JSON 对象');
  }
  const kind = assertCleanString(item.kind, 'kind', { min: 1, max: 32, required: true });
  if (!FOUNDRY_KIND_SET.has(kind)) {
    throw new Error(`无效的 kind: ${kind}`);
  }
  const title = assertCleanString(item.title, 'title', { min: 1, max: 160, required: true });
  const dedupe_key = assertCleanString(item.dedupe_key, 'dedupe_key', { min: 1, max: 260, required: true });
  const target = assertCleanString(item.target, 'target', { min: 0, max: 64, required: false });

  let source = {};
  if (item.source !== undefined) {
    if (!isPlainObject(item.source)) {
      throw new Error('source 必须为 JSON 对象');
    }
    if (item.source.urls !== undefined) {
      if (!Array.isArray(item.source.urls) || item.source.urls.length > 20) {
        throw new Error('source.urls 必须为最多 20 条链接数组');
      }
      source = {
        ...item.source,
        urls: item.source.urls.map((u, idx) => validateSafeHttpUrl(u, { required: true, label: `source.urls[${idx}]` })),
      };
    } else {
      source = { ...item.source };
    }
    scanObjectSafety(source, 'source');
  }

  let scores = {};
  if (item.scores !== undefined) {
    if (!isPlainObject(item.scores)) {
      throw new Error('scores 必须为 JSON 对象');
    }
    scanObjectSafety(item.scores, 'scores');
    scores = { ...item.scores };
  }

  const payload = validatePayloadByKind(kind, item.payload);

  return {
    kind,
    target,
    title,
    dedupe_key,
    payload,
    source,
    scores,
  };
}
