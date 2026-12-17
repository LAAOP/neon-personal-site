import { api, escapeHtml, formatRelativeTime } from '../../api.js';

const RANK_MEDAL = ['🥇', '🥈', '🥉'];

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

/**
 * ArcadeHighScoreStrip — 主页神经中控台「HIGH SCORE // 本周霓虹榜」（方案 A 横条）
 * - 展示本周最热门已发布游戏的前 3 名成绩与「挑战此机台」直达按钮
 * - 本周无成绩数据时整块自动隐藏，不留空框；独立解耦，可随时单独回退
 */
export class ArcadeHighScoreStrip {
  constructor(mountEl, { onLaunchGame, onOpenArcade }) {
    this.mountEl = mountEl;
    this.onLaunchGame = onLaunchGame;
    this.onOpenArcade = onOpenArcade;
    this._onClick = (e) => {
      if (e.target.closest('[data-hs-open-arcade]')) {
        this.onOpenArcade?.();
        return;
      }
      const launch = e.target.closest('[data-hs-launch]');
      if (launch) {
        const slug = launch.dataset.hsLaunch;
        if (slug) this.onLaunchGame?.(slug);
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
      const data = await api('/api/arcade/weekly-highlight');
      const hl = data?.highlight;
      if (!hl || !hl.game || !Array.isArray(hl.top3) || !hl.top3.length) {
        this.mountEl.style.display = 'none';
        this.mountEl.innerHTML = '';
        return;
      }

      const g = hl.game;
      const cover = sanitizeUrl(g.cover_url);
      this.mountEl.style.display = 'block';
      this.mountEl.innerHTML = `
        <div class="deck-card arcade-hs-shell">
          <div class="arcade-hs-left">
            <div class="arcade-hs-cover">
              ${
                cover
                  ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(g.title)}" loading="lazy" decoding="async" />`
                  : '<span class="arcade-hs-cover-ico">🕹</span>'
              }
            </div>
            <div class="arcade-hs-info">
              <span class="bento-code">HIGH SCORE // 本周霓虹榜</span>
              <h3>${escapeHtml(g.title)}</h3>
              <div class="arcade-hs-meta">
                <span>本周 ${g.weeklyEntries || hl.top3.length} 次上榜</span>
                <span>·</span>
                <span>娱乐榜单</span>
              </div>
            </div>
            <div class="arcade-hs-cta">
              <button class="btn btn-sm btn-ghost-accent" type="button" data-hs-launch="${escapeHtml(g.slug)}">▶ 挑战此机台</button>
              <button class="bento-jump-btn" type="button" data-hs-open-arcade="1" title="前往霓虹游戏厅大厅">
                <span>ARCADE</span><span>↗</span>
              </button>
            </div>
          </div>

          <div class="arcade-hs-ranks" role="list" aria-label="本周前三名">
            ${hl.top3
              .map(
                (row, i) => `
                <div class="arcade-hs-rank-card rank-${i + 1}" role="listitem">
                  <span class="arcade-hs-medal">${RANK_MEDAL[i] || `#${i + 1}`}</span>
                  <div class="arcade-hs-player">
                    <strong>${escapeHtml(row.nickname)}</strong>
                    <small>${escapeHtml(formatRelativeTime(row.created_at))}</small>
                  </div>
                  <div class="arcade-hs-score">
                    <strong>${Number(row.score).toLocaleString()}</strong>
                    <small>${escapeHtml(g.score_label || '分数')}</small>
                  </div>
                </div>
              `
              )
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
