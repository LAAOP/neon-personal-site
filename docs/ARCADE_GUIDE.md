# NEON ARCADE // 游戏开发与上架手册

本手册面向站长与协作 AI（如 Gemini Canvas），完整说明「霓虹游戏厅 // NEON ARCADE」的 **SDK API、跨窗口通信协议、安全沙箱与响应头策略、站长上架/迭代流程、静态体检规则**，以及**如何让 Gemini 一次输出符合规范的单文件 HTML5 游戏**。

---

## 1. 核心架构与安全沙箱说明

NEON ARCADE 采用「**隔离不透明源 + 极简通信桥**」架构，确保站长粘贴上架的任意 AI 生成单文件游戏无法访问主站 Cookie、会话、API 或外网：

1. **单文件自包含**：每款游戏是一个完整的单文件 HTML（内置游戏允许附带少量同目录静态资源），通过 `<script src="/games/_sdk/neon-game-sdk.js"></script>` 接入宿主。
2. **Iframe 沙箱属性（铁律）**：
   ```html
   <iframe
     sandbox="allow-scripts allow-pointer-lock"
     allow="gamepad; fullscreen"
     referrerpolicy="no-referrer"
   ></iframe>
   ```
   - **绝不添加 `allow-same-origin`**（游戏运行在 `null` 不透明源，无法读取 `document.cookie` / `localStorage` / `parent.document`）。
   - **绝不添加 `allow-top-navigation` / `allow-popups` / `allow-forms`**（无法跳转顶层页面、弹窗或提交表单）。
3. **隔离托管路由 `/play/:slug/:version/*`**（在 `src/server.js` 中挂载于 `express.static(public)` 之前）：
   - 内置游戏映射至 `public/games/<slug>/`，站长上传版本映射至 `data/games/<slug>/v<n>/`。
   - `:version` 支持 `v<数字>`（已发布版本，`Cache-Control: public, max-age=31536000, immutable`）与 `draft-<48位随机hex>`（草稿试玩，`Cache-Control: no-store`，防枚举）。
   - 仅放行扩展名白名单：`.html .js .css .png .jpg .webp .gif .mp3 .ogg .wav .json .woff2`，严格校验 `path.resolve` 防路径穿越。
   - **专属响应头（覆盖主站全局头）**：
     ```http
     Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; worker-src blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'
     X-Frame-Options: SAMEORIGIN
     X-Content-Type-Options: nosniff
     Cross-Origin-Resource-Policy: same-origin
     ```
     > `connect-src 'none'` 彻底禁止游戏发起 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource`；`'unsafe-inline'` 仅在这个隔离的不透明源内放开，不影响主站严格 CSP。

---

## 2. 跨窗口通信协议

宿主桥（`public/js/modules/arcade-bridge.js`）与游戏 SDK（`public/games/_sdk/neon-game-sdk.js`）通过 `window.postMessage` 交换结构化 JSON 消息：

- **消息包格式**：
  ```js
  { __neon: 1, id?: 'req_1', type: 'save', payload?: { slot: 'main', data: {...} } }
  ```
- **请求/回复约定**：需要异步返回值的消息携带唯一 `id`，对端回传 `type: '<原type>:reply'`，载荷为 `{ ok: boolean, data?: any, error?: string }`。
- **安全边界**：
  - 由于沙箱不透明源的 `origin` 为 `"null"`，宿主**只认 `event.source === iframe.contentWindow`**，忽略一切其他来源；SDK 侧**只认 `event.source === window.parent`**。
  - 宿主发送时 `targetOrigin` 为 `'*'`，因此**绝不向游戏下发任何敏感信息**（Token、邮箱、用户 ID、私钥等）。
  - 宿主侧强制限制：**单条消息 ≤ 64 KB**、**每个 iframe 每秒最多 60 条消息**，超限立即静默丢弃。

| 方向 | `type` | 说明 |
|---|---|---|
| 游戏 → 宿主 | `ready` | 通知宿主游戏初始化完成，隐藏开机加载动画 |
| 游戏 → 宿主 | `submitScore` | 提交分数至排行榜（带 `id` 回复 `{ rank, best, isNewBest }`） |
| 游戏 → 宿主 | `gameOver` | 弹出宿主结算面板（含分数滚动动画、排行、访客昵称提交） |
| 游戏 → 宿主 | `save` / `load` | 读写存档（登录用户走服务端 `/saves/:slot`，未登录访客落宿主 `localStorage`） |
| 游戏 → 宿主 | `achievement` | 触发宿主赛博成就 Toast |
| 游戏 → 宿主 | `haptic` | 请求宿主调用 `navigator.vibrate(ms)` |
| 游戏 → 宿主 | `log` / `error` | 转发调试日志与未捕获异常至站长开发者控制台 |
| 宿主 → 游戏 | `settings` | 推送主题色、静音、音量、低霓虹、`reducedMotion`、触屏与玩家昵称 |
| 宿主 → 游戏 | `pause` / `resume` / `restart` | 宿主要求暂停、恢复或重开一局 |
| 宿主 → 游戏 | `vkey` | 虚拟手柄按键事件，SDK 自动向 `window` 派发合成 `KeyboardEvent` |
| 宿主 → 游戏 | `captureCover` | 站长截封面请求，SDK 查找面积最大 `<canvas>` 回传 WebP dataURL |

---

## 3. SDK API 参考（`window.NeonGame`）

在 `<head>` 或游戏脚本之前以经典脚本方式引入（**切勿加 `type="module"`**）：

```html
<script src="/games/_sdk/neon-game-sdk.js"></script>
```

> **独立预览模式**：当检测到游戏不在 `<iframe>` 中（如在 Gemini Canvas 或浏览器直接双击打开）时，SDK 自动进入独立模式——存档退化为内存、分数输出到 `console`、主题注入默认赛博青/洋红配色，实现零报错本地调试。

```js
// 1. 必调：初始化完成后通知宿主关闭加载动画
NeonGame.ready({ title: '霓虹贪吃蛇', version: '1.0.0' });

// 2. 实时配置对象（主题切换或静音时自动更新）
NeonGame.settings;
// {
//   muted: false,
//   volume: 0.75,
//   reducedMotion: false,
//   lowFx: false,
//   touch: false,
//   locale: 'zh-CN',
//   theme: { primary, accent, highlight, danger, success, private, bg0, bg1, fg1, fg2, fontDisplay, fontMono },
//   player: { nickname, isGuest, loggedIn }
// }

// 3. 事件订阅
NeonGame.on('settings', (s) => { /* 重新读取 theme / 调整音量 */ });
NeonGame.on('pause', () => { /* 暂停循环与音效 */ });
NeonGame.on('resume', () => { /* 恢复循环 */ });
NeonGame.on('restart', () => { /* 重置到新的一局；未注册时宿主会重载 iframe */ });

// 4. 成绩与结算（分数必须为 >= 0 的整数；娱乐榜单不做强防作弊）
const res = await NeonGame.submitScore(1280, { mode: 'default', durationMs: 42000 });
// -> { rank, best, isNewBest }

NeonGame.gameOver({
  score: 1280,
  mode: 'default',
  durationMs: 42000,
  summary: '连吃 28 个霓虹能量块！',
});

// 5. 存档与读档（data 必须可 JSON 序列化且 <= 64KB；无存档时返回 null）
await NeonGame.save('main', { bestLevel: 5, coins: 120 });
const saved = await NeonGame.load('main');

// 6. 成就、震动与调试日志
NeonGame.achievement('first_win', { title: '首战告捷', desc: '首次通关第 1 关' });
NeonGame.haptic(30);
NeonGame.log('level loaded:', 1);
```

### 自动注入的 CSS 变量
SDK 收到宿主 `settings` 后会自动把当前主题色写入游戏文档 `:root`：
`--ng-primary`、`--ng-accent`、`--ng-highlight`、`--ng-danger`、`--ng-success`、`--ng-private`、`--ng-bg0`、`--ng-bg1`、`--ng-fg1`、`--ng-fg2`、`--ng-font-display`、`--ng-font-mono`。
Canvas 绘图请始终读取 `NeonGame.settings.theme.*`，即可自动同步主站的 `NETRUNNER` / `OVERDRIVE` 双主题！

---

## 4. 站长上架与版本迭代流程

### 方式 A：通过「站长游戏仓库」粘贴上架（推荐，支持版本历史与一键回滚）
1. 以站长身份登录，进入 **🕹 游戏厅** 点击右上角 **「+ 接入新游戏」**（或在站长控制台切到 `🕹 游戏仓库`）。
2. **01 基本信息**：填写游戏标题（自动生成并实时查重 URL Slug）、简介、类型、画面比例（16:9 / 4:3 / 1:1 / 9:16）、计分规则与按键说明。若尚未写游戏，直接点 **「🤖 生成新游戏提示词」** 复制发给 Gemini。
3. **02 代码与版本**：粘贴或拖入单文件 `.html`，填写 changelog，点击 **「💾 保存为新版本并体检」**。查看体检报告确认 0 条 `ERROR`。
4. **03 试玩与封面**：在内置沙箱中通过 `draft-<token>` 试玩，观察下方**开发者控制台**（实时查看 `SDK.LOG`、错误与 `postMessage` 流量），点击 **「📸 截取当前画面为封面」**，勾满 6 项发布前验收清单后点击 **「🚀 发布上线」**。
5. **后续迭代与回滚**：在版本列表中点 **「🤖 生成修改提示词」** 自动拼接规范 + Manifest + 体检警告 + 当前完整源码发给 Gemini；粘贴 v2 保存试玩无误后点击「设为线上版本」，若线上发现问题可随时一键 **「⏪ 回滚到此版本」**，并支持逐行 **「⇄ 对比」** Diff。

### 方式 B：仓库内置游戏
在 `public/games/<slug>/` 下放置 `manifest.json` 与 `index.html`（以 `_` 开头的目录会被跳过，例如 `_sdk`）。服务启动时 `syncBuiltinGames()` 自动同步入库。

---

## 5. 常见静态体检警告（Lint）与修复方法

| 级别 | 体检码 | 含义 | 修复建议 |
|---|---|---|---|
| **ERROR**（阻断发布） | `EXTERNAL_RESOURCE` | 检测到 `http(s)://` 或 `//` 外链 `src`/`href` | 移除所有 CDN 字体/库/图片外链，改用 Canvas 2D 绘制、Web Audio 合成音效与系统字体栈 |
| **ERROR**（阻断发布） | `FORBIDDEN_EMBED_TAG` | 包含 `<iframe>` / `<object>` / `<embed>` | 删除嵌入式标签，保持单文件自包含 |
| **ERROR**（阻断发布） | `META_REFRESH` | 包含 `<meta http-equiv="refresh">` | 删除自动刷新跳转标签 |
| **WARN**（可发布，建议修） | `NETWORK_API` | 使用了 `fetch` / `XHR` / `WebSocket` / `EventSource` | 移除网络调用（CSP `connect-src 'none'` 会拦截），改用 `NeonGame` SDK |
| **WARN**（可发布，建议修） | `OPAQUE_STORAGE` | 使用了 `localStorage` / `sessionStorage` / `indexedDB` / `document.cookie` | 沙箱不透明源会抛 `SecurityError`，改用 `await NeonGame.save/load` |
| **WARN**（可发布，建议修） | `BLOCKED_DIALOG` | 使用了 `alert` / `confirm` / `prompt` | 沙箱内禁用原生弹窗，改用游戏内 Canvas/DOM 提示 |
| **WARN**（可发布，建议修） | `MISSING_SDK_SCRIPT` | 未引入 `/games/_sdk/neon-game-sdk.js` | 在游戏脚本前加入 `<script src="/games/_sdk/neon-game-sdk.js"></script>` |
| **WARN**（可发布，建议修） | `MISSING_SDK_READY` | 未调用 `NeonGame.ready()` | 初始化完成后立即调用 `NeonGame.ready({ title, version })` |

---

## 6. 如何让 Gemini 写一款新游戏（游戏生成母版）

最省心的方式是在站长「游戏仓库」的 **01 基本信息** 填好玩法、比例与操作按键后，点击 **「🤖 生成新游戏提示词」** 一键复制。若需手动撰写，请完整保留以下母版要求（与 `public/js/modules/arcade-prompts.js` 保持一致）：

```markdown
你是一名资深前端游戏开发工程师。请为我的个人网站「NEON 游戏厅」编写一款可直接在浏览器运行的高品质 HTML5 小游戏。

## 一、交付格式（必须严格遵守）
1. 只输出**一个完整的单文件 HTML**（`<!DOCTYPE html>` 开头），CSS 写在 `<style>` 中，JS 写在 `<script>` 中。不要拆分文件，不要省略任何代码，不要写“此处省略”。
2. `<head>` 中必须引入 SDK：`<script src="/games/_sdk/neon-game-sdk.js"></script>`，并且要放在游戏脚本之前。
3. **禁止任何外部资源**：不使用任何 CDN（字体、框架、图片、音频），图形用 Canvas 2D 绘制，音效用 Web Audio API 实时合成，字体使用系统字体栈。
4. **禁止使用**：`fetch` / `XMLHttpRequest` / `WebSocket`；`localStorage` / `sessionStorage` / `indexedDB` / `cookie`；`alert` / `confirm` / `prompt`；`<iframe>`、`<form>` 提交、`window.open`、`top.location`。
5. 使用现代原生 JS（ES2020+），**不要使用 `type="module"`**，总大小尽量控制在 150KB 以内。

## 二、必须接入的 SDK（`window.NeonGame`）
- `NeonGame.ready({ title, version })`
- `NeonGame.settings` 与 `NeonGame.on('settings', cb)`（Canvas 绘制色全部取自 `settings.theme.*`）
- `NeonGame.on('pause' / 'resume' / 'restart', cb)`
- `await NeonGame.save('main', data)` / `await NeonGame.load('main')`
- `NeonGame.gameOver({ score, durationMs, summary })`（分数为 >=0 整数，不要自己做排行榜和昵称输入）

## 三、技术要求
1. 固定逻辑分辨率等比缩放留黑边 + 适配 `devicePixelRatio` + 禁止页面滚动与选中。
2. `requestAnimationFrame` + 固定时间步长累加器（dt 上限 0.1s）。
3. 完整状态机：`TITLE` → `PLAYING` → `PAUSED` → `GAME_OVER`。
4. 键盘（方向键/WASD + Space + Esc/P）与触屏（Pointer Events）兼顾，响应宿主虚拟手柄合成事件。
5. Web Audio 合成至少 4 种音效（首次交互后解锁 AudioContext，遵守 `muted` 与 `volume`）。
6. `reducedMotion` / `lowFx` 开启时关闭震屏、闪屏与大量粒子；所有 SDK Promise 加 `try/catch`。

## 四、游戏需求
- 游戏名：____
- 类型：街机 / 动作 / 益智 / 休闲 / 策略 / 文字冒险 / 多人同屏
- 画面比例：16:9 / 4:3 / 1:1 / 9:16
- 核心玩法与难度曲线：____
- 计分规则：____

请先用 5–8 行描述你的设计方案，然后直接输出完整的单文件 HTML 代码。
```
