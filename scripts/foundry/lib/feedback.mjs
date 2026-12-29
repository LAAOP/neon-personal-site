import fs from 'node:fs';
import path from 'node:path';
import { FOUNDRY_DIR } from './site.mjs';

/**
 * 读取提示词模板并解析头部 promptVersion
 */
export function loadPromptTemplate(relPath) {
  const fullPath = path.join(FOUNDRY_DIR, 'prompts', relPath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  let version = 'v1.0.0';
  let bodyStart = 0;

  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line === '---') {
        bodyStart = i + 1;
        break;
      }
      const m = /^promptVersion\s*:\s*(.+)$/i.exec(line);
      if (m) version = m[1].trim();
    }
  } else {
    const m = /^promptVersion\s*:\s*(.+)$/i.exec(lines[0]?.trim() || '');
    if (m) {
      version = m[1].trim();
      bodyStart = 1;
    }
  }

  return {
    version,
    body: lines.slice(bodyStart).join('\n').trim(),
  };
}

/**
 * 将站长驳回理由与修改对比整理为「避免事项」段落，注入下次提示词
 */
export function buildAvoidanceBlock(feedbackData = {}) {
  const rejected = Array.isArray(feedbackData?.rejected) ? feedbackData.rejected : [];
  const edited = Array.isArray(feedbackData?.edited) ? feedbackData.edited : [];

  if (rejected.length === 0 && edited.length === 0) {
    return '（暂无历史驳回或人工修改反馈，请保持高信息密度、客观准确、忠实于原文摘要。）';
  }

  const lines = ['【历史审核反馈 · 请严格避免以下问题】'];

  if (rejected.length > 0) {
    const reasonCounts = new Map();
    const examples = [];
    for (const item of rejected.slice(0, 20)) {
      const reason = String(item.reject_reason || '质量不达标').trim();
      reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
      if (examples.length < 6) {
        examples.push(`- 曾被驳回《${String(item.title || '').slice(0, 48)}》→ 原因：${reason}`);
      }
    }
    const topReasons = Array.from(reasonCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([r, c]) => `${r}(${c}次)`)
      .join('；');
    lines.push(`高频驳回原因：${topReasons}`);
    lines.push(...examples);
  }

  if (edited.length > 0) {
    const fieldCount = new Map();
    for (const item of edited.slice(0, 20)) {
      for (const f of item.editedFields || []) {
        fieldCount.set(f.field, (fieldCount.get(f.field) || 0) + 1);
      }
    }
    if (fieldCount.size > 0) {
      const topFields = Array.from(fieldCount.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([k, v]) => `${k}(${v}次)`)
        .join('、');
      lines.push(`站长常手工修正字段：${topFields}，请在生成时直接按精炼、准确风格一次到位。`);
    }
  }

  return lines.join('\n');
}
