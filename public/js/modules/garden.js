import { $, api, escapeHtml, showToast, timeTagHtml } from '../api.js';
import { renderSparkMarkdown } from './markdown.js';

let initialized = false;
let activeTag = '';
let currentPage = 1;
let loadedSparks = [];
let hasMore = false;

function renderTagCloud(tags = [], total = 0) {
  const cloud = $('#gardenTagCloud');
  const countEl = $('#gardenCountText');
  if (countEl) {
    countEl.textContent = activeTag
      ? `标签 #${activeTag} · 共 ${total} 篇`
      : `共 ${total} 篇公开笔记`;
  }
  if (!cloud) return;

  const chips = [
    `<button type="button" class="chip-btn ${!activeTag ? 'active' : ''}" data-garden-tag="">全部</button>`,
    ...tags.map(
      (t) => `
      <button type="button" class="chip-btn ${activeTag === t.name ? 'active' : ''}" data-garden-tag="${escapeHtml(t.name)}">
        #${escapeHtml(t.name)} <small>(${Number(t.count || 0)})</small>
      </button>
    `
    ),
  ];
  cloud.innerHTML = chips.join('');
}

function renderStream() {
  const el = $('#gardenStream');
  const moreWrap = $('#gardenMoreWrap');
  if (moreWrap) moreWrap.style.display = hasMore ? 'flex' : 'none';
  if (!el) return;

  if (!loadedSparks.length) {
    el.innerHTML = `
      <div class="cyber-card garden-empty-card">
        <div class="bento-code">GARDEN_IDLE // 暂无公开笔记</div>
        <p class="gb-time">${activeTag ? `标签 #${escapeHtml(activeTag)} 下暂无公开灵感。` : '站长暂未将灵感发布到数字花园，敬请期待 🌱'}</p>
      </div>
    `;
    return;
  }

  el.innerHTML = loadedSparks
    .map((s) => {
      const tagsHtml = (s.tags || [])
        .map(
          (t) =>
            `<button type="button" class="inline-hashtag" data-garden-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
        )
        .join(' ');
      return `
        <article class="cyber-card garden-note-card c-${escapeHtml(s.color || 'cyan')}">
          <div class="garden-note-head">
            <div class="garden-note-meta">
              <span class="badge badge-success">🌱 公开笔记</span>
              ${timeTagHtml(s.created_at)}
            </div>
            <span class="gb-time">by ${escapeHtml(s.author_nickname || '站长')}</span>
          </div>
          <div class="spark-md-body garden-note-body">${renderSparkMarkdown(s.content)}</div>
          ${
            s.image_url
              ? `<div class="garden-note-img-wrap"><img class="spark-attach-img" src="${escapeHtml(s.image_url)}" alt="笔记配图" loading="lazy" decoding="async" /></div>`
              : ''
          }
          ${tagsHtml ? `<div class="garden-note-tags">${tagsHtml}</div>` : ''}
        </article>
      `;
    })
    .join('');
}

async function fetchGardenPage({ append = false } = {}) {
  const params = new URLSearchParams();
  params.set('page', String(currentPage));
  params.set('limit', '20');
  if (activeTag) params.set('tag', activeTag);

  try {
    const res = await api(`/api/garden?${params.toString()}`);
    const list = Array.isArray(res.sparks) ? res.sparks : [];
    loadedSparks = append ? [...loadedSparks, ...list] : list;
    hasMore = Boolean(res.pagination?.hasMore);
    renderTagCloud(res.tags || [], Number(res.pagination?.total || loadedSparks.length));
    renderStream();
  } catch (err) {
    showToast(err.message || '加载数字花园失败', 'err');
  }
}

export function initGarden() {
  if (initialized) return;
  initialized = true;

  $('#gardenTagCloud')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-garden-tag]');
    if (!btn) return;
    activeTag = btn.dataset.gardenTag || '';
    currentPage = 1;
    fetchGardenPage({ append: false });
  });

  $('#gardenStream')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('[data-garden-tag]');
    if (tagBtn) {
      activeTag = tagBtn.dataset.gardenTag || '';
      currentPage = 1;
      fetchGardenPage({ append: false });
      return;
    }
    const img = e.target.closest('.spark-attach-img');
    if (img?.src) {
      window.open(img.src, '_blank', 'noopener');
    }
  });

  $('#gardenLoadMoreBtn')?.addEventListener('click', () => {
    if (!hasMore) return;
    currentPage += 1;
    fetchGardenPage({ append: true });
  });
}

export async function loadGarden() {
  currentPage = 1;
  await fetchGardenPage({ append: false });
}
