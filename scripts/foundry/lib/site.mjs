import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FOUNDRY_DIR = path.resolve(LIB_DIR, '..');
export const ENV_FOUNDRY_PATH = path.join(FOUNDRY_DIR, '.env.foundry');

export function loadFoundryEnv({ requireSite = false } = {}) {
  const fileVars = {};
  if (fs.existsSync(ENV_FOUNDRY_PATH)) {
    const lines = fs.readFileSync(ENV_FOUNDRY_PATH, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      fileVars[k] = v;
      if (!process.env[k]) {
        process.env[k] = v;
      }
    }
  }

  const siteUrl = String(process.env.SITE_URL || fileVars.SITE_URL || 'http://127.0.0.1:9000')
    .trim()
    .replace(/\/+$/, '');
  const foundryToken = String(process.env.FOUNDRY_TOKEN || fileVars.FOUNDRY_TOKEN || '').trim();
  const hubUrl = String(process.env.HUB_URL || fileVars.HUB_URL || 'http://127.0.0.1:47890')
    .trim()
    .replace(/\/+$/, '');
  const githubToken = String(process.env.GITHUB_TOKEN || fileVars.GITHUB_TOKEN || '').trim();
  const foundryDataDir = String(process.env.FOUNDRY_DATA_DIR || fileVars.FOUNDRY_DATA_DIR || '').trim();

  if (requireSite) {
    if (!fs.existsSync(ENV_FOUNDRY_PATH) && !foundryToken) {
      throw new Error(
        `未找到 ${ENV_FOUNDRY_PATH}，且环境变量 FOUNDRY_TOKEN 未设置。请复制 .env.foundry.example 为 .env.foundry 并填写令牌（或使用 --dry-run）。`
      );
    }
    if (Buffer.byteLength(foundryToken, 'utf8') < 32) {
      throw new Error('FOUNDRY_TOKEN 缺失或长度不足 32 字节，无法向站点导入草稿（可使用 --dry-run 本地验证）。');
    }
  }

  return {
    siteUrl,
    foundryToken,
    hubUrl,
    githubToken,
    foundryDataDir,
    hasSiteAuth: Buffer.byteLength(foundryToken, 'utf8') >= 32,
  };
}

export function createSiteClient(env) {
  const siteUrl = env.siteUrl;
  const token = env.foundryToken;

  async function apiCall(endpoint, { method = 'GET', body, timeoutMs = 15000 } = {}) {
    if (Buffer.byteLength(token || '', 'utf8') < 32) {
      throw new Error('FOUNDRY_TOKEN 未配置或不足 32 字节');
    }
    const res = await fetch(`${siteUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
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
      throw new Error(`站点接口 ${endpoint} 返回 HTTP ${res.status}: ${data?.error || text.slice(0, 200)}`);
    }
    return data;
  }

  return {
    async importDrafts(items) {
      if (!Array.isArray(items) || items.length === 0) {
        return { inserted: 0, duplicates: 0, failed: 0, results: [] };
      }
      let inserted = 0;
      let duplicates = 0;
      let failed = 0;
      const results = [];
      for (let i = 0; i < items.length; i += 50) {
        const chunk = items.slice(i, i + 50);
        const r = await apiCall('/api/foundry/drafts', {
          method: 'POST',
          body: { items: chunk },
        });
        inserted += Number(r.inserted || 0);
        duplicates += Number(r.duplicates || 0);
        failed += Number(r.failed || 0);
        if (Array.isArray(r.results)) results.push(...r.results);
      }
      return { inserted, duplicates, failed, results };
    },

    async fetchFeedback(kind = '', since = '') {
      const qs = new URLSearchParams();
      if (kind) qs.set('kind', kind);
      if (since) qs.set('since', since);
      const q = qs.toString();
      return apiCall(`/api/foundry/feedback${q ? `?${q}` : ''}`);
    },

    async fetchContext(kind) {
      return apiCall(`/api/foundry/context/${encodeURIComponent(kind)}`);
    },

    async fetchPublicGardenIntel({ range = '7d', limit = 50 } = {}) {
      const res = await fetch(
        `${siteUrl}/api/garden?tag=${encodeURIComponent('情报')}&range=${encodeURIComponent(range)}&limit=${limit}`,
        { signal: AbortSignal.timeout(12000) }
      );
      if (!res.ok) {
        throw new Error(`获取花园情报失败: HTTP ${res.status}`);
      }
      return res.json();
    },
  };
}
