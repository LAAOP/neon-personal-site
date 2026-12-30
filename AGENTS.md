# AGENTS.md — NEON // 个人赛博空间 (`personal-site`)

本文件为所有在本仓库协作开发的 AI 编程助手（Codex / GPT / Gemini / Claude 等）提供统一的项目地图、工程红线与验证流程。动手前请先遵守以下约定。

---

## 1. 项目概览与技术栈

- **定位**：赛博朋克风格个人全栈网站，集成个人主页（旗舰神经中控台与 8 模板人物面板）、成果展示（Cyber Atelier Gallery）、开源软件推荐、数字花园（含 NEON 情报站与 RSS/SEO 落地页）、日常待办、灵感一闪（含 IndexedDB 离线队列）、AI 聊天助手、剧本杀/跑团（含 AI KP 与多 AI NPC）、霓虹游戏厅（47 款内置游戏：46 公开 + 1 自检 + 2–6 人联机房间 + 成就/每日周赛 + 玩家档案）、注册用户专属赛博聊天室、站内通知中心、NEON-NEKO 桌宠、NEON FOUNDRY AI 工坊草稿审核台、站长运维监控与原生 PWA 离线能力。
- **后端**：Node.js 24（ESM）+ Express 4（**唯一 npm 依赖**）+ 原生 `node:sqlite`（WAL 模式）+ 零依赖 `node:zlib` 压缩缓存。
- **前端**：原生 HTML / CSS / ES Modules（`public/index.html` + `public/views/*.html` 按需模板 + `public/css/base.css` 与 `public/css/modules/*.css` 按需样式 + hash 路由 `#view` + 原生 Service Worker `public/sw.js`）。
- **语言**：所有面向用户的界面文案、提示信息、文档与对话回复统一使用**简体中文**（可保留赛博风英文小标）。
- **运行环境**：本地开发与远程部署均为 **Windows PowerShell**；CI 运行于 Ubuntu Node.js 24（`.github/workflows/ci.yml`）。

---

## 2. 目录与模块地图

| 区域 | 关键文件 | 说明 |
| --- | --- | --- |
| 服务与底座 | `src/server.js`, `src/config.js`, `src/middleware/compress.js`, `src/db/index.js`, `src/db/init.js`, `src/db/backup.js` | Express 路由挂载、CSP/安全头、`br/gzip` 零依赖 LRU 压缩与 `ASSET_VERSION` 版本注入、SQLite 建表与增量迁移、`VACUUM INTO` 热备份 |
| 鉴权与账号自助 | `src/middleware/auth.js`, `src/routes/auth.js`, `src/routes/account.js`, `src/utils/security.js`, `src/utils/llm.js` | Session Cookie / `requireUser` / `requireRegisteredUser`（拦未登录与 `is_guest=1` 游客）/ `requireAdmin`、纯用户名失败锁、`getClientIp(req)`、密钥持久化、账号导出/游客转正/注销、AES-256-GCM 加密、图片魔数与 EXIF 剥离、共享 OpenAI 兼容 LLM/生图客户端 |
| 主页 & 驾驶舱 | `src/routes/profile.js`, `slides.js`, `guestbook.js`, `health.js`；`public/js/modules/home/*`, `today.js`, `cmdk.js`, `fx.js` | 偏游戏旗舰舰桥主页（8 套用户专属人物模板 HUD + 主打街机舞台 + 精选造物/战神榜 + 氛围音景 + 黑客终端）、置顶寄语留言板、`/api/undo` 软删撤销、`Ctrl+K` 命令面板、粒子背景与低配自动降级 |
| 桌面宠物 | `public/js/modules/pet/*`, `public/css/modules/pet.css` | 可扩展多伙伴赛博桌宠 NEON-NEKO（5 位可切换伙伴、14 套动作/三身份文案、10 级全站联动羁绊养成与 4 款解锁配饰、15 秒追逐激光点互动小游戏、≤4 次/秒节流障碍避让、模态/游戏舱缩边、右键隐藏 24h 与移动端 40px 圆标） |
| 成果展示 | `src/routes/works.js`；`public/js/modules/works.js`, `works-inspect.js`, `works-processing.js`, `works-publish/*`, `works-viewers/*`, `public/vendor/three/` | Cyber Atelier Gallery 美术馆五态差异化陈列（23 件全五模态策展展品：图/视频/3D/黑胶音频 + 11 剧本）与服务端分页、流式二进制上传、`/media/works/*` 权限 Range 输出、`/w/:id` OG 短链；详见 `docs/WORKS_GUIDE.md` |
| 待办 & 灵感 | `src/routes/todos.js`, `sparks.js`；`public/js/modules/todos.js`, `sparks.js`, `spark-offline-queue.js`, `markdown.js` | 三栏工作台/看板/番茄钟、12 周热力图/标签树/灵感↔待办双向同步、IndexedDB 离线灵感队列与 `client_id` 幂等补交 |
| 聊天助手 | `src/routes/chat.js`；`public/js/modules/chat.js` | SSE 流式对话、站内实时上下文注入、斜杠指令（`/todo` `/spark` `/intel` `/review` `/newroom` `/roll` `/status`） |
| 剧本杀 / 跑团 | `src/routes/trpg.js`, `src/utils/trpgAi.js`；`public/js/modules/trpg/*` | Steam 分屏剧场大厅（11 套原创剧本包一键开房：5 剧本杀 + 6 跑团）与 1440×900 一屏三栏桌面、原生 SSE 推演流、AI KP 随时召唤与结构化动作、多 AI NPC **五层防共振调度器**；详见 `docs/TRPG_AI_GUIDE.md` |
| 霓虹游戏厅 | `src/routes/arcade.js`, `arcade-rooms.js`, `src/utils/arcade.js`；`public/js/modules/arcade/*`, `arcade-bridge.js`, `arcade-studio.js`, `arcade-prompts.js`, `public/games/_sdk/neon-game-sdk.js`, `public/games/*` | 47 款内置游戏（46 公开 + 1 自检，含 3 款旗舰游戏）、Steam 商店风大厅与分页、`/play/:slug/:version/*` 隔离托管、SDK v2 (`NeonGame.room` / `NeonGame.daily`)、2–6 人按座位隐私隔离 SSE 联机中继、成就持久化、每日挑战/周赛与站长游戏仓库；详见 `docs/ARCADE_GUIDE.md` |
| 复古卡带馆 | `src/routes/arcade-retro.js`；`public/views/retro.html`, `retro-overlays.html`, `public/css/modules/retro.css`, `public/js/modules/retro/*`, `public/vendor/jsnes/*`, `public/vendor/fbneo/*`, `public/vendor/retro-roms/*` | 独立 `#retro` 一级模块（顶栏「互动 ▾」）：双机种支持（FC/NES 15 款核验开源卡带 + 2 款原创 2P/4P 测试卡 + 自备 `.nes`，支持 2–4P NES Four Score 星型推流与 2P 4 KB/s 确定性帧同步；街机 Neo Geo 自托管单线程 FBNeo WASM + 本地 `IndexedDB` `neogeo.zip` BIOS 缓存 + 自备 `.zip`）；详见 `docs/ARCADE_RETRO_GUIDE.md` |
| 巨构实验室 | `public/views/mega.html`, `mega-overlays.html`, `public/css/modules/mega.css`, `public/js/modules/mega/{registry,engine,hud,ui,index}.js`, `public/js/modules/mega/scenes/*`, `public/vendor/three/` | 独立 `#mega`（别名 `#megastructure`）一级模块（顶栏「陈列 ▾」）：大厅零常驻 WebGL + 100vw × 100dvh 插槽式 WebGL 沉浸实验舱底座（单 `WebGLRenderer`、DPR 画质钳位、4Hz 遥测、双主题色板实时联动、音频桥接预留、纯净模式 `H`、截图与严格 `dispose`）、首发原型 `01 · 等距赛博控制台 (iso-console)` 与 4 座蓝图规划槽位；详见 `docs/MEGASTRUCTURE_GUIDE.md` |
| 开源软件推荐 | `src/routes/oss.js`, `src/utils/oss.js`；`public/js/modules/oss/*`, `markdown.js` | Steam 风格 `#oss` / `#oss/<slug>` 列表与详情（16 款兵器库精选种子 + 草稿待补图隔离）、防 SSRF 的 GitHub 元数据抓取（锁定 `api.github.com`）、图片魔数清洗上传、指纹限赞、`/o/:slug` OG 落地页与 `Ctrl+K` 联动 |
| NEON FOUNDRY 工坊 | `src/routes/foundry.js`, `src/utils/foundrySchemas.js`, `foundryPublishers.js`, `foundryOssPublisher.js`；`public/js/modules/admin-foundry.js`；`scripts/foundry/**` | AI 产出草稿导入与反馈/上下文接口（`FOUNDRY_TOKEN` 鉴权与 404 开关、9 种 `kind` Schema 与危险协议拦截、敏感词拦截）、懒加载站长「🧪 AI 工坊」审核台、发布到 `#garden` 情报站与 `oss_projects` 草稿，以及本机 Hub `free_only` Runner（F1 情报站三段式流水线 + 独立本地 Git 仓归档） |
| 赛博聊天室 | `src/routes/lounge.js`, `src/utils/loungeGuard.js`；`public/js/modules/lounge.js` | `#lounge` 仅限正式注册用户（`requireRegisteredUser`）、三频道原生 SSE 实时推送、纯文本与最多 3 条安全链接约束、敏感词 `NFKC`/去分隔符防绕过、多层防刷屏与站长风控审计 |
| 玩家档案 & 通知 | `src/routes/players.js`, `notifications.js`, `src/utils/notifications.js`；`public/js/modules/player.js`, `notifications.js` | `#u/<username>` 公开玩家档案/成就墙/动态徽章/隐私开关、站内通知中心（6 大触发点 + 隐私脱敏 + 20s 心跳 SSE 限 3 连接 + 桌面下拉/移动端抽屉） |
| 增长、花园与监控 | `src/routes/telemetry.js`, `growth.js`；`public/js/modules/telemetry.js`, `garden.js` | 前端错误指纹上报（2 KB 堆栈截断 + 30 天清理）、无 Cookie/无 IP 落库的日汇总 PV/UV 与站长「📈 数据」SVG 看板、`#garden` 数字花园、`/feed.xml` RSS 2.0、`/robots.txt`、动态 `/sitemap.xml` 与 `/g/:slug` & `/o/:slug` 零脚本 OG 落地页 |
| PWA 与视图拆分 | `public/manifest.webmanifest`, `public/sw.js`, `public/icons/*`, `public/views/*.html`, `public/css/base.css`, `public/css/modules/*.css`, `public/js/modules/pwa.js` | 零 Workbox 原生 Service Worker（外壳版本缓存 + 已发布单机游戏离线原样缓存 + `/api` 与草稿永不缓存）、`/share` Web Share Target、路由级 CSS/HTML/JS 统一按需加载 |

历史迭代里程碑见 `docs/SPRINT_BOARD.md`（当前已完成至 Sprint 25A），发版前视觉走查规范见 `docs/VISUAL_QA_CHECKLIST.md`。

---

## 3. 工程与安全红线（严禁违反）

1. **零新增依赖 / 零构建 / 零外链 CDN**
   - 不引入 React/Vue、打包器、CSS 框架或新的 npm 包；确需前端第三方库只能自托管在 `public/vendor/` 且不使用内联 `<script type="importmap">`。
2. **CSP 与沙箱隔离不可放宽**
   - 主站（`src/server.js`）禁止内联脚本；所有渲染进 DOM 的用户/AI 数据必须经过 `escapeHtml`（`public/js/api.js`），Markdown 必须先转义再做白名单渲染。
   - 游戏托管路由 `/play/:slug/:version/*` 必须挂在 `express.static(publicDir)` 之前，保持 `connect-src 'none'`、`form-action 'none'`、`frame-ancestors 'self'`；游戏 `<iframe>` 保持 `sandbox="allow-scripts allow-pointer-lock"`，**严禁添加 `allow-same-origin`**。
   - 游戏通信桥（`arcade-bridge.js`）只认 `event.source === iframe.contentWindow`，且绝不向 iframe 传递 `userId` / token / email。
3. **服务端隐私隔离**
   - `llm_api_key` / `llm_img_api_key` 静态加密落库，接口永不回显明文。
   - 非房主请求跑团接口绝不返回 `trpg_rooms.ai_kp_outline` 与他人创建的 NPC `secret_info`；私密召唤 KP 不把他人密语喂入公开上下文。
   - 联机游戏房 SSE 与 `GET /api/arcade/rooms/:code` 必须按 `mySeat` 过滤 `target_seat` 事件与 `privateStates`，旁观者与非目标座位绝不可见他人手牌。
   - 禁止在页脚、响应头或健康检查中暴露服务器端口与内部技术栈版本。
4. **多 AI 防共振硬约束（跑团 `src/utils/trpgAi.js`）**
   - 自动触发管线**只监听 `actor_kind === 'human'` 且非 `ooc`、非密语**的日志；任何 `ai_kp` / `ai_npc` / `system` 日志绝不再进入自动触发，且 KP 抛球链条硬编码 `MAX_CHAIN_DEPTH = 2`。
5. **文件与上传安全**
   - 所有图片/媒体上传必须经真实文件头魔数白名单校验（拒绝 SVG / HTML / JS / 可执行文件），图片必须剥离 EXIF/GPS 及 PNG 元数据块；文件路径严禁拼接用户输入，防止路径穿越。
   - 绝不提交 `.env`、`.env.deploy`、`scripts/foundry/.env.foundry`、`data/` 下的数据库/上传/`data/.session-secret` 密钥文件、`backups/`、`neon-foundry-data/` 或私钥文件。
6. **反向代理与 HTTPS 安全配置（`src/config.js` / `docs/HTTPS_GUIDE.md`）**
   - `TRUST_PROXY`：直接暴露 9000 端口且前面无反向代理时**必须为 `false`（或不设置）**，严禁盲目信任 `X-Forwarded-For`；接入本机 Caddy/Nginx 反代后设为 `loopback`（也可配置跳数数字或逗号分隔 IP/CIDR），并配合 `HOST=127.0.0.1`。
   - `COOKIE_SECURE=1` 与 `HSTS=1`：仅在启用 HTTPS 反代后开启（会话 Cookie 追加 `Secure`，响应头追加 `Strict-Transport-Security: max-age=15552000`）。
   - 取客户端 IP 一律统一调用 `getClientIp(req)`（`src/utils/security.js`），禁止手写 `req.ip || req.socket?.remoteAddress`。
7. **NEON FOUNDRY 令牌与本地 Runner 守卫（`src/routes/foundry.js` / `scripts/foundry/`）**
   - `FOUNDRY_TOKEN`：服务端 `/api/foundry/*` 机器鉴权密钥（需 **≥ 32 字节**随机串）；未配置或不足 32 字节时所有 `/api/foundry/*` 接口统一返回 `404`（功能关闭态）。
   - 本机 `scripts/foundry/.env.foundry` 仅保存本地调试与 Hub 配置（已加入 `.gitignore` 与 `deploy.ps1` 排除列表），Runner 严格守卫 Hub `free_only` 模式（除非显式传入 `--allow-paid`），严禁调用接口自动切换付费模式。

---

## 4. 数据层与前端编码约定

- **数据库迁移**：统一写在 `src/db/init.js` 的 `initDatabase()` 中，遵循「`CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info(表名)` 检查列 + `ALTER TABLE`」幂等模式，不破坏既有数据。
- **防误删**：业务数据删除优先使用 `deleted_at` 软删除并接入 `src/routes/health.js` 的 `POST /api/undo` + 前端 `showUndoToast`。
- **样式与双主题（`public/css/base.css` + `public/css/modules/*.css`）**：
  - 严禁硬编码颜色，必须使用 `:root` 语义变量（`--bg-0..3`、`--deck-glass`、`--fg-1..3`、`--c-primary`、`--c-accent`、`--c-highlight`、`--c-danger`、`--c-success`、`--c-private`、`--border*`、`--glow-primary`），确保 `[data-theme="netrunner"]`、`[data-theme="overdrive"]`、`[data-fx="low"]` 与 `prefers-reduced-motion` 全部正常。
  - **每屏最多 1 个实心 `.btn-primary`**；危险按钮使用描边红；时间统一使用 `timeTagHtml()` 显示相对时间；移动端（`360px` / `390px`）可点击目标 ≥ `44px`。
- **复用既有基础设施**：
  - 前端工具复用 `public/js/api.js`（`$`、`$$`、`api`、`escapeHtml`、`showToast`、`showUndoToast`、`openModal`、`closeModal`、`readFileAsDataUrl`、`timeTagHtml`）。
  - 打开全屏模态/检视舱/游戏舱时，复用 `public/js/modules/fx.js` 的 `pauseParticlesForModal()` / `resumeParticlesAfterModal()` 与 `duckAmbientForMedia()` / `restoreAmbientAfterMedia()`。
  - 后端调用大模型统一复用 `src/utils/llm.js`。

---

## 5. 验证与协作命令

提交改动前，务必运行以下与 `.github/workflows/ci.yml` 一致的校验（**测试时不要污染 `data/site.db`**，使用独立 `DB_PATH` 或脚本自带临时库）：

```powershell
# 1. 全量 JS 语法检查（含 Service Worker 与 Foundry Runner）
node --check public/sw.js; if ($LASTEXITCODE -ne 0) { exit 1 }
Get-ChildItem -Recurse src, public\js, public\games\_sdk, scripts\foundry -File | Where-Object { $_.Extension -in '.js', '.mjs' } | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit 1 } }

# 2. 数据库初始化冒烟测试（使用临时库后删除）
$env:DB_PATH="./data/ci-smoke.db"; $env:SESSION_SECRET="ci-test-secret-0123456789abcdef"; node src/db/init.js
Remove-Item -Force -ErrorAction SilentlyContinue ./data/ci-smoke.db, ./data/ci-smoke.db-wal, ./data/ci-smoke.db-shm

# 3. 跑团 AI 防共振、精选剧本包与安全回归测试
node --test scripts/test-trpg-scripts.mjs scripts/test-trpg-ai-anti-resonance.mjs scripts/test-trpg-ai-regression.mjs
# 剧本杀/跑团 11 套精选原创剧本包一键幂等导入（测试务必用临时库）
$env:DB_PATH="./data/ci-seed-trpg.db"; $env:SESSION_SECRET="ci-test-secret-0123456789abcdef"; node scripts/seed-trpg-scripts.mjs
Remove-Item -Force -ErrorAction SilentlyContinue ./data/ci-seed-trpg.db, ./data/ci-seed-trpg.db-wal, ./data/ci-seed-trpg.db-shm

# 4. 游戏厅（单机 + 联机 + 旗舰新游 + 玩家体系 + 全量内置游戏体检与 E2E）端到端回归测试
node scripts/verify-arcade-games.mjs
# 新增或外部 Agent 交付的游戏请额外跑严格模式：node scripts/verify-arcade-games.mjs --strict <slug>
node --test scripts/test-arcade-stage1.mjs scripts/test-arcade-stage2.mjs scripts/test-arcade-stage4.mjs scripts/test-arcade.mjs scripts/test-arcade-multiplayer.mjs scripts/test-arcade-retro.mjs scripts/test-arcade-steam.mjs scripts/test-arcade-games-e2e.mjs scripts/test-arcade-flagship.mjs scripts/test-player-system.mjs

# 5. 核心模块、桌宠养成、NEON FOUNDRY、巨构实验室、开源软件推荐、赛博聊天室、PWA 与增长监控全量回归测试（与 CI 完全一致）
node --test scripts/test-auth.mjs scripts/test-security-hardening.mjs scripts/test-perf.mjs scripts/test-ui-polish.mjs scripts/test-pet-companion.mjs scripts/test-ops-growth.mjs scripts/test-pwa.mjs scripts/test-todos-sparks-undo.mjs scripts/test-works.mjs scripts/test-works-showcase.mjs scripts/test-chat.mjs scripts/test-foundry.mjs scripts/test-mega.mjs
# 开源兵器库 16 款精选项目一键幂等导入（测试务必用临时库）
$env:DB_PATH="./data/ci-seed-oss.db"; $env:SESSION_SECRET="ci-test-secret-0123456789abcdef"; node scripts/seed-oss.mjs
$env:DB_PATH="./data/ci-seed-oss.db"; $env:SESSION_SECRET="ci-test-secret-0123456789abcdef"; node scripts/seed-oss.mjs
Remove-Item -Force -ErrorAction SilentlyContinue ./data/ci-seed-oss.db, ./data/ci-seed-oss.db-wal, ./data/ci-seed-oss.db-shm
node --test scripts/test-oss.mjs scripts/test-lounge.mjs
```

- **分支与收尾**：新需求切出 `feat/<模块>` 分支；如新增核心能力，补充对应 `node --test` 回归用例并同步更新 `docs/SPRINT_BOARD.md`。
- **本地启动**：`npm start` 或 `npm run dev`（默认监听 `9000` 端口）。
- **远程生产部署**：
  - 统一通过 `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1` 发布（脚本自动加载本地未提交的 `.env.deploy`）。
  - 服务器地址、SSH 账号、远程目录与计划任务名称**一律以本地 `.env.deploy` 为唯一真相源**，切勿沿用旧对话里的历史 IP，也严禁将 `.env.deploy` 或真实公网 SSH 信息提交至公开仓库。
