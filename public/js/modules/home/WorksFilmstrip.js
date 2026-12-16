import { api, escapeHtml, formatRelativeTime } from '../../api.js';

const KIND_META = {
  image: { code: 'IMG', icon: '🖼' },
  video: { code: 'VID', icon: '🎬' },
  model: { code: '3D', icon: '🧊' },
  audio: { code: 'AUD', icon: '🎵' },
  script: { code: 'DOC', icon: '📜' },
};

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

/**
 * WorksFilmstrip — 主页神经中控台「LATEST UPLOADS // 最新造物」横向胶片带
 * - 显示最近 6 件公开作品，点击直接进入检视舱
 * - 无公开作品时整块自动隐藏，不留空框；独立解耦，可随时单独移除
 */
export class WorksFilmstrip {
  constructor(mountEl, { onOpenWork, onOpenArchive }) {
    this.mountEl = mountEl;
    this.onOpenWork = onOpenWork;
    this.onOpenArchive = onOpenArchive;
    this._onClick = (e) => {
      if (e.target.closest('[data-filmstrip-all]')) {
        this.onOpenArchive?.();
        return;
      }
      const card = e.target.closest('[data-filmstrip-work]');
      if (card) {
        const id = Number(card.dataset.filmstripWork);
        if (id > 0) this.onOpenWork?.(id);
      }
    };
  }

  mount() {
    if (!this.mountEl) return this;
    this.mountEl.addEventListener('click', this._onClick);
    return this;
  }

  async refresh() {
    if (!this.mountEl) return;
    try {
      const data = await api('/api/works?limit=12&sort=latest');
      // 仅展示公开作品，最多 6 件
      const publicWorks = (data.works || [])
        .filter((w) => !w.visibility || w.visibility === 'public')
        .slice(0, 6);

      if (!publicWorks.length) {
        this.mountEl.style.display = 'none';
        this.mountEl.innerHTML = '';
        return;
      }

      this.mountEl.style.display = 'block';
      this.mountEl.innerHTML = `
        <div class="deck-card works-filmstrip-shell">
          <header class="works-filmstrip-head">
            <div>
              <span class="bento-code">LATEST UPLOADS // 最新造物</span>
              <h3>🧬 近期公开神经造物</h3>
            </div>
            <button class="bento-jump-btn" data-filmstrip-all="1" type="button" title="前往成果展示档案库">
              <span>ARCHIVE (${data.facets?.kinds?.all ?? publicWorks.length})</span>
              <span>↗</span>
            </button>
          </header>

          <div class="works-filmstrip-track" role="list">
            ${publicWorks
              .map((w) => {
                const km = KIND_META[w.kind] || KIND_META.image;
                const cover = sanitizeUrl(w.thumb_url || w.cover_url);
                return `
                  <button
                    class="works-film-card"
                    data-kind="${escapeHtml(w.kind)}"
                    data-filmstrip-work="${w.id}"
                    type="button"
                    role="listitem"
                    title="点击检视：${escapeHtml(w.title)}"
                  >
                    <div class="works-film-thumb">
                      ${
                        cover
                          ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(w.title)}" loading="lazy" decoding="async" />`
                          : `<div class="works-film-placeholder"><span>${km.icon}</span></div>`
                      }
                      <span class="works-film-badge">${km.code}</span>
                      ${w.is_ai_generated ? '<span class="works-film-ai">AI</span>' : ''}
                    </div>
                    <div class="works-film-meta">
                      <strong>${escapeHtml(w.title)}</strong>
                      <small>${escapeHtml(w.ai_tool || km.code)} · ${escapeHtml(formatRelativeTime(w.created_at))}</small>
                    </div>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    } catch {
      this.mountEl.style.display = 'none';
      this.mountEl.innerHTML = '';
    }
  }

  destroy() {
    this.mountEl?.removeEventListener('click', this._onClick);
  }
}
