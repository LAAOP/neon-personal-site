import { validateFoundryDraftItem, validatePayloadByKind } from '../../../src/utils/foundrySchemas.js';

/**
 * 从模型响应文本中稳健提取首个合法 JSON 对象或数组
 */
export function extractJsonFromText(rawText) {
  let s = String(rawText || '').trim();
  if (!s) {
    throw new Error('模型返回为空');
  }

  // 剥离推理模型的 <think>...</think>
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // 优先剥离 ```json ... ``` 围栏
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenceMatch) {
    const inner = fenceMatch[1].trim();
    try {
      return JSON.parse(inner);
    } catch {
      s = inner;
    }
  }

  // 直接尝试解析
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      return JSON.parse(s);
    } catch {
      // fall through to balanced scan
    }
  }

  // 平衡括号扫描提取首个完整 JSON 对象/数组
  const startObj = s.indexOf('{');
  const startArr = s.indexOf('[');
  let start = -1;
  if (startObj >= 0 && startArr >= 0) start = Math.min(startObj, startArr);
  else start = Math.max(startObj, startArr);

  if (start < 0) {
    throw new Error('响应中未找到 JSON 起始符号 { 或 [');
  }

  const openChar = s[start];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let escaped = false;

  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        const candidate = s.slice(start, i + 1);
        return JSON.parse(candidate);
      }
    }
  }

  throw new Error('未能提取到括号完整的 JSON 片段');
}

export function validateDraftPayload(kind, payload) {
  return validatePayloadByKind(kind, payload);
}

export function validateDraftRecord(item) {
  return validateFoundryDraftItem(item);
}

/**
 * 派单执行并校验 JSON，不合格时在原会话 followup 返修（最多 maxRepairs=2 次），仍失败则丢弃
 */
export async function runJsonTaskWithRepair({
  hubClient,
  jobInput,
  validate,
  maxRepairs = 2,
}) {
  const submitRes = await hubClient.submitJob(jobInput);
  let job = submitRes?.job || submitRes;
  if (!job || job.status !== 'succeeded') {
    return {
      ok: false,
      jobId: job?.id || '',
      workerId: job?.assignedWorker || '',
      modelUsed: job?.modelUsed || jobInput.model || '',
      error: job?.error || `Hub 任务失败 (status=${job?.status || 'unknown'})`,
      rawText: job?.resultText || '',
    };
  }

  let attempts = 0;
  while (true) {
    const rawText = String(job.resultText || '');
    try {
      const parsed = extractJsonFromText(rawText);
      const clean = typeof validate === 'function' ? validate(parsed) : parsed;
      return {
        ok: true,
        data: clean,
        jobId: job.id,
        workerId: job.assignedWorker || '',
        modelUsed: job.modelUsed || jobInput.model || '',
        repairs: attempts,
        rawText,
      };
    } catch (err) {
      const reason = err?.message || 'JSON 格式或 Schema 校验失败';
      if (attempts >= maxRepairs || !job.id) {
        return {
          ok: false,
          jobId: job.id || '',
          workerId: job.assignedWorker || '',
          modelUsed: job.modelUsed || jobInput.model || '',
          repairs: attempts,
          error: reason,
          rawText,
        };
      }
      attempts += 1;
      const repairPrompt = [
        `你上一条输出的 JSON 未通过严格 Schema 校验，具体错误：${reason}`,
        '请立即修正并只输出合法的纯 JSON（不要输出解释、前缀或多余文字）。',
      ].join('\n');
      const followRes = await hubClient.followupJob(job.id, { prompt: repairPrompt });
      job = followRes?.job || followRes;
      if (!job || job.status !== 'succeeded') {
        return {
          ok: false,
          jobId: job?.id || '',
          workerId: job?.assignedWorker || '',
          modelUsed: job?.modelUsed || jobInput.model || '',
          repairs: attempts,
          error: job?.error || `followup 返修执行失败: ${reason}`,
          rawText: job?.resultText || '',
        };
      }
    }
  }
}

/**
 * 本地离线冒烟：验证 JSON 提取、Schema 拦截（含危险协议）及 followup 返修闭环
 */
export async function runDrySmokeJsonRepair() {
  let followupCount = 0;
  const mockHubClient = {
    async submitJob() {
      return {
        job: {
          id: 'dry-smoke-job-1',
          status: 'succeeded',
          assignedWorker: 'tokenhub',
          modelUsed: 'mock-free-a',
          resultText: '```json\n{"title":"Bad","one_liner":"test","why_it_matters":"test","key_points":["a"],"tags":["情报"],"category":"AI","stars":4,"source_url":"javascript:alert(1)"}\n```',
        },
      };
    },
    async followupJob(jobId) {
      followupCount += 1;
      return {
        job: {
          id: jobId,
          status: 'succeeded',
          assignedWorker: 'tokenhub',
          modelUsed: 'mock-free-a',
          resultText: JSON.stringify({
            title: 'DryRun Smoke Card',
            one_liner: '本地离线 Schema 返修验证通过',
            why_it_matters: '验证了危险协议拦截与同会话返修机制正常工作',
            key_points: ['拦截危险协议链接', 'followup 返修一次通过'],
            how_to_try: 'node scripts/foundry/run.mjs intel --dry-run',
            tags: ['情报', 'AI'],
            category: 'AI 工具',
            stars: 4,
            quotes: [{ text: '验证了危险协议拦截', from: '摘要原文' }],
            source_url: 'https://github.com/example/neon-foundry-smoke',
          }),
        },
      };
    },
  };

  const res = await runJsonTaskWithRepair({
    hubClient: mockHubClient,
    jobInput: { title: 'dry-smoke', prompt: 'smoke' },
    validate: (data) => validatePayloadByKind('intel_card', data),
    maxRepairs: 2,
  });

  if (!res.ok || res.repairs !== 1 || followupCount !== 1) {
    throw new Error(`JSON Schema 返修冒烟未达预期: ${JSON.stringify(res)}`);
  }
  return res;
}
