import fs from 'node:fs';
import path from 'node:path';
import { checkHubReady, createHubClient, evaluateHubPolicy } from '../lib/hub.mjs';
import { runDrySmokeJsonRepair, runJsonTaskWithRepair } from '../lib/json.mjs';
import {
  archivePipelineRun,
  formatShanghaiDate,
  loadHistoricalDedupeKeys,
  resolveFoundryDataDir,
} from '../lib/store.mjs';
import { createSiteClient, FOUNDRY_DIR, loadFoundryEnv } from '../lib/site.mjs';
import { buildAvoidanceBlock, loadPromptTemplate } from '../lib/feedback.mjs';
import { validateFoundryDraftItem, validatePayloadByKind } from '../../../src/utils/foundrySchemas.js';
import { parseGithubRepoUrl } from '../../../src/utils/oss.js';

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'source',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function normalizeIntelUrl(raw) {
  const s = String(raw || '').trim();
  const parsedGh = parseGithubRepoUrl(s);
  if (parsedGh) return parsedGh.canonicalUrl;

  const u = new URL(s);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`不允许的链接协议: ${u.protocol}`);
  }
  u.hostname = u.hostname.toLowerCase();
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
      u.searchParams.delete(key);
    }
  }
  let out = u.toString();
  if (u.pathname !== '/' && out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)));
}

function stripTagsAndCollapse(str, maxChars = 6000) {
  const clean = decodeXmlEntities(str)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(clean).slice(0, maxChars).join('');
}

function extractTagText(block, tagNames) {
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = re.exec(block);
    if (m) return m[1];
  }
  return '';
}

/**
 * 零依赖简易 RSS 2.0 / Atom XML 解析器（仅保留标题、摘要与链接）
 */
export function parseFeedXml(xmlText, sourceName = 'rss', maxItems = 10) {
  const xml = String(xmlText || '');
  const isAtom = /<feed[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const blockRe = isAtom ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;

  const items = [];
  let match;
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[1];
    const title = stripTagsAndCollapse(extractTagText(block, ['title']), 160);
    let link = '';
    if (isAtom) {
      const altLink =
        /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block) ||
        /<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
      link = altLink ? decodeXmlEntities(altLink[1]).trim() : '';
      if (!link) link = stripTagsAndCollapse(extractTagText(block, ['id']), 500);
    } else {
      link = stripTagsAndCollapse(extractTagText(block, ['link']), 500);
    }

    const rawSummary = extractTagText(block, ['summary', 'description', 'content:encoded', 'content']);
    const summary = stripTagsAndCollapse(rawSummary, 6000);
    const publishedAt = stripTagsAndCollapse(
      extractTagText(block, ['pubDate', 'published', 'updated', 'dc:date']),
      64
    );

    if (!title || !link) continue;
    try {
      const normUrl = normalizeIntelUrl(link);
      items.push({
        source: 'rss',
        sourceLabel: sourceName,
        title,
        summary: summary || title,
        url: normUrl,
        publishedAt,
      });
    } catch {
      // ignore invalid URL
    }
    if (items.length >= maxItems) break;
  }
  return items;
}

function normalizeMatchText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[`'"“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function verifyQuotesAgainstSource(quotes, sourceSummary, title = '') {
  if (!Array.isArray(quotes) || quotes.length === 0) return true;
  const hay = normalizeMatchText(`${title} ${sourceSummary}`);
  for (const q of quotes) {
    const needle = normalizeMatchText(q?.text || '');
    if (!needle || needle.length < 4) return false;
    if (!hay.includes(needle)) {
      return false;
    }
  }
  return true;
}

function enforceTagBudget(rawTags, existingTagNames, maxNew = 2) {
  const existingMap = new Map(existingTagNames.map((t) => [t.toLowerCase(), t]));
  const existingPicked = [];
  const newPicked = [];
  const seen = new Set();

  for (const raw of rawTags || []) {
    const clean = String(raw || '').replace(/^#+/, '').trim().slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (existingMap.has(key)) {
      existingPicked.push(existingMap.get(key));
    } else if (newPicked.length < maxNew) {
      newPicked.push(clean);
    }
  }

  const combined = [...existingPicked, ...newPicked].slice(0, 8);
  if (combined.length === 0) combined.push('情报');
  return combined;
}

async function fetchJsonWithUa(url, headers = {}, timeoutMs = 12000) {
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${url})`);
  }
  return res.json();
}

async function fetchTextWithUa(url, headers = {}, timeoutMs = 12000) {
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${url})`);
  }
  return res.text();
}

async function fetchAllSources(sourcesCfg, { githubToken = '', limit = 40 } = {}) {
  const ua = String(sourcesCfg.userAgent || 'neon-foundry-intel/1.0');
  const collected = [];
  const fetchErrors = [];

  // 1. GitHub Search API
  if (sourcesCfg.github?.enabled) {
    const lookbackDays = Number(sourcesCfg.github.lookbackDays || 7);
    const sinceDate = new Date(Date.now() - lookbackDays * 86400 * 1000).toISOString().slice(0, 10);
    const perPage = Math.min(20, Number(sourcesCfg.github.perQuery || 8));
    const delayMs = Number(sourcesCfg.github.rateLimitMs || 900);
    const ghHeaders = {
      Accept: 'application/vnd.github+json',
      'User-Agent': ua,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (githubToken) ghHeaders.Authorization = `Bearer ${githubToken}`;

    for (const q of sourcesCfg.github.queries || []) {
      try {
        const searchQ = `${q} created:>${sinceDate}`;
        const apiUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(searchQ)}&sort=stars&order=desc&per_page=${perPage}`;
        const data = await fetchJsonWithUa(apiUrl, ghHeaders);
        for (const repo of data.items || []) {
          if (!repo.html_url) continue;
          try {
            const url = normalizeIntelUrl(repo.html_url);
            const topics = Array.isArray(repo.topics) ? repo.topics.slice(0, 8).join(', ') : '';
            const desc = [
              repo.description || '',
              repo.language ? `Language: ${repo.language}` : '',
              `Stars: ${Number(repo.stargazers_count || 0)}`,
              topics ? `Topics: ${topics}` : '',
            ]
              .filter(Boolean)
              .join(' | ');
            collected.push({
              source: 'github',
              sourceLabel: `GitHub (${q})`,
              title: String(repo.full_name || repo.name || '').slice(0, 160),
              summary: Array.from(desc).slice(0, 6000).join(''),
              url,
              publishedAt: repo.created_at || '',
              meta: {
                starsCount: Number(repo.stargazers_count || 0),
                language: repo.language || '',
                topics: repo.topics || [],
              },
            });
          } catch {
            // skip invalid
          }
        }
      } catch (err) {
        fetchErrors.push(`GitHub(${q}): ${err.message}`);
      }
      await sleep(delayMs);
    }
  }

  // 2. Hacker News Algolia API
  if (sourcesCfg.hackerNews?.enabled) {
    try {
      const minPts = Number(sourcesCfg.hackerNews.minPoints || 150);
      const hours = Number(sourcesCfg.hackerNews.lookbackHours || 24);
      const cutoffTs = Math.floor(Date.now() / 1000 - hours * 3600);
      const hitsPerPage = Math.min(30, Number(sourcesCfg.hackerNews.hitsPerPage || 20));
      const hnUrl = `https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=${encodeURIComponent(`points>${minPts},created_at_i>${cutoffTs}`)}&hitsPerPage=${hitsPerPage}`;
      const data = await fetchJsonWithUa(hnUrl, { 'User-Agent': ua });
      for (const hit of data.hits || []) {
        const rawUrl = hit.url || (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : '');
        if (!rawUrl || !hit.title) continue;
        try {
          const url = normalizeIntelUrl(rawUrl);
          const summary = stripTagsAndCollapse(
            [
              hit.title,
              hit.story_text || '',
              `Hacker News Points: ${Number(hit.points || 0)}, Comments: ${Number(hit.num_comments || 0)}`,
            ]
              .filter(Boolean)
              .join(' | '),
            6000
          );
          collected.push({
            source: 'hn',
            sourceLabel: 'Hacker News',
            title: String(hit.title).slice(0, 160),
            summary,
            url,
            publishedAt: hit.created_at || '',
            meta: { points: Number(hit.points || 0) },
          });
        } catch {
          // skip
        }
      }
    } catch (err) {
      fetchErrors.push(`HackerNews: ${err.message}`);
    }
    await sleep(Number(sourcesCfg.hackerNews.rateLimitMs || 400));
  }

  // 3. arXiv API
  if (sourcesCfg.arxiv?.enabled) {
    try {
      const cats = Array.isArray(sourcesCfg.arxiv.categories)
        ? sourcesCfg.arxiv.categories
        : ['cs.AI', 'cs.CL', 'cs.HC', 'cs.GR'];
      const query = cats.map((c) => `cat:${c}`).join('+OR+');
      const maxResults = Math.min(40, Number(sourcesCfg.arxiv.maxResults || 24));
      const arxivUrl = `https://export.arxiv.org/api/query?search_query=${query}&sortBy=submittedDate&sortOrder=descending&max_results=${maxResults}`;
      const xml = await fetchTextWithUa(arxivUrl, { 'User-Agent': ua });
      const parsed = parseFeedXml(xml, 'arXiv', maxResults).map((it) => ({
        ...it,
        source: 'arxiv',
        sourceLabel: 'arXiv',
      }));
      collected.push(...parsed);
    } catch (err) {
      fetchErrors.push(`arXiv: ${err.message}`);
    }
    await sleep(Number(sourcesCfg.arxiv.rateLimitMs || 1200));
  }

  // 4. RSS / Atom 订阅
  for (const feed of sourcesCfg.feeds || []) {
    if (!feed.enabled || !feed.url) continue;
    try {
      const xml = await fetchTextWithUa(feed.url, { 'User-Agent': ua });
      const parsed = parseFeedXml(xml, feed.name || 'RSS', Number(feed.maxItems || 8));
      collected.push(...parsed);
    } catch (err) {
      fetchErrors.push(`RSS(${feed.name || feed.url}): ${err.message}`);
    }
    await sleep(Number(feed.rateLimitMs || 500));
  }

  // URL 去重并分配短期批次 ID
  const seen = new Set();
  const deduped = [];
  for (const item of collected) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    deduped.push({
      ...item,
      id: `item-${deduped.length + 1}`,
    });
    if (deduped.length >= Math.max(limit * 2, limit)) break;
  }

  return { items: deduped, fetchErrors };
}

export async function runIntelPipeline({ dryRun = false, limit = 40, allowPaid = false } = {}) {
  const maxItems = Math.max(1, Math.min(100, Number(limit) || 40));
  const env = loadFoundryEnv({ requireSite: !dryRun });
  const sourcesCfg = JSON.parse(fs.readFileSync(path.join(FOUNDRY_DIR, 'sources.json'), 'utf8'));

  const screenTpl = loadPromptTemplate('intel/screen.md');
  const readTpl = loadPromptTemplate('intel/read.md');
  const verifyTpl = loadPromptTemplate('intel/verify.md');

  let hubDecision;
  try {
    hubDecision = await checkHubReady({ hubUrl: env.hubUrl, allowPaid, taskType: 'analyze' });
  } catch (err) {
    if (!dryRun || err.code === 'MODE_NOT_FREE_ONLY' || err.code === 'HUB_PAUSED') {
      throw err;
    }
    // 离线 --dry-run 冒烟校验：无需外网或真实 Hub，直接验证核心守卫与校验契约
    const denied = evaluateHubPolicy({ hub: { mode: 'free_first', paused: false }, workers: [] });
    if (denied.ok || denied.code !== 'MODE_NOT_FREE_ONLY') {
      throw new Error('free_only 守卫拦截验证失败');
    }
    const allowed = evaluateHubPolicy({
      hub: { mode: 'free_only', paused: false },
      workers: [
        {
          id: 'tokenhub',
          name: 'TokenHub',
          adapter: 'openai-api',
          enabled: true,
          costTier: 'free',
          effectiveCostTier: 'free',
          authStatus: 'authenticated',
          status: 'idle',
          capabilities: ['text', 'analyze', 'doc'],
          availableModels: ['qwen-free', 'glm-free'],
        },
      ],
    });
    if (!allowed.ok || allowed.modelA === allowed.modelB) {
      throw new Error('free_only 多模型挑选验证失败');
    }
    const smoke = await runDrySmokeJsonRepair();
    const xmlSamples = parseFeedXml(
      `<rss><channel><item><title>Dry Smoke RSS</title><link>https://example.com/post?utm_source=x</link><description>Test RSS summary snippet</description></item></channel></rss>`,
      'DryFeed'
    );
    if (xmlSamples.length !== 1 || xmlSamples[0].url !== 'https://example.com/post') {
      throw new Error('RSS XML 解析与 URL 规范化验证失败');
    }
    if (!verifyQuotesAgainstSource([{ text: '验证了危险协议拦截' }], '验证了危险协议拦截与同会话返修机制正常工作')) {
      throw new Error('quotes 原文命中核查验证失败');
    }
    console.log('[intel --dry-run] Hub 未启动，已完成全链路离线冒烟校验：');
    console.log(`  - free_only 守卫拦截 (free_first -> 拒绝): PASS (${denied.code})`);
    console.log(`  - free_only 放行与交叉模型挑选 (modelA=${allowed.modelA}, modelB=${allowed.modelB}): PASS`);
    console.log(`  - JSON Schema 校验 + followup 返修闭环: PASS (repairs=${smoke.repairs})`);
    console.log(`  - 零依赖 XML 解析 + URL 规范化 + quotes 原文核查: PASS`);
    return { dryRun: true, offlineSmoke: true };
  }

  const dataDir = resolveFoundryDataDir(env);
  const localDedupe = loadHistoricalDedupeKeys({ dataDir, pipeline: 'intel' });
  const site = env.hasSiteAuth ? createSiteClient(env) : null;

  let remoteDedupe = new Set();
  let existingTags = ['情报', 'AI工具', '开源', '游戏开发', '前端', '自托管'];
  let existingTitles = [];
  let avoidanceBlock = '（暂无历史驳回反馈）';

  if (site) {
    try {
      const ctx = await site.fetchContext('intel_card');
      remoteDedupe = new Set((ctx.dedupeKeys || []).map((k) => String(k)));
      if (Array.isArray(ctx.existingTags) && ctx.existingTags.length) {
        existingTags = ctx.existingTags.map((t) => t.name).filter(Boolean);
      }
      if (Array.isArray(ctx.existingTitles)) {
        existingTitles = ctx.existingTitles.slice(0, 30);
      }
    } catch (err) {
      console.warn(`[intel] 获取站点 context 失败（使用本地去重继续）：${err.message}`);
    }
    try {
      const fb = await site.fetchFeedback('intel_card');
      avoidanceBlock = buildAvoidanceBlock(fb);
    } catch (err) {
      console.warn(`[intel] 获取历史反馈失败（将跳过）：${err.message}`);
    }
  }

  const { items: rawCollected, fetchErrors } = await fetchAllSources(sourcesCfg, {
    githubToken: env.githubToken,
    limit: maxItems,
  });

  const freshItems = rawCollected
    .filter((it) => !localDedupe.has(it.url) && !remoteDedupe.has(it.url))
    .slice(0, maxItems);

  const dateStr = formatShanghaiDate();
  if (freshItems.length === 0) {
    console.log('[intel] 本轮未抓取到新的未处理候选条目。');
    if (!dryRun) {
      archivePipelineRun({
        dataDir,
        pipeline: 'intel',
        dateStr,
        rawItems: rawCollected,
        cards: [],
        report: { pipeline: 'intel', dateStr, fetched: rawCollected.length, fresh: 0, fetchErrors },
      });
    }
    return { fetched: rawCollected.length, fresh: 0, imported: 0 };
  }

  const hubClient = createHubClient({
    hubUrl: env.hubUrl,
    mode: hubDecision.mode,
    allowPaid,
  });

  // 阶段 1：粗筛（TokenHub 模型 A，每批 10 条）
  const keptItems = [];
  for (let i = 0; i < freshItems.length; i += 10) {
    const batch = freshItems.slice(i, i + 10);
    const screenPrompt = [
      screenTpl.body.replaceAll('{{AVOIDANCE_BLOCK}}', avoidanceBlock),
      existingTitles.length ? `【近期已有标题（注意去重）】\n${existingTitles.join('\n')}` : '',
      '【本批候选条目】',
      JSON.stringify(
        batch.map((b) => ({
          id: b.id,
          source: b.sourceLabel,
          title: b.title,
          url: b.url,
          summary: b.summary.slice(0, 600),
        })),
        null,
        2
      ),
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await runJsonTaskWithRepair({
      hubClient,
      jobInput: {
        title: `Intel 粗筛批次 ${Math.floor(i / 10) + 1}`,
        prompt: screenPrompt,
        taskType: 'analyze',
        targetWorker: hubDecision.primaryWorker.id,
        model: hubDecision.modelA,
      },
      validate: (arr) => {
        if (!Array.isArray(arr)) throw new Error('粗筛结果必须为 JSON 数组');
        return arr.map((r) => ({
          id: String(r?.id || ''),
          keep: Boolean(r?.keep),
          reason: String(r?.reason || ''),
        }));
      },
      maxRepairs: 2,
    });

    if (res.ok) {
      const keepIds = new Set(res.data.filter((r) => r.keep).map((r) => r.id));
      for (const item of batch) {
        if (keepIds.has(item.id)) keptItems.push(item);
      }
    }
  }

  // 阶段 2 + 阶段 3：精读（模型 A） → 交叉挑错（不同免费模型 B）
  const existingTagListText = existingTags.slice(0, 60).join(', ');
  const finalDrafts = [];
  const droppedLog = [];

  for (const item of keptItems) {
    const readPrompt = [
      readTpl.body
        .replaceAll('{{EXISTING_TAGS}}', existingTagListText)
        .replaceAll('{{AVOIDANCE_BLOCK}}', avoidanceBlock),
      '【待精读条目】',
      `标题：${item.title}`,
      `来源：${item.sourceLabel}`,
      `source_url：${item.url}`,
      `原始摘要：\n${item.summary.slice(0, 6000)}`,
    ].join('\n\n');

    const readRes = await runJsonTaskWithRepair({
      hubClient,
      jobInput: {
        title: `Intel 精读：${item.title.slice(0, 40)}`,
        prompt: readPrompt,
        taskType: 'analyze',
        targetWorker: hubDecision.primaryWorker.id,
        model: hubDecision.modelA,
      },
      validate: (obj) => {
        const patched = { ...obj, source_url: item.url };
        patched.tags = enforceTagBudget(patched.tags, existingTags, 2);
        return validatePayloadByKind('intel_card', patched);
      },
      maxRepairs: 2,
    });

    if (!readRes.ok) {
      droppedLog.push({ id: item.id, url: item.url, stage: 'read', reason: readRes.error });
      continue;
    }

    const card = readRes.data;
    if (!verifyQuotesAgainstSource(card.quotes, item.summary, item.title)) {
      droppedLog.push({ id: item.id, url: item.url, stage: 'quote_grounding', reason: 'quotes 原文无法在摘要中命中' });
      continue;
    }

    // 阶段 3：交叉挑错（换用免费池中不同模型 B）
    const verifyPrompt = [
      verifyTpl.body,
      `【原始标题】${item.title}`,
      `【原始摘要】\n${item.summary.slice(0, 6000)}`,
      `【模型 A 生成的情报卡】\n${JSON.stringify(card, null, 2)}`,
    ].join('\n\n');

    const verifyRes = await runJsonTaskWithRepair({
      hubClient,
      jobInput: {
        title: `Intel 交叉核查：${item.title.slice(0, 36)}`,
        prompt: verifyPrompt,
        taskType: 'analyze',
        targetWorker: hubDecision.primaryWorker.id,
        model: hubDecision.modelB,
      },
      validate: (obj) => {
        const faithful = Number(obj?.faithful);
        const adjusted = Number(obj?.adjusted_stars);
        if (!Number.isFinite(faithful) || faithful < 0 || faithful > 1) {
          throw new Error('faithful 必须为 0-1 之间数值');
        }
        if (!Number.isInteger(adjusted) || adjusted < 1 || adjusted > 5) {
          throw new Error('adjusted_stars 必须为 1-5 的整数');
        }
        return {
          faithful,
          issues: Array.isArray(obj?.issues) ? obj.issues.map((x) => String(x).slice(0, 200)) : [],
          adjusted_stars: adjusted,
        };
      },
      maxRepairs: 2,
    });

    if (!verifyRes.ok) {
      droppedLog.push({ id: item.id, url: item.url, stage: 'verify', reason: verifyRes.error });
      continue;
    }

    if (verifyRes.data.faithful < 0.7) {
      droppedLog.push({
        id: item.id,
        url: item.url,
        stage: 'faithful_drop',
        reason: `faithful=${verifyRes.data.faithful} < 0.7`,
      });
      continue;
    }

    const finalStars = Math.min(card.stars, verifyRes.data.adjusted_stars);
    if (finalStars < 3) {
      droppedLog.push({ id: item.id, url: item.url, stage: 'low_stars', reason: `stars=${finalStars} < 3` });
      continue;
    }

    const finalPayload = validatePayloadByKind('intel_card', {
      ...card,
      stars: finalStars,
    });

    const intelDraft = validateFoundryDraftItem({
      kind: 'intel_card',
      target: 'garden',
      title: finalPayload.title,
      dedupe_key: item.url,
      payload: finalPayload,
      source: {
        worker: readRes.workerId || hubDecision.primaryWorker.id,
        model: `${readRes.modelUsed || hubDecision.modelA} + ${verifyRes.modelUsed || hubDecision.modelB}`,
        promptVersion: `${readTpl.version}/${verifyTpl.version}`,
        jobId: `${readRes.jobId},${verifyRes.jobId}`,
        urls: [item.url],
        fetchedAt: new Date().toISOString(),
      },
      scores: {
        stars: finalStars,
        readerStars: card.stars,
        verifierStars: verifyRes.data.adjusted_stars,
        faithful: verifyRes.data.faithful,
        issues: verifyRes.data.issues,
      },
    });
    finalDrafts.push(intelDraft);

    // GitHub 来源且 >= 4 星额外生成 oss_candidate
    if (item.source === 'github' && finalStars >= 4 && parseGithubRepoUrl(item.url)) {
      const ossDraft = validateFoundryDraftItem({
        kind: 'oss_candidate',
        target: 'oss',
        title: item.title,
        dedupe_key: `oss:${item.url}`,
        payload: {
          name: item.title.split('/').pop() || item.title,
          repo_url: item.url,
          tagline: finalPayload.one_liner.slice(0, 160),
          category: 'AI 工具',
          tags: finalPayload.tags,
          reason: finalPayload.why_it_matters.slice(0, 400),
          stars: finalStars,
        },
        source: intelDraft.source,
        scores: intelDraft.scores,
      });
      finalDrafts.push(ossDraft);
    }
  }

  if (dryRun) {
    console.log(
      `[intel --dry-run] 抓取 ${rawCollected.length} 条，去重后 ${freshItems.length} 条，粗筛保留 ${keptItems.length} 条，最终产出 ${finalDrafts.length} 条草稿（未写库/未提交 Git）。`
    );
    return { dryRun: true, fetched: rawCollected.length, kept: keptItems.length, drafts: finalDrafts };
  }

  const importRes = site ? await site.importDrafts(finalDrafts) : { inserted: 0, duplicates: 0, failed: 0 };
  const archive = archivePipelineRun({
    dataDir,
    pipeline: 'intel',
    dateStr,
    rawItems: freshItems,
    cards: finalDrafts,
    report: {
      pipeline: 'intel',
      dateStr,
      fetched: rawCollected.length,
      fresh: freshItems.length,
      screenKept: keptItems.length,
      finalDrafts: finalDrafts.length,
      dropped: droppedLog,
      fetchErrors,
      imported: importRes,
    },
  });

  console.log(
    `[intel] 完成：抓取 ${rawCollected.length} -> 精筛通过 ${finalDrafts.length} 条，导入 ${importRes.inserted} 条（重复 ${importRes.duplicates}），归档：${archive.targetDir}`
  );
  return { finalDrafts, importRes, archive };
}
