import {
  $,
  $$,
  api,
  closeModal,
  escapeHtml,
  openModal,
  readFileAsDataUrl,
  showToast,
  timeTagHtml,
} from '../api.js';
import { createGameBridge } from './arcade-bridge.js';
import {
  LINT_FIX_SUGGESTIONS,
  buildIterationPrompt,
  buildNewGamePrompt,
} from './arcade-prompts.js';

const CN_SLUG_MAP = [
  ['赛博', 'cyber'], ['霓虹', 'neon'], ['贪吃蛇', 'snake'], ['打砖块', 'breaker'],
  ['俄罗斯方块', 'tetris'], ['扫雷', 'mines'], ['塔防', 'defense'], ['跑酷', 'runner'],
  ['乒乓', 'pong'], ['协议', 'protocol'], ['破解', 'breach'], ['神经元', 'neural'],
  ['防火墙', 'firewall'], ['信号', 'signal'], ['夜城', 'nightcity'], ['潜艇', 'sub'],
  ['太空', 'space'], ['星际', 'star'], ['迷宫', 'maze'], ['射击', 'shooter'],
  ['弹幕', 'danmaku'], ['赛车', 'racer'], ['战机', 'fighter'], ['冒险', 'quest'],
  ['卡牌', 'card'], ['节奏', 'rhythm'], ['合成', 'merge'], ['消除', 'match'],
  ['像素', 'pixel'], ['加密', 'cipher'], ['双人', 'duel'], ['测试', 'test'],
  ['机台', 'cab'], ['游戏', 'game'], ['黑墙', 'blackwall'], ['暗影', 'shadow'],
];

let initialized = false;
let getUserFn = () => null;
let onReloadArcade = null;
let onOpenArcadeRoom = null;

// 抽屉运行态
let drawerOpen = false;
let mode = 'create'; // 'create' | 'edit'
let activeTab = 'meta'; // 'meta' | 'code' | 'preview'
let currentSlug = '';
let currentGame = null;
let versionsList = [];
let selectedAspect = '16:9';
let selectedMpMode = 'solo'; // 'solo' | 'local' | 'online' | 'both'
let lastTestRoomCode = '';
let slugManuallyEdited = false;
let slugCheckTimer = null;
let isDirty = false;
let controlsRows = [];
let achievementsRows = [];

// Tab 3 迷你试玩与开发者控制台状态
let miniBridge = null;
let miniIframe = null;
let miniPaused = false;
let miniMuted = false;
let previewVersionNum = 0;
let consoleFilter = 'all'; // 'all' | 'log' | 'traffic'
let consoleEntries = [];

function slugifyTitle(rawTitle) {
  let s = String(rawTitle || '').trim().toLowerCase();
  for (const [cn, en] of CN_SLUG_MAP) {
    if (s.includes(cn)) s = s.split(cn).join(`-${en}-`);
  }
  const ascii = s
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 36);
  if (ascii.length >= 2) return ascii;
  // 纯生僻汉字时基于内容生成稳定简短 slug
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return `arcade-${(hash % 9000 + 1000).toString(36)}`;
}

function setDirty(flag) {
  isDirty = Boolean(flag);
  const el = $('#stDirtyIndicator');
  if (el) {
    el.textContent = isDirty ? '● 有未保存修改' : '✓ 已同步';
    el.style.color = isDirty ? 'var(--c-highlight)' : 'var(--c-success)';
  }
}

function destroyMiniPlayer() {
  if (miniBridge) {
    miniBridge.destroy();
    miniBridge = null;
  }
  if (miniIframe) {
    miniIframe.remove();
    miniIframe = null;
  }
  miniPaused = false;
  if ($('#stMiniPauseBtn')) $('#stMiniPauseBtn').textContent = '⏸ 暂停';
}

function switchStudioTab(tab) {
  activeTab = tab;
  $$('#arcadeStudioTabs [data-studio-tab]').forEach((b) =>
    b.classList.toggle('active', b.dataset.studioTab === tab)
  );
  ['meta', 'code', 'preview'].forEach((t) => {
    const pane = $(`#studioPane-${t}`);
    if (pane) pane.style.display = t === tab ? 'flex' : 'none';
  });
  if (tab === 'preview') {
    syncPreviewSelectorAndMount();
  }
}

/* ==================== 1. 基本信息表单 & 操作说明编辑器 ==================== */

function renderControlsEditor() {
  const wrap = $('#stControlsEditor');
  if (!wrap) return;
  if (!controlsRows.length) {
    wrap.innerHTML = '<div class="gb-time">暂无按键说明，点击右上角「+ 添加按键」。</div>';
    return;
  }
  wrap.innerHTML = controlsRows
    .map(
      (row, idx) => `
      <div class="arcade-ctrl-edit-row" data-ctrl-idx="${idx}">
        <input type="text" maxlength="24" placeholder="按键（如 ←→ / Space）" value="${escapeHtml(row.keys)}" data-ctrl-field="keys" />
        <input type="text" maxlength="60" placeholder="操作说明（如 移动挡板）" value="${escapeHtml(row.desc)}" data-ctrl-field="desc" />
        <button class="icon-act-btn danger" type="button" data-del-ctrl="${idx}" aria-label="删除行">×</button>
      </div>
    `
    )
    .join('');
}

function renderAchievementsEditor() {
  const wrap = $('#stAchievementsEditor');
  if (!wrap) return;
  if (!achievementsRows.length) {
    wrap.innerHTML = '<div class="gb-time">暂未配置成就白名单，点击右上角「+ 添加成就」声明可持久化成就。</div>';
    return;
  }
  wrap.innerHTML = achievementsRows
    .map(
      (row, idx) => `
      <div class="arcade-ach-edit-row" data-ach-idx="${idx}">
        <div class="arcade-ach-edit-top">
          <input type="text" maxlength="8" class="arcade-ach-icon-inp" placeholder="🏆" value="${escapeHtml(row.icon || '🏆')}" data-ach-field="icon" aria-label="成就图标" />
          <input type="text" maxlength="40" class="arcade-ach-id-inp" placeholder="成就ID（如 first_win）" value="${escapeHtml(row.id || '')}" data-ach-field="id" aria-label="成就ID" />
          <input type="text" maxlength="48" class="arcade-ach-title-inp" placeholder="成就标题" value="${escapeHtml(row.title || '')}" data-ach-field="title" aria-label="成就标题" />
          <label class="arcade-ach-hidden-chk" title="隐藏成就：未解锁时显示为 ???">
            <input type="checkbox" ${row.hidden ? 'checked' : ''} data-ach-field="hidden" />
            <span>隐藏</span>
          </label>
          <button class="icon-act-btn danger" type="button" data-del-ach="${idx}" aria-label="删除成就">×</button>
        </div>
        <input type="text" maxlength="120" class="arcade-ach-desc-inp" placeholder="解锁条件描述（如 单局达到 100 分）" value="${escapeHtml(row.desc || '')}" data-ach-field="desc" aria-label="成就描述" />
      </div>
    `
    )
    .join('');
}

function clampMpInt(val, min, max, fallback) {
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function syncMpStudioUi(autoUpdatePlayersText = false) {
  const isOnline = selectedMpMode === 'online' || selectedMpMode === 'both';
  const detailBox = $('#stMpDetailBox');
  const badge = $('#stMpSummaryBadge');
  const fixedEl = $('#stFixedPlayers');
  const minEl = $('#stMinPlayers');
  const maxEl = $('#stMaxPlayers');
  const recEl = $('#stRecPlayers');
  const botEl = $('#stAllowBotFill');

  $$('#stMpModeSeg [data-mp-mode]').forEach((b) =>
    b.classList.toggle('active', b.dataset.mpMode === selectedMpMode)
  );
  if (detailBox) detailBox.style.display = isOnline ? 'block' : 'none';

  let minP = clampMpInt(minEl?.value, 2, 6, 2);
  let maxP = clampMpInt(maxEl?.value, 2, 6, Math.max(minP, 2));
  if (maxP < minP) maxP = minP;
  const fixed = Boolean(fixedEl?.checked);
  let recP = clampMpInt(recEl?.value, minP, maxP, minP);
  if (fixed) {
    minP = maxP;
    recP = maxP;
  }

  if (minEl) {
    minEl.value = String(minP);
    minEl.disabled = fixed;
  }
  if (maxEl) maxEl.value = String(maxP);
  if (recEl) {
    recEl.value = String(recP);
    recEl.disabled = fixed;
  }
  $$('#stMpDetailBox [data-step-target]').forEach((btn) => {
    const t = btn.dataset.stepTarget;
    btn.disabled = fixed && (t === 'stMinPlayers' || t === 'stRecPlayers');
  });

  if (badge) {
    if (selectedMpMode === 'solo') badge.textContent = '仅单机';
    else if (selectedMpMode === 'local') badge.textContent = '本地同屏多人';
    else {
      const pTxt = fixed ? `固定 ${maxP} 人` : `${minP}–${maxP} 人（推荐 ${recP}）`;
      const botTxt = botEl?.checked ? ' · 支持 Bot' : '';
      badge.textContent = `${selectedMpMode === 'online' ? '纯联机' : '单机+联机'} · ${pTxt}${botTxt}`;
    }
  }

  if (autoUpdatePlayersText && $('#stGamePlayers')) {
    if (selectedMpMode === 'solo') $('#stGamePlayers').value = '1';
    else if (selectedMpMode === 'local') $('#stGamePlayers').value = '1-2';
    else if (fixed) $('#stGamePlayers').value = selectedMpMode === 'both' ? `1-${maxP}` : String(maxP);
    else $('#stGamePlayers').value = selectedMpMode === 'both' ? `1-${maxP}` : `${minP}-${maxP}`;
  }

  const mpTestBtn = $('#stOpenMpTestRoomBtn');
  if (mpTestBtn) {
    mpTestBtn.style.display = isOnline && versionsList.length > 0 ? 'inline-flex' : 'none';
  }
}

function collectMetaForm() {
  const slug = String($('#stGameSlug')?.value || '').trim().toLowerCase();
  const title = String($('#stGameTitle')?.value || '').trim();
  const subtitle_en = String($('#stGameSubtitleEn')?.value || '').trim().slice(0, 60);
  const summary = String($('#stGameSummary')?.value || '').trim().slice(0, 200);
  const genre = $('#stGameGenre')?.value || 'arcade';
  const players = String($('#stGamePlayers')?.value || '1').trim() || '1';
  const ai_credit = String($('#stGameCredit')?.value || 'Gemini').trim().slice(0, 32) || 'Gemini';
  const tags = String($('#stGameTags')?.value || '')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
  const supports_touch = Boolean($('#stGameTouch')?.checked);
  const featured = Boolean($('#stGameFeatured')?.checked);
  const score_label = String($('#stScoreLabel')?.value || '分数').trim() || '分数';
  const score_order = $('#stScoreOrder')?.value === 'asc' ? 'asc' : 'desc';
  const score_max = Math.max(0, Number.parseInt($('#stScoreMax')?.value || '0', 10) || 0);
  const description_md = String($('#stGameDesc')?.value || '').trim();
  const controls = controlsRows
    .map((r) => ({ keys: String(r.keys || '').trim(), desc: String(r.desc || '').trim() }))
    .filter((r) => r.keys && r.desc);
  const achievements = achievementsRows
    .map((r) => ({
      id: String(r.id || '').trim(),
      title: String(r.title || '').trim(),
      desc: String(r.desc || '').trim(),
      icon: String(r.icon || '🏆').trim() || '🏆',
      hidden: Boolean(r.hidden),
    }))
    .filter((r) => /^[a-z0-9_-]{1,40}$/i.test(r.id) && r.title);

  const isOnline = selectedMpMode === 'online' || selectedMpMode === 'both';
  const fixed_players = isOnline && Boolean($('#stFixedPlayers')?.checked) ? 1 : 0;
  const allow_bot_fill = isOnline && Boolean($('#stAllowBotFill')?.checked) ? 1 : 0;
  let min_players = isOnline ? clampMpInt($('#stMinPlayers')?.value, 2, 6, 2) : 1;
  let max_players = isOnline ? clampMpInt($('#stMaxPlayers')?.value, 2, 6, Math.max(min_players, 2)) : (selectedMpMode === 'local' ? 2 : 1);
  if (max_players < min_players) max_players = min_players;
  if (fixed_players === 1) min_players = max_players;
  const recommended_players = fixed_players === 1
    ? max_players
    : isOnline
      ? clampMpInt($('#stRecPlayers')?.value, min_players, max_players, min_players)
      : max_players;

  return {
    slug,
    title,
    subtitle_en,
    summary,
    genre,
    players,
    multiplayer_mode: selectedMpMode,
    min_players,
    max_players,
    recommended_players,
    fixed_players,
    allow_bot_fill,
    ai_credit,
    tags,
    aspect: selectedAspect,
    supports_touch,
    featured,
    score_label,
    score_order,
    score_max,
    controls,
    achievements,
    description_md,
  };
}

async function checkSlugAvailability(slug) {
  const statusEl = $('#stSlugStatus');
  if (!statusEl) return;
  if (mode === 'edit') {
    statusEl.textContent = '（已锁定）';
    statusEl.className = 'arcade-slug-status';
    return;
  }
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) {
    statusEl.textContent = '';
    return;
  }
  try {
    const res = await api(`/api/arcade/check-slug?slug=${encodeURIComponent(clean)}`);
    statusEl.textContent = res.available ? '✓ 可用' : `✕ ${res.reason}`;
    statusEl.className = `arcade-slug-status ${res.available ? 'ok' : 'err'}`;
  } catch {
    statusEl.textContent = '';
  }
}

function syncCreatorChipHighlight() {
  const cur = String($('#stGameCredit')?.value || '').trim();
  $$('#stCreatorChips [data-creator-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.creatorPreset === cur);
  });
}

function updateSummaryCounter() {
  const cnt = $('#stSummaryCnt');
  const inp = $('#stGameSummary');
  if (cnt && inp) cnt.textContent = String(inp.value.length);
}

function updateCodeMetrics() {
  const ta = $('#stHtmlEditor');
  const el = $('#stCodeMetrics');
  if (!ta || !el) return;
  const val = ta.value || '';
  const lines = val ? val.split(/\r?\n/).length : 0;
  const bytes = new TextEncoder().encode(val).length;
  const kb = (bytes / 1024).toFixed(1);
  el.textContent = `${lines} 行 · ${kb} KB（上限 3 MB）`;
}

/* ==================== 2. 体检报告、版本列表与逐行 Diff ==================== */

function renderLintReport(lint) {
  const card = $('#stLintCard');
  const badge = $('#stLintBadge');
  const body = $('#stLintBody');
  if (!card || !badge || !body) return;

  if (!lint) {
    card.style.display = 'none';
    return;
  }

  const errs = lint.errors || [];
  const warns = lint.warnings || [];
  const info = lint.info || {};

  card.style.display = 'flex';
  if (errs.length) {
    badge.textContent = `✕ ${errs.length} 项阻断`;
    badge.className = 'badge badge-danger';
  } else if (warns.length) {
    badge.textContent = `⚠ ${warns.length} 项警告（可发布）`;
    badge.className = 'badge badge-highlight';
  } else {
    badge.textContent = '✓ 体检全绿';
    badge.className = 'badge badge-success';
  }

  const items = [];
  for (const e of errs) {
    const fix = LINT_FIX_SUGGESTIONS[e.code] || '请按游戏安全规范修复后重新保存版本。';
    items.push(`
      <div class="arcade-lint-item is-error">
        <strong>✕ ERROR · ${escapeHtml(e.code)}</strong>
        <div>${escapeHtml(e.message)}</div>
        <div class="arcade-lint-fix">修复建议：${escapeHtml(fix)}</div>
      </div>
    `);
  }
  for (const w of warns) {
    const fix = LINT_FIX_SUGGESTIONS[w.code] || '建议按 SDK 规范优化。';
    items.push(`
      <div class="arcade-lint-item is-warn">
        <strong>⚠ WARN · ${escapeHtml(w.code)}</strong>
        <div>${escapeHtml(w.message)}</div>
        <div class="arcade-lint-fix">修复建议：${escapeHtml(fix)}</div>
      </div>
    `);
  }
  items.push(`
    <div class="arcade-lint-item is-info">
      <span>ℹ INFO · 大小 ${escapeHtml(info.sizeKB ?? 0)} KB · &lt;script&gt; ${escapeHtml(info.scriptCount ?? 0)} 个 · requestAnimationFrame: ${info.hasRequestAnimationFrame ? '已使用' : '未检测到'}</span>
    </div>
  `);
  body.innerHTML = items.join('');
}

function renderVersionsList() {
  const listEl = $('#stVersionsList');
  const cntEl = $('#stVersionsCount');
  if (cntEl) cntEl.textContent = `共 ${versionsList.length} 版`;
  if (!listEl) return;

  if (!versionsList.length) {
    listEl.innerHTML = '<div class="gb-time">尚未保存任何代码版本，请在上方粘贴 HTML 后点击「保存为新版本并体检」。</div>';
    return;
  }

  const liveVer = Number(currentGame?.current_version || 0);
  const isPublished = currentGame?.status === 'published';

  listEl.innerHTML = versionsList
    .map((v) => {
      const errs = v.lint?.errors?.length || 0;
      const warns = v.lint?.warnings?.length || 0;
      const lintBadge =
        errs > 0
          ? `<span class="badge badge-danger">✕ ${errs} 错</span>`
          : warns > 0
            ? `<span class="badge badge-highlight">⚠ ${warns} 警</span>`
            : '<span class="badge badge-success">✓ 全绿</span>';
      const isLive = isPublished && liveVer === v.version;
      const kb = (Number(v.size_bytes || 0) / 1024).toFixed(1);

      return `
        <div class="arcade-ver-item ${isLive ? 'is-live' : ''}">
          <div class="arcade-ver-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>v${v.version}</strong>
              ${isLive ? '<span class="badge badge-primary">线上版本</span>' : ''}
              ${lintBadge}
              <span class="gb-time">${kb} KB</span>
            </div>
            ${timeTagHtml(v.created_at)}
          </div>
          ${v.changelog ? `<div class="arcade-ver-log">${escapeHtml(v.changelog)}</div>` : ''}
          <div class="arcade-ver-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-ver-preview="${v.version}">▶ 试玩</button>
            ${
              !isLive
                ? `<button class="btn btn-sm btn-ghost-accent" type="button" data-ver-activate="${v.version}" data-ver-mode="${isPublished && v.version < liveVer ? 'rollback' : 'publish'}" ${errs > 0 ? 'disabled title="存在 error 阻断项"' : ''}>${isPublished && v.version < liveVer ? '⏪ 回滚到此版本' : '🚀 设为线上版本'}</button>`
                : ''
            }
            ${
              versionsList.length >= 2
                ? `<button class="btn btn-sm btn-ghost" type="button" data-ver-diff="${v.version}">⇄ 对比</button>`
                : ''
            }
            <button class="btn btn-sm btn-ghost" type="button" data-ver-iter-prompt="${v.version}">🤖 生成修改提示词</button>
          </div>
        </div>
      `;
    })
    .join('');
}

/**
 * 轻量逐行 Diff（基于贪心窗口匹配，对 3000 行内单文件 HTML 毫秒级输出增删行）
 */
function computeLineDiff(oldText, newText) {
  const a = String(oldText || '').split(/\r?\n/);
  const b = String(newText || '').split(/\r?\n/);
  const out = [];
  let i = 0;
  let j = 0;
  const LOOK = 30;

  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ type: 'eq', line: a[i] });
      i += 1;
      j += 1;
      continue;
    }
    let foundA = -1;
    let foundB = -1;
    for (let k = 1; k <= LOOK; k += 1) {
      if (foundB < 0 && j + k < b.length && i < a.length && a[i] === b[j + k]) foundB = k;
      if (foundA < 0 && i + k < a.length && j < b.length && a[i + k] === b[j]) foundA = k;
    }
    if (foundB > 0 && (foundA < 0 || foundB <= foundA)) {
      for (let t = 0; t < foundB; t += 1) out.push({ type: 'add', line: b[j++] });
    } else if (foundA > 0) {
      for (let t = 0; t < foundA; t += 1) out.push({ type: 'del', line: a[i++] });
    } else {
      if (i < a.length) out.push({ type: 'del', line: a[i++] });
      if (j < b.length) out.push({ type: 'add', line: b[j++] });
    }
  }
  return out;
}

async function openVersionDiff(targetVer) {
  if (!currentSlug || versionsList.length < 2) return;
  const idx = versionsList.findIndex((v) => v.version === targetVer);
  const baseVer =
    idx >= 0 && idx + 1 < versionsList.length
      ? versionsList[idx + 1].version
      : versionsList[0].version === targetVer
        ? versionsList[1].version
        : versionsList[0].version;

  try {
    const [baseRes, targetRes] = await Promise.all([
      api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/versions/${baseVer}/source`),
      api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/versions/${targetVer}/source`),
    ]);
    const diff = computeLineDiff(baseRes.html, targetRes.html);
    const changedOnly = [];
    for (let i = 0; i < diff.length; i += 1) {
      if (diff[i].type !== 'eq') {
        changedOnly.push(diff[i]);
      } else if (
        (i > 0 && diff[i - 1].type !== 'eq') ||
        (i + 1 < diff.length && diff[i + 1].type !== 'eq')
      ) {
        changedOnly.push(diff[i]);
      }
    }
    const card = $('#stDiffCard');
    const head = $('#stDiffHeading');
    const pre = $('#stDiffPre');
    if (head) head.textContent = `⇄ 逐行对比：v${baseVer} → v${targetVer}`;
    if (pre) {
      if (!changedOnly.length) {
        pre.innerHTML = '<span class="gb-time">两个版本内容完全一致。</span>';
      } else {
        pre.innerHTML = changedOnly
          .slice(0, 600)
          .map((d) => {
            const prefix = d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  ';
            return `<span class="arcade-diff-line is-${d.type}">${escapeHtml(prefix + d.line)}</span>`;
          })
          .join('');
      }
    }
    if (card) card.style.display = 'flex';
  } catch (err) {
    showToast(err.message || '加载版本源码失败', 'err');
  }
}

/* ==================== 3. Tab 3 迷你沙箱试玩、开发者控制台、封面与检查清单 ==================== */

function pushDevConsole(kind, label, detail) {
  const timeStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  consoleEntries.push({ kind, label, detail, timeStr });
  if (consoleEntries.length > 200) consoleEntries.shift();
  renderDevConsole();
}

function renderDevConsole() {
  const box = $('#stDevConsole');
  if (!box) return;
  const list = consoleEntries.filter((e) => {
    if (consoleFilter === 'log') return e.kind === 'log' || e.kind === 'error';
    if (consoleFilter === 'traffic') return e.kind === 'in' || e.kind === 'out';
    return true;
  });
  if (!list.length) {
    box.innerHTML = '<div class="gb-time">暂无控制台输出（试玩游戏后将实时显示 SDK 日志、错误与 postMessage 流量）。</div>';
    return;
  }
  box.innerHTML = list
    .map(
      (e) => `
      <div class="arcade-console-line is-${escapeHtml(e.kind)}">
        <span class="arcade-console-ts">${escapeHtml(e.timeStr)}</span>
        <span class="arcade-console-tag">${escapeHtml(e.label)}</span>
        <span class="arcade-console-msg">${escapeHtml(e.detail)}</span>
      </div>
    `
    )
    .join('');
  box.scrollTop = box.scrollHeight;
}

function renderCoverPreview(coverUrl) {
  const box = $('#stCoverThumbBox');
  if (!box) return;
  if (coverUrl) {
    box.innerHTML = `<img src="${escapeHtml(coverUrl)}" alt="机台封面预览" />`;
  } else {
    box.innerHTML = '<span class="gb-time">暂无封面</span>';
  }
}

function syncPublishButtonState() {
  const btn = $('#stPublishBtn');
  const statEl = $('#stChecklistStat');
  const touchEnabled = Boolean($('#stGameTouch')?.checked);
  const touchRow = $('#stCheckTouchRow');
  if (touchRow) {
    touchRow.style.opacity = touchEnabled ? '1' : '0.45';
  }

  const boxes = $$('#stPublishChecklist [data-pub-check]').filter((cb) => {
    if (cb.dataset.pubCheck === 'touch' && !touchEnabled) return false;
    return true;
  });
  const checkedCount = boxes.filter((cb) => cb.checked).length;
  if (statEl) statEl.textContent = `${checkedCount}/${boxes.length}`;

  const targetVer =
    versionsList.find((v) => v.version === previewVersionNum) || versionsList[0] || null;
  const hasValidVer = Boolean(targetVer && (!targetVer.lint || targetVer.lint.ok !== false));
  const allChecked = boxes.length > 0 && checkedCount === boxes.length;

  if (btn) {
    btn.disabled = !(hasValidVer && allChecked);
    btn.title = !targetVer
      ? '请先在「02 代码与版本」中保存一个版本'
      : !hasValidVer
        ? '当前版本存在 error 级静态体检阻断项，请先修复'
        : !allChecked
          ? '请先在「03 试玩与封面」完成发布前验收清单勾选'
          : `发布 v${targetVer.version} 上线`;
  }
}

function mountMiniPreview(verObj) {
  destroyMiniPlayer();
  const emptyEl = $('#stMiniEmpty');
  const mountEl = $('#stMiniIframeMount');
  const stageEl = $('#stMiniStage');
  if (!mountEl || !emptyEl) return;

  if (!verObj || !verObj.previewUrl) {
    emptyEl.style.display = 'flex';
    mountEl.innerHTML = '';
    return;
  }

  emptyEl.style.display = 'none';
  if (stageEl) {
    stageEl.dataset.aspect = selectedAspect;
  }

  const iframe = document.createElement('iframe');
  iframe.className = 'arcade-game-iframe';
  iframe.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
  iframe.setAttribute('allow', 'gamepad; fullscreen');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', `草稿试玩 v${verObj.version}`);
  mountEl.innerHTML = '';
  mountEl.appendChild(iframe);
  miniIframe = iframe;

  pushDevConsole('log', 'STUDIO', `加载草稿试玩 v${verObj.version}: ${verObj.previewUrl}`);

  miniBridge = createGameBridge(iframe, {
    slug: currentSlug,
    getUser: getUserFn,
    getMuted: () => miniMuted,
    onReady: (meta) => {
      pushDevConsole('log', 'READY', `游戏就绪 ${JSON.stringify(meta || {})}`);
    },
    onGameOver: (info) => {
      pushDevConsole('log', 'GAME_OVER', `收到结算请求: ${JSON.stringify(info || {})}`);
      showToast(`🧪 试玩触发 gameOver（分数 ${info?.score ?? 0}）`, 'ok');
    },
    onAchievement: (evt) => {
      if (evt?.guestHint) {
        pushDevConsole('log', 'ACHIEVEMENT', `触发成就 ${evt.id}（未登录）`);
        return;
      }
      const ach = evt?.achievement;
      const status = evt?.already ? '已解锁过' : '首次解锁';
      pushDevConsole('log', 'ACHIEVEMENT', `${status}: ${evt?.id || ''} ${ach?.title || ''}`);
      if (evt?.unlocked && ach) {
        showToast(`🏆 试玩解锁成就：${ach.title}`, 'ok');
      }
    },
    onError: (err) => {
      pushDevConsole('error', 'ERROR', err?.message || '未知脚本错误');
    },
    onLog: (args) => {
      pushDevConsole('log', 'SDK.LOG', args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    },
    onTraffic: (pkt) => {
      const brief = pkt.payload !== undefined ? JSON.stringify(pkt.payload).slice(0, 140) : '';
      pushDevConsole(
        pkt.dir === 'in' ? 'in' : 'out',
        pkt.dir === 'in' ? `IN ← ${pkt.type}` : `OUT → ${pkt.type}`,
        brief
      );
    },
  });

  iframe.src = verObj.previewUrl;
}

function syncPreviewSelectorAndMount() {
  const sel = $('#stPreviewVerSelect');
  if (!sel) return;
  if (!versionsList.length) {
    sel.innerHTML = '<option value="">暂无已保存版本</option>';
    previewVersionNum = 0;
    mountMiniPreview(null);
    return;
  }
  if (!versionsList.some((v) => v.version === previewVersionNum)) {
    previewVersionNum = versionsList[0].version;
  }
  sel.innerHTML = versionsList
    .map((v) => `<option value="${v.version}">v${v.version}${v.changelog ? ` · ${escapeHtml(v.changelog.slice(0, 20))}` : ''}</option>`)
    .join('');
  sel.value = String(previewVersionNum);
  const verObj = versionsList.find((v) => v.version === previewVersionNum);
  mountMiniPreview(verObj);
  syncMpStudioUi(false);
}

/* ==================== 4. 抽屉开关、保存草稿与发布 ==================== */

async function ensureGameCreatedOrUpdated() {
  const meta = collectMetaForm();
  if (!meta.title) throw new Error('请填写游戏标题');
  if (!/^[a-z0-9-]{2,40}$/.test(meta.slug)) {
    throw new Error('Slug 格式不合法（仅允许 2–40 位小写字母、数字和连字符）');
  }

  if (mode === 'create' || !currentSlug) {
    const res = await api('/api/arcade/games', {
      method: 'POST',
      body: JSON.stringify(meta),
    });
    currentGame = res.game;
    currentSlug = res.game.slug;
    mode = 'edit';
    $('#arcadeStudioHeading').textContent = `编辑机台 // ${currentGame.title}`;
    $('#stGameSlug').readOnly = true;
    checkSlugAvailability(currentSlug);
    return currentGame;
  }

  const res = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}`, {
    method: 'PUT',
    body: JSON.stringify(meta),
  });
  currentGame = res.game;
  return currentGame;
}

async function reloadStudioGameDetail() {
  if (!currentSlug) return;
  const detail = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}`);
  currentGame = detail.game;
  versionsList = detail.versions || [];
  renderVersionsList();
  renderCoverPreview(currentGame.cover_url);
  if (versionsList[0]?.lint) {
    renderLintReport(versionsList[0].lint);
  }
  syncPublishButtonState();
}

function resetStudioForm() {
  mode = 'create';
  currentSlug = '';
  currentGame = null;
  versionsList = [];
  selectedAspect = '16:9';
  selectedMpMode = 'solo';
  slugManuallyEdited = false;
  previewVersionNum = 0;
  consoleEntries = [];
  controlsRows = [
    { keys: '← ↑ ↓ → / WASD', desc: '移动 / 方向控制' },
    { keys: 'Space', desc: '确认 / 动作' },
    { keys: 'Esc', desc: '暂停 / 继续' },
  ];
  achievementsRows = [];

  $('#arcadeStudioHeading').textContent = '接入新游戏 // NEW CARTRIDGE';
  $('#stGameTitle').value = '';
  if ($('#stGameSubtitleEn')) $('#stGameSubtitleEn').value = '';
  $('#stGameSlug').value = '';
  $('#stGameSlug').readOnly = false;
  $('#stSlugStatus').textContent = '';
  $('#stGameSummary').value = '';
  $('#stGameGenre').value = 'arcade';
  $('#stGamePlayers').value = '1';
  $('#stGameCredit').value = 'Gemini';
  syncCreatorChipHighlight();
  $('#stGameTags').value = '';
  $('#stGameTouch').checked = true;
  $('#stGameFeatured').checked = false;
  if ($('#stMinPlayers')) $('#stMinPlayers').value = '2';
  if ($('#stMaxPlayers')) $('#stMaxPlayers').value = '2';
  if ($('#stRecPlayers')) $('#stRecPlayers').value = '2';
  if ($('#stFixedPlayers')) $('#stFixedPlayers').checked = false;
  if ($('#stAllowBotFill')) $('#stAllowBotFill').checked = false;
  $('#stScoreLabel').value = '分数';
  $('#stScoreOrder').value = 'desc';
  $('#stScoreMax').value = '0';
  $('#stGameDesc').value = '';
  $('#stHtmlEditor').value = '';
  $('#stChangelog').value = '';
  $('#stGenPrompt').value = '';
  $('#stLintCard').style.display = 'none';
  $('#stDiffCard').style.display = 'none';
  $$('#stAspectPicker [data-aspect]').forEach((b) =>
    b.classList.toggle('active', b.dataset.aspect === '16:9')
  );
  $$('#stPublishChecklist [data-pub-check]').forEach((cb) => {
    cb.checked = false;
  });

  updateSummaryCounter();
  updateCodeMetrics();
  syncMpStudioUi(false);
  renderControlsEditor();
  renderAchievementsEditor();
  renderVersionsList();
  renderCoverPreview('');
  renderDevConsole();
  syncPublishButtonState();
  setDirty(false);
}

export async function openArcadeStudio(opts = {}) {
  if (getUserFn()?.role !== 'admin') {
    showToast('仅站长可访问游戏仓库', 'err');
    return;
  }

  destroyMiniPlayer();
  resetStudioForm();

  if (opts.mode === 'edit' && opts.slug) {
    try {
      const detail = await api(`/api/arcade/games/${encodeURIComponent(opts.slug)}`);
      const g = detail.game;
      mode = 'edit';
      currentSlug = g.slug;
      currentGame = g;
      versionsList = detail.versions || [];
      selectedAspect = g.aspect || '16:9';
      selectedMpMode = g.multiplayer_mode || 'solo';
      controlsRows = (detail.controls || g.controls || []).map((c) => ({
        keys: c.keys || '',
        desc: c.desc || '',
      }));
      achievementsRows = (g.achievements || []).map((a) => ({
        id: a.id || '',
        title: a.title || '',
        desc: a.desc || '',
        icon: a.icon || '🏆',
        hidden: Boolean(a.hidden),
      }));

      $('#arcadeStudioHeading').textContent = `编辑机台 // ${g.title}`;
      $('#stGameTitle').value = g.title || '';
      if ($('#stGameSubtitleEn')) $('#stGameSubtitleEn').value = g.subtitle_en || '';
      $('#stGameSlug').value = g.slug || '';
      $('#stGameSlug').readOnly = true;
      $('#stSlugStatus').textContent = '（已锁定）';
      $('#stGameSummary').value = g.summary || '';
      $('#stGameGenre').value = g.genre || 'arcade';
      $('#stGamePlayers').value = g.players || '1';
      $('#stGameCredit').value = g.ai_credit || g.creator || 'Gemini';
      syncCreatorChipHighlight();
      $('#stGameTags').value = (g.tags || []).join(', ');
      $('#stGameTouch').checked = Boolean(g.supports_touch);
      $('#stGameFeatured').checked = Boolean(g.featured);
      if ($('#stMinPlayers')) $('#stMinPlayers').value = String(Math.max(2, Number(g.min_players || 2)));
      if ($('#stMaxPlayers')) $('#stMaxPlayers').value = String(Math.max(2, Number(g.max_players || 2)));
      if ($('#stRecPlayers')) $('#stRecPlayers').value = String(Math.max(2, Number(g.recommended_players || 2)));
      if ($('#stFixedPlayers')) $('#stFixedPlayers').checked = Boolean(g.fixed_players);
      if ($('#stAllowBotFill')) $('#stAllowBotFill').checked = Boolean(g.allow_bot_fill);
      $('#stScoreLabel').value = g.score_label || '分数';
      $('#stScoreOrder').value = g.score_order || 'desc';
      $('#stScoreMax').value = String(g.score_max || 0);
      $('#stGameDesc').value = g.description_md || '';

      $$('#stAspectPicker [data-aspect]').forEach((b) =>
        b.classList.toggle('active', b.dataset.aspect === selectedAspect)
      );
      updateSummaryCounter();
      syncMpStudioUi(false);
      renderControlsEditor();
      renderAchievementsEditor();
      renderVersionsList();
      renderCoverPreview(g.cover_url || '');
      if (versionsList[0]?.lint) renderLintReport(versionsList[0].lint);
      syncPublishButtonState();
      setDirty(false);
    } catch (err) {
      showToast(err.message || '加载游戏详情失败', 'err');
      return;
    }
  }

  drawerOpen = true;
  $('#arcadeStudioDrawer')?.classList.add('open');
  switchStudioTab(opts.tab || 'meta');
}

export function closeArcadeStudio(force = false) {
  if (!drawerOpen) return;
  if (!force && isDirty) {
    if (!confirm('抽屉中有未保存的修改，确定放弃并关闭吗？')) return;
  }
  destroyMiniPlayer();
  drawerOpen = false;
  setDirty(false);
  $('#arcadeStudioDrawer')?.classList.remove('open');
}

function showPromptModal(title, content) {
  $('#arcadePromptModalTitle').textContent = title;
  $('#arcadePromptTextarea').value = content;
  openModal('arcadePromptModal');
}

/* ==================== 5. 事件绑定 ==================== */

export function initArcadeStudio(getUser, deps = {}) {
  if (initialized) return;
  initialized = true;
  getUserFn = getUser;
  onReloadArcade = deps.onReloadArcade || null;
  onOpenArcadeRoom = deps.onOpenArcadeRoom || null;

  $('#arcadeStudioCloseBtn')?.addEventListener('click', () => closeArcadeStudio(false));
  $('#arcadeStudioDrawer')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeArcadeStudio(false);
  });

  // 三个 Tab 切换
  $('#arcadeStudioTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-studio-tab]');
    if (btn) switchStudioTab(btn.dataset.studioTab);
  });

  // Tab 1: 标题自动推导 slug & 实时重名校验
  $('#stGameTitle')?.addEventListener('input', (e) => {
    setDirty(true);
    if (mode === 'create' && !slugManuallyEdited) {
      const auto = slugifyTitle(e.target.value);
      $('#stGameSlug').value = auto;
      clearTimeout(slugCheckTimer);
      slugCheckTimer = setTimeout(() => checkSlugAvailability(auto), 280);
    }
  });

  $('#stGameSlug')?.addEventListener('input', (e) => {
    slugManuallyEdited = true;
    setDirty(true);
    clearTimeout(slugCheckTimer);
    slugCheckTimer = setTimeout(() => checkSlugAvailability(e.target.value), 280);
  });

  $('#stGameSummary')?.addEventListener('input', () => {
    updateSummaryCounter();
    setDirty(true);
  });

  $('#stGameCredit')?.addEventListener('input', () => {
    syncCreatorChipHighlight();
    setDirty(true);
  });

  $('#stCreatorChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-creator-preset]');
    if (!btn) return;
    const inp = $('#stGameCredit');
    if (inp) {
      inp.value = btn.dataset.creatorPreset;
      syncCreatorChipHighlight();
      setDirty(true);
    }
  });

  $$('#studioPane-meta input, #studioPane-meta select, #studioPane-meta textarea').forEach((el) => {
    el.addEventListener('change', () => {
      setDirty(true);
      syncPublishButtonState();
    });
  });

  // 4 个可视化比例按钮
  $('#stAspectPicker')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-aspect]');
    if (!btn) return;
    selectedAspect = btn.dataset.aspect;
    $$('#stAspectPicker [data-aspect]').forEach((b) => b.classList.toggle('active', b === btn));
    setDirty(true);
  });

  // 联机配置分段按钮、步进器与开关联动
  $('#stMpModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mp-mode]');
    if (!btn) return;
    selectedMpMode = btn.dataset.mpMode || 'solo';
    syncMpStudioUi(true);
    setDirty(true);
  });

  $('#stMpDetailBox')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step-target]');
    if (!btn || btn.disabled) return;
    const inp = document.getElementById(btn.dataset.stepTarget);
    if (!inp) return;
    const delta = Number.parseInt(btn.dataset.stepDelta || '0', 10) || 0;
    const next = clampMpInt(Number(inp.value || 2) + delta, 2, 6, 2);
    inp.value = String(next);
    if (btn.dataset.stepTarget === 'stMinPlayers' && Number($('#stMaxPlayers').value) < next) {
      $('#stMaxPlayers').value = String(next);
    }
    if (btn.dataset.stepTarget === 'stMaxPlayers' && Number($('#stMinPlayers').value) > next) {
      $('#stMinPlayers').value = String(next);
    }
    syncMpStudioUi(true);
    setDirty(true);
  });

  ['#stMinPlayers', '#stMaxPlayers', '#stRecPlayers', '#stFixedPlayers', '#stAllowBotFill'].forEach((sel) => {
    $(sel)?.addEventListener('change', () => {
      syncMpStudioUi(true);
      setDirty(true);
    });
  });

  // 操作说明编辑器增删改
  $('#stAddCtrlRowBtn')?.addEventListener('click', () => {
    if (controlsRows.length >= 12) return showToast('最多添加 12 条操作说明', 'err');
    controlsRows.push({ keys: '', desc: '' });
    renderControlsEditor();
    setDirty(true);
  });

  $('#stControlsEditor')?.addEventListener('input', (e) => {
    const rowEl = e.target.closest('[data-ctrl-idx]');
    const field = e.target.dataset.ctrlField;
    if (!rowEl || !field) return;
    const idx = Number(rowEl.dataset.ctrlIdx);
    if (controlsRows[idx]) {
      controlsRows[idx][field] = e.target.value;
      setDirty(true);
    }
  });

  $('#stControlsEditor')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-del-ctrl]');
    if (!delBtn) return;
    controlsRows.splice(Number(delBtn.dataset.delCtrl), 1);
    renderControlsEditor();
    setDirty(true);
  });

  // 成就白名单编辑器增删改
  $('#stAddAchRowBtn')?.addEventListener('click', () => {
    if (achievementsRows.length >= 32) return showToast('最多声明 32 项成就', 'err');
    achievementsRows.push({ id: '', title: '', desc: '', icon: '🏆', hidden: false });
    renderAchievementsEditor();
    setDirty(true);
  });

  $('#stAchievementsEditor')?.addEventListener('input', (e) => {
    const rowEl = e.target.closest('[data-ach-idx]');
    const field = e.target.dataset.achField;
    if (!rowEl || !field || field === 'hidden') return;
    const idx = Number(rowEl.dataset.achIdx);
    if (achievementsRows[idx]) {
      achievementsRows[idx][field] = e.target.value;
      setDirty(true);
    }
  });

  $('#stAchievementsEditor')?.addEventListener('change', (e) => {
    const rowEl = e.target.closest('[data-ach-idx]');
    if (!rowEl || e.target.dataset.achField !== 'hidden') return;
    const idx = Number(rowEl.dataset.achIdx);
    if (achievementsRows[idx]) {
      achievementsRows[idx].hidden = Boolean(e.target.checked);
      setDirty(true);
    }
  });

  $('#stAchievementsEditor')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-del-ach]');
    if (!delBtn) return;
    achievementsRows.splice(Number(delBtn.dataset.delAch), 1);
    renderAchievementsEditor();
    setDirty(true);
  });

  // 生成新游戏提示词
  $('#studioGenNewPromptBtn')?.addEventListener('click', () => {
    const meta = collectMetaForm();
    showPromptModal('🤖 生成新游戏提示词（发给 Gemini）', buildNewGamePrompt(meta));
  });

  $('#arcadePromptCopyBtn')?.addEventListener('click', () => {
    const txt = $('#arcadePromptTextarea')?.value || '';
    if (!txt) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(txt).then(
        () => showToast('📋 已复制完整提示词，去粘贴给 Gemini 吧！', 'ok'),
        () => showToast('复制失败，请手动 Ctrl+A / Ctrl+C', 'err')
      );
    } else {
      $('#arcadePromptTextarea').select();
      document.execCommand?.('copy');
      showToast('📋 已复制提示词', 'ok');
    }
  });

  // Tab 2: 代码编辑器、剪贴板粘贴、拖入 .html
  $('#stHtmlEditor')?.addEventListener('input', () => {
    updateCodeMetrics();
    setDirty(true);
  });

  $('#stPasteClipboardBtn')?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt) return showToast('剪贴板为空', 'err');
      $('#stHtmlEditor').value = txt;
      updateCodeMetrics();
      setDirty(true);
      showToast('📋 已从剪贴板粘贴代码', 'ok');
    } catch {
      showToast('浏览器未授权剪贴板读取，请直接在框内按 Ctrl+V', 'err');
    }
  });

  const loadHtmlFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $('#stHtmlEditor').value = String(reader.result || '');
      updateCodeMetrics();
      setDirty(true);
      showToast(`📂 已载入 ${file.name}`, 'ok');
    };
    reader.readAsText(file, 'utf-8');
  };

  $('#stHtmlFileInput')?.addEventListener('change', (e) => {
    loadHtmlFile(e.target.files?.[0]);
    e.target.value = '';
  });

  const dz = $('#stCodeDropzone');
  if (dz) {
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('is-dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      loadHtmlFile(e.dataTransfer?.files?.[0]);
    });
  }

  // 保存为新版本并静态体检
  $('#stSaveVersionBtn')?.addEventListener('click', async () => {
    const html = $('#stHtmlEditor')?.value || '';
    if (!html.trim()) return showToast('请先粘贴或导入单文件 HTML 代码', 'err');
    const btn = $('#stSaveVersionBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '体检与保存中…';
    }
    try {
      await ensureGameCreatedOrUpdated();
      const res = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          html,
          changelog: $('#stChangelog')?.value || '',
          gen_prompt: $('#stGenPrompt')?.value || '',
        }),
      });
      renderLintReport(res.lint);
      previewVersionNum = res.version;
      $('#stChangelog').value = '';
      await reloadStudioGameDetail();
      setDirty(false);
      await onReloadArcade?.();
      if (res.lint?.ok) {
        showToast(`✅ 已保存 v${res.version}，可切至「03 试玩与封面」验证`, 'ok');
      } else {
        showToast(`⚠ 已保存草稿 v${res.version}，但存在阻断性体检错误`, 'err');
      }
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '💾 保存为新版本并体检';
      }
    }
  });

  // 版本列表动作：试玩 / 设为线上或回滚 / 对比 / 生成修改提示词
  $('#stVersionsList')?.addEventListener('click', async (e) => {
    const prevBtn = e.target.closest('[data-ver-preview]');
    if (prevBtn) {
      previewVersionNum = Number(prevBtn.dataset.verPreview);
      switchStudioTab('preview');
      return;
    }

    const actBtn = e.target.closest('[data-ver-activate]');
    if (actBtn && currentSlug) {
      const ver = Number(actBtn.dataset.verActivate);
      const endpoint = actBtn.dataset.verMode === 'rollback' ? 'rollback' : 'publish';
      try {
        await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/${endpoint}`, {
          method: 'POST',
          body: JSON.stringify({ version: ver }),
        });
        await reloadStudioGameDetail();
        await onReloadArcade?.();
        showToast(endpoint === 'rollback' ? `⏪ 已回滚线上版本至 v${ver}` : `🚀 v${ver} 已发布上线`, 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const diffBtn = e.target.closest('[data-ver-diff]');
    if (diffBtn) {
      await openVersionDiff(Number(diffBtn.dataset.verDiff));
      return;
    }

    const promptBtn = e.target.closest('[data-ver-iter-prompt]');
    if (promptBtn && currentSlug) {
      const ver = Number(promptBtn.dataset.verIterPrompt);
      const verRec = versionsList.find((v) => v.version === ver);
      try {
        const src = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/versions/${ver}/source`);
        const promptText = buildIterationPrompt({
          game: currentGame,
          versionRecord: { ...verRec, version: ver, lint: src.lint || verRec?.lint },
          htmlSource: src.html,
        });
        showPromptModal(`🤖 生成 v${ver} 修改提示词（发给 Gemini）`, promptText);
      } catch (err) {
        showToast(err.message || '读取版本源码失败', 'err');
      }
    }
  });

  $('#stCloseDiffBtn')?.addEventListener('click', () => {
    $('#stDiffCard').style.display = 'none';
  });

  // Tab 3: 迷你试玩控制、开发者控制台筛选、截封面与上传
  $('#stPreviewVerSelect')?.addEventListener('change', (e) => {
    previewVersionNum = Number(e.target.value) || 0;
    const verObj = versionsList.find((v) => v.version === previewVersionNum);
    mountMiniPreview(verObj);
    syncPublishButtonState();
  });

  $('#stMiniPauseBtn')?.addEventListener('click', () => {
    if (!miniBridge) return;
    miniPaused = !miniPaused;
    if (miniPaused) {
      miniBridge.pause();
      $('#stMiniPauseBtn').textContent = '▶ 继续';
    } else {
      miniBridge.resume();
      $('#stMiniPauseBtn').textContent = '⏸ 暂停';
    }
  });

  $('#stMiniRestartBtn')?.addEventListener('click', () => {
    miniPaused = false;
    $('#stMiniPauseBtn').textContent = '⏸ 暂停';
    miniBridge?.restart();
  });

  $('#stMiniMuteBtn')?.addEventListener('click', () => {
    miniMuted = !miniMuted;
    $('#stMiniMuteBtn').textContent = miniMuted ? '🔇 已静音' : '🔊 声音';
    miniBridge?.sendSettings({ muted: miniMuted });
  });

  // 站长开启草稿双窗联机试玩房
  $('#stOpenMpTestRoomBtn')?.addEventListener('click', async () => {
    const btn = $('#stOpenMpTestRoomBtn');
    if (btn) btn.disabled = true;
    try {
      await ensureGameCreatedOrUpdated();
      if (!versionsList.length) {
        throw new Error('请先在「02 代码与版本」中保存一个可运行版本');
      }
      const res = await api('/api/arcade/rooms', {
        method: 'POST',
        body: JSON.stringify({
          slug: currentSlug,
          isPrivate: true,
        }),
      });
      const code = res.room?.code || '';
      if (!code) throw new Error('未能创建联机试玩房');
      lastTestRoomCode = code;
      const inviteFullUrl = `${window.location.origin}/?arcadeRoom=${encodeURIComponent(code)}#arcade`;
      if ($('#stMpTestCode')) $('#stMpTestCode').textContent = `ROOM: ${code}`;
      if ($('#stMpTestUrl')) $('#stMpTestUrl').value = inviteFullUrl;
      openModal('arcadeStudioMpTestModal');
    } catch (err) {
      showToast(err.message || '创建联机试玩房失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('#stMpTestCopyBtn')?.addEventListener('click', () => {
    const url = $('#stMpTestUrl')?.value || '';
    if (!url) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(
        () => showToast('📋 已复制联机试玩链接，去无痕窗口打开扮演 2 号玩家吧！', 'ok'),
        () => {
          $('#stMpTestUrl')?.select();
          document.execCommand?.('copy');
          showToast('📋 已复制联机试玩链接', 'ok');
        }
      );
    } else {
      $('#stMpTestUrl')?.select();
      document.execCommand?.('copy');
      showToast('📋 已复制联机试玩链接', 'ok');
    }
  });

  $('#stMpTestEnterBtn')?.addEventListener('click', () => {
    if (!lastTestRoomCode) return;
    const code = lastTestRoomCode;
    closeModal('arcadeStudioMpTestModal');
    closeArcadeStudio(true);
    onOpenArcadeRoom?.(code);
  });

  $('#stConsoleFilterSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-console-filter]');
    if (!btn) return;
    consoleFilter = btn.dataset.consoleFilter;
    $$('#stConsoleFilterSeg [data-console-filter]').forEach((b) => b.classList.toggle('active', b === btn));
    renderDevConsole();
  });

  $('#stClearConsoleBtn')?.addEventListener('click', () => {
    consoleEntries = [];
    renderDevConsole();
  });

  $('#stCaptureCoverBtn')?.addEventListener('click', async () => {
    if (!miniBridge || !currentSlug) return showToast('请先在上方加载试玩画面', 'err');
    const btn = $('#stCaptureCoverBtn');
    if (btn) btn.disabled = true;
    try {
      const dataUrl = await miniBridge.captureCover();
      const res = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/cover`, {
        method: 'POST',
        body: JSON.stringify({ imageData: dataUrl }),
      });
      renderCoverPreview(res.cover_url);
      currentGame = res.game;
      await onReloadArcade?.();
      showToast('📸 已截取画布并保存为机台封面！', 'ok');
    } catch (err) {
      showToast(err.message || '截取封面失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('#stCoverFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await ensureGameCreatedOrUpdated();
      const dataUrl = await readFileAsDataUrl(file, 1280);
      const res = await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/cover`, {
        method: 'POST',
        body: JSON.stringify({ imageData: dataUrl }),
      });
      renderCoverPreview(res.cover_url);
      currentGame = res.game;
      await onReloadArcade?.();
      showToast('🖼 封面已上传更新', 'ok');
    } catch (err) {
      showToast(err.message || '封面上传失败', 'err');
    }
  });

  $('#stPublishChecklist')?.addEventListener('change', syncPublishButtonState);

  // 底部保存草稿与发布上线
  $('#stSaveDraftBtn')?.addEventListener('click', async () => {
    try {
      await ensureGameCreatedOrUpdated();
      setDirty(false);
      await reloadStudioGameDetail();
      await onReloadArcade?.();
      showToast('💾 机台草稿已保存', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  $('#stPublishBtn')?.addEventListener('click', async () => {
    try {
      await ensureGameCreatedOrUpdated();
      const targetVer =
        versionsList.find((v) => v.version === previewVersionNum)?.version || versionsList[0]?.version;
      if (!targetVer) return showToast('请先保存一个代码版本', 'err');

      await api(`/api/arcade/games/${encodeURIComponent(currentSlug)}/publish`, {
        method: 'POST',
        body: JSON.stringify({ version: targetVer }),
      });
      setDirty(false);
      await reloadStudioGameDetail();
      await onReloadArcade?.();
      showToast(`🚀 《${currentGame.title}》v${targetVer} 已正式发布上线！`, 'ok');
      closeArcadeStudio(true);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}
