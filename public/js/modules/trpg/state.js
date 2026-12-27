import { $, $$, openModal, showToast } from '../../api.js';

export const st = {
  currentRoomId: null,
  currentRoomData: null,
  lastLogId: 0,
  roomEventSource: null,
  myCharacter: null,
  activeClueCat: '',
  activeLeftTab: 'chars',
  activeLobbyFilter: 'all',
  activePresetCat: 'all',
  activePresetIndex: 0,
  cinemaTimer: null,
  cinemaPaused: false,
  lobbyRoomsSearch: '',
  lobbyRoomsPage: 1,
  lobbyRoomsPageSize: 6,
  cachedRooms: [],
  cachedPresets: [],
  cachedLogs: [],
  seenLogIds: new Set(),
  onlineUserSet: new Set(),
  pendingClueImgData: '',
  pendingAssetImgData: '',
  selectedMsgType: 'ic',
  sceneCollapsed: false,
  editingNpcId: null,
  selectedNpcColor: '#b26bff',
  selectedNpcMode: 'mention',
  selectedSummonPrivate: false,
  selectedSummonIntent: '',
  selectedCfgKpMode: 'manual',
  mentionItems: [],
  mentionIndex: 0,
  mentionOpen: false,
  mentionAtStart: -1,
  stationGalleryItems: [],
  initialized: false,
};

export const SCENE_MOOD_LABELS = {
  rain: '🌧 雨夜低语',
  synth: '⚡ 霓虹脉冲',
  orbit: '🌌 深空孤寂',
  lofi: '🎧 深夜余温',
};

export const BUILTIN_STATION_IMAGES = [
  { title: '雨夜霓虹天际线', url: '/images/hero-1.jpg', desc: '潮湿反光的赛博摩天楼与全息广告街景' },
  { title: '神经中枢数据廊道', url: '/images/hero-2.jpg', desc: '冷蓝光线交错的未来地下实验室与终端通道' },
  { title: '暗巷黑市夜色', url: '/images/hero-3.jpg', desc: '低矮霓虹招牌、雾气与神秘后巷入口' },
];

export function safeParseMeta(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function isSafeImagePath(url) {
  const s = String(url || '').trim();
  return /^\/(uploads|images|media\/works)\/[^\s"'<>]+$/.test(s);
}

export function openTrpgLightbox(url, caption = '图片预览') {
  if (!isSafeImagePath(url)) return;
  const img = $('#trpgLbImg');
  const cap = $('#trpgLbCaption');
  if (img) img.src = url;
  if (cap) cap.textContent = caption || '图片预览';
  openModal('trpgImageLightboxModal');
}

export function stopCinemaAutoplay() {
  if (st.cinemaTimer) {
    clearInterval(st.cinemaTimer);
    st.cinemaTimer = null;
  }
}

export function prefersReducedMotionOrLowFx() {
  return Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.fx === 'low'
  );
}

export function getFilteredPresets() {
  return st.activePresetCat === 'all'
    ? st.cachedPresets
    : st.cachedPresets.filter((p) => p.category === st.activePresetCat);
}

export function syncLeftTabsUI() {
  $$('[data-trpg-left-tab]').forEach((b) =>
    b.classList.toggle('active', b.dataset.trpgLeftTab === st.activeLeftTab)
  );
  $('#trpgLeftCharsPane').style.display = st.activeLeftTab === 'chars' ? 'block' : 'none';
  const aiPane = $('#trpgLeftAiPane');
  if (aiPane) aiPane.style.display = st.activeLeftTab === 'ai' ? 'block' : 'none';
  $('#trpgLeftPollsPane').style.display = st.activeLeftTab === 'polls' ? 'block' : 'none';
}

export function copyInviteLink(roomId) {
  const url = `${window.location.origin}/?inviteRoom=${roomId}#trpg`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url);
    showToast('🔗 已复制房间邀请链接，发给朋友即可一键免注册入座！', 'ok');
  } else {
    prompt('复制房间邀请链接：', url);
  }
}

export function buildBattleReportMarkdown() {
  if (!st.currentRoomData) return '';
  const { room, characters, clues, polls } = st.currentRoomData;
  const lines = [
    `# ${room.title} — 剧本杀 / 跑团复盘战报`,
    '',
    `- **玩法类型**：${room.room_type}`,
    `- **主持人 (KP)**：${room.creator_name}`,
    `- **当前幕次**：${room.acts?.[room.current_act - 1] || `第 ${room.current_act} 幕`}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
    '',
    '## 一、背景简介',
    room.synopsis || '（无）',
    '',
    '## 二、参演角色表',
    ...(characters.length
      ? characters.map((c) => `- **${c.char_name}**（${c.char_role} / 玩家：${c.player_nickname}）— HP: ${c.hp}/${c.hp_max}, SAN: ${c.san}/${c.san_max}`)
      : ['- 暂无角色']),
    '',
    '## 三、线索证据清单',
    ...(clues.length
      ? clues.map((cl) => `- **[${cl.category || '物证'}] ${cl.title}**（${cl.author}）：${cl.detail}`)
      : ['- 暂无线索']),
    '',
    '## 四、投票结果记录',
    ...(polls?.length
      ? polls.map(
          (p) =>
            `- **${p.question}**（${p.status === 'open' ? '进行中' : '已封盘'}）：${p.options.map((o, i) => `${o} ${p.counts[i]}票`).join(' / ')}`
        )
      : ['- 暂无投票']),
    '',
    '## 五、完整推演日志',
    ...cachedLogs.map((l) => `- \`[${l.created_at}]\` **${l.speaker}**：${l.content}`),
  ];
  return lines.join('\n');
}

export function exportBattleReport() {
  if (!st.currentRoomData) return;
  const md = buildBattleReportMarkdown();
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `trpg-report-room-${st.currentRoomData.room.id}.md`;
  a.click();
  URL.revokeObjectURL(url);
}
