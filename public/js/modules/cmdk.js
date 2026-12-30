import { $, api, assetUrl, closeModal, escapeHtml, openModal, parseQuickTodoInput, showToast } from '../api.js';

let cmdItems = [];
let activeIdx = 0;
let initialized = false;
let megaRegistryPromise = null;

function loadMegaRegistryLazy() {
  if (!megaRegistryPromise) {
    megaRegistryPromise = import(assetUrl('./mega/registry.js', import.meta.url))
      .then((m) => m.MEGA_SCENES || [])
      .catch(() => {
        megaRegistryPromise = null;
        return [];
      });
  }
  return megaRegistryPromise;
}

const WORK_KIND_TAG = {
  image: 'IMG',
  video: 'VID',
  model: '3D',
  audio: 'AUD',
  script: 'DOC',
};

export function initCommandPalette(
  getUser,
  onSwitchView,
  onEnterRoom,
  onPromptLogin,
  onOpenWork = null,
  onLaunchGame = null,
  onOpenOss = null,
  onOpenPlayer = null,
  onOpenMega = null
) {
  if (initialized) return;
  initialized = true;

  const input = $('#cmdkInput');
  const listEl = $('#cmdkList');
  if (!input || !listEl) return;

  const buildBaseActions = (user) => {
    const base = [
      ...(user ? [{ icon: '🧭', title: '前往：今日驾驶舱', sub: '一屏查看今日待办、灵感与活跃战局', run: () => onSwitchView('today') }] : []),
      { icon: '🏠', title: '前往：个人主页 / 精选画廊', sub: '公开名片、轮播大图与访客留言板', run: () => onSwitchView('home') },
      { icon: '🧬', title: '前往：成果展示 // WORKS ARCHIVE', sub: 'AI 图像、视频、3D 模型、音频与剧本造物档案', run: () => onSwitchView('works') },
      { icon: '📦', title: '前往：开源软件推荐 // OPEN SOURCE', sub: 'GitHub 精选开源项目、简介、截图与外链', run: () => onSwitchView('oss') },
      { icon: '🌱', title: '前往：数字花园 // DIGITAL GARDEN', sub: '站长公开灵感流、标签云与 RSS 订阅', run: () => onSwitchView('garden') },
      { icon: '🏛', title: '前往：巨构实验室 // MEGASTRUCTURE', sub: 'WebGL 大型视觉交互与空间实验舱', run: () => onSwitchView('mega') },
      { icon: '🕹', title: '前往：游戏厅 // NEON ARCADE', sub: '街机大厅、娱乐排行榜与隔离沙箱游戏舱', run: () => onSwitchView('arcade') },
      { icon: '📼', title: '前往：复古卡带馆 // NEON RETRO', sub: '10 款开源 FC 卡带库、协议溯源与 WebRTC 异地双人联机', run: () => onSwitchView('retro') },
      { icon: '🎲', title: '前往：剧本杀 / 跑团大厅', sub: 'SSE 实时联机推演桌面与防作弊掷骰', run: () => onSwitchView('trpg') },
      { icon: '💬', title: '前往：赛博聊天室 // CYBER LOUNGE', sub: '正式注册成员实时加密公共频道', run: () => onSwitchView('lounge') },
      { icon: '📋', title: '前往：日常待办工作台', sub: '智能清单、看板拖拽、子任务与番茄钟', run: () => onSwitchView('todos') },
      { icon: '⚡', title: '前往：灵感一闪微笔记', sub: '标签树、12 周热力图与 Markdown 捕捉', run: () => onSwitchView('sparks') },
      { icon: '🤖', title: '前往：AI 聊天助手', sub: '读取站内数据的云端大模型与多人设', run: () => onSwitchView('chat') },
    ];
    return base;
  };

  const renderList = () => {
    if (!cmdItems.length) {
      listEl.innerHTML = '<div class="empty-hint">未找到匹配项。可直接输入 `/play 机台名`、`/works 关键词`、`/todo 任务`、`/spark 想法` 或 `/newroom 剧本名` 回车执行。</div>';
      return;
    }
    activeIdx = Math.min(Math.max(activeIdx, 0), cmdItems.length - 1);
    listEl.innerHTML = cmdItems
      .map(
        (it, i) => `
        <button type="button" class="cmdk-item ${i === activeIdx ? 'active' : ''}" data-cmdk-idx="${i}">
          <span class="cmdk-icon">${it.icon}</span>
          <span class="cmdk-main">
            <strong>${it.kindTag ? `<span class="works-cmdk-badge" data-kind="${escapeHtml(it.kindKey || '')}">${escapeHtml(it.kindTag)}</span> ` : ''}${escapeHtml(it.title)}</strong>
            <small>${escapeHtml(it.sub || '')}</small>
          </span>
        </button>
      `
      )
      .join('');
  };

  const updateCandidates = async () => {
    const q = input.value.trim();
    const user = getUser();

    if (q.startsWith('/u') || q.startsWith('/player')) {
      const kw = q.replace(/^\/(?:player|u)\b/, '').trim();
      const items = [];
      try {
        const res = await api(`/api/players?limit=8${kw ? `&q=${encodeURIComponent(kw)}` : ''}`);
        for (const p of res.players || []) {
          items.push({
            icon: '👤',
            kindKey: 'player',
            kindTag: 'USER',
            title: `${p.nickname} (@${p.username})`,
            sub: p.bio || '点击查看玩家公开档案与成就墙',
            run: () =>
              onOpenPlayer
                ? onOpenPlayer(p.username)
                : onSwitchView('player', { playerUsername: p.username }),
          });
        }
      } catch {
        // ignore transient search errors
      }
      if (!items.length) {
        items.push({
          icon: '👤',
          title: kw ? `未找到公开玩家「${kw}」` : '输入用户名或昵称搜索公开玩家',
          sub: '仅检索已开启公开档案的正式玩家',
          run: () => {},
        });
      }
      cmdItems = items;
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/mega')) {
      const kw = q.slice(5).trim().toLowerCase();
      const scenes = await loadMegaRegistryLazy();
      const items = [
        {
          icon: '🏛',
          title: kw ? `打开巨构实验室（筛选：「${kw}」）` : '打开巨构实验室 // MEGASTRUCTURE',
          sub: 'WebGL 大型视觉交互与空间实验舱大厅',
          run: () => onSwitchView('mega'),
        },
      ];
      for (const s of scenes) {
        const hay = `${s.code} ${s.id} ${s.title} ${s.subtitleEn} ${s.summary} ${(s.tags || []).join(' ')}`.toLowerCase();
        if (kw && !hay.includes(kw)) continue;
        const isOnline = s.status === 'online';
        items.push({
          icon: isOnline ? '⚡' : '📐',
          kindKey: isOnline ? 'model' : 'mega',
          kindTag: isOnline ? 'ONLINE' : 'BLUEPRINT',
          title: `${s.code} · ${s.title} (${s.id})`,
          sub: `${isOnline ? '点击直达全屏实验舱' : '蓝图规划中 · 查看大厅槽位'} · ${s.summary}`,
          run: () => {
            if (isOnline) {
              return onOpenMega ? onOpenMega(s.id) : onSwitchView('mega', { megaSceneId: s.id });
            }
            return onSwitchView('mega');
          },
        });
      }
      cmdItems = items;
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/play')) {
      const kw = q.slice(5).trim();
      const items = [];
      try {
        const res = await api(`/api/arcade/games${kw ? `?q=${encodeURIComponent(kw)}` : ''}`);
        const list = (res.games || []).filter((g) => !g.status || g.status === 'published');
        const lowerKw = kw.toLowerCase();
        // 优先将精确 slug 匹配排在第一位，方便回车直接启动
        list.sort((a, b) => {
          const aExact = a.slug.toLowerCase() === lowerKw ? 0 : 1;
          const bExact = b.slug.toLowerCase() === lowerKw ? 0 : 1;
          return aExact - bExact;
        });
        for (const g of list.slice(0, 8)) {
          items.push({
            icon: '🕹',
            kindKey: 'arcade',
            kindTag: 'PLAY',
            title: g.title,
            sub: `${g.slug} · ${g.summary || '点击直接启动沙箱游戏舱'}`,
            run: () =>
              onLaunchGame
                ? onLaunchGame(g.slug)
                : onSwitchView('arcade', { arcadeSlug: g.slug }),
          });
        }
      } catch {
        // ignore transient search errors
      }
      if (!items.length) {
        items.push({
          icon: '🕹',
          title: kw ? `未找到「${kw}」，前往游戏厅浏览全部机台` : '打开游戏厅 // NEON ARCADE',
          sub: '进入霓虹街机大厅挑选游戏',
          run: () => onSwitchView('arcade'),
        });
      }
      cmdItems = items;
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/oss')) {
      const kw = q.slice(4).trim();
      const items = [
        {
          icon: '📦',
          title: kw ? `检索开源推荐：「${kw}」` : '打开开源软件推荐 // OPEN SOURCE',
          sub: kw ? '跳转到开源推荐并按关键词过滤' : '浏览站长精选 GitHub 开源项目',
          run: () => {
            const hash = kw ? `#oss?q=${encodeURIComponent(kw)}` : '#oss';
            history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
            onSwitchView('oss', { keepHash: true });
          },
        },
      ];
      try {
        const res = await api(`/api/oss?limit=6${kw ? `&q=${encodeURIComponent(kw)}` : ''}`);
        for (const p of res.projects || []) {
          items.push({
            icon: '📦',
            kindKey: 'oss',
            kindTag: 'OSS',
            title: p.name,
            sub: `${p.language || p.category} · ★ ${p.stars_count || 0}${p.tagline ? ` · ${p.tagline.slice(0, 42)}` : ''}`,
            run: () => (onOpenOss ? onOpenOss(p.slug) : onSwitchView('oss', { ossSlug: p.slug })),
          });
        }
      } catch {
        // ignore transient search errors
      }
      cmdItems = items;
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/works')) {
      const kw = q.slice(6).trim();
      const items = [
        {
          icon: '🧬',
          title: kw ? `检索成果档案：「${kw}」` : '打开成果展示 // WORKS ARCHIVE',
          sub: kw ? '跳转到成果展示并按关键词过滤' : '查看全部 AI 造物与作品档案',
          run: () => {
            const hash = kw ? `#works?q=${encodeURIComponent(kw)}` : '#works';
            history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
            onSwitchView('works', { keepHash: true });
          },
        },
      ];
      try {
        const res = await api(`/api/works?limit=6${kw ? `&q=${encodeURIComponent(kw)}` : ''}`);
        for (const w of res.works || []) {
          items.push({
            icon: '🧬',
            kindKey: w.kind,
            kindTag: WORK_KIND_TAG[w.kind] || 'WORK',
            title: w.title,
            sub: `${w.ai_tool || w.kind}${(w.tags || []).length ? ` · ${(w.tags || []).slice(0, 3).map((t) => `#${t}`).join(' ')}` : ''}`,
            run: () => (onOpenWork ? onOpenWork(w.id) : onSwitchView('works', { workId: w.id })),
          });
        }
      } catch {
        // ignore transient search errors
      }
      cmdItems = items;
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/todo ')) {
      const parsed = parseQuickTodoInput(q.slice(6));
      cmdItems = [
        {
          icon: '➕',
          title: `新建待办：${parsed.title}`,
          sub: `分类 #${parsed.category} · 优先级 ${parsed.priority.toUpperCase()}${parsed.due_date ? ` · 截止 ${parsed.due_date}` : ''}`,
          run: async () => {
            if (!user) return onPromptLogin();
            await api('/api/todos', { method: 'POST', body: JSON.stringify(parsed) });
            showToast('✅ 待办已创建', 'ok', { label: '查看 →', onClick: () => onSwitchView('todos') });
          },
        },
      ];
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/spark ')) {
      const content = q.slice(7).trim();
      cmdItems = [
        {
          icon: '⚡',
          title: `记录灵感：${content.slice(0, 48)}`,
          sub: '立即存入灵感一闪（自动提取 #标签）',
          run: async () => {
            if (!user) return onPromptLogin();
            await api('/api/sparks', { method: 'POST', body: JSON.stringify({ content, color: 'cyan' }) });
            showToast('⚡ 灵感已归档', 'ok', { label: '查看 →', onClick: () => onSwitchView('sparks') });
          },
        },
      ];
      activeIdx = 0;
      renderList();
      return;
    }

    if (q.startsWith('/newroom')) {
      const theme = q.slice(8).trim() || '雨夜赛博谜案';
      cmdItems = [
        {
          icon: '🎭',
          title: `AI 速开剧本房：《${theme}》`,
          sub: '自动生成背景、KP 开场白与初始线索并直接进入桌面',
          run: async () => {
            if (!user) return onPromptLogin();
            const { sessions } = await api('/api/chat/sessions');
            const sid = sessions[0]?.id;
            const res = await api(`/api/chat/sessions/${sid}/messages`, {
              method: 'POST',
              body: JSON.stringify({ content: `/newroom ${theme}` }),
            });
            if (res.meta?.createdRoomId) {
              onEnterRoom(res.meta.createdRoomId);
            } else {
              onSwitchView('trpg');
            }
          },
        },
      ];
      activeIdx = 0;
      renderList();
      return;
    }

    const lower = q.toLowerCase();
    let pool = buildBaseActions(user);

    if (q.length >= 1) {
      try {
        const [{ rooms }, worksRes, arcadeRes, ossRes, playersRes, megaScenes] = await Promise.all([
          api('/api/trpg/rooms'),
          api(`/api/works?q=${encodeURIComponent(q)}&limit=6`).catch(() => ({ works: [] })),
          api(`/api/arcade/games?q=${encodeURIComponent(q)}`).catch(() => ({ games: [] })),
          api(`/api/oss?q=${encodeURIComponent(q)}&limit=6`).catch(() => ({ projects: [] })),
          api(`/api/players?q=${encodeURIComponent(q)}&limit=5`).catch(() => ({ players: [] })),
          loadMegaRegistryLazy(),
        ]);
        for (const s of megaScenes || []) {
          const isOnline = s.status === 'online';
          pool.push({
            icon: isOnline ? '🏛' : '📐',
            kindKey: isOnline ? 'model' : 'mega',
            kindTag: isOnline ? 'MEGA' : 'PLAN',
            title: `巨构 ${s.code} · ${s.title}`,
            sub: `${s.id} · ${s.subtitleEn} · ${s.summary}`,
            run: () =>
              isOnline
                ? onOpenMega
                  ? onOpenMega(s.id)
                  : onSwitchView('mega', { megaSceneId: s.id })
                : onSwitchView('mega'),
          });
        }
        for (const p of playersRes.players || []) {
          pool.push({
            icon: '👤',
            kindKey: 'player',
            kindTag: 'USER',
            title: `玩家：${p.nickname} (@${p.username})`,
            sub: p.bio || '查看玩家档案、战绩与成就墙',
            run: () =>
              onOpenPlayer
                ? onOpenPlayer(p.username)
                : onSwitchView('player', { playerUsername: p.username }),
          });
        }
        for (const p of ossRes.projects || []) {
          pool.push({
            icon: '📦',
            kindKey: 'oss',
            kindTag: 'OSS',
            title: `开源项目：${p.name}`,
            sub: `${p.language || p.category} · ★ ${p.stars_count || 0}${p.tagline ? ` · ${p.tagline.slice(0, 38)}` : ''}`,
            run: () => (onOpenOss ? onOpenOss(p.slug) : onSwitchView('oss', { ossSlug: p.slug })),
          });
        }
        for (const g of (arcadeRes.games || []).slice(0, 6)) {
          pool.push({
            icon: '🕹',
            kindKey: 'arcade',
            kindTag: 'PLAY',
            title: `游戏机台：${g.title}`,
            sub: `${g.slug} · ${g.summary || 'NEON ARCADE'}`,
            run: () =>
              onLaunchGame
                ? onLaunchGame(g.slug)
                : onSwitchView('arcade', { arcadeSlug: g.slug }),
          });
        }
        for (const w of worksRes.works || []) {
          pool.push({
            icon: '🧬',
            kindKey: w.kind,
            kindTag: WORK_KIND_TAG[w.kind] || 'WORK',
            title: w.title,
            sub: `${w.ai_tool || '成果档案'}${(w.tags || []).length ? ` · ${(w.tags || []).slice(0, 3).map((t) => `#${t}`).join(' ')}` : ''}`,
            run: () => (onOpenWork ? onOpenWork(w.id) : onSwitchView('works', { workId: w.id })),
          });
        }
        for (const r of (rooms || []).slice(0, 6)) {
          pool.push({
            icon: '🎭',
            title: `进入房间：${r.title}`,
            sub: `${r.room_type} · 第 ${r.current_act || 1} 幕`,
            run: () => onEnterRoom(r.id),
          });
        }
        if (user) {
          const [{ todos }, { sparks }] = await Promise.all([
            api(`/api/todos?q=${encodeURIComponent(q)}`),
            api(`/api/sparks?q=${encodeURIComponent(q)}`),
          ]);
          for (const t of (todos || []).slice(0, 4)) {
            pool.push({
              icon: '☑',
              title: `待办：${t.title}`,
              sub: `#${t.category} · ${t.status.toUpperCase()}`,
              run: () => onSwitchView('todos'),
            });
          }
          for (const s of (sparks || []).slice(0, 4)) {
            pool.push({
              icon: '💡',
              title: `灵感：${s.content.slice(0, 50)}`,
              sub: s.tags ? `#${s.tags}` : '灵感碎片',
              run: () => onSwitchView('sparks'),
            });
          }
        }
      } catch {
        // ignore transient search errors
      }
    }

    cmdItems = lower
      ? pool.filter(
          (it) =>
            it.title.toLowerCase().includes(lower) ||
            String(it.sub || '').toLowerCase().includes(lower)
        )
      : pool;
    activeIdx = 0;
    renderList();
  };

  const openPalette = () => {
    openModal('cmdkModal');
    input.value = '';
    updateCandidates();
    setTimeout(() => input.focus(), 30);
  };

  $('#openCmdkBtn')?.addEventListener('click', openPalette);

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('#cmdkModal')?.classList.contains('open')) {
        closeModal('cmdkModal');
      } else {
        openPalette();
      }
      return;
    }

    if (!$('#cmdkModal')?.classList.contains('open')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % Math.max(cmdItems.length, 1);
      renderList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + Math.max(cmdItems.length, 1)) % Math.max(cmdItems.length, 1);
      renderList();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = cmdItems[activeIdx];
      if (chosen) {
        closeModal('cmdkModal');
        Promise.resolve(chosen.run()).catch((err) => showToast(err.message, 'err'));
      }
    }
  });

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(updateCandidates, 120);
  });

  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cmdk-idx]');
    if (!btn) return;
    const chosen = cmdItems[Number(btn.dataset.cmdkIdx)];
    if (chosen) {
      closeModal('cmdkModal');
      Promise.resolve(chosen.run()).catch((err) => showToast(err.message, 'err'));
    }
  });
}
