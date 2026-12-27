/**
 * NEON ARCADE 游戏生成与迭代提示词模板（与 docs/prompts/游戏模块_Gemini提示词.md 母版保持一致）
 */

export const LINT_FIX_SUGGESTIONS = {
  EXTERNAL_RESOURCE: '移除所有 http(s):// 或 // 外链资源（CDN/字体/图片），改用 Canvas 2D 程序绘制、Web Audio 合成音效与系统字体栈。',
  FORBIDDEN_EMBED_TAG: '删除 <iframe>、<object> 或 <embed> 标签，游戏必须为自包含单文件。',
  META_REFRESH: '删除 <meta http-equiv="refresh"> 标签，禁止自动跳转。',
  NETWORK_API: '移除 fetch / XMLHttpRequest / WebSocket / EventSource 调用（CSP connect-src "none" 会拦截所有网络请求），改用 NeonGame SDK 与宿主通信。',
  OPAQUE_STORAGE: '移除 localStorage / sessionStorage / indexedDB / document.cookie（不透明源下会抛 SecurityError），请改用 await NeonGame.save(slot, data) 与 NeonGame.load(slot)。',
  BLOCKED_DIALOG: '移除 alert() / confirm() / prompt()（沙箱内禁用），请改用游戏内 Canvas 或 DOM 浮层提示。',
  MISSING_SDK_SCRIPT: '在 <head> 或游戏脚本之前引入经典脚本：<script src="/games/_sdk/neon-game-sdk.js"></script>。',
  MISSING_SDK_READY: '在初始化完成后立即调用 NeonGame.ready({ title, version })，通知宿主隐藏加载遮罩。',
  MISSING_MP_SDK: '该游戏启用了在线联机模式，请接入 NeonGame.room（on/broadcast/sendTo/sendToHost/saveSnapshot/finishMatch）并支持单机降级。',
};

export const NEON_GAME_SPEC_SUMMARY = `## 一、交付格式（必须严格遵守）
1. 只输出**一个完整的单文件 HTML**（\`<!DOCTYPE html>\` 开头），CSS 写在 \`<style>\` 中，JS 写在 \`<script>\` 中。不要拆分文件，不要省略任何代码，不要写“此处省略”。
2. \`<head>\` 中必须引入 SDK：\`<script src="/games/_sdk/neon-game-sdk.js"></script>\`，并且要放在游戏脚本之前。
3. **禁止任何外部资源**：不使用 Tailwind / Bootstrap / Google Fonts / jQuery / Phaser / three.js 等 CDN，不使用外链图片或音频。
   - 图形用 Canvas 2D 程序绘制（或使用内联 SVG / data URI）；
   - 音效用 Web Audio API 实时合成；
   - 字体使用系统字体栈：\`"Orbitron","Share Tech Mono",Consolas,monospace\`（标题）和 \`"PingFang SC","Microsoft YaHei",system-ui,sans-serif\`（中文）。
4. **禁止使用**：\`fetch\` / XMLHttpRequest / WebSocket（网络被禁用）；\`localStorage\` / sessionStorage / indexedDB / cookie（在沙箱中会报错）；\`alert\` / \`confirm\` / \`prompt\`（在沙箱中被禁用）；\`<iframe>\`、\`<form>\` 提交、\`window.open\`、修改 \`top.location\`。
5. 代码使用现代原生 JS（ES2020+），**不要使用 \`type="module"\`**。总大小尽量控制在 150KB 以内。

## 二、必须接入的 SDK（\`window.NeonGame\`）
\`\`\`js
NeonGame.ready({ title: '游戏名', version: '1.0.0' }); // 资源初始化完成后立即调用
NeonGame.settings      // { muted, volume(0-1), reducedMotion, lowFx, touch, theme:{primary,accent,highlight,danger,success,private,bg0,bg1,fg1,fg2,fontDisplay,fontMono}, player:{nickname,isGuest,loggedIn} }
NeonGame.on('settings', s => {})   // 主题或静音变化时重新取色、调整音量
NeonGame.on('pause',  () => {})    // 必须实现：暂停游戏循环和音效，并显示暂停画面
NeonGame.on('resume', () => {})    // 必须实现：恢复
NeonGame.on('restart',() => {})    // 必须实现：重置到新的一局
await NeonGame.save('main', data); const data = await NeonGame.load('main'); // 存档 / 读档，data ≤ 64KB，load 可能返回 null
NeonGame.gameOver({ score, durationMs, summary: '一句话战报' }); // 一局结束时调用，宿主会自动提交分数并显示排行榜
NeonGame.achievement('first_blood', { title: '首杀', desc: '第一次击败敌人' }); // 可选；持久化成就会按 manifest.achievements 白名单校验 id，标题与描述以白名单为准
NeonGame.haptic(30);  // 可选，手机震动
\`\`\`
注意：
- 分数必须是 **≥0 的整数**。计时类游戏可以用毫秒数作为分数（宿主排序设为升序）。
- **成就声明规范**：如果游戏接入成就，请设计 3–6 个清晰可触发的成就，并确保调用 \`NeonGame.achievement(id, { title, desc })\` 时使用的 \`id\`（仅限字母/数字/下划线/连字符，1–40 位）与 \`manifest.achievements\` 白名单条目 \`{ id, title, desc, icon, hidden }\` 完全一致（可设 1 个 \`hidden: true\` 彩蛋成就）；同时用本地标志位避免同一局内重复高频上报同一成就。
- 不要自己实现排行榜和昵称输入，宿主会处理。
- \`CSS :root\` 中会注入 \`--ng-primary\`、\`--ng-accent\`、\`--ng-highlight\`、\`--ng-danger\`、\`--ng-success\`、\`--ng-private\`、\`--ng-bg0\`、\`--ng-bg1\`、\`--ng-fg1\`、\`--ng-fg2\`。Canvas 中绘制时从 \`NeonGame.settings.theme.xxx\` 取色，**不要把颜色写死**，保证切换到 OVERDRIVE 红黄主题时跟着变色。

## 三、技术要求
1. **画布适配**：固定逻辑分辨率并按容器等比缩放留黑边，适配 \`devicePixelRatio\` 并监听 resize；页面设置 \`html,body{margin:0;height:100%;overflow:hidden;background:var(--ng-bg0,#05050A)}\`，禁止滚动和选中文本。
2. **游戏循环**：\`requestAnimationFrame\` + 固定时间步长（如 1/60s）累加器，单帧 dt 上限 0.1s，避免切后台回来瞬移。
3. **状态机**：\`TITLE\` → \`PLAYING\` → \`PAUSED\` → \`GAME_OVER\`。
4. **输入**：键盘支持方向键/WASD + Space + Esc/P；触屏使用 Pointer Events；宿主虚拟手柄会派发合成键盘事件（ArrowUp/Down/Left/Right、Space、KeyX、Escape）。
5. **音效**：Web Audio 合成至少 4 种音效，首次交互后再创建/resume AudioContext，遵守 \`settings.muted\` 与 \`volume\`。
6. **无障碍与性能**：\`settings.reducedMotion\` 或 \`lowFx\` 为真时关闭震屏、闪屏与大量粒子。
7. **健壮性**：SDK Promise 调用全部 \`try/catch\`，不能出现控制台错误。

## 四、视觉风格：赛博朋克 · 霓虹夜城
- 深空黑背景配极淡网格/扫描线，霓虹描边与适度发光，全部取自 theme。
- 打击感：适度 hit-stop、数字跳动、粒子迸发与受控镜头震动；标题画面带故障感与 \`PRESS SPACE / TAP TO START\` 提示。`;

export const NEON_MULTIPLAYER_SPEC_SUMMARY = `## 联机开发规范（\`NeonGame.room\` · SDK v2）
本游戏运行在严格沙箱内（\`connect-src 'none'\`），**严禁自行发起 WebSocket / fetch / EventSource**，所有联机通信必须通过宿主中继 SDK \`NeonGame.room\` 完成：
\`\`\`js
NeonGame.room.info           // 单机为 null；联机为 { roomCode, gameSlug, status, roundNo, mySeat, hostSeat, isHost, minPlayers, maxPlayers, allowBotFill, seats:[{seat,nickname,avatarColor,ready,online,isBot}], snapshot:{version,publicState,privateState,hostState}|null }
NeonGame.room.isMultiplayer  // boolean：false 时请降级为单人 vs 本地 AI 或演示模式，确保不报错
NeonGame.room.on('state',   info => {}) // 房间状态/座位/在线态变化，或断线重连后收到最新 snapshot
NeonGame.room.on('start',   info => {}) // 房主点击开局，开始新一轮对局
NeonGame.room.on('event',   ev   => {}) // 收到联机事件 { seq, roundNo, fromSeat, targetSeat, type, data }
NeonGame.room.on('rematch', info => {}) // 房主发起再来一局，重置棋盘/牌局（可按 roundNo 交换先后手）
NeonGame.room.on('closed',  p    => {}) // 房间已关闭
await NeonGame.room.broadcast(type, data);          // 向全员广播公开事件（载荷 ≤ 32KB）
await NeonGame.room.sendTo(seat, type, data);       // 定向私密单播给指定座位（仅目标座位可见，旁观者与他人绝对收不到）
await NeonGame.room.sendToHost(type, data);         // 客机向当前房主发送操作请求（如落子、出牌、叫地主）
await NeonGame.room.saveSnapshot({ publicState, privateStates, hostState }); // 仅房主调用：publicState ≤ 64KB，privateStates 为 { "0": ..., "1": ... }，hostState 为仅房主可见的权威状态（如全体手牌/牌堆，总计 ≤ 128KB），后端严格隔离下发
await NeonGame.room.finishMatch({ winnerSeats, scores, summary }); // 仅房主调用：触发宿主弹出联机结算面板
\`\`\`
### 联机架构铁律
1. **房主权威模式（Host-Authoritative）**：洗牌、发牌、落子合法性、胜负判定、计分与 Bot AI 托管均在 \`NeonGame.room.info.isHost === true\` 的房主端执行；其他玩家通过 \`sendToHost(actionType, payload)\` 提交意图，并监听 \`ev.fromSeat\` 防伪造。
2. **隐藏信息与私密手牌隔离**：涉及隐藏手牌/身份的牌类或桌游，房主必须用 \`sendTo(seat, 'hand', ...)\` 单独派发，同时把每人手牌写入 \`privateStates\`、并把房主裁决所需的全体手牌/牌堆写入 \`hostState\` 一起传给 \`saveSnapshot({ publicState, privateStates, hostState })\`，**严禁把他人手牌放进 \`broadcast\` 或 \`publicState\`**。
3. **断线刷新恢复**：在 \`NeonGame.room.on('state', info)\` 中检查 \`info.snapshot\`，一旦存在 \`publicState\` / \`privateState\` 立即恢复桌面与自己手牌；若 \`info.isHost && info.snapshot.hostState\` 存在，**必须一并恢复房主全体手牌与牌堆**，确保房主刷新页面后仍可正常裁决全体玩家出牌。
4. **联机切窗不锁死**：联机模式下不要因为切后台就永久锁死暂停遮罩；若监听 \`NeonGame.on('pause')\`，联机态应忽略暂停或允许随时解除。
4. **AI Bot 补位兼容**：若 \`seats\` 中某座位 \`isBot === true\`，轮到该座位行动时由房主端自动延迟 400–700ms 执行内置 AI 决策并同步广播。
5. **单机/独立兜底**：\`!NeonGame.room.isMultiplayer\` 时无缝降级为单人 vs 本地 AI 模式（不依赖房间事件），结算时调用 \`NeonGame.gameOver(...)\`。`;

function formatMultiplayerConstraintText(meta = {}) {
  const mode = String(meta.multiplayer_mode || 'solo').toLowerCase();
  if (mode !== 'online' && mode !== 'both') return '';
  const minP = Number(meta.min_players || 2);
  const maxP = Number(meta.max_players || 2);
  const recP = Number(meta.recommended_players || minP);
  const fixed = Boolean(meta.fixed_players);
  const bot = Boolean(meta.allow_bot_fill);
  const modeLabel = mode === 'online' ? '纯在线联机（仍须支持无房演示/单机兜底）' : '同时支持单机 vs AI 与在线联机';
  const playerRule = fixed
    ? `固定 ${maxP} 人对局（不可增减人数）`
    : `${minP}–${maxP} 人弹性开房（推荐 ${recP} 人）`;
  return [
    `- **联机模式**：${modeLabel}`,
    `- **联机人数约束**：${playerRule}`,
    `- **AI Bot 补位**：${bot ? '支持（房主可在空位添加 Bot，需由房主端运行 AI 托管该座位）' : '不支持（仅真人玩家对局）'}`,
  ].join('\n');
}

const GENRE_CN = {
  board: '棋类对战',
  card: '牌类桌游',
  party: '派对聚会',
  puzzle: '益智解谜',
  arcade: '街机经典',
  action: '动作射击',
  strategy: '策略塔防',
  casual: '轻松休闲',
  rpg: '角色冒险',
  text: '文字剧情',
  racing: '竞速体育',
  music: '音乐节奏',
  sim: '模拟经营',
  coop: '合作闯关',
  experimental: '实验工具',
};

export function formatLintSummaryLines(lint) {
  if (!lint) return '（无体检记录）';
  const lines = [];
  for (const e of lint.errors || []) {
    const fix = LINT_FIX_SUGGESTIONS[e.code] || '';
    lines.push(`- [ERROR · ${e.code}] ${e.message}${fix ? `\n  修复建议：${fix}` : ''}`);
  }
  for (const w of lint.warnings || []) {
    const fix = LINT_FIX_SUGGESTIONS[w.code] || '';
    lines.push(`- [WARN · ${w.code}] ${w.message}${fix ? `\n  修复建议：${fix}` : ''}`);
  }
  return lines.length ? lines.join('\n') : '（0 error，0 warn，体检全绿）';
}

export function buildNewGamePrompt(meta = {}) {
  const title = meta.title || '未命名赛博小游戏';
  const genreLabel = GENRE_CN[meta.genre] || meta.genre || '街机';
  const aspect = meta.aspect || '16:9';
  const controlsText =
    Array.isArray(meta.controls) && meta.controls.length
      ? meta.controls.map((c) => `${c.keys}（${c.desc}）`).join('；')
      : '键盘方向键 / WASD 移动，空格动作，Esc 暂停；触屏点击或滑动';
  const scoreRule =
    meta.score_order === 'asc'
      ? `用时/数值越低越好（单位：${meta.score_label || '毫秒'}，升序排行${meta.score_max ? `，上限 ${meta.score_max}` : ''}）`
      : `分数越高越好（单位：${meta.score_label || '分数'}，降序排行${meta.score_max ? `，上限 ${meta.score_max}` : ''}）`;
  const isOnline = meta.multiplayer_mode === 'online' || meta.multiplayer_mode === 'both';
  const mpConstraint = formatMultiplayerConstraintText(meta);
  const achText =
    Array.isArray(meta.achievements) && meta.achievements.length
      ? meta.achievements
          .map((a) => `\`${a.id}\`（${a.icon || '🏆'} ${a.title}${a.hidden ? ' [隐藏]' : ''}：${a.desc || '达成条件'}）`)
          .join('；')
      : '请设计 3–6 个游戏内成就（含 1 个 hidden 彩蛋成就），在合适时机调用 `NeonGame.achievement(id, { title, desc })` 并在回复末尾附上对应的 `manifest.achievements` JSON 数组';

  return [
    '你是一名资深前端游戏开发工程师。请为我的个人网站「NEON 游戏厅」编写一款可直接在浏览器运行的高品质 HTML5 小游戏。',
    '',
    NEON_GAME_SPEC_SUMMARY,
    ...(isOnline ? ['', NEON_MULTIPLAYER_SPEC_SUMMARY] : []),
    '',
    '## 五、游戏需求',
    `- **游戏名**：${title}${meta.slug ? `（slug: ${meta.slug}）` : ''}`,
    `- **类型**：${genreLabel}`,
    `- **画面比例**：${aspect}`,
    `- **游玩人数**：${meta.players || '1'}人｜**触屏支持**：${meta.supports_touch === false ? '不需要' : '必须支持'}`,
    ...(mpConstraint ? [mpConstraint] : []),
    `- **核心玩法与简介**：${meta.summary || meta.description_md || '（请在此补充你的核心玩法、目标与失败条件）'}`,
    `- **操作方式**：${controlsText}`,
    `- **计分规则**：${scoreRule}`,
    `- **成就规划**：${achText}`,
    '- **难度曲线**：随得分或关卡逐步提升挑战，前 30 秒容易上手',
    '- **特色或彩蛋**：贴合赛博夜城氛围与双主题切换',
    '',
    '请先用 5–8 行描述你的设计方案（玩法循环、难度曲线、视觉亮点），然后直接输出**完整的单文件 HTML 代码**，并在末尾按规范逐条打 ✅ 自检。',
  ].join('\n');
}

export function buildIterationPrompt({ game, versionRecord, htmlSource }) {
  const manifestSummary = JSON.stringify(
    {
      slug: game?.slug || '',
      title: game?.title || '',
      genre: game?.genre || 'arcade',
      aspect: game?.aspect || '16:9',
      supports_touch: Boolean(game?.supports_touch),
      players: game?.players || '1',
      multiplayer_mode: game?.multiplayer_mode || 'solo',
      min_players: Number(game?.min_players || 1),
      max_players: Number(game?.max_players || 1),
      recommended_players: Number(game?.recommended_players || 2),
      fixed_players: Boolean(game?.fixed_players),
      allow_bot_fill: Boolean(game?.allow_bot_fill),
      score_label: game?.score_label || '分数',
      score_order: game?.score_order || 'desc',
      score_max: Number(game?.score_max || 0),
      controls: game?.controls || [],
      achievements: game?.achievements || [],
      version: versionRecord?.version || 1,
    },
    null,
    2
  );

  const lintText = formatLintSummaryLines(versionRecord?.lint);
  const isOnline = game?.multiplayer_mode === 'online' || game?.multiplayer_mode === 'both';
  const mpConstraint = formatMultiplayerConstraintText(game);

  return [
    `下面是我网站「NEON 游戏厅」中游戏《${game?.title || game?.slug || '未命名'}》（v${versionRecord?.version || 1}）的当前完整代码。请在严格遵守 NEON 游戏规范的前提下进行迭代修改。`,
    '',
    NEON_GAME_SPEC_SUMMARY,
    ...(isOnline ? ['', NEON_MULTIPLAYER_SPEC_SUMMARY] : []),
    '',
    '## 游戏 Manifest 信息',
    '```json',
    manifestSummary,
    '```',
    ...(mpConstraint ? ['', '## 联机人数与规则约束', mpConstraint] : []),
    '',
    '## 本版平台体检报告（请一并修复其中的 error 与 warn）',
    lintText,
    '',
    '## 我希望修改的内容',
    '1. ____（请在此填写你要修复的 Bug、手感调整或新增玩法）',
    '2. ',
    '',
    '## 输出要求',
    '- 请输出修改后的**完整单文件 HTML**，不要只输出 diff，也不要省略任何代码。',
    '- 在代码前附上简明 **changelog**（改了什么、修复了哪些体检警告）。',
    '',
    '## 当前完整源码',
    '```html',
    String(htmlSource || '').trim(),
    '```',
  ].join('\n');
}
