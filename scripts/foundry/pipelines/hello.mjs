import { checkHubReady, createHubClient, evaluateHubPolicy } from '../lib/hub.mjs';
import { runDrySmokeJsonRepair, runJsonTaskWithRepair } from '../lib/json.mjs';
import { archivePipelineRun, formatShanghaiDate, resolveFoundryDataDir } from '../lib/store.mjs';
import { createSiteClient, loadFoundryEnv } from '../lib/site.mjs';
import { buildAvoidanceBlock, loadPromptTemplate } from '../lib/feedback.mjs';
import { validateFoundryDraftItem, validatePayloadByKind } from '../../../src/utils/foundrySchemas.js';

function normalizeUrl(raw) {
  const u = new URL(String(raw || '').trim());
  u.hash = '';
  return u.toString().replace(/\/+$/, '');
}

export async function runHelloPipeline({ dryRun = false, limit = 3, allowPaid = false } = {}) {
  const count = Math.max(1, Math.min(10, Number(limit) || 3));
  const env = loadFoundryEnv({ requireSite: !dryRun });
  const promptTpl = loadPromptTemplate('hello/generate.md');

  let hubDecision;
  try {
    hubDecision = await checkHubReady({ hubUrl: env.hubUrl, allowPaid, taskType: 'analyze' });
  } catch (err) {
    if (!dryRun || err.code === 'MODE_NOT_FREE_ONLY' || err.code === 'HUB_PAUSED') {
      throw err;
    }
    // 离线 --dry-run 冒烟：验证 free_only 守卫 + JSON 返修闭环
    const denied = evaluateHubPolicy({ hub: { mode: 'free_first', paused: false }, workers: [] });
    if (denied.ok || denied.code !== 'MODE_NOT_FREE_ONLY') {
      throw new Error('free_only 守卫自检失败');
    }
    const smoke = await runDrySmokeJsonRepair();
    console.log('[hello --dry-run] Hub 未启动，已完成离线冒烟校验：');
    console.log(`  - free_only 守卫拦截验证: PASS (${denied.code})`);
    console.log(`  - JSON Schema 校验与 followup 返修验证: PASS (repairs=${smoke.repairs})`);
    console.log(`  - Prompt 模板加载: PASS (${promptTpl.version})`);
    return { dryRun: true, offlineSmoke: true, count };
  }

  const site = env.hasSiteAuth ? createSiteClient(env) : null;
  let avoidanceBlock = '（暂无历史驳回反馈）';
  if (site) {
    try {
      const fb = await site.fetchFeedback('intel_card');
      avoidanceBlock = buildAvoidanceBlock(fb);
    } catch (err) {
      console.warn(`[hello] 获取历史反馈失败（将跳过）：${err.message}`);
    }
  }

  const prompt = promptTpl.body
    .replaceAll('{{COUNT}}', String(count))
    .replaceAll('{{AVOIDANCE_BLOCK}}', avoidanceBlock);

  const hubClient = createHubClient({
    hubUrl: env.hubUrl,
    mode: hubDecision.mode,
    allowPaid,
  });

  const runRes = await runJsonTaskWithRepair({
    hubClient,
    jobInput: {
      title: `Foundry Hello 测试 (${count} 条)`,
      prompt,
      taskType: 'analyze',
      targetWorker: hubDecision.primaryWorker.id,
      model: hubDecision.modelA,
    },
    validate: (arr) => {
      if (!Array.isArray(arr) || arr.length === 0) {
        throw new Error('必须输出非空 JSON 数组');
      }
      return arr.slice(0, count).map((card) => validatePayloadByKind('intel_card', card));
    },
    maxRepairs: 2,
  });

  if (!runRes.ok) {
    throw new Error(`hello 流水线生成失败: ${runRes.error}`);
  }

  const dateStr = formatShanghaiDate();
  const drafts = runRes.data.map((payload, idx) =>
    validateFoundryDraftItem({
      kind: 'intel_card',
      target: 'garden',
      title: payload.title,
      dedupe_key: `hello:${dateStr}:${idx + 1}:${normalizeUrl(payload.source_url)}`,
      payload,
      source: {
        worker: runRes.workerId || hubDecision.primaryWorker.id,
        model: runRes.modelUsed || hubDecision.modelA,
        promptVersion: promptTpl.version,
        jobId: runRes.jobId,
        urls: [payload.source_url],
        fetchedAt: new Date().toISOString(),
      },
      scores: {
        stars: payload.stars,
        repairs: runRes.repairs,
      },
    })
  );

  if (dryRun) {
    console.log(`[hello --dry-run] 已生成并校验 ${drafts.length} 条测试草稿（未写入 Git 与站点）：`);
    for (const d of drafts) {
      console.log(`  - [${d.payload.stars}★] ${d.title} (${d.payload.source_url})`);
    }
    return { dryRun: true, drafts };
  }

  const importRes = await site.importDrafts(drafts);
  const archive = archivePipelineRun({
    dataDir: resolveFoundryDataDir(env),
    pipeline: 'hello',
    dateStr,
    rawItems: drafts.map((d) => ({ title: d.title, source_url: d.payload.source_url })),
    cards: drafts,
    report: {
      pipeline: 'hello',
      dateStr,
      generated: drafts.length,
      imported: importRes,
      worker: runRes.workerId,
      model: runRes.modelUsed,
    },
  });

  console.log(
    `[hello] 完成：生成 ${drafts.length} 条，入库 ${importRes.inserted} 条（重复 ${importRes.duplicates}，失败 ${importRes.failed}），归档：${archive.targetDir}`
  );
  return { drafts, importRes, archive };
}
