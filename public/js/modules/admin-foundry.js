import { $, api, closeModal, escapeHtml, openModal, setNotice, showToast, timeTagHtml } from '../api.js';

const KIND_LABELS = {
  intel_card: '情报卡',
  oss_candidate: '开源候选',
  arena_report: '模型擂台',
  game_pack: '游戏内容包',
  lab_game: '每日实验',
  lore_entry: '编年史',
  trpg_script: '跑团剧本',
  ops_report: '运营周报',
  pet_lines: '桌宠台词',
};

const STATUS_META = {
  pending: { label: '待审核', cls: 'badge-highlight' },
  published: { label: '已发布', cls: 'badge-success' },
  approved: { label: '已通过', cls: 'badge-primary' },
  rejected: { label: '已驳回', cls: 'badge-danger' },
};

const REJECT_PRESETS = ['水文', '事实错误', '重复', '风格不符', '有风险', '其他'];

let initialized = false;
let isDisabled = false;
let filters = {
  kind: '',
  status: 'pending',
  minStars: '',
  q: '',
  page: 1,
  limit: 20,
};
let drafts = [];
let stats = null;
let pagination = { page: 1, limit: 20, total: 0, hasMore: false };
let selectedIds = new Set();
let activeDraftId = null;
let pendingRejectIds = [];
let selectedRejectPreset = '水文';

function safeHttpHref(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

function renderKindLabel(kind) {
  return KIND_LABELS[kind] || kind || '未知类型';
}

function renderStarsBadge(draft) {
  const raw = draft?.scores?.stars ?? draft?.payload?.stars;
  const stars = Number(raw);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return '';
  return `<span class="badge badge-primary" title="综合评分 ${stars} 星">${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}</span>`;
}

function ensureSubModalsMounted() {
  if (document.getElementById('foundryPreviewModal')) return;
  const html = `
    <div class="modal-backdrop foundry-submodal-backdrop" id="foundryPreviewModal" role="dialog" aria-modal="true" aria-label="草稿预览与编辑">
      <div class="modal-panel lg">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
            <h3 style="margin:0;">🧪 草稿预览与编辑</h3>
            <span class="badge" id="foundryModalKindBadge"></span>
            <span class="badge" id="foundryModalStatusBadge"></span>
          </div>
          <button class="modal-close-x" data-close-modal="foundryPreviewModal" type="button" aria-label="关闭">×</button>
        </div>
        <div class="modal-body" id="foundryPreviewModalBody"></div>
      </div>
    </div>

    <div class="modal-backdrop foundry-submodal-backdrop" id="foundryRejectModal" role="dialog" aria-modal="true" aria-label="填写驳回理由">
      <div class="modal-panel sm">
        <div class="modal-head">
          <h3 style="margin:0;">✕ 驳回草稿（将回灌进提示词）</h3>
          <button class="modal-close-x" data-close-modal="foundryRejectModal" type="button" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          <form id="foundryRejectForm">
            <p class="gb-time" id="foundryRejectCountHint" style="margin:0 0 10px;"></p>
            <div class="form-field">
              <label>选择驳回分类（必选）</label>
              <div class="foundry-reject-presets" id="foundryRejectPresets">
                ${REJECT_PRESETS.map(
                  (r, i) =>
                    `<button type="button" class="chip-btn ${i === 0 ? 'active' : ''}" data-reject-preset="${escapeHtml(r)}">${escapeHtml(r)}</button>`
                ).join('')}
              </div>
            </div>
            <div class="form-field">
              <label for="foundryRejectDetail">补充说明（选择「其他」时必填，≤ 260 字）</label>
              <textarea id="foundryRejectDetail" rows="3" maxlength="260" placeholder="例如：核心要点与原文不符，或内容偏营销稿…"></textarea>
            </div>
            <div class="notice" id="foundryRejectNotice"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button type="button" class="btn btn-sm btn-ghost" data-close-modal="foundryRejectModal">取消</button>
              <button type="submit" class="btn btn-sm btn-danger" id="foundryRejectConfirmBtn">确认驳回</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', html);
  bindSubModalEvents();
}

function buildTrendSvg(trend7d = []) {
  const width = 460;
  const height = 110;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const rows = trend7d.length ? trend7d : [];
  const maxVal = Math.max(1, ...rows.map((r) => Math.max(Number(r.added || 0), Number(r.approved || 0))));
  const groupW = rows.length ? innerW / rows.length : innerW;
  const barW = Math.max(6, Math.min(16, (groupW - 8) / 2));

  const barsHtml = rows
    .map((r, idx) => {
      const added = Number(r.added || 0);
      const approved = Number(r.approved || 0);
      const gx = padL + idx * groupW + groupW / 2;
      const h1 = (added / maxVal) * innerH;
      const h2 = (approved / maxVal) * innerH;
      const y1 = padT + innerH - h1;
      const y2 = padT + innerH - h2;
      const label = escapeHtml(String(r.day || '').slice(5));
      return `
        <g>
          <rect x="${(gx - barW - 1).toFixed(1)}" y="${y1.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h1).toFixed(1)}" rx="2" class="foundry-svg-bar-added">
            <title>${escapeHtml(r.day)} · 新增 ${added}</title>
          </rect>
          <rect x="${(gx + 1).toFixed(1)}" y="${y2.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h2).toFixed(1)}" rx="2" class="foundry-svg-bar-approved">
            <title>${escapeHtml(r.day)} · 通过 ${approved}</title>
          </rect>
          <text x="${gx.toFixed(1)}" y="${height - 6}" text-anchor="middle" class="foundry-svg-axis">${label}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="foundry-trend-svg" role="img" aria-label="近 7 天工坊新增与通过趋势图">
      <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" class="foundry-svg-grid" />
      <text x="${padL - 5}" y="${padT + 6}" text-anchor="end" class="foundry-svg-axis">${maxVal}</text>
      <text x="${padL - 5}" y="${padT + innerH + 2}" text-anchor="end" class="foundry-svg-axis">0</text>
      ${barsHtml}
    </svg>
  `;
}

function renderShell() {
  const host = $('#adminTab-foundry');
  if (!host) return;

  if (isDisabled) {
    host.innerHTML = `
      <div class="modal-section-box foundry-disabled-box">
        <div class="section-kicker">NEON_FOUNDRY // OFF</div>
        <h4 style="margin:4px 0 8px;">🧪 AI 工坊尚未启用</h4>
        <p class="gb-time" style="margin:0 0 10px;line-height:1.6;">
          服务端尚未配置有效 <code>FOUNDRY_TOKEN</code>（需 ≥ 32 字节随机串），当前所有 <code>/api/foundry/*</code> 接口均已安全关闭并返回 404。
        </p>
        <p class="gb-time" style="margin:0;">
          请在服务端 <code>.env</code> 中配置 <code>FOUNDRY_TOKEN</code> 并重启服务后重新打开本面板。
        </p>
      </div>
    `;
    return;
  }

  const s = stats || {};
  const byKindRows = (s.byKind || []).filter((k) => k.total > 0);

  host.innerHTML = `
    <div class="foundry-shell">
      <div class="foundry-stats-grid">
        <div class="foundry-kpi-card">
          <span class="gb-time">今日新增</span>
          <strong>${Number(s.todayAdded || 0)}</strong>
        </div>
        <div class="foundry-kpi-card">
          <span class="gb-time">待审草稿</span>
          <strong>${Number(s.pendingCount || 0)}</strong>
        </div>
        <div class="foundry-kpi-card">
          <span class="gb-time">累计草稿</span>
          <strong>${Number(s.totalCount || 0)}</strong>
        </div>
        <div class="foundry-kpi-card">
          <span class="gb-time">整体通过率</span>
          <strong>${Number(s.overallApprovalRate || 0)}%</strong>
        </div>
      </div>

      <div class="foundry-overview-row">
        <div class="modal-section-box foundry-kind-rates-box">
          <div class="card-head-row" style="margin-bottom:8px;">
            <h4 style="margin:0;">各流水线通过率</h4>
            <span class="gb-time">驳回理由将自动回灌提示词</span>
          </div>
          <div class="foundry-kind-rate-list">
            ${
              byKindRows.length
                ? byKindRows
                    .map(
                      (k) => `
                  <div class="foundry-kind-rate-chip">
                    <span>${escapeHtml(renderKindLabel(k.kind))}</span>
                    <strong>${Number(k.approvalRate || 0)}%</strong>
                    <small class="gb-time">${k.approved + k.published}/${k.total}</small>
                  </div>
                `
                    )
                    .join('')
                : '<span class="gb-time">暂无各类型统计记录</span>'
            }
          </div>
        </div>

        <div class="modal-section-box foundry-trend-box">
          <div class="card-head-row" style="margin-bottom:6px;">
            <h4 style="margin:0;">近 7 天趋势</h4>
            <div class="foundry-legend">
              <span class="is-added">■ 新增</span>
              <span class="is-approved">■ 通过</span>
            </div>
          </div>
          ${buildTrendSvg(s.trend7d || [])}
        </div>
      </div>

      <div class="foundry-toolbar">
        <div class="foundry-filter-row">
          <select id="foundryFilterKind" aria-label="按类型筛选">
            <option value="">全部类型</option>
            ${Object.entries(KIND_LABELS)
              .map(
                ([k, label]) =>
                  `<option value="${escapeHtml(k)}" ${filters.kind === k ? 'selected' : ''}>${escapeHtml(label)}</option>`
              )
              .join('')}
          </select>
          <select id="foundryFilterStatus" aria-label="按状态筛选">
            <option value="" ${filters.status === '' ? 'selected' : ''}>全部状态</option>
            <option value="pending" ${filters.status === 'pending' ? 'selected' : ''}>待审核</option>
            <option value="published" ${filters.status === 'published' ? 'selected' : ''}>已发布</option>
            <option value="approved" ${filters.status === 'approved' ? 'selected' : ''}>已通过</option>
            <option value="rejected" ${filters.status === 'rejected' ? 'selected' : ''}>已驳回</option>
          </select>
          <select id="foundryFilterStars" aria-label="按最低星级筛选">
            <option value="" ${filters.minStars === '' ? 'selected' : ''}>全部星级</option>
            <option value="3" ${filters.minStars === '3' ? 'selected' : ''}>≥ 3 星</option>
            <option value="4" ${filters.minStars === '4' ? 'selected' : ''}>≥ 4 星</option>
            <option value="5" ${filters.minStars === '5' ? 'selected' : ''}>仅 5 星</option>
          </select>
          <input id="foundryFilterQuery" type="search" value="${escapeHtml(filters.q)}" placeholder="搜索标题、URL 或关键词…" aria-label="搜索草稿" />
          <button class="btn btn-sm btn-ghost" id="foundryRefreshBtn" type="button">↻ 刷新</button>
        </div>

        <div class="foundry-batch-row">
          <label class="foundry-select-all-label">
            <input type="checkbox" id="foundrySelectAllCb" ${drafts.length > 0 && drafts.every((d) => selectedIds.has(d.id)) ? 'checked' : ''} />
            <span>全选本页（已选 <strong id="foundrySelectedCount">${selectedIds.size}</strong>）</span>
          </label>
          <div class="foundry-batch-btns">
            <button class="btn btn-sm btn-primary" id="foundryBatchApproveBtn" type="button" ${selectedIds.size === 0 ? 'disabled' : ''}>✓ 批量通过</button>
            <button class="btn btn-sm btn-danger" id="foundryBatchRejectBtn" type="button" ${selectedIds.size === 0 ? 'disabled' : ''}>✕ 批量驳回</button>
          </div>
        </div>
      </div>

      <div id="foundryDraftsList" class="foundry-drafts-list">
        ${renderDraftCardsHtml()}
      </div>

      ${renderPaginationHtml()}
    </div>
  `;

  bindShellEvents();
}

function renderDraftCardsHtml() {
  if (!drafts.length) {
    return `<div class="empty-hint">当前筛选条件下暂无 AI 草稿记录。运行本地 <code>scripts/foundry/run.mjs</code> 后将自动出现在此。</div>`;
  }

  return drafts
    .map((d) => {
      const st = STATUS_META[d.status] || { label: d.status, cls: '' };
      const p = d.payload || {};
      const src = d.source || {};
      const sc = d.scores || {};
      const snippet =
        p.one_liner || p.tagline || p.summary || p.synopsis || (Array.isArray(p.lines) ? p.lines[0] : '') || '';
      const safeUrl = safeHttpHref(p.source_url || p.repo_url || (Array.isArray(src.urls) ? src.urls[0] : ''));
      const faithfulText =
        typeof sc.faithful === 'number' ? `忠实度 ${(sc.faithful * 100).toFixed(0)}%` : '';
      const checked = selectedIds.has(d.id) ? 'checked' : '';
      const isPending = d.status === 'pending' || d.status === 'rejected' || d.status === 'approved';

      return `
        <article class="foundry-draft-card ${selectedIds.has(d.id) ? 'is-selected' : ''}" data-draft-id="${d.id}">
          <div class="foundry-card-top">
            <label class="foundry-card-check">
              <input type="checkbox" data-check-draft="${d.id}" ${checked} aria-label="选中草稿 ${escapeHtml(d.title)}" />
            </label>
            <div class="foundry-card-title-wrap">
              <div class="foundry-card-badges">
                <span class="badge">${escapeHtml(renderKindLabel(d.kind))}</span>
                <span class="badge ${escapeHtml(st.cls)}">${escapeHtml(st.label)}</span>
                ${renderStarsBadge(d)}
                ${d.has_edits ? '<span class="badge badge-private">已编辑</span>' : ''}
                ${d.published_ref ? `<span class="badge badge-success">${escapeHtml(d.published_ref)}</span>` : ''}
              </div>
              <strong class="foundry-card-title">${escapeHtml(d.title)}</strong>
            </div>
            <div class="foundry-card-actions">
              <button class="btn btn-sm btn-ghost" type="button" data-preview-draft="${d.id}">预览 / 编辑</button>
              ${
                d.status !== 'published'
                  ? `<button class="btn btn-sm btn-ghost-accent" type="button" data-approve-one="${d.id}">✓ 通过</button>`
                  : ''
              }
              ${
                isPending && d.status !== 'published'
                  ? `<button class="btn btn-sm btn-danger" type="button" data-reject-one="${d.id}">✕ 驳回</button>`
                  : ''
              }
            </div>
          </div>

          ${snippet ? `<p class="foundry-card-snippet">${escapeHtml(snippet)}</p>` : ''}

          <div class="foundry-card-meta">
            <span>来源：${escapeHtml(src.worker || '未知')}${src.model ? ` / ${escapeHtml(src.model)}` : ''}</span>
            ${src.promptVersion ? `<span>Prompt ${escapeHtml(src.promptVersion)}</span>` : ''}
            ${src.jobId ? `<span>Job ${escapeHtml(src.jobId)}</span>` : ''}
            ${faithfulText ? `<span>${escapeHtml(faithfulText)}</span>` : ''}
            <span>${timeTagHtml(d.created_at)}</span>
            ${
              safeUrl
                ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">查看原文 ↗</a>`
                : ''
            }
          </div>

          ${
            d.status === 'rejected' && d.reject_reason
              ? `<div class="foundry-card-reject-note">驳回理由：${escapeHtml(d.reject_reason)}</div>`
              : ''
          }
        </article>
      `;
    })
    .join('');
}

function renderPaginationHtml() {
  const total = Number(pagination.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / filters.limit));
  if (total <= filters.limit && filters.page === 1) return '';
  return `
    <div class="foundry-pagination">
      <span class="gb-time">第 ${filters.page} / ${totalPages} 页 · 共 ${total} 条</span>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm btn-ghost" id="foundryPrevPageBtn" type="button" ${filters.page <= 1 ? 'disabled' : ''}>← 上一页</button>
        <button class="btn btn-sm btn-ghost" id="foundryNextPageBtn" type="button" ${!pagination.hasMore ? 'disabled' : ''}>下一页 →</button>
      </div>
    </div>
  `;
}

function updateSelectedUi() {
  const countEl = $('#foundrySelectedCount');
  if (countEl) countEl.textContent = String(selectedIds.size);
  const approveBtn = $('#foundryBatchApproveBtn');
  const rejectBtn = $('#foundryBatchRejectBtn');
  if (approveBtn) approveBtn.disabled = selectedIds.size === 0;
  if (rejectBtn) rejectBtn.disabled = selectedIds.size === 0;
  const selectAllCb = $('#foundrySelectAllCb');
  if (selectAllCb) {
    selectAllCb.checked = drafts.length > 0 && drafts.every((d) => selectedIds.has(d.id));
  }
}

function bindShellEvents() {
  $('#foundryFilterKind')?.addEventListener('change', (e) => {
    filters.kind = e.target.value;
    filters.page = 1;
    loadAdminFoundry();
  });
  $('#foundryFilterStatus')?.addEventListener('change', (e) => {
    filters.status = e.target.value;
    filters.page = 1;
    loadAdminFoundry();
  });
  $('#foundryFilterStars')?.addEventListener('change', (e) => {
    filters.minStars = e.target.value;
    filters.page = 1;
    loadAdminFoundry();
  });
  $('#foundryFilterQuery')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      filters.q = e.target.value.trim();
      filters.page = 1;
      loadAdminFoundry();
    }
  });
  $('#foundryRefreshBtn')?.addEventListener('click', () => {
    filters.q = ($('#foundryFilterQuery')?.value || '').trim();
    loadAdminFoundry();
  });

  $('#foundrySelectAllCb')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    for (const d of drafts) {
      if (checked) selectedIds.add(d.id);
      else selectedIds.delete(d.id);
    }
    document.querySelectorAll('[data-check-draft]').forEach((cb) => {
      cb.checked = checked;
      cb.closest('.foundry-draft-card')?.classList.toggle('is-selected', checked);
    });
    updateSelectedUi();
  });

  $('#foundryBatchApproveBtn')?.addEventListener('click', () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    runBatchAction(ids, 'approve');
  });

  $('#foundryBatchRejectBtn')?.addEventListener('click', () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    openRejectDialog(ids);
  });

  $('#foundryPrevPageBtn')?.addEventListener('click', () => {
    if (filters.page <= 1) return;
    filters.page -= 1;
    loadAdminFoundry();
  });
  $('#foundryNextPageBtn')?.addEventListener('click', () => {
    if (!pagination.hasMore) return;
    filters.page += 1;
    loadAdminFoundry();
  });

  $('#foundryDraftsList')?.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-check-draft]');
    if (!cb) return;
    const id = Number(cb.dataset.checkDraft);
    if (cb.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    cb.closest('.foundry-draft-card')?.classList.toggle('is-selected', cb.checked);
    updateSelectedUi();
  });

  $('#foundryDraftsList')?.addEventListener('click', (e) => {
    const prevBtn = e.target.closest('[data-preview-draft]');
    if (prevBtn) {
      openPreviewModal(Number(prevBtn.dataset.previewDraft));
      return;
    }
    const appBtn = e.target.closest('[data-approve-one]');
    if (appBtn) {
      runBatchAction([Number(appBtn.dataset.approveOne)], 'approve');
      return;
    }
    const rejBtn = e.target.closest('[data-reject-one]');
    if (rejBtn) {
      openRejectDialog([Number(rejBtn.dataset.rejectOne)]);
    }
  });
}

function renderIntelPreviewHtml(p) {
  const safeSrc = safeHttpHref(p.source_url);
  const points = Array.isArray(p.key_points) ? p.key_points : [];
  const quotes = Array.isArray(p.quotes) ? p.quotes : [];
  const tags = Array.isArray(p.tags) ? p.tags : [];
  return `
    <div class="foundry-preview-card">
      <div class="foundry-preview-head">
        <strong>${escapeHtml(p.title || '')}</strong>
        <span class="badge badge-primary">${escapeHtml(p.category || '情报')}</span>
      </div>
      <p class="foundry-preview-oneliner">${escapeHtml(p.one_liner || '')}</p>
      <div class="foundry-preview-block">
        <span class="gb-time">为什么重要</span>
        <p>${escapeHtml(p.why_it_matters || '')}</p>
      </div>
      ${
        points.length
          ? `<div class="foundry-preview-block"><span class="gb-time">核心要点</span><ul>${points
              .map((pt) => `<li>${escapeHtml(pt)}</li>`)
              .join('')}</ul></div>`
          : ''
      }
      ${
        p.how_to_try
          ? `<div class="foundry-preview-block"><span class="gb-time">如何体验</span><p>${escapeHtml(p.how_to_try)}</p></div>`
          : ''
      }
      ${
        quotes.length
          ? `<div class="foundry-preview-block"><span class="gb-time">原文摘录</span><ul>${quotes
              .map((q) => `<li>“${escapeHtml(q.text)}” —— ${escapeHtml(q.from)}</li>`)
              .join('')}</ul></div>`
          : ''
      }
      ${
        tags.length
          ? `<div class="foundry-preview-tags">${tags.map((t) => `<span class="badge">#${escapeHtml(t)}</span>`).join(' ')}</div>`
          : ''
      }
      ${
        safeSrc
          ? `<div style="margin-top:8px;"><a href="${escapeHtml(safeSrc)}" target="_blank" rel="noopener noreferrer">🔗 ${escapeHtml(safeSrc)}</a></div>`
          : ''
      }
    </div>
  `;
}

function openPreviewModal(draftId) {
  ensureSubModalsMounted();
  const draft = drafts.find((d) => d.id === draftId);
  if (!draft) return;
  activeDraftId = draft.id;

  const st = STATUS_META[draft.status] || { label: draft.status, cls: '' };
  const kindBadge = $('#foundryModalKindBadge');
  const statusBadge = $('#foundryModalStatusBadge');
  if (kindBadge) kindBadge.textContent = renderKindLabel(draft.kind);
  if (statusBadge) {
    statusBadge.textContent = st.label;
    statusBadge.className = `badge ${st.cls}`;
  }

  const body = $('#foundryPreviewModalBody');
  if (!body) return;

  const src = draft.source || {};
  const sc = draft.scores || {};
  const p = draft.payload || {};
  const isPublished = draft.status === 'published';
  const safeUrls = (Array.isArray(src.urls) ? src.urls : [])
    .map((u) => safeHttpHref(u))
    .filter(Boolean);

  const previewHtml =
    draft.kind === 'intel_card'
      ? renderIntelPreviewHtml(p)
      : `<pre class="foundry-json-preview">${escapeHtml(JSON.stringify(p, null, 2))}</pre>`;

  const editFormFieldsHtml =
    draft.kind === 'intel_card'
      ? `
        <div class="form-row-2">
          <div class="form-field">
            <label for="foundryEditCardTitle">卡片标题</label>
            <input id="foundryEditCardTitle" type="text" maxlength="120" value="${escapeHtml(p.title || '')}" ${isPublished ? 'disabled' : ''} />
          </div>
          <div class="form-row-2" style="gap:8px;">
            <div class="form-field">
              <label for="foundryEditCategory">分类</label>
              <input id="foundryEditCategory" type="text" maxlength="32" value="${escapeHtml(p.category || '')}" ${isPublished ? 'disabled' : ''} />
            </div>
            <div class="form-field">
              <label for="foundryEditStars">星级 (1-5)</label>
              <input id="foundryEditStars" type="number" min="1" max="5" value="${Number(p.stars || 3)}" ${isPublished ? 'disabled' : ''} />
            </div>
          </div>
        </div>
        <div class="form-field">
          <label for="foundryEditOneLiner">一句话总结</label>
          <input id="foundryEditOneLiner" type="text" maxlength="240" value="${escapeHtml(p.one_liner || '')}" ${isPublished ? 'disabled' : ''} />
        </div>
        <div class="form-field">
          <label for="foundryEditWhy">为什么重要</label>
          <textarea id="foundryEditWhy" rows="2" maxlength="600" ${isPublished ? 'disabled' : ''}>${escapeHtml(p.why_it_matters || '')}</textarea>
        </div>
        <div class="form-field">
          <label for="foundryEditPoints">核心要点（每行一条）</label>
          <textarea id="foundryEditPoints" rows="3" ${isPublished ? 'disabled' : ''}>${escapeHtml((p.key_points || []).join('\n'))}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="foundryEditHow">如何体验</label>
            <input id="foundryEditHow" type="text" maxlength="400" value="${escapeHtml(p.how_to_try || '')}" ${isPublished ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label for="foundryEditTags">标签（逗号分隔）</label>
            <input id="foundryEditTags" type="text" value="${escapeHtml((p.tags || []).join(', '))}" ${isPublished ? 'disabled' : ''} />
          </div>
        </div>
        <div class="form-field">
          <label for="foundryEditSourceUrl">原文 URL（仅允许 http/https）</label>
          <input id="foundryEditSourceUrl" type="url" value="${escapeHtml(p.source_url || '')}" ${isPublished ? 'disabled' : ''} />
        </div>
      `
      : `
        <div class="form-field">
          <label for="foundryEditPayloadJson">Payload JSON（编辑后将重新经过 Schema 校验）</label>
          <textarea id="foundryEditPayloadJson" rows="10" class="foundry-json-editor" ${isPublished ? 'disabled' : ''}>${escapeHtml(JSON.stringify(p, null, 2))}</textarea>
        </div>
      `;

  body.innerHTML = `
    <div class="foundry-modal-layout">
      <div class="modal-section-box" style="margin-bottom:12px;">
        <h4>溯源与双模型评分</h4>
        <div class="foundry-provenance-grid">
          <div><span class="gb-time">Worker / 模型</span><div>${escapeHtml(src.worker || '-')} / ${escapeHtml(src.model || '-')}</div></div>
          <div><span class="gb-time">Prompt 版本 / Job</span><div>${escapeHtml(src.promptVersion || '-')} / ${escapeHtml(src.jobId || '-')}</div></div>
          <div><span class="gb-time">Dedupe Key</span><div class="foundry-mono-break">${escapeHtml(draft.dedupe_key)}</div></div>
          <div><span class="gb-time">双模型评分</span><div>${escapeHtml(JSON.stringify(sc))}</div></div>
        </div>
        ${
          safeUrls.length
            ? `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">${safeUrls
                .map((u) => `<a class="gb-time" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">🔗 ${escapeHtml(u)}</a>`)
                .join('')}</div>`
            : ''
        }
      </div>

      <div class="modal-section-box" style="margin-bottom:12px;">
        <h4>渲染预览</h4>
        ${previewHtml}
      </div>

      <form id="foundryEditDraftForm" class="modal-section-box" style="margin-bottom:0;">
        <h4>${isPublished ? '已发布内容（只读）' : '发布前编辑（修改记录将反馈给 AI 优化提示词）'}</h4>
        <div class="form-field">
          <label for="foundryEditTitle">草稿标题</label>
          <input id="foundryEditTitle" type="text" maxlength="160" required value="${escapeHtml(draft.title)}" ${isPublished ? 'disabled' : ''} />
        </div>
        ${editFormFieldsHtml}
        <div class="notice" id="foundryEditNotice"></div>
        <div class="foundry-modal-actions">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${
              !isPublished
                ? `<button type="submit" class="btn btn-sm btn-primary" id="foundrySaveEditBtn">💾 保存修改</button>`
                : ''
            }
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${
              !isPublished
                ? `<button type="button" class="btn btn-sm btn-ghost-accent" id="foundryModalApproveBtn">✓ 通过并发布</button>
                   <button type="button" class="btn btn-sm btn-danger" id="foundryModalRejectBtn">✕ 驳回</button>`
                : ''
            }
          </div>
        </div>
      </form>
    </div>
  `;

  openModal('foundryPreviewModal');
}

function bindSubModalEvents() {
  const prevModal = $('#foundryPreviewModal');
  prevModal?.addEventListener('click', (e) => {
    if (e.target === prevModal || e.target.closest('[data-close-modal="foundryPreviewModal"]')) {
      closeModal('foundryPreviewModal');
      return;
    }
    if (e.target.closest('#foundryModalApproveBtn') && activeDraftId) {
      runBatchAction([activeDraftId], 'approve').then((ok) => {
        if (ok) closeModal('foundryPreviewModal');
      });
      return;
    }
    if (e.target.closest('#foundryModalRejectBtn') && activeDraftId) {
      openRejectDialog([activeDraftId]);
    }
  });

  prevModal?.addEventListener('submit', async (e) => {
    if (e.target.id !== 'foundryEditDraftForm' || !activeDraftId) return;
    e.preventDefault();
    const draft = drafts.find((d) => d.id === activeDraftId);
    if (!draft) return;

    const title = ($('#foundryEditTitle')?.value || '').trim();
    let payload;
    try {
      if (draft.kind === 'intel_card') {
        const keyPoints = String($('#foundryEditPoints')?.value || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const tags = String($('#foundryEditTags')?.value || '')
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean);
        payload = {
          ...draft.payload,
          title: ($('#foundryEditCardTitle')?.value || title).trim(),
          category: ($('#foundryEditCategory')?.value || '').trim(),
          stars: Number.parseInt($('#foundryEditStars')?.value || '3', 10),
          one_liner: ($('#foundryEditOneLiner')?.value || '').trim(),
          why_it_matters: ($('#foundryEditWhy')?.value || '').trim(),
          key_points: keyPoints,
          how_to_try: ($('#foundryEditHow')?.value || '').trim(),
          tags,
          source_url: ($('#foundryEditSourceUrl')?.value || '').trim(),
        };
      } else {
        payload = JSON.parse($('#foundryEditPayloadJson')?.value || '{}');
      }
    } catch (err) {
      setNotice('#foundryEditNotice', `JSON 解析失败：${err.message}`, 'err');
      return;
    }

    const saveBtn = $('#foundrySaveEditBtn');
    if (saveBtn) saveBtn.disabled = true;
    setNotice('#foundryEditNotice', '保存并校验中...');
    try {
      const res = await api(`/api/foundry/admin/drafts/${draft.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title, payload }),
      });
      const idx = drafts.findIndex((d) => d.id === draft.id);
      if (idx >= 0 && res.draft) drafts[idx] = res.draft;
      setNotice('#foundryEditNotice', '✅ 修改已保存', 'ok');
      showToast('✅ 草稿修改已保存', 'ok');
      await loadAdminFoundry();
      openPreviewModal(draft.id);
    } catch (err) {
      setNotice('#foundryEditNotice', err.message || '保存失败', 'err');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  const rejModal = $('#foundryRejectModal');
  rejModal?.addEventListener('click', (e) => {
    if (e.target === rejModal || e.target.closest('[data-close-modal="foundryRejectModal"]')) {
      closeModal('foundryRejectModal');
      return;
    }
    const presetBtn = e.target.closest('[data-reject-preset]');
    if (presetBtn) {
      selectedRejectPreset = presetBtn.dataset.rejectPreset || '水文';
      document.querySelectorAll('#foundryRejectPresets [data-reject-preset]').forEach((b) => {
        b.classList.toggle('active', b === presetBtn);
      });
    }
  });

  $('#foundryRejectForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingRejectIds.length) return;
    const detail = ($('#foundryRejectDetail')?.value || '').trim();
    if (selectedRejectPreset === '其他' && !detail) {
      setNotice('#foundryRejectNotice', '选择「其他」时请填写具体说明', 'err');
      return;
    }
    const fullReason = detail ? `${selectedRejectPreset}：${detail}` : selectedRejectPreset;
    const btn = $('#foundryRejectConfirmBtn');
    if (btn) btn.disabled = true;
    try {
      const ok = await runBatchAction(pendingRejectIds, 'reject', fullReason);
      if (ok) {
        closeModal('foundryRejectModal');
        closeModal('foundryPreviewModal');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

function openRejectDialog(ids) {
  ensureSubModalsMounted();
  pendingRejectIds = ids.slice();
  selectedRejectPreset = '水文';
  document.querySelectorAll('#foundryRejectPresets [data-reject-preset]').forEach((b, idx) => {
    b.classList.toggle('active', idx === 0);
  });
  const hint = $('#foundryRejectCountHint');
  if (hint) hint.textContent = `即将驳回 ${pendingRejectIds.length} 条草稿`;
  const ta = $('#foundryRejectDetail');
  if (ta) ta.value = '';
  setNotice('#foundryRejectNotice', '');
  openModal('foundryRejectModal');
}

async function runBatchAction(ids, action, rejectReason = '') {
  try {
    const res = await api('/api/foundry/admin/drafts/batch', {
      method: 'POST',
      body: JSON.stringify({
        ids,
        action,
        ...(action === 'reject' ? { reject_reason: rejectReason } : {}),
      }),
    });

    for (const id of ids) selectedIds.delete(id);

    const errItems = (res.results || []).filter((r) => !r.ok);
    if (errItems.length > 0 && res.succeeded > 0) {
      showToast(
        `部分完成：成功 ${res.succeeded} 条，失败 ${errItems.length} 条（${errItems[0].error || '处理异常'}）`,
        'err'
      );
    } else if (errItems.length > 0) {
      showToast(`处理失败：${errItems[0].error || '操作未成功'}`, 'err');
      await loadAdminFoundry();
      return false;
    } else {
      showToast(
        action === 'approve'
          ? `✅ 已通过并处理 ${res.succeeded} 条草稿`
          : `✕ 已驳回 ${res.succeeded} 条草稿（理由已记录）`,
        'ok'
      );
    }
    await loadAdminFoundry();
    return true;
  } catch (err) {
    showToast(err.message || '批量操作失败', 'err');
    return false;
  }
}

export function initAdminFoundry() {
  if (initialized) return;
  initialized = true;
  ensureSubModalsMounted();
}

export async function loadAdminFoundry() {
  initAdminFoundry();
  const params = new URLSearchParams();
  params.set('page', String(filters.page));
  params.set('limit', String(filters.limit));
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.status) params.set('status', filters.status);
  if (filters.minStars) params.set('minStars', filters.minStars);
  if (filters.q) params.set('q', filters.q);

  try {
    const data = await api(`/api/foundry/admin/drafts?${params.toString()}`);
    isDisabled = false;
    drafts = Array.isArray(data.drafts) ? data.drafts : [];
    stats = data.stats || null;
    pagination = data.pagination || { page: 1, limit: 20, total: drafts.length, hasMore: false };
    renderShell();
  } catch (err) {
    if (err?.status === 404) {
      isDisabled = true;
      drafts = [];
      stats = null;
      renderShell();
      return;
    }
    showToast(err.message || '加载 AI 工坊草稿失败', 'err');
  }
}
