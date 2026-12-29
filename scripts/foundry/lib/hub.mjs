/**
 * AI Dispatch Hub 本地 REST 客户端与 free_only 安全守卫
 * 铁律：严禁调用 POST /api/mode 切换费用模式！
 */

export function getHubUrl(env = process.env) {
  return String(env.HUB_URL || 'http://127.0.0.1:47890').trim().replace(/\/+$/, '');
}

export function extractAvailableModels(worker) {
  const raw = Array.isArray(worker?.availableModels)
    ? worker.availableModels
    : Array.isArray(worker?.models)
      ? worker.models
      : [];
  const out = [];
  const seen = new Set();
  for (const m of raw) {
    const id = typeof m === 'string' ? m : String(m?.id || m?.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  if (worker?.model && !seen.has(worker.model)) {
    out.unshift(String(worker.model));
  }
  return out;
}

export function isWorkerEligibleForFoundry(worker, { allowPaid = false, taskType = 'analyze' } = {}) {
  if (!worker || worker.enabled === false) {
    return { ok: false, reason: '已禁用' };
  }
  if (['not_installed', 'need_login', 'invalid_key'].includes(worker.authStatus)) {
    return { ok: false, reason: `鉴权不可用 (${worker.authStatus})` };
  }
  if (worker.status === 'quota_exhausted') {
    return { ok: false, reason: '额度已耗尽' };
  }
  if (worker.cooldownUntil && Date.now() < Number(worker.cooldownUntil)) {
    return { ok: false, reason: '限流冷却中' };
  }
  const tier = worker.effectiveCostTier || worker.costTier || 'paid';
  if (!allowPaid && (tier === 'paid' || worker.lockedByMode)) {
    return { ok: false, reason: `付费节点已锁定 (tier=${tier})` };
  }
  const caps = new Set(Array.isArray(worker.capabilities) ? worker.capabilities : []);
  if (['text', 'analyze', 'doc'].includes(taskType)) {
    const supportsText =
      caps.has('text') ||
      caps.has('analyze') ||
      caps.has('doc') ||
      worker.adapter === 'openai-api';
    if (!supportsText) {
      return { ok: false, reason: '不支持纯文本分析任务' };
    }
  }
  return { ok: true, reason: '可用' };
}

/**
 * 纯函数策略评估：可在无网络情况下做单元测试式校验
 */
export function evaluateHubPolicy(overview, { allowPaid = false, taskType = 'analyze' } = {}) {
  if (!overview || typeof overview !== 'object') {
    return { ok: false, code: 'INVALID_OVERVIEW', reason: 'Hub overview 响应为空或格式异常' };
  }
  const hubInfo = overview.hub || overview;
  const mode = String(hubInfo.mode || '').trim();
  const paused = Boolean(hubInfo.paused);

  if (mode !== 'free_only' && !allowPaid) {
    return {
      ok: false,
      code: 'MODE_NOT_FREE_ONLY',
      mode,
      reason: `Hub 当前模式为 "${mode || 'unknown'}"，非 free_only；出于防扣费安全守卫拒绝执行（请先在监工大屏切换为 free_only，或显式传入 --allow-paid）`,
    };
  }

  if (paused) {
    return {
      ok: false,
      code: 'HUB_PAUSED',
      mode,
      reason: 'Hub 当前处于暂停调度状态 (paused=true)，请先恢复后再试',
    };
  }

  const workers = Array.isArray(overview.workers) ? overview.workers : [];
  const reasons = [];
  const eligible = [];
  for (const w of workers) {
    const chk = isWorkerEligibleForFoundry(w, { allowPaid, taskType });
    if (chk.ok) eligible.push(w);
    else reasons.push(`${w.name || w.id}: ${chk.reason}`);
  }

  if (eligible.length === 0) {
    return {
      ok: false,
      code: 'NO_FREE_WORKER',
      mode,
      reason: `当前无可用免费文本 Worker（${reasons.join('；') || 'workers 为空'}）`,
    };
  }

  // 优先选 TokenHub / openai-api 高并发免费文本节点
  eligible.sort((a, b) => {
    const aApi = a.adapter === 'openai-api' ? 100 : 0;
    const bApi = b.adapter === 'openai-api' ? 100 : 0;
    const aFree = (a.effectiveCostTier || a.costTier) === 'free' ? 50 : 20;
    const bFree = (b.effectiveCostTier || b.costTier) === 'free' ? 50 : 20;
    return bApi + bFree + (b.priority || 0) - (aApi + aFree + (a.priority || 0));
  });

  const primaryWorker = eligible[0];
  const models = extractAvailableModels(primaryWorker);
  const modelA = models[0] || primaryWorker.model || '';
  const modelB = models.find((m) => m !== modelA) || modelA;

  return {
    ok: true,
    mode,
    primaryWorker,
    eligibleWorkers: eligible,
    models,
    modelA,
    modelB,
  };
}

async function requestJson(url, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Hub HTTP ${res.status}: ${data?.error || text.slice(0, 200)}`);
  }
  return data;
}

export async function fetchHubOverview(hubUrl = getHubUrl()) {
  return requestJson(`${hubUrl}/api/overview`, { method: 'GET', timeoutMs: 8000 });
}

export async function checkHubReady({ hubUrl = getHubUrl(), allowPaid = false, taskType = 'analyze' } = {}) {
  const overview = await fetchHubOverview(hubUrl);
  const decision = evaluateHubPolicy(overview, { allowPaid, taskType });
  if (!decision.ok) {
    const err = new Error(decision.reason);
    err.code = decision.code;
    throw err;
  }
  return decision;
}

export function createHubClient({ hubUrl = getHubUrl(), mode = 'free_only', allowPaid = false } = {}) {
  return {
    hubUrl,
    mode,
    async getOverview() {
      return fetchHubOverview(hubUrl);
    },
    async submitJob(input) {
      const timeoutSec = Math.max(30, Number(input.timeoutSec || 180));
      return requestJson(`${hubUrl}/api/jobs`, {
        method: 'POST',
        timeoutMs: (timeoutSec + 30) * 1000,
        body: {
          ...input,
          mode: allowPaid ? input.mode || mode : 'free_only',
          allowPaidOverride: allowPaid,
          caller: input.caller || 'neon-foundry',
          wait: input.wait !== false,
          timeoutSec,
        },
      });
    },
    async submitBatch({ tasks, cwd, timeoutSec = 360 }) {
      return requestJson(`${hubUrl}/api/jobs/batch`, {
        method: 'POST',
        timeoutMs: (timeoutSec + 30) * 1000,
        body: {
          tasks: tasks.map((t) => ({
            ...t,
            mode: allowPaid ? t.mode || mode : 'free_only',
            allowPaidOverride: allowPaid,
            caller: t.caller || 'neon-foundry',
          })),
          cwd,
          mode: allowPaid ? mode : 'free_only',
          caller: 'neon-foundry',
          wait: true,
          timeoutSec,
        },
      });
    },
    async followupJob(jobId, { prompt, timeoutSec = 180 } = {}) {
      return requestJson(`${hubUrl}/api/jobs/${encodeURIComponent(jobId)}/followup`, {
        method: 'POST',
        timeoutMs: (timeoutSec + 30) * 1000,
        body: {
          prompt,
          wait: true,
          timeoutSec,
        },
      });
    },
    async cancelJob(jobId) {
      return requestJson(`${hubUrl}/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        timeoutMs: 10000,
        body: {},
      });
    },
  };
}
