import { api, escapeHtml, showToast } from '../../api.js';
import { renderScriptMarkdown } from '../markdown.js';

/**
 * ScriptViewer：
 * - 72ch 阅读宽 + --font-sans + 行高 1.8 + 顶部阅读进度条 + 左侧 h1/h2 自动目录滚动高亮
 * - 字号 A-/A+、终端绿屏阅读主题切换（--c-success + 扫描线）
 * - 剧本格式增强（角色名：台词 / 【场景】 / （动作））
 * - 导出 .md + 「🎲 以此剧本开房」联动跑团建房 API
 */
export function mountScriptViewer(stageEl, work, ctx = {}) {
  const rawMd = String(work.body_md || work.summary || '').trim();
  const { html, toc } = renderScriptMarkdown(rawMd || '（该剧本暂未录入正文内容）');

  let fontSizePx = 16;
  let greenTerminalMode = false;
  let creatingRoom = false;

  stageEl.innerHTML = `
    <div class="works-script-viewer" data-script-wrap>
      <div class="works-script-progress-track" aria-hidden="true">
        <div class="works-script-progress-fill" data-script-progress></div>
      </div>

      <div class="works-script-toolbar">
        <div class="works-script-tool-left">
          <button class="works-hud-chip" data-sact="font-dec" type="button" title="缩小字号">A−</button>
          <span class="works-script-font-label" data-font-label>16px</span>
          <button class="works-hud-chip" data-sact="font-inc" type="button" title="放大字号">A+</button>
          <button class="works-hud-chip" data-sact="green" type="button" title="切换终端绿屏阅读主题">▓ 终端绿屏</button>
        </div>

        <div class="works-script-tool-right">
          <button class="works-hud-chip" data-sact="export" type="button">⬇ 导出 .md</button>
          <button class="works-hud-chip works-script-trpg-btn" data-sact="trpg" type="button">🎲 以此剧本开房</button>
        </div>
      </div>

      <div class="works-script-body-grid ${toc.length ? 'has-toc' : ''}">
        ${
          toc.length
            ? `
          <aside class="works-script-toc" aria-label="章节目录">
            <div class="works-script-toc-head">INDEX // 章节目录</div>
            <nav class="works-script-toc-list" data-script-toc>
              ${toc
                .map(
                  (item, idx) => `
                <button
                  class="works-toc-item lv-${item.level} ${idx === 0 ? 'active' : ''}"
                  data-toc-target="${escapeHtml(item.id)}"
                  type="button"
                >${escapeHtml(item.text)}</button>
              `
                )
                .join('')}
            </nav>
          </aside>
        `
            : ''
        }

        <div class="works-script-scroll" data-script-scroll>
          <article class="works-script-article" data-script-article>
            <header class="works-script-doc-head">
              <div class="works-script-doc-code">ARCHIVE SCRIPT // DOC-${String(work.id).padStart(4, '0')}</div>
              <h1>${escapeHtml(work.title)}</h1>
              ${work.summary ? `<p class="works-script-doc-summary">${escapeHtml(work.summary)}</p>` : ''}
            </header>
            <div class="works-script-prose">${html}</div>
          </article>
        </div>
      </div>
    </div>
  `;

  const wrap = stageEl.querySelector('[data-script-wrap]');
  const scrollBox = stageEl.querySelector('[data-script-scroll]');
  const article = stageEl.querySelector('[data-script-article]');
  const progressFill = stageEl.querySelector('[data-script-progress]');
  const fontLabel = stageEl.querySelector('[data-font-label]');
  const tocNav = stageEl.querySelector('[data-script-toc]');

  const headingEls = toc.map((t) => stageEl.querySelector(`#${CSS.escape(t.id)}`)).filter(Boolean);

  const syncScrollAndToc = () => {
    if (!scrollBox) return;
    const maxScroll = Math.max(1, scrollBox.scrollHeight - scrollBox.clientHeight);
    const pct = Math.min(100, Math.max(0, (scrollBox.scrollTop / maxScroll) * 100));
    if (progressFill) progressFill.style.width = `${pct}%`;

    if (headingEls.length && tocNav) {
      const boxTop = scrollBox.getBoundingClientRect().top;
      let currentId = headingEls[0].id;
      for (const h of headingEls) {
        const relTop = h.getBoundingClientRect().top - boxTop;
        if (relTop <= 88) {
          currentId = h.id;
        } else {
          break;
        }
      }
      tocNav.querySelectorAll('[data-toc-target]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tocTarget === currentId);
      });
    }
  };

  const applyFontSize = () => {
    if (article) article.style.fontSize = `${fontSizePx}px`;
    if (fontLabel) fontLabel.textContent = `${fontSizePx}px`;
  };

  const handleExportMd = () => {
    const header = `# ${work.title}\n\n${work.summary ? `> ${work.summary}\n\n` : ''}`;
    const content = rawMd.startsWith('#') ? rawMd : `${header}${rawMd}`;
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(work.title || 'script').replace(/[\\/:*?"<>|]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('⬇ 已导出 Markdown 剧本原文', 'ok');
  };

  const handleCreateTrpgRoom = async (btn) => {
    if (creatingRoom) return;
    const user = ctx.getUser?.();
    if (!user) {
      showToast('请先登录后再使用该剧本创建跑团战局', 'err');
      ctx.openAuthLoginModal?.();
      return;
    }

    creatingRoom = true;
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ 正在建房…';
    try {
      const roomTitle = Array.from(String(work.title || '原创剧本战局').trim())
        .slice(0, 60)
        .join('');
      let parsedMeta = {};
      if (work.gen_meta && typeof work.gen_meta === 'object') {
        parsedMeta = work.gen_meta;
      } else if (typeof work.gen_meta === 'string' && work.gen_meta.trim()) {
        try {
          parsedMeta = JSON.parse(work.gen_meta);
        } catch {
          parsedMeta = {};
        }
      }
      const pack = parsedMeta && typeof parsedMeta.trpg_pack === 'object' ? parsedMeta.trpg_pack : null;
      const mergedSynopsis = [work.summary || '', rawMd]
        .filter(Boolean)
        .join('\n\n');
      const synopsis = Array.from(pack ? work.summary || mergedSynopsis : mergedSynopsis)
        .slice(0, 800)
        .join('');

      const payload = pack
        ? {
            title: roomTitle,
            room_type: pack.room_type || '剧本杀',
            max_players: Number(pack.max_players) || 6,
            synopsis,
            acts: Array.isArray(pack.acts) ? pack.acts : undefined,
            ai_kp_enabled: true,
            ai_kp_persona: pack.ai_kp_persona || '',
            ai_kp_outline: pack.ai_kp_outline || '',
            scene: pack.scene || undefined,
            initial_npcs: Array.isArray(pack.initial_npcs) ? pack.initial_npcs : undefined,
            initial_clues: Array.isArray(pack.initial_clues) ? pack.initial_clues : undefined,
          }
        : {
            title: roomTitle,
            room_type: '赛博剧本杀',
            max_players: 6,
            synopsis,
          };

      const { room, seeded } = await api('/api/trpg/rooms', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const extra =
        seeded && (seeded.npcs || seeded.clues)
          ? `（已装配大纲、${seeded.npcs} 名 NPC 与 ${seeded.clues} 条线索）`
          : '';
      showToast(`🎲 已基于《${roomTitle}》创建战局${extra}！`, 'ok');
      ctx.closeInspect?.();
      ctx.jumpToTrpgRoom?.(room.id);
    } catch (err) {
      showToast(`建房失败：${err.message}`, 'err');
    } finally {
      creatingRoom = false;
      btn.disabled = false;
      btn.textContent = prevText;
    }
  };

  const onStageClick = (e) => {
    const tocBtn = e.target.closest('[data-toc-target]');
    if (tocBtn) {
      const targetEl = stageEl.querySelector(`#${CSS.escape(tocBtn.dataset.tocTarget)}`);
      targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const actBtn = e.target.closest('[data-sact]');
    if (!actBtn) return;
    const act = actBtn.dataset.sact;
    if (act === 'font-dec') {
      fontSizePx = Math.max(13, fontSizePx - 1);
      applyFontSize();
    } else if (act === 'font-inc') {
      fontSizePx = Math.min(22, fontSizePx + 1);
      applyFontSize();
    } else if (act === 'green') {
      greenTerminalMode = !greenTerminalMode;
      wrap?.classList.toggle('is-green-terminal', greenTerminalMode);
      actBtn.classList.toggle('active', greenTerminalMode);
    } else if (act === 'export') {
      handleExportMd();
    } else if (act === 'trpg') {
      handleCreateTrpgRoom(actBtn);
    }
  };

  scrollBox?.addEventListener('scroll', syncScrollAndToc, { passive: true });
  stageEl.addEventListener('click', onStageClick);
  applyFontSize();
  syncScrollAndToc();

  return {
    destroy() {
      scrollBox?.removeEventListener('scroll', syncScrollAndToc);
      stageEl.removeEventListener('click', onStageClick);
      stageEl.innerHTML = '';
    },
  };
}
