/* ==========================================================================
   NEON RETRO // 复古卡带馆大厅（Steam 商店风开源卡带库 + 完整来源溯源）
   ========================================================================== */

import { $, $$, assetUrl, closeModal, escapeHtml, openModal, setNotice, showToast } from '../../api.js';
import { fetchPublicRetroRooms } from './signaling.js';
import { rst } from './state.js';

const CATALOG_URL = '/vendor/retro-roms/catalog.json';

let catalogPromise = null;

export async function loadRetroCatalog() {
  if (rst.catalogItems.length) return rst.catalogItems;
  if (!catalogPromise) {
    catalogPromise = fetch(assetUrl(CATALOG_URL, window.location.origin), {
      credentials: 'same-origin',
    })
      .then((res) => {
        if (!res.ok) throw new Error(`卡带目录加载失败 (${res.status})`);
        return res.json();
      })
      .then((data) => {
        rst.catalogItems = Array.isArray(data?.items) ? data.items : [];
        if (!rst.previewCartId && rst.catalogItems.length) {
          rst.previewCartId = rst.catalogItems[0].id;
        }
        return rst.catalogItems;
      })
      .catch((err) => {
        catalogPromise = null;
        throw err;
      });
  }
  return catalogPromise;
}

function getFilteredCatalog() {
  const q = String(rst.hallSearch || '').trim().toLowerCase();
  const filter = rst.hallFilter || 'all';
  const lic = rst.hallLicense || '';

  return rst.catalogItems.filter((item) => {
    if (filter === 'multiplayer' && !item.multiplayer) return false;
    if (filter === 'action' && item.genre !== 'action') return false;
    if (filter === 'platform' && item.genre !== 'platform') return false;
    if (filter === 'strategy' && item.genre !== 'strategy' && item.genre !== 'puzzle') return false;
    if (filter === 'arcade' && item.genre !== 'arcade') return false;
    if (lic && item.license !== lic) return false;

    if (q) {
      const hay = [
        item.title,
        item.subtitleEn,
        item.author,
        item.license,
        item.sourceName,
        item.mapper,
        item.summary,
        ...(item.tags || []),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function renderRetroHallLiveRooms() {
  const wrap = $('#retroHallLiveWrap');
  const strip = $('#retroHallLiveStrip');
  if (!wrap || !strip) return;

  const rooms = Array.isArray(rst.hallLiveRooms) ? rst.hallLiveRooms : [];
  if (!rooms.length) {
    wrap.style.display = 'none';
    strip.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  strip.innerHTML = rooms
    .map((r) => {
      const romTitle = r.romMeta?.name ? `📼 ${r.romMeta.name}` : '📼 等待房主插卡 (FC)';
      const isFull = Number(r.occupied || 0) >= 2 && !r.isMember;
      const statusText = isFull ? '对局中' : '等 2P 加入';
      const statusCls = isFull ? 'badge-highlight' : 'badge-success';
      const btnText = r.isMember ? '回到联机舱' : isFull ? '房间已满' : '加入 2P';
      return `
        <div class="arcade-live-room-card">
          <div class="arcade-live-room-top">
            <strong class="arcade-live-room-title">${escapeHtml(romTitle)}</strong>
            <span class="badge ${statusCls}">${statusText}</span>
          </div>
          <div class="arcade-live-room-meta">
            <span class="arcade-live-room-code">RETRO ${escapeHtml(r.code)}</span>
            <span>👥 ${Number(r.occupied || 0)}/2</span>
            <span>房主: ${escapeHtml(r.hostNickname || '房主')}</span>
          </div>
          <button class="btn btn-sm ${r.canJoin || r.isMember ? 'btn-ghost-accent' : 'btn-ghost'}" type="button" data-hall-join-room="${escapeHtml(r.code)}" ${isFull ? 'disabled' : ''}>${btnText}</button>
        </div>
      `;
    })
    .join('');
}

export function renderRetroHallLicenseBar() {
  const bar = $('#retroHallLicenseBar');
  if (!bar) return;
  const counts = new Map();
  for (const it of rst.catalogItems) {
    counts.set(it.license, (counts.get(it.license) || 0) + 1);
  }
  const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  const parts = [
    `<button class="chip-btn ${!rst.hallLicense ? 'active' : ''}" type="button" role="tab" aria-selected="${!rst.hallLicense}" data-retro-license="">全部协议 <span class="arcade-chip-cnt">${rst.catalogItems.length}</span></button>`,
  ];
  for (const [lic, cnt] of entries) {
    const active = rst.hallLicense === lic;
    parts.push(
      `<button class="chip-btn ${active ? 'active' : ''}" type="button" role="tab" aria-selected="${active}" data-retro-license="${escapeHtml(lic)}">${escapeHtml(lic)} <span class="arcade-chip-cnt">${cnt}</span></button>`
    );
  }
  bar.innerHTML = parts.join('');
}

export function renderRetroHoverPreview() {
  const panel = $('#retroHoverPreview');
  if (!panel) return;

  const filtered = getFilteredCatalog();
  const item =
    filtered.find((x) => x.id === rst.previewCartId) ||
    rst.catalogItems.find((x) => x.id === rst.previewCartId) ||
    filtered[0] ||
    rst.catalogItems[0];

  if (!item) {
    panel.innerHTML = '<div class="gb-time" style="padding:18px;text-align:center;">暂无匹配卡带，试试清空筛选条件或直接拖入本地 .nes 文件。</div>';
    return;
  }

  rst.previewCartId = item.id;
  const mpBadge = item.multiplayer
    ? `<span class="badge badge-success">👥 ${escapeHtml(item.players)} 双人联机</span>`
    : `<span class="badge badge-primary">🎮 ${escapeHtml(item.players)} · 可换1P轮玩</span>`;

  const tagsHtml = (item.tags || [])
    .map((t) => `<span class="retro-mini-tag">#${escapeHtml(t)}</span>`)
    .join('');

  panel.innerHTML = `
    <div class="retro-preview-cover-wrap">
      <img class="retro-preview-cover" src="${escapeHtml(assetUrl(item.coverUrl, window.location.origin))}" alt="${escapeHtml(item.title)}" />
      <span class="retro-cover-chip">FC / NES · ${escapeHtml(item.sizeKb)} KB</span>
    </div>
    <div class="retro-preview-head">
      <div>
        <h3>${escapeHtml(item.title)}</h3>
        <div class="gb-time">${escapeHtml(item.subtitleEn)}</div>
      </div>
      ${mpBadge}
    </div>
    <p class="retro-preview-summary">${escapeHtml(item.summary)}</p>
    <div class="retro-preview-tags">${tagsHtml}</div>

    <div class="retro-preview-ctrl-box">
      <div class="retro-attr-kicker">⌨ 操作提示</div>
      <div class="gb-time">${escapeHtml(item.controlsHint || '方向键 + J/K (A/B) + Enter (Start)')}</div>
    </div>

    <div class="retro-attr-box">
      <div class="retro-attr-kicker">📜 开源来源与许可溯源</div>
      <div class="retro-attr-row"><span>作者 / 团队</span><strong>${escapeHtml(item.author)}</strong></div>
      <div class="retro-attr-row"><span>开源协议</span><span class="badge badge-highlight">${escapeHtml(item.license)}</span></div>
      <div class="retro-attr-row"><span>收录来源</span><strong>${escapeHtml(item.sourceName)}</strong></div>
      <div class="retro-attr-row"><span>卡带芯片</span><strong>${escapeHtml(item.mapper)} · ${escapeHtml(item.sizeKb)} KB</strong></div>
      <a class="btn btn-sm btn-ghost retro-repo-link" href="${escapeHtml(item.repoUrl)}" target="_blank" rel="noopener noreferrer">🔗 前往原项目仓库致谢 ↗</a>
    </div>

    <div class="retro-preview-actions">
      <button class="btn btn-ghost-accent btn-sm" type="button" data-cart-play-solo="${escapeHtml(item.id)}">▶ 单机插卡开玩</button>
      <button class="btn btn-primary btn-sm" type="button" data-cart-play-online="${escapeHtml(item.id)}">🌐 插卡并开 2P 房</button>
    </div>
  `;
}

export function renderRetroCatalogList() {
  const listEl = $('#retroCatalogList');
  const statsEl = $('#retroHallStatsText');
  if (!listEl) return;

  const openSourceCount = rst.catalogItems.filter((x) => !x.builtinOriginal).length;
  const mpCount = rst.catalogItems.filter((x) => x.multiplayer).length;
  if (statsEl) {
    statsEl.textContent = `${openSourceCount} 款开源卡带 + 1 款原创测试卡 · ${mpCount} 款原生双人`;
  }

  $$('#retroHallTabs [data-retro-filter]').forEach((btn) => {
    const active = btn.dataset.retroFilter === rst.hallFilter;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const filtered = getFilteredCatalog();
  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="cyber-card retro-empty-card">
        <strong>没有找到匹配的开源卡带</strong>
        <p class="gb-time">你可以清空筛选关键词，或直接把本地 <code>.nes</code> 文件拖进上方空卡槽游玩。</p>
      </div>
    `;
    renderRetroHoverPreview();
    return;
  }

  if (!filtered.some((x) => x.id === rst.previewCartId)) {
    rst.previewCartId = filtered[0].id;
  }

  listEl.innerHTML = filtered
    .map((item) => {
      const isSelected = item.id === rst.previewCartId;
      const mpTag = item.multiplayer
        ? `<span class="badge badge-success">👥 ${escapeHtml(item.players)}</span>`
        : `<span class="badge">${escapeHtml(item.players)}</span>`;
      const origTag = item.builtinOriginal
        ? '<span class="badge badge-primary">本站原创</span>'
        : `<span class="badge badge-highlight">${escapeHtml(item.license)}</span>`;
      return `
        <article class="retro-cart-row ${isSelected ? 'is-selected' : ''}" data-cart-row="${escapeHtml(item.id)}" tabindex="0">
          <div class="retro-cart-thumb-wrap">
            <img class="retro-cart-thumb" src="${escapeHtml(assetUrl(item.coverUrl, window.location.origin))}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" />
          </div>
          <div class="retro-cart-body">
            <div class="retro-cart-title-line">
              <strong>${escapeHtml(item.title)}</strong>
              <span class="retro-cart-en">${escapeHtml(item.subtitleEn)}</span>
            </div>
            <p class="retro-cart-summary">${escapeHtml(item.summary)}</p>
            <div class="retro-cart-meta">
              ${mpTag}
              ${origTag}
              <span class="retro-cart-chip">${escapeHtml(item.genreLabel)}</span>
              <span class="retro-cart-chip">${escapeHtml(item.mapper.split(' ')[0])} · ${escapeHtml(item.sizeKb)} KB</span>
            </div>
            <div class="retro-cart-source-line">
              <span>作者：<strong>${escapeHtml(item.author)}</strong></span>
              <span>·</span>
              <span>来源：${escapeHtml(item.sourceName)}</span>
              <a class="retro-inline-repo" href="${escapeHtml(item.repoUrl)}" target="_blank" rel="noopener noreferrer" title="打开原项目仓库">原仓库 ↗</a>
            </div>
          </div>
          <div class="retro-cart-actions">
            <button class="btn btn-sm btn-ghost-accent" type="button" data-cart-play-solo="${escapeHtml(item.id)}">▶ 单机</button>
            <button class="btn btn-sm btn-ghost" type="button" data-cart-play-online="${escapeHtml(item.id)}" title="${item.multiplayer ? '插卡并创建 2P 异地联机房' : '插卡开房（支持 2P 围观或一键互换 1P 轮流玩）'}">🌐 联机</button>
          </div>
        </article>
      `;
    })
    .join('');

  renderRetroHoverPreview();
}

export async function refreshRetroHallRooms() {
  rst.hallLiveRooms = await fetchPublicRetroRooms();
  renderRetroHallLiveRooms();
}

export function bindRetroHallEvents({ onOpenPod, onOpenRoom }) {
  if (rst.hallEventsBound) return;
  const view = $('#view-retro');
  if (!view) return;
  rst.hallEventsBound = true;

  $('#retroHallRefreshRoomsBtn')?.addEventListener('click', () => refreshRetroHallRooms());

  $('#retroHallLiveStrip')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hall-join-room]');
    if (btn) onOpenRoom(btn.dataset.hallJoinRoom);
  });

  // 房间码加入弹窗
  $('#retroHallJoinCodeBtn')?.addEventListener('click', () => {
    const inp = $('#retroJcRoomCodeInput');
    if (inp) inp.value = '';
    setNotice('#retroJcNotice', '');
    openModal('retroJoinCodeModal');
    setTimeout(() => inp?.focus(), 60);
  });
  $('#retroJcRoomCodeInput')?.addEventListener('input', (e) => {
    e.target.value = String(e.target.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('#retroJoinCodeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String($('#retroJcRoomCodeInput')?.value || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) {
      setNotice('#retroJcNotice', '请输入 6 位大写房间码（不含 0/O/1/I）', 'err');
      return;
    }
    closeModal('retroJoinCodeModal');
    await onOpenRoom(code);
  });

  // 本地拖卡 / 选卡 / 开空房
  const hallFileInput = $('#retroHallFileInput');
  const pickLocalRom = () => hallFileInput?.click();
  $('#retroHallDropBtn')?.addEventListener('click', pickLocalRom);
  $('#retroHallPickFileBtn')?.addEventListener('click', pickLocalRom);
  $('#retroHallEmptyRoomBtn')?.addEventListener('click', () => onOpenPod({ autoCreateRoom: true }));

  hallFileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onOpenPod({ romFile: file });
  });

  const dropBar = $('#retroHallDropBar');
  if (dropBar) {
    dropBar.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropBar.classList.add('is-dragover');
    });
    dropBar.addEventListener('dragleave', () => {
      dropBar.classList.remove('is-dragover');
    });
    dropBar.addEventListener('drop', (e) => {
      dropBar.classList.remove('is-dragover');
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) onOpenPod({ romFile: file });
    });
  }

  // 玩法分类筛选
  $('#retroHallTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-retro-filter]');
    if (!btn) return;
    rst.hallFilter = btn.dataset.retroFilter || 'all';
    renderRetroCatalogList();
  });

  // 开源协议筛选
  $('#retroHallLicenseBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-retro-license]');
    if (!btn) return;
    const lic = btn.dataset.retroLicense || '';
    rst.hallLicense = rst.hallLicense === lic ? '' : lic;
    renderRetroHallLicenseBar();
    renderRetroCatalogList();
  });

  // 搜索防抖
  let searchTimer = null;
  $('#retroHallSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      rst.hallSearch = String(e.target.value || '').trim();
      renderRetroCatalogList();
    }, 180);
  });

  // 左侧列表悬停预览 + 点击启动
  const listEl = $('#retroCatalogList');
  listEl?.addEventListener('pointerover', (e) => {
    const row = e.target.closest('[data-cart-row]');
    if (!row) return;
    const id = row.dataset.cartRow;
    if (id && id !== rst.previewCartId) {
      rst.previewCartId = id;
      $$('#retroCatalogList [data-cart-row]').forEach((el) =>
        el.classList.toggle('is-selected', el.dataset.cartRow === id)
      );
      renderRetroHoverPreview();
    }
  });

  const handleLaunchClick = (e) => {
    const soloBtn = e.target.closest('[data-cart-play-solo]');
    if (soloBtn) {
      const item = rst.catalogItems.find((x) => x.id === soloBtn.dataset.cartPlaySolo);
      if (item) onOpenPod({ catalogItem: item });
      return true;
    }
    const onlineBtn = e.target.closest('[data-cart-play-online]');
    if (onlineBtn) {
      const item = rst.catalogItems.find((x) => x.id === onlineBtn.dataset.cartPlayOnline);
      if (item) onOpenPod({ catalogItem: item, autoCreateRoom: true });
      return true;
    }
    return false;
  };

  listEl?.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    if (handleLaunchClick(e)) return;
    const row = e.target.closest('[data-cart-row]');
    if (row) {
      const id = row.dataset.cartRow;
      rst.previewCartId = id;
      $$('#retroCatalogList [data-cart-row]').forEach((el) =>
        el.classList.toggle('is-selected', el.dataset.cartRow === id)
      );
      renderRetroHoverPreview();
    }
  });

  $('#retroHoverPreview')?.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    handleLaunchClick(e);
  });
}
