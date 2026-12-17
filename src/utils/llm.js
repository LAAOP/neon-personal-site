import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT_DIR } from '../config.js';
import {
  decryptSecret,
  encryptSecret,
  validateAndSanitizeImageBuffer,
} from './security.js';

const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');
const MAX_GENERATED_IMAGE_BYTES = 15 * 1024 * 1024;

export function getSiteSetting(db, key) {
  return db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key)?.value || '';
}

export function setSiteSetting(db, key, value) {
  db.prepare(
    'INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value || ''));
}

function getDecryptedSetting(db, key) {
  const raw = getSiteSetting(db, key);
  if (!raw) return '';
  if (!raw.startsWith('enc:')) {
    const enc = encryptSecret(raw);
    setSiteSetting(db, key, enc);
    return raw;
  }
  return decryptSecret(raw);
}

/**
 * 统一读取站内 LLM 与可选生图接口配置（密钥自动解密，永不对外回显明文）
 */
export function getLlmConfig(db) {
  const apiUrl = getSiteSetting(db, 'llm_api_url').trim();
  const model = getSiteSetting(db, 'llm_model').trim() || 'gpt-4o-mini';
  const apiKey = getDecryptedSetting(db, 'llm_api_key').trim();

  const imgApiUrl = getSiteSetting(db, 'llm_img_api_url').trim();
  const imgModel = getSiteSetting(db, 'llm_img_model').trim();
  const imgApiKey = getDecryptedSetting(db, 'llm_img_api_key').trim();

  return {
    apiUrl,
    model,
    apiKey,
    hasApiKey: Boolean(apiKey),
    imgApiUrl,
    imgModel,
    imgApiKey,
    hasImgApiKey: Boolean(imgApiKey),
  };
}

export function getLlmEngineInfo(db) {
  const cfg = getLlmConfig(db);
  if (cfg.apiUrl && cfg.apiKey) {
    return { mode: 'cloud', model: cfg.model, label: `CLOUD · ${cfg.model}` };
  }
  return { mode: 'local', model: 'local-engine', label: 'LOCAL MODE' };
}

function createCombinedAbort(externalSignal, timeoutMs) {
  const ctrl = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort(new Error(`请求超时 (${timeoutMs}ms)`));
  }, timeoutMs);
  timer.unref?.();

  const onExternalAbort = () => {
    ctrl.abort(externalSignal?.reason || new Error('已取消'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      ctrl.abort(externalSignal.reason || new Error('已取消'));
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: ctrl.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

/**
 * 非流式调用 OpenAI 兼容 /chat/completions 接口
 * 返回 { ok, content, model, error, aborted }
 */
export async function callLlmChat(
  db,
  { messages, temperature = 0.7, maxTokens = 1200, signal = null, timeoutMs = 45000 } = {}
) {
  const cfg = getLlmConfig(db);
  if (!cfg.apiUrl || !cfg.apiKey) {
    return {
      ok: false,
      content: '',
      model: 'local-engine',
      error: '未配置云端大模型 API',
    };
  }

  const endpoint = cfg.apiUrl.replace(/\/+$/, '') + '/chat/completions';
  const abortBridge = createCombinedAbort(signal, timeoutMs);

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        temperature,
        max_tokens: maxTokens,
        messages: Array.isArray(messages) ? messages : [],
      }),
      signal: abortBridge.signal,
    });

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      return {
        ok: false,
        content: '',
        model: cfg.model,
        error: `HTTP ${resp.status}: ${errTxt.slice(0, 160)}`,
      };
    }

    const data = await resp.json().catch(() => ({}));
    const content = String(data?.choices?.[0]?.message?.content || '').trim();
    const actualModel = String(data?.model || cfg.model);
    if (!content) {
      return {
        ok: false,
        content: '',
        model: actualModel,
        error: '上游模型返回空内容',
      };
    }

    return {
      ok: true,
      content,
      model: actualModel,
      error: '',
    };
  } catch (err) {
    const isAbort = err?.name === 'AbortError' || signal?.aborted;
    return {
      ok: false,
      content: '',
      model: cfg.model,
      aborted: Boolean(isAbort && !abortBridge.wasTimedOut()),
      error: abortBridge.wasTimedOut()
        ? `云端大模型请求超时 (${Math.round(timeoutMs / 1000)}s)`
        : err?.message || '云端大模型调用失败',
    };
  } finally {
    abortBridge.cleanup();
  }
}

/**
 * 若站长配置了生图接口（OpenAI 兼容 /images/generations），生成图片并安全落盘至 data/uploads/
 * 未配置或任何上游异常一律返回 null，绝不抛致命错误
 */
export async function generateImageIfConfigured(
  db,
  { prompt, size = '1024x1024', signal = null, timeoutMs = 60000 } = {}
) {
  const cleanPrompt = String(prompt || '').trim().slice(0, 800);
  if (!cleanPrompt) return null;

  const cfg = getLlmConfig(db);
  const imgUrl = cfg.imgApiUrl;
  const imgKey = cfg.imgApiKey || cfg.apiKey;
  const imgModel = cfg.imgModel || 'dall-e-3';

  if (!imgUrl || !imgKey) {
    return null;
  }

  const endpoint = imgUrl.replace(/\/+$/, '') + '/images/generations';
  const abortBridge = createCombinedAbort(signal, timeoutMs);

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${imgKey}`,
      },
      body: JSON.stringify({
        model: imgModel,
        prompt: cleanPrompt,
        n: 1,
        size,
        response_format: 'b64_json',
      }),
      signal: abortBridge.signal,
    });

    if (!resp.ok) {
      return null;
    }

    const data = await resp.json().catch(() => null);
    const first = Array.isArray(data?.data) ? data.data[0] : null;
    if (!first) return null;

    let rawBuf = null;
    if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
      rawBuf = Buffer.from(first.b64_json.trim(), 'base64');
    } else if (typeof first.url === 'string' && /^https?:\/\//i.test(first.url.trim())) {
      const imgResp = await fetch(first.url.trim(), { signal: abortBridge.signal });
      if (!imgResp.ok) return null;
      const arrBuf = await imgResp.arrayBuffer();
      rawBuf = Buffer.from(arrBuf);
    }

    if (!rawBuf || rawBuf.length === 0 || rawBuf.length > MAX_GENERATED_IMAGE_BYTES) {
      return null;
    }

    const sanitized = validateAndSanitizeImageBuffer(rawBuf);
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const filename = `trpg-ai-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${sanitized.ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, filename), sanitized.buffer);
    return `/uploads/${filename}`;
  } catch {
    return null;
  } finally {
    abortBridge.cleanup();
  }
}
