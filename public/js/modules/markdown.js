import { escapeHtml } from '../api.js';

/**
 * 灵感一闪轻量化 Markdown 渲染（先严格 escapeHtml，再做白名单行内/块级替换）
 */
export function renderSparkMarkdown(text) {
  const escaped = escapeHtml(text);
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inList = false;
  let inCode = false;

  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(
        /(^|[\s])#([\p{L}\p{N}_/-]{1,24})/gu,
        '$1<span class="inline-hashtag" data-click-hashtag="$2">#$2</span>'
      );

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      if (!inCode) {
        out.push('<pre><code>');
        inCode = true;
      } else {
        out.push('</code></pre>');
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      out.push(`${line}\n`);
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(line.slice(2))}</li>`);
    } else if (line.trim() === '') {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

/**
 * 成果展示「剧本 / 文档」安全 Markdown 渲染器
 * - 严格先 escapeHtml 再白名单解析
 * - 支持 h1–h4（返回 TOC 目录数组）、有序/无序列表、引用、代码块、分隔线、表格
 * - 链接仅允许 http(s): 协议并强制 rel="noopener noreferrer" target="_blank"
 * - 图片仅允许站内 /media/works/ 地址
 * - 剧本格式增强：【场景】、独立行（动作）、角色名：台词
 */
export function renderScriptMarkdown(rawText) {
  const escaped = escapeHtml(String(rawText || ''));
  const lines = escaped.split(/\r?\n/);
  const toc = [];
  const out = [];

  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let inCode = false;
  let codeLang = '';
  let headingIdx = 0;

  const closeListsAndQuote = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
    if (inQuote) {
      out.push('</blockquote>');
      inQuote = false;
    }
  };

  const renderInline = (s) => {
    // 保护行内代码不被后续正则改写
    const codeTokens = [];
    let str = s.replace(/`([^`]+)`/g, (_, inner) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${inner}</code>`);
      return `\u0000CODE_${idx}\u0000`;
    });

    // 站内图片：仅允许 /media/works/...
    str = str.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      if (/^\/media\/works\/[A-Za-z0-9._/%-]+$/.test(url)) {
        return `<figure class="works-script-figure"><img src="${url}" alt="${alt}" loading="lazy" decoding="async" />${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
      }
      return `<span class="works-script-blocked-img">[受限图片已拦截：${alt || 'image'}]</span>`;
    });

    // 外链：仅允许 http:// 或 https://，且禁止出现已转义引号/尖括号实体
    str = str.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s&"'<>]+(?:&(?!quot;|#39;|lt;|gt;)[^)\s&"'<>]*)*)\)/gi, (_, label, url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    str = str
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

    return str.replace(/\u0000CODE_(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '');
  };

  const isTableSeparator = (line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  const splitTableCells = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    // 围栏代码块
    const fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      closeListsAndQuote();
      if (!inCode) {
        inCode = true;
        codeLang = fenceMatch[1] || '';
        out.push(
          `<pre class="works-script-pre"${codeLang ? ` data-lang="${codeLang}"` : ''}><code>`
        );
      } else {
        inCode = false;
        codeLang = '';
        out.push('</code></pre>');
      }
      continue;
    }

    if (inCode) {
      out.push(`${line}\n`);
      continue;
    }

    // 空行
    if (!trimmed) {
      closeListsAndQuote();
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeListsAndQuote();
      out.push('<hr class="works-script-hr" />');
      continue;
    }

    // 标题 h1–h4
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      closeListsAndQuote();
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2].trim();
      headingIdx += 1;
      const hid = `script-sec-${headingIdx}`;
      if (level <= 2) {
        toc.push({ id: hid, level, text: rawTitle });
      }
      out.push(`<h${level} id="${hid}" class="works-script-h works-script-h${level}">${renderInline(rawTitle)}</h${level}>`);
      continue;
    }

    // 表格（当前行含 | 且下一行是分隔行）
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      closeListsAndQuote();
      const headers = splitTableCells(trimmed);
      i += 1; // 跳过分隔行
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|') && lines[i + 1].trim() !== '') {
        i += 1;
        rows.push(splitTableCells(lines[i]));
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows
            .map(
              (r) =>
                `<tr>${headers
                  .map((_, idx) => `<td>${renderInline(r[idx] || '')}</td>`)
                  .join('')}</tr>`
            )
            .join('')}</tbody>`
        : '';
      out.push(`<div class="works-script-table-wrap"><table class="works-script-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // 引用（escapeHtml 已把 > 转为 &gt;）
    if (/^&gt;\s?/.test(trimmed)) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (!inQuote) {
        out.push('<blockquote class="works-script-quote">');
        inQuote = true;
      }
      out.push(`<p>${renderInline(trimmed.replace(/^&gt;\s?/, ''))}</p>`);
      continue;
    }

    // 无序列表
    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (inQuote) {
        out.push('</blockquote>');
        inQuote = false;
      }
      if (!inUl) {
        out.push('<ul class="works-script-list">');
        inUl = true;
      }
      out.push(`<li>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    // 有序列表
    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (inQuote) {
        out.push('</blockquote>');
        inQuote = false;
      }
      if (!inOl) {
        out.push('<ol class="works-script-list">');
        inOl = true;
      }
      out.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    closeListsAndQuote();

    // 剧本格式增强 1：【场景】分隔条
    const sceneMatch = /^【([^】]{1,80})】(.*)$/.exec(trimmed);
    if (sceneMatch) {
      out.push(
        `<div class="works-script-scene"><span class="works-script-scene-tag">SCENE // ${renderInline(sceneMatch[1])}</span>${
          sceneMatch[2].trim() ? `<span class="works-script-scene-sub">${renderInline(sceneMatch[2].trim())}</span>` : ''
        }</div>`
      );
      continue;
    }

    // 剧本格式增强 2：独立行（动作 / 舞台指示）
    if (/^（[^）]{1,200}）$/.test(trimmed) || /^\([^)]{1,200}\)$/.test(trimmed)) {
      out.push(`<p class="works-script-stage-dir">${renderInline(trimmed)}</p>`);
      continue;
    }

    // 剧本格式增强 3：角色名：台词（避免把 http:// 误识别为角色名）
    const dialogueMatch = /^([\u4e00-\u9fffA-Za-z0-9_·\s]{1,18})[：:](?!\/\/)\s*(.+)$/.exec(trimmed);
    if (dialogueMatch && !/^https?$/i.test(dialogueMatch[1].trim())) {
      const role = dialogueMatch[1].trim();
      const speech = dialogueMatch[2].trim();
      out.push(
        `<div class="works-script-dialogue"><span class="works-script-speaker">${role}</span><span class="works-script-speech">${renderInline(speech)}</span></div>`
      );
      continue;
    }

    out.push(`<p>${renderInline(trimmed)}</p>`);
  }

  closeListsAndQuote();
  if (inCode) out.push('</code></pre>');

  return {
    html: out.join('\n'),
    toc,
  };
}

/**
 * 开源软件推荐详情安全 Markdown 渲染器
 * - 严格先 escapeHtml 再白名单解析
 * - 支持 h1–h4、无序/有序列表、引用、表格、分隔线、带一键复制按钮的代码块
 * - 外链仅允许 http(s):// 且强制 target="_blank" rel="noopener noreferrer"
 * - 图片仅允许站内 /uploads/、/images/、/media/works/ 路径
 */
export function renderOssMarkdown(rawText) {
  const escaped = escapeHtml(String(rawText || ''));
  if (!escaped.trim()) {
    return '<p class="oss-md-empty">暂无详细评测笔记，欢迎直接前往 GitHub 仓库查看官方文档。</p>';
  }

  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let inCode = false;
  let codeLang = '';
  let codeLines = [];

  const closeBlocks = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
    if (inQuote) {
      out.push('</blockquote>');
      inQuote = false;
    }
  };

  const flushCode = () => {
    const langTag = codeLang ? `<span class="oss-code-lang">${codeLang}</span>` : '<span class="oss-code-lang">CODE</span>';
    out.push(
      `<div class="oss-code-block"><div class="oss-code-head">${langTag}<button type="button" class="btn btn-sm btn-ghost oss-code-copy-btn" data-copy-code="1">复制代码</button></div><pre class="oss-md-pre"><code>${codeLines.join('\n')}</code></pre></div>`
    );
    inCode = false;
    codeLang = '';
    codeLines = [];
  };

  const renderInline = (s) => {
    const codeTokens = [];
    let str = s.replace(/`([^`]+)`/g, (_, inner) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${inner}</code>`);
      return `\u0000OSSCODE_${idx}\u0000`;
    });

    // 站内图片白名单
    str = str.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      if (/^\/(?:uploads|images|media\/works)\/[A-Za-z0-9._/%-]+$/.test(url) && !url.includes('..')) {
        return `<figure class="oss-md-figure"><img src="${url}" alt="${alt}" loading="lazy" decoding="async" />${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
      }
      return `<span class="oss-md-blocked">[受限图片已拦截：${alt || 'image'}]</span>`;
    });

    // 安全外链
    str = str.replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s&"'<>]+(?:&(?!quot;|#39;|lt;|gt;)[^)\s&"'<>]*)*)\)/gi,
      (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
    );

    str = str
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

    return str.replace(/\u0000OSSCODE_(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '');
  };

  const isTableSep = (line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  const splitCells = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    const fence = /^```([A-Za-z0-9_+-]*)\s*$/.exec(trimmed);
    if (fence) {
      closeBlocks();
      if (!inCode) {
        inCode = true;
        codeLang = fence[1] || '';
        codeLines = [];
      } else {
        flushCode();
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      closeBlocks();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeBlocks();
      out.push('<hr class="oss-md-hr" />');
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      closeBlocks();
      const lv = heading[1].length;
      out.push(`<h${lv} class="oss-md-h oss-md-h${lv}">${renderInline(heading[2].trim())}</h${lv}>`);
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      closeBlocks();
      const headers = splitCells(trimmed);
      i += 1;
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|') && lines[i + 1].trim() !== '') {
        i += 1;
        rows.push(splitCells(lines[i]));
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows
            .map((r) => `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] || '')}</td>`).join('')}</tr>`)
            .join('')}</tbody>`
        : '';
      out.push(`<div class="works-script-table-wrap"><table class="works-script-table">${thead}${tbody}</table></div>`);
      continue;
    }

    if (/^&gt;\s?/.test(trimmed)) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (!inQuote) {
        out.push('<blockquote class="oss-md-quote">');
        inQuote = true;
      }
      out.push(`<p>${renderInline(trimmed.replace(/^&gt;\s?/, ''))}</p>`);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (inQuote) {
        out.push('</blockquote>');
        inQuote = false;
      }
      if (!inUl) {
        out.push('<ul class="oss-md-list">');
        inUl = true;
      }
      out.push(`<li>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (inQuote) {
        out.push('</blockquote>');
        inQuote = false;
      }
      if (!inOl) {
        out.push('<ol class="oss-md-list">');
        inOl = true;
      }
      out.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    closeBlocks();
    out.push(`<p>${renderInline(trimmed)}</p>`);
  }

  closeBlocks();
  if (inCode) flushCode();
  return out.join('\n');
}
