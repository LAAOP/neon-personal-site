import { checkHubReady, createHubClient, evaluateHubPolicy } from '../lib/hub.mjs';
import { runDrySmokeJsonRepair, runJsonTaskWithRepair } from '../lib/json.mjs';
import { archivePipelineRun, formatShanghaiDate, resolveFoundryDataDir } from '../lib/store.mjs';
import { createSiteClient, loadFoundryEnv } from '../lib/site.mjs';
import { buildAvoidanceBlock, loadPromptTemplate } from '../lib/feedback.mjs';
import { validateFoundryDraftItem, validatePayloadByKind } from '../../../src/utils/foundrySchemas.js';

function getIsoWeekLabel(date = new Date()) {
  const sh = new Date(date.getTime() + 8 * 3600 * 1000);
  const year = sh.getUTCFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const diffDays = Math.floor((sh - start) / 86400000);
  const week = Math.ceil((diffDays + start.getUTCDay() + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export async function runIntelWeeklyPipeline({ dryRun = false, allowPaid = false } = {}) {
  const env = loadFoundryEnv({ requireSite: !dryRun });
  const weeklyTpl = loadPromptTemplate('intel/weekly.md');
  const weekLabel = getIsoWeekLabel();

  let hubDecision;
  try {
    hubDecision = await checkHubReady({ hubUrl: env.hubUrl, allowPaid, taskType: 'doc' });
  } catch (err) {
    if (!dryRun || err.code === 'MODE_NOT_FREE_ONLY' || err.code === 'HUB_PAUSED') {
      throw err;
    }
    const denied = evaluateHubPolicy({ hub: { mode: 'free_first', paused: false }, workers: [] });
    if (denied.ok) throw new Error('free_only 守卫失败');
    await runDrySmokeJsonRepair();
    console.log(`[intel-weekly --dry-run] Hub 未启动，已完成周刊模板 (${weeklyTpl.version}) 与 free_only 守卫离线验证 (${weekLabel})。`);
    return { dryRun: true, offlineSmoke: true, weekLabel };
  }

  const site = env.hasSiteAuth ? createSiteClient(env) : null;
  let cards = [];
  let avoidanceBlock = '（暂无历史驳回反馈）';

  if (site) {
    try {
      const gardenData = await site.fetchPublicGardenIntel({ range: '7d', limit: 40 });
      cards = (gardenData.sparks || []).filter((s) => s.intel || (s.tags || []).includes('情报'));
    } catch (err) {
      console.warn(`[intel-weekly] 拉取本周公开情报失败：${err.message}`);
    }
    try {
      const fb = await site.fetchFeedback('intel_card');
      avoidanceBlock = buildAvoidanceBlock(fb);
    } catch {
      // ignore
    }
  }

  if (cards.length === 0) {
    console.log('[intel-weekly] 本周暂无已发布的公开情报卡，跳过生成周刊。');
    return { skipped: true, reason: 'no_weekly_intel' };
  }

  const tagCounts = new Map();
  const digestLines = cards.map((s, idx) => {
    for (const t of s.tags || []) {
      if (t !== '情报' && t !== 'weekly') {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const intel = s.intel || {};
    return `${idx + 1}. [${intel.category || '情报'} | ${intel.stars || 3}★] ${intel.one_liner || s.content.slice(0, 120)} (${intel.source_url || ''})`;
  });

  const hotTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([t, c]) => `#${t}(${c})`)
    .join('、');

  const gardenUrl = `${env.siteUrl}/#garden?intel=1`;
  const prompt = [
    weeklyTpl.body
      .replaceAll('{{WEEK_LABEL}}', weekLabel)
      .replaceAll('{{SITE_GARDEN_URL}}', gardenUrl)
      .replaceAll('{{AVOIDANCE_BLOCK}}', avoidanceBlock),
    `【本周热门标签热度】${hotTags || '暂无'}`,
    `【本周已发布情报卡（共 ${cards.length} 条）】\n${digestLines.join('\n')}`,
  ].join('\n\n');

  const hubClient = createHubClient({
    hubUrl: env.hubUrl,
    mode: hubDecision.mode,
    allowPaid,
  });

  const runRes = await runJsonTaskWithRepair({
    hubClient,
    jobInput: {
      title: `NEON 情报周刊 ${weekLabel}`,
      prompt,
      taskType: 'doc',
      targetWorker: hubDecision.primaryWorker.id,
      model: hubDecision.modelA,
    },
    validate: (obj) => {
      const mergedTags = Array.from(new Set(['情报', 'weekly', ...(Array.isArray(obj?.tags) ? obj.tags : [])])).slice(0, 8);
      return validatePayloadByKind('intel_card', {
        ...obj,
        tags: mergedTags,
        source_url: obj?.source_url || gardenUrl,
        is_weekly: true,
      });
    },
    maxRepairs: 2,
  });

  if (!runRes.ok) {
    throw new Error(`周刊生成失败: ${runRes.error}`);
  }

  const draft = validateFoundryDraftItem({
    kind: 'intel_card',
    target: 'garden',
    title: runRes.data.title,
    dedupe_key: `intel-weekly:${weekLabel}`,
    payload: runRes.data,
    source: {
      worker: runRes.workerId || hubDecision.primaryWorker.id,
      model: runRes.modelUsed || hubDecision.modelA,
      promptVersion: weeklyTpl.version,
      jobId: runRes.jobId,
      urls: [gardenUrl],
      fetchedAt: new Date().toISOString(),
    },
    scores: {
      stars: runRes.data.stars,
      sourceCardCount: cards.length,
    },
  });

  if (dryRun) {
    console.log(`[intel-weekly --dry-run] 已生成周刊草稿：${draft.title}`);
    return { dryRun: true, draft };
  }

  const importRes = await site.importDrafts([draft]);
  const dateStr = formatShanghaiDate();
  const archive = archivePipelineRun({
    dataDir: resolveFoundryDataDir(env),
    pipeline: 'intel-weekly',
    dateStr,
    rawItems: cards.map((c) => ({ id: c.id, tags: c.tags })),
    cards: [draft],
    report: { pipeline: 'intel-weekly', weekLabel, sourceCount: cards.length, imported: importRes },
  });

  console.log(`[intel-weekly] 完成：${draft.title}，导入 ${importRes.inserted} 条，归档：${archive.targetDir}`);
  return { draft, importRes, archive };
}
