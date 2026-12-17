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
NeonGame.achievement('first_blood', { title: '首杀', desc: '第一次击败敌人' }); // 可选
NeonGame.haptic(30);  // 可选，手机震动
\`\`\`
注意：
- 分数必须是 **≥0 的整数**。计时类游戏可以用毫秒数作为分数（宿主排序设为升序）。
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

const GENRE_CN = {
  action: '动作',
  puzzle: '益智',
  casual: '休闲',
  arcade: '街机',
  strategy: '策略',
  text: '文字冒险',
  party: '多人同屏',
  experimental: '实验',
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

  return [
    '你是一名资深前端游戏开发工程师。请为我的个人网站「NEON 游戏厅」编写一款可直接在浏览器运行的高品质 HTML5 小游戏。',
    '',
    NEON_GAME_SPEC_SUMMARY,
    '',
    '## 五、游戏需求',
    `- **游戏名**：${title}${meta.slug ? `（slug: ${meta.slug}）` : ''}`,
    `- **类型**：${genreLabel}`,
    `- **画面比例**：${aspect}`,
    `- **游玩人数**：${meta.players || '1'}人｜**触屏支持**：${meta.supports_touch === false ? '不需要' : '必须支持'}`,
    `- **核心玩法与简介**：${meta.summary || meta.description_md || '（请在此补充你的核心玩法、目标与失败条件）'}`,
    `- **操作方式**：${controlsText}`,
    `- **计分规则**：${scoreRule}`,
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
      score_label: game?.score_label || '分数',
      score_order: game?.score_order || 'desc',
      score_max: Number(game?.score_max || 0),
      controls: game?.controls || [],
      version: versionRecord?.version || 1,
    },
    null,
    2
  );

  const lintText = formatLintSummaryLines(versionRecord?.lint);

  return [
    `下面是我网站「NEON 游戏厅」中游戏《${game?.title || game?.slug || '未命名'}》（v${versionRecord?.version || 1}）的当前完整代码。请在严格遵守 NEON 游戏规范的前提下进行迭代修改。`,
    '',
    NEON_GAME_SPEC_SUMMARY,
    '',
    '## 游戏 Manifest 信息',
    '```json',
    manifestSummary,
    '```',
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
