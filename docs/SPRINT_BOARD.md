# 敏捷开发迭代看板（Sprint Board）

本项目采用 **GitHub Feature Branch + Pull Request + CI 自动校验 + 小步快跑敏捷迭代** 流程。

## 分支与提交规范
- **`main` 分支**：始终保持通过 CI 校验、可随时一键部署的稳定线上版本。
- **功能分支**：每个 Sprint 切出 `feat/<模块>` 分支，推送触发 GitHub Actions CI，通过后以 Pull Request Squash 合并回 `main` 并部署验收。

---

## 已完成全部里程碑（Sprint 0 – Sprint 14）

### Sprint 0 · 基础全栈与赛博基线（`51c9628`）
- [x] Node.js 24 + Express + 原生 SQLite (`node:sqlite` WAL) 架构、用户系统、脱敏部署脚本与 GitHub Actions CI

### Sprint 1 · 日常待办 & 灵感一闪模板级升级（PR #1 `db5da55`）
- [x] 日常待办三栏工作台（参考 TickTick / Todoist / Linear）：智能清单、分类统计、清单/三列拖拽看板双视图
- [x] 子任务拆解微进度条 + 嵌入式赛博番茄专注钟（绑定任务自动累计次数与提示音）
- [x] 灵感一闪微笔记（参考 flomo / UseMemos）：12 周霓虹热力图（点击按日筛选）、每日随机漫步、内联 `#标签` 树、剪贴板贴图、Markdown 渲染、原地编辑、一键转待办与导出 `.md`

### Sprint 2 · 个人主页视觉、轮播特效与赛博氛围音景（PR #2 `e869f17`）
- [x] 全局动态赛博粒子神经网格画布（顶栏可一键开关）与故障标题动效
- [x] 首屏精选照片轮播升级：3 种转场特效（Fade / Glitch / Zoom）、全屏影院灯箱、拍摄元数据与站长排序
- [x] 站长实时在线状态脉冲徽章（预设快切 + 自定义）
- [x] Web Audio 零外链赛博氛围音景合成器（4 种声景 + 实时频谱柱可视化 + 跨板块不断音）
- [x] 访客留言板升级：心情信号标签 + 霓虹点赞互动

### Sprint 3 · 聊天助手深度进化（PR #3 `dd899f5`）
- [x] 4 大赛博角色人设 Preset（赛博管家 / 跑团 KP / 极客编程 / 创意编剧）与会话级自定义 System Prompt
- [x] 原生 SSE 流式打字机输出（兼容外部 OpenAI 真流式与本地极速流式）+ 一键停止生成
- [x] `/newroom <主题>` AI 一键生成剧本大纲与线索并直接开设跑团房间
- [x] LobeChat 风格体验：代码块一键复制、会话搜索重命名、清空历史、导出对话 `.md`

### Sprint 4 · 剧本杀 / 跑团深度桌面（PR #4）
- [x] 多幕剧情进度条（Act Tracker），房主/KP 一键推进幕次并全员广播
- [x] 真·私聊密语纸条 & 真·暗骰（Foundry VTT 级后端权限隔离，仅发送方、接收方与 KP 可见）
- [x] 角色卡交互式 HP / SAN 实时血条与快捷增减（低理智触发危机警报）
- [x] 线索证据板分类筛选（物证 / 口供 / 监控 / 密档）+ 定向分发私密线索 + 删除
- [x] 凶手指认 / 行动抉择投票台（实时票数占比条 + 一键封盘公示）
- [x] 一键导出整场剧本杀/跑团 Markdown 复盘战报

### Sprint 5 · 全站性能调优与人性化 UX 精修（PR #6 & PR #7）
- [x] 修复注册表单 HTML `pattern` 在 Chromium `/v` 正则模式下的语法报错（零控制台错误）
- [x] 移除高频 Canvas 叠加多层 `backdrop-filter` 导致的 GPU 重绘瓶颈，粒子画布节流至 ~28fps 并在弹窗/后台时自动暂停
- [x] 全局启用 `color-scheme: dark` 统一暗黑原生日期框与复选框；修复大模型模型名大小写映射与引擎来源徽章透明标注

### Sprint 6–8 · Claude 全站 UI/UX 评审整改与安全工程加固（PR #8）
- [x] **视觉与语义设计系统**：建立 `--c-primary / --c-accent / --c-highlight / --c-danger / --c-success / --c-private` 语义色阶，每屏收敛至唯一实心主 CTA；工作页自动暂停粒子降噪 +「低霓虹专注模式」；`scrollbar-gutter: stable` 消除切页抖动；全局相对时间标签 + 文件上传按钮暗色化
- [x] **信息架构与全局效率**：三区极简顶栏（品牌 | 下划线导航 | `⌘K` + 环境 HUD 胶囊 + 用户下拉菜单）；登录默认进入「今日驾驶舱」；新增 `Ctrl+K / ⌘K` 全局命令面板；移动端 `≤768px` 固定底部 Tab 栏与触屏悬停回退适配
- [x] **板块深度互通与体验升级**：
  - **个人主页**：首屏主人身份微卡、管理员专属轮播管理隐藏、生命力脉搏指标、留言板蜜罐防刷/指纹限赞/站长回复
  - **日常待办**：单框自然语言实时解析芯片（`#分类 !高 明天`）、右侧滑出自动保存详情抽屉、看板模式全宽三列展开与 `[/]` 快捷键、番茄钟联动低霓虹专注与音景
  - **灵感一闪**：左栏高频标签与 5 色语义置顶、单色相青色 4 档明度热力图、悬停低噪工具条、双击原地编辑、灵感 ↔ 待办双向状态同步
  - **聊天助手**：自动注入站内真实待办/灵感/跑团上下文、`/review week` 周报生成、`/` 斜杠指令补全浮层、多行 Prompt 编辑、重新生成/编辑重发/一键存为灵感
  - **剧本杀跑团**：`1440×900` 一屏锁定三栏桌面（日志独立滚动，骰盘与发言框永驻首屏）、原生 SSE 毫秒级推演流与在线绿点、COC 7th 技能六档自动检定与大失败故障闪切、按幕解锁线索与配图、受邀朋友免注册一步昵称入座
  - **防误删体系**：待办、灵感、留言、聊天会话、线索全面升级为软删除 + 5 秒「↶ 撤销」Toast
- [x] **安全与运维加固**：严格 CSP 响应头、清理端口与技术栈信息泄露、`llm_api_key` AES-256-GCM 静态加密与一键测速连接、非管理员每日云端调用配额、图片魔数校验 + 前后端双保险剥离 GPS/EXIF、登录限流、改密吊销旧会话 (`token_version`)、SQLite `VACUUM INTO` 定时与手动在线热备份


### Sprint 9 · 个人主页重构升级（赛博朋克 2077 / 神经中控台风格，PR #10 & PR #11）
- [x] **全局双模式主题系统**：深色半透明毛玻璃 + 赛博切角 + Hover 流光扫描边框；支持 `NETRUNNER`（深空黑 `#05050A` / 霓虹青 `#00F3FF` / 洋红 `#FF00FF`）与 `OVERDRIVE / BLACKWALL`（300ms 震屏 + RGB 故障闪烁，切换荒坂红 `#FF003C` / 警告黄 `#FCEE0A` / 暗红底 `#0D0205` + 粒子流速翻倍 + 红光边缘警报晕影）
- [x] **顶部 HUD 状态栏**：`LOOP // NEURAL_OS v2.6` 系统标识、在线呼吸灯、毫秒级赛博实时时钟（`HH:MM:SS.mmm`）、10 柱动态霓虹频谱、全局科幻音效开关与 `OVERDRIVE` 机械拨杆开关
- [x] **3D 赛博空间背景 (`CyberBackground`)**：底部透视向前流动霓虹网格地平线 + 3D 视差神经网络粒子 + 鼠标引力吸附/近核排斥 + 点击空白处触发扩散脉冲波与粒子爆裂 + 完整 `destroy()` 生命周期清理
- [x] **左侧角色义体 HUD (`CharacterHUD`) & 配置抽离**：个人资料、六维雷达与里程碑抽离至独立 `public/js/config/homepageConfig.js`；全息激光扫描 + 悬停 RGB 故障分离头像、交互式 SVG 六维能力雷达图（顶点悬停数值与极客吐槽）、霓虹滚动递增里程碑计数器
- [x] **右侧四大模块 Bento 实时数据舱 (`BentoCommandGrid`)**：`MOD_01` 待办环形进度条 + 原地勾选青色激光横线划除动画；`MOD_02` 灵感无缝跑马灯（悬停暂停）+ 回车极速直存；`MOD_03` 跑团波动 SAN 血条 + 原地 `1D100` 检定；`MOD_04` AI 快捷召唤舱携问题参数直达聊天助手
- [x] **底部黑客交互终端 (`CyberTerminal`) & 零依赖音效引擎 (`CyberAudioEngine`)**：支持 `↑/↓` 历史、`Tab` 补全、打字机逐字输出与机械按键声；内置 `help` / `whoami` / `goto` 故障跃迁 / `matrix` 全屏代码雨 / `roll` 大成功&大失败全屏横幅 / `overdrive` / `sudo rm -rf /` 防火墙拦截倒计时彩蛋 / `clear`

### Sprint 10 · 成果展示 WORKS ARCHIVE（`feat/works`）
- [x] **数据层与安全媒体流水线**：新增 `works` / `work_assets` / `work_likes` / `work_views` 表与索引；基于 `stream/promises` 实现零缓冲落盘的 `application/octet-stream` 流式上传（分类型上限 + 64B/4KB 魔数白名单 + 拒绝 SVG/HTML/JS/可执行文件 + 自动剥离 JPEG EXIF / PNG `tEXt`/`iTXt`/`zTXt`/`eXIf` / WebP `EXIF`/`XMP`）；支持 `GET /media/works/:assetId/:slug?` 权限校验、HTTP `Range 206` 与附件 `Content-Disposition`；24h 孤儿文件与 30d 软删物理清理；软删接入 `/api/undo`
- [x] **成果展示视图与五类造物卡片网格**：顶栏公开导航「成果展示」与移动端 6-Tab 360px 适配；分类频道条（`--kind-color` 全变量映射 `NETRUNNER` / `OVERDRIVE` 双主题）、300ms 防抖 `#标签` 搜索与 URL query 刷新持久化；顶部最多 3 张精选 2×2 大卡 + 密集流网格 + `IntersectionObserver` 游标分页；5 类专属卡片（图像 `thumb` 优先、视频 400ms 桌面悬停静音预览、音频 `<canvas>` 波形与轻试听、3D 线框扫描、剧本确定性伪随机涂黑档案卡）及显式「AI 生成」标识徽章
- [x] **全屏检视舱 (`INSPECTION BAY`) 与 5 种按需懒加载查看器**：70% 舞台 + 30% 可折叠 `GEN LOG` 档案面板（≤900px 底部抽屉）、四角 HUD 准星与键盘 `←`/`→`/`Esc`/`I`/`F`；全站媒体互斥总线 + `fx.js` 环境音景淡出/恢复；自托管 Three.js (`three@0.169.0`，改写相对路径零 `importmap`) 实现 `ModelViewer`（实体/线框/OVERDRIVE 变色全息着色器/法线、截图、完整 WebGL 销毁）；`ImageViewer`（0.5x–8x 光标缩放 + 渐进加载 + AB 对比滑块）；`VideoViewer`（赛博控制条 + 原生兜底）；`AudioViewer`（大号可点击波形 + 频谱环 + 跨页不断音 HUD 迷你播放器）；`ScriptViewer`（安全 Markdown + 剧本增强 + 左侧目录 + 终端绿屏 + 「🎲 以此剧本开房」）
- [x] **站长三步式发布抽屉与零服务端预处理 (`works-processing.js`)**：560px 右侧滑出宽抽屉（拖放 / 点击 / `Ctrl+V`、XHR 进度条、取消与重试、多图合并/拆分）；原图直传 + Canvas 生成 WebP 缩略图/中图 + PNG A1111/ComfyUI 元数据自动预填；视频时间轴选帧；离屏 3D 统计与 1024×1024 实体/全息封面渲染；音频 1000 桶峰值提取；剧本统计与机密档案封面；卡片 `⋯` 管理菜单与精选大卡拖拽排序 (`PUT /api/works/reorder`)
- [x] **全站织入、备份清单与工程收尾**：主页方案 A「LATEST UPLOADS」横向胶片带、Ctrl+K `/works` 与作品检索、聊天助手「📜 存为剧本作品」与 `/status`/`/review week` 上下文注入、跑团「📜 归档为剧本作品」、灵感「🧬 发展为作品」双向胶囊、今日驾驶舱「本周造物」KPI、独立 OG 分享短链 `GET /w/:id`（零内联脚本 `meta refresh`）、3D 检视舱「深空轨道」音景联动、`createWorksArchiveManifest()` 作品 SHA-256 备份清单、开发环境 1000 条压测脚本 `scripts/seed-works.js` 与站长手册 `docs/WORKS_GUIDE.md`

### Sprint 11 · 跑团 AI KP 与多 NPC 扮演系统（`feat/trpg-ai-kp`）
- [x] **共享大模型服务与数据层迁移 (`src/utils/llm.js`, `src/db/init.js`)**：抽离 OpenAI 兼容文本调用与可选生图接口（`generateImageIfConfigured` + 魔数校验落盘与优雅降级），站长控制台 `llm` Tab 扩展可选生图参数加密存储；增量扩展 `trpg_rooms`（AI KP 开关/模式/风格/隐藏真相大纲/自动切幕/防共振暂停总开关/当前场景标题与背景图与音景）与 `trpg_logs`（`actor_kind`/`actor_npc_id`/`turn_id`/`meta_json`）；新增 `trpg_npcs` 与 `trpg_assets`（房间图片素材库，新房自动预置站内默认场景图）
- [x] **五层防共振多 AI 调度引擎 (`src/utils/trpgAi.js`)**：① 硬隔离铁律（非 `human` / `ooc` / 密语绝不入队，彻底阻断 AI↔AI 无限循环）；② 房间级串行锁、`AbortController` 真实中断、2000ms 人类连发防抖合并与 `finally` 必发 `busy:false`；③ 单回合至多 1 名自动 NPC 裁判与人类互聊静默检测（显式 `@点名` 跳过防抖与冷却精准唤醒首位）；④ 受控接力上限 `MAX_CHAIN_DEPTH = 2`（KP 可 `cue_npc_id` 抛球 1 名 NPC，NPC 硬终止）；⑤ 房间滑动窗口限流（10 次/分钟）与独立 `'trpg'` 配额降级
- [x] **AI KP 结构化动作执行与隐私隔离 (`src/routes/trpg.js`)**：支持公开/私密召唤 KP（私密召唤仅读取公开+本人密语并定向落库，绝不泄露给其他玩家或后续公开上下文）、单次最多 2 条线索入板、场景背景与音景切换、HP/SAN 变动强钳位 `[-30, +30]`、检定建议与幕次推进确认、无密钥/故障 LOCAL MODE 兜底；全套 NPC CRUD / 一键 AI 生成 3 名 NPC 及房间图片素材库 CRUD；非房主接口彻底隐藏 `ai_kp_outline` 与他人 NPC `secret_info`
- [x] **一屏三栏桌面改造与赛博主题适配 (`index.html`, `trpg.js`, `style.css`)**：顶栏新增「🤖 AI 接话开关」与房主「⚙ KP 设定」；中栏顶部升级为可折叠「场景视窗」（扫描线切换动画 + 音景联动 + 灯箱预览）；左栏扩展为 `角色 / NPC / 投票` 三 Tab；中栏集成 AI 推演脉冲条（支持 `⏹ 停止`）、`@` 点名自动补全浮层、`🎭 召唤 KP` 快捷弹窗、以及日志内嵌交互卡（新线索高亮定位、缩略图灯箱、一键 `🎲 立即检定`、房主采纳切幕）；全 CSS 变量适配 `NETRUNNER`/`OVERDRIVE`/`[data-fx="low"]` 与移动端 `390×844` ≥44px 触控
- [x] **端到端自动化回归与使用手册**：新增 `scripts/test-trpg-ai-anti-resonance.mjs` 与 `scripts/test-trpg-ai-regression.mjs` 接入 GitHub Actions Node 24 CI，实测通过防共振 5 场景（含 10 秒静默观察）、SSE/上下文隐私隔离、XSS 与非法 URL 拦截、乱码/500/无密钥降级与真实取消中断；新增使用指南 `docs/TRPG_AI_GUIDE.md`

### Sprint 12 · 霓虹游戏厅 NEON ARCADE（`feat/arcade`）
- [x] **隔离托管架构与数据层 (`src/db/init.js`, `src/utils/arcade.js`, `src/routes/arcade.js`)**：新增 `games` / `game_versions` / `game_scores` / `game_saves` / `game_plays` 五张表与索引；启动时自动扫描同步 `public/games/*/manifest.json`（跳过 `_` 目录）；挂载于静态中间件之前的隔离托管路由 `/play/:slug/:version/*`（专属严苛 CSP：`connect-src 'none'`、`form-action 'none'`、`frame-ancestors 'self'`、`X-Frame-Options: SAMEORIGIN`；路径穿越防护与扩展名白名单；线上版 `immutable` / 草稿 `draft-<48hex>` `no-store`）；内置静态体检引擎 `lintGameHtml`、去重游玩计数、娱乐榜单校验与限流、64KB 云存档及 `/api/undo` 软删撤销
- [x] **通信协议、零依赖 SDK 与两款样板机台 (`neon-game-sdk.js`, `arcade-bridge.js`)**：经典非 module 脚本 `window.NeonGame`（支持独立预览模式、自动注入 `--ng-*` CSS 变量、虚拟手柄合成键盘事件、`captureCover()`、`visibilitychange` 自动暂停与异常捕获）；宿主桥 `createGameBridge` 严格校验 `event.source === iframe.contentWindow`、64KB 大小上限、60 条/秒洪泛限流、双主题实时同步与 `destroy()` 清理；内置「SDK 自检台 (`sdk-test`，站长隐藏)」与完整 60fps 固定步长样板游戏「霓虹贪吃蛇 (`neon-snake`)」
- [x] **街机大厅与全屏游戏舱 (`arcade.js`, `index.html`, `style.css`)**：8-Tab 顶栏与 `360px` 移动端横向滑动 Tab 适配、深链 `#arcade/<slug>`；大厅含「继续游玩」4 机台横条、分类计数芯片、CRT 扫描线机台卡与站长 `⋯` 软删撤销菜单；全屏游戏舱（`sandbox="allow-scripts allow-pointer-lock"`，零 `allow-same-origin`）含开机加载动画与 10s 超时降级、双 `Esc` 暂停退出、300px 折叠侧栏（`<kbd>` 按键 + 全部/本周排行榜）、结算叠加面板（数字滚动/新纪录闪烁/访客提交/复制战绩）、多点触控虚拟手柄，打开时自动暂停主站粒子画布、HUD `rAF` 与环境音景，退出时完整释放
- [x] **站长「游戏仓库」与 AI 迭代闭环 (`arcade-studio.js`, `arcade-prompts.js`)**：640px 右侧宽抽屉（站长控制台 `🕹 游戏仓库` Tab 直达），覆盖「01 基本信息（Slug 实时查重、4 档可视化比例、动态按键编辑、一键生成新游戏提示词）→ 02 代码与版本（剪贴板/拖入 `.html`、体检报告与修复建议、版本历史、逐行 Diff、一键生成带源码与 warn 的修改提示词、回滚）→ 03 试玩与封面（迷你沙箱、实时开发者控制台、一键截封面、6 项发布前验收清单）」
- [x] **全站六项解耦联动、安全回归 CI 与开发手册**：番茄钟短休息弹出「☕ 休息 5 分钟 · 来一局？」直达最近机台 & 专注期摸鱼提醒条；Ctrl+K `/play` 与游戏全局检索；黑客终端 `goto arcade` 与 `insert coin` 随机开局彩蛋；主页方案 A「HIGH SCORE // 本周霓虹榜」横条（无数据自动隐藏）；聊天助手 `/status` 与上下文注入本周游戏局数/新纪录；成果展示页「🕹 互动游戏」快捷跳转带；站长备份 Tab 展示 `data/games/` 统计与 `README.md` PowerShell `robocopy` 同步示例；新增综合安全回归 `scripts/test-arcade.mjs` 接入 Node 24 CI 与完整开发手册 `docs/ARCADE_GUIDE.md`

### Sprint 13 · 霓虹游戏厅联机房间系统（`feat/arcade-multiplayer`）
- [x] **联机数据迁移与按座位隔离 SSE 房间中继 (`src/db/init.js`, `src/utils/arcade.js`, `src/routes/arcade-rooms.js`, `src/routes/arcade.js`)**：`games` 表增量迁移 6 个联机字段（`multiplayer_mode` / `min_players` / `max_players` / `recommended_players` / `fixed_players` / `allow_bot_fill`）并同步 `manifest.json`；新建 `arcade_rooms`、`arcade_room_seats`（同房单人唯一座位索引）、`arcade_room_events`（200 条环形裁剪）三张表；实现 `/api/arcade/rooms/*` 全套房间接口与按座位严格隐私隔离的 SSE 推送总线（20s 心跳、`Last-Event-ID`/`afterSeq` 补发过滤、4s 掉线宽限、60s 房主离线自动顺延、单座位 15 条/秒限流、超 6 小时无人在线死房 30 分钟周期清理），严守 `/play/*` 的 `connect-src 'none'` CSP 零放宽
- [x] **SDK v2、安全通信桥升级与内置联机样板 (`neon-game-sdk.js`, `arcade-bridge.js`, `sdk-test`, `neon-gomoku`)**：向后兼容升级 `neon-game-sdk.js` 至 v2（9.61 KB ≤ 11KB），新增 `NeonGame.room` 命名空间与单机/独立预览零异常兜底；`createGameBridge` 支持 `roomController` 转发（32KB 事件 / 128KB 快照体积校验）与白名单敏感字段剥离（零泄露 `userId`/`token`/`email`/`privateStates`）；升级 `sdk-test` 增加联机房间自检区，新增内置 1:1 联机样板机台 **霓虹五子棋 (`neon-gomoku`)**（支持单人 AI、2 人房主权威联机、Bot 补位、刷新恢复棋盘与再来一局换先）
- [x] **前端联机大厅、免注册邀请入座与站长双窗试玩 (`index.html`, `arcade.js`, `app.js`, `arcade-studio.js`, `arcade-prompts.js`, `style.css`)**：大厅新增「🔑 房间码加入」「🌐 开设联机房」幽灵按钮与「LIVE ROOMS // 正在等人的联机房」横条，机台卡展示联机人数徽章与双入口；建房弹窗按游戏动态渲染固定人数锁定条或 `min..max` 推荐芯片；全屏游戏舱支持 `/?arcadeRoom=<CODE>#arcade` 与 `#arcade/room/<CODE>` 深链、复用 `POST /api/auth/guest` 一键免注册入座、等待大厅座位遮罩、SSE 重连黄条快照恢复、联机结算与再来一局；站长仓库 Tab 1 增加联机配置与自动附带 `NeonGame.room` 规范的 AI 提示词，Tab 3 支持一键开启草稿私有双窗联机试玩房；全 CSS 变量适配 `NETRUNNER`/`OVERDRIVE`/`[data-fx="low"]` 与 `390×844` 移动端
- [x] **联机自动化回归、CI 接入与开发手册 (`scripts/test-arcade-multiplayer.mjs`, `.github/workflows/ci.yml`, `docs/ARCADE_GUIDE.md`)**：新增 Node 24 端到端联机测试覆盖人数约束/Bot 补位、3 人房斗地主级 SSE 与快照防偷看隔离、`afterSeq` 断线补发与房主顺延、权限/体积/速率限流与 CSP 红线，并接入 GitHub Actions CI；同步完善 `docs/ARCADE_GUIDE.md` 联机 SDK 指南与双窗调试教程

### Sprint 14 · 顶栏可扩展分组导航、开源软件推荐与注册用户聊天室（`feat/nav-oss-lounge`）
- [x] **顶栏 4 组可扩展赛博下拉导航与移动端半屏抽屉 (`index.html`, `app.js`, `homepageConfig.js`, `home/index.js`, `cmdk.js`, `style.css`)**：左侧精简为 `[LP] NEON // OS`（OVERDRIVE 切 `BLACKWALL`，移除 `.brand-sub` 改为悬浮提示）并保留毫秒级实时时钟（`≤1200px` 省毫秒留 `HH:MM:SS`，仅 `≤640px` 隐藏）；移除顶栏独立「今日驾驶舱」按钮，中间收敛为「主页 / 陈列 ▾ / 互动 ▾ / 工作台 🔒 ▾」4 组可扩展菜单（悬停 120ms 防误关 + 点击防冲突 + `Esc`/无障碍同步 + 父级当前子项短名高亮）；右侧交互音效开关整合入环境 HUD 面板，确保 `1024px–1920px` 零裁切零折行；移动端 `≤768px` 收敛为 4 个等宽大按钮 + 赛博底部半屏分组抽屉
- [x] **开源软件推荐 OPEN SOURCE RADAR (`src/db/init.js`, `src/utils/oss.js`, `src/routes/oss.js`, `public/js/modules/oss.js`, `markdown.js`, `health.js`, `chat.js`)**：幂等新建 `oss_projects` / `oss_likes` / `oss_views` 表与索引；公开分页/分类计数/语言/标签/防抖搜索与 URL query 同步、按天指纹去重浏览量与限赞、无配图赛博终端占位卡、详情检视弹窗（`#oss/<slug>` 深链 + 画廊缩略图与全屏灯箱 + 一键复制代码安全 Markdown）；站长 560px 管理抽屉支持严格防 SSRF 的 GitHub 一键抓取（锁定 `api.github.com`）、点击/拖放/`Ctrl+V` 图片上传（`validateAndSanitizeImageBuffer` 魔数校验与 EXIF 剥离）、软删除接入 `/api/undo` 5 秒撤销；联动 `Ctrl+K` 检索与聊天上下文摘要
- [x] **仅限正式注册用户的赛博聊天室 CYBER LOUNGE (`src/middleware/auth.js`, `src/db/init.js`, `src/utils/loungeGuard.js`, `src/routes/lounge.js`, `public/js/modules/lounge.js`, `index.html`, `app.js`)**：新增 `requireRegisteredUser` 中间件全接口拦截未登录（401）与 `is_guest=1` 游客（403）；新建 `lounge_messages` / `lounge_mutes` / `lounge_audit_logs` 三表；服务端审核引擎强制执行纯文本/零宽清洗/25+ 连续重复字拦截/危险伪协议拦截/最多 3 条安全 `http(s)` 链接、敏感词 `NFKC` + 去分隔符防绕过过滤（内置词库 + 站长热更新）与多层防刷屏（10s/3 条、60s/12 条、30s 重复拦截、累计 3 次触发 60s 自动冷却）；原生 SSE 实时推送在线名单/新消息/2 分钟本人撤回/站长删帖与禁言通知；前端实现未登录/游客门禁态、`1440×900` 一屏双栏桌面、移动端频道抽屉与站长控制台「🛡 聊天室风控」Tab
- [x] **自动化安全回归测试与 CI 接入 (`scripts/test-oss.mjs`, `scripts/test-lounge.mjs`, `.github/workflows/ci.yml`, `AGENTS.md`)**：新增独立临时库 Node 24 测试套件覆盖 OSS CRUD/搜索分页/SSRF/伪造 SVG/去重点赞/软删撤销/非管理员 403，以及聊天室 401/403 身份红线/纯文本安全链接/敏感词防绕过/防刷屏自动冷却/禁言解禁/真实 SSE 广播，并接入 GitHub Actions `verify` 任务

### Sprint 15 · 霓虹游戏厅 Steam 商店风格升级（`feat/arcade-steam-ui`）
- [x] **元数据结构升级、防重启覆盖与 20 款纯中文专属封面 (`src/db/init.js`, `src/utils/arcade.js`, `src/routes/arcade.js`, `arcade-studio.js`, `public/games/*`)**：`games` 表幂等新增 `subtitle_en`（英文副标）与 `admin_edited`（站长手工编辑保护标记），修复 `syncBuiltinGames()` 重启覆盖人工修改问题；`GET /api/arcade/games` 默认按 `popular`（最常玩）排序，新增 `latest` / `multiplayer` / `featured` / `name` 5 档排序及分组 `genre` / `tag` / `creator` / `playersMode` 筛选并附带 `controls`；站长仓库 Tab 1 支持编辑英文副标与创建者（含 `Gemini` / `Codex` / `Claude` / `站长原创` 快捷芯片）；全部 20 款内置游戏升级为纯中文主标题、`Gemini` 创建者、通俗大白话玩法简介、清晰中文标签与 20 张独一无二的 16:9 静态赛博 SVG 封面（零脚本、零外链、`/play/*` 白名单零放宽）
- [x] **Steam 商店风格游戏厅 UI 重构 (`index.html`, `arcade.js`, `style.css`, `scripts/test-arcade-steam.mjs`, `.github/workflows/ci.yml`)**：顶部新增 Top 5「最常玩精选」16:9 大横幅舞台（默认极简左下角标 + 悬停毛玻璃详情层 + 5 缩略图 6 秒自动轮播与悬停暂停 + 触屏常驻条）；中段升级为 5 档排序分栏 Tab + 玩法分类/人数/搜索紧凑筛选面板 + 可一键移除的 `#标签`/`创建者` 激活胶囊；主体升级为 `≥1140px` 经典的 66% 宽幅横向条目列表（184×104 封面、绝不截断纯中文名、全量可点标签与创建者、清爽元信息与操作列）+ 34% 粘性实时悬停预览面板（即时展示大封面、完整简介、`<kbd>` 快捷按键、榜单与一键开玩/联机）；`≤1139px` 单列行内摘要点击展开、`390×844` 移动端零横向滚动与 ≥44px 触控，全 CSS 变量兼容 `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]` 与 `prefers-reduced-motion`，新增 `scripts/test-arcade-steam.mjs` 接入 CI

### Sprint 15.x · 内容扩容、桌宠、画廊重构与旗舰主页（增量上线补录，提交号以 `git log` 为准）
- [x] **游戏厅 44 款扩容、全量体检 CI 与动态 15 分类（`48f3263`、`70781ad`、`8c78c74`、`7a8e1a8`、`3b810a5`、`76a387a`、`d25391f`、`9c4e90b`、`41e14a8`、`5bde25d`、`591ef0e`）**：分批上线 24 款新内置游戏（含黑市骗子吧、弹道霓虹、暗网代号、霓虹政变、光轮竞技场、脉冲圈地、等离子碰碰球、霓虹摩天塔、密码破译、神经牌组等，总数达 44 款），移除 `games.genre` 固定 8 类 `CHECK` 约束实现热迁移，新增游戏厅与开源推荐 Steam 风格分页，落地 `scripts/verify-arcade-games.mjs` 全量体检及 E2E 接入 CI，批量产出 16 款开源兵器库精选种子，并修复联机开局竞态、切窗暂停锁死与房主刷新恢复
- [x] **跑团 Steam 分屏剧场与 5 套原创剧本包（`9c4e90b`、`832ac60`、`3830b59`）**：内置 5 套经审核原创剧本杀/跑团剧本包（`scripts/seed-trpg-scripts.mjs` 一键幂等导入），重做跑团大厅为 Steam 分屏剧场与实况战局墙，支持服务端一键建房开桌
- [x] **NEON-NEKO 赛博黑猫桌面宠物（`5fa9c03`）**：新增可扩展桌宠架构 `public/js/modules/pet/`（14 套动作帧、台词气泡、粒子反馈、右键全站快捷入口与边缘收折胶囊）
- [x] **成果展示 Cyber Atelier Gallery 重构与 10 件样板作品（`5bde25d`、`f90d6e6`、`21aaef8`、`591ef0e`）**：将 `#works` 重构为美术馆五态差异化陈列（图像无边框画框 / 视频 16:9 放映卡 / 3D 全息蓝图舱 / 音频旋转黑胶 / 剧本机密卷宗）与服务端分页，上线 10 件跨模态样板造物（武士头盔、方尖碑、雨夜列车、HUD 片头、深空舰港、战术拓扑图等）并兼容生产旧表结构
- [x] **偏游戏旗舰主页改版与移动端底栏锁定（`3598fd3`、`95ab97e`）**：重构主页为偏游戏旗舰舰桥（左侧 8 套用户专属人物模板 HUD + 右侧主打街机舞台 + 精选造物/战神榜聚合），并死锁移动端 4 组底部 Tab 栏防溢出与上滑隐藏、精简首页去重

### Sprint 16A · 安全加固与运维兜底（`feat/security-hardening`）
- [x] **修复 `X-Forwarded-For` 伪造绕过限流与双层登录防护 (`src/config.js`, `src/server.js`, `src/utils/security.js`, `src/routes/auth.js`, `guestbook.js`, `oss.js`, `works.js`)**：新增可配置 `TRUST_PROXY`（默认 `false`，支持 `loopback` / 跳数 / 逗号分隔 IP 或 CIDR），全站统一收口 `getClientIp(req)` 消除 XFF 伪造绕过；登录叠加纯用户名维度失败锁（15 分钟失败 10 次锁 15 分钟，返回 429 与剩余等待秒数，成功登录清零）
- [x] **消除不安全默认凭据与密钥漂移 (`src/config.js`, `src/server.js`, `src/routes/auth.js`, `public/index.html`, `public/js/app.js`, `public/css/style.css`, `.gitignore`)**：未配 `SESSION_SECRET` 或仍为示例值时首次生成 32 字节随机密钥持久化至 `data/.session-secret`（`0o600`）并输出告警，避免部署掉线；启动与 `/api/auth/me` 实时检测默认管理员密码 `admin123456`，返回 `mustChangePassword` 并在前端顶栏下方呈现语义变量驱动的红色描边警示条（点击直达账号中心改密，改密后自动消失）；`.gitignore` 补全 `data/.session-secret`、`data/backups/`、`data/works/`、`data/games/` 与 `backups/`
- [x] **HTTPS 反代开关与 Caddy 指南 (`src/config.js`, `src/middleware/auth.js`, `src/server.js`, `docs/HTTPS_GUIDE.md`, `.env.example`, `AGENTS.md`)**：新增 `COOKIE_SECURE=1`（会话 Cookie 追加 `Secure`）与 `HSTS=1`（响应头追加 `Strict-Transport-Security: max-age=15552000`）；新增脱敏 Windows Caddy 反代与 SSE `flush_interval -1` 指南、安全组及 ICP 备案提醒
- [x] **异地备份拉取与可回滚部署 (`scripts/pull-backup.ps1`, `scripts/deploy.ps1`, `README.md`)**：新增 `scripts/pull-backup.ps1` 复用 `.env.deploy` 自动触发远端热备/作品清单、拉取至 `backups/<yyyy-MM-dd>/` 并用 `robocopy` 镜像同步媒体目录、保留 14 天并附 Windows 计划任务示例；升级 `scripts/deploy.ps1` 部署前归档最近 5 份 release、健康检查 10×2s 校验 `{"status":"ok"}`、失败自动回滚非 0 退出并新增 `-Rollback` 一键回滚模式
- [x] **专项安全回归与 CI 接入 (`scripts/test-security-hardening.mjs`, `.github/workflows/ci.yml`)**：新增 7 项自动化用例覆盖 `TRUST_PROXY` 解析、XFF 伪造防绕过、纯用户名失败锁、默认管理员密码标记切换、跨进程 `SESSION_SECRET` 持久化与 `COOKIE_SECURE`/`HSTS` 开关并接入 GitHub Actions CI

### Sprint 16B · 首屏性能优化（`feat/perf`）
- [x] **零依赖文本压缩与缓存版本号 (`src/middleware/compress.js`, `src/server.js`, `src/routes/arcade.js`, `public/js/api.js`)**：使用 `node:zlib` 对 `public/` 与 `/play/*` 文本静态资源提供 `br` 优先、`gzip` 降级压缩与 64 MB 内存 LRU 缓存，支持 `Vary: Accept-Encoding` / `ETag` / `304`，严格放行 `Range` 请求与二进制媒体且零放宽 `/play/*` 隔离 CSP；启动计算 `ASSET_VERSION`（`git rev-parse --short HEAD` 回退 `public/` 最大 mtime）并注入 `index.html`（`no-cache`）与前端 `assetUrl()`，带 `?v=` 的 CSS/JS 及 `/vendor/*`、`/images/*`、`/games/*/cover.svg` 启用一年 `immutable` 缓存
- [x] **静态请求零鉴权与路由级懒加载 (`src/server.js`, `public/js/app.js`, `public/css/style.css`)**：将 `attachUser` 收窄至 `/api`、`/media`、`/w`，所有静态资源与 SPA 兜底零触发 HMAC 与 SQLite 查询；`app.js` 移除 10 个非首屏业务模块的顶层静态 import，改为按需 `await import()`（Promise 缓存 + `?v=` 继承）、统一样式变量赛博骨架屏与「模块加载失败 · 重试」态，跨模块入口改为异步包装并支持导航悬停/聚焦后台预取
- [x] **低配设备自动降级、首屏骨架与图片瘦身巡检 (`public/js/modules/fx.js`, `home/index.js`, `home/CharacterHUD.js`, `home/FlagshipShowcase.js`, `public/index.html`, `scripts/optimize-images.mjs`)**：未手动设置特效时对低核/低内存/`saveData`/`prefers-reduced-motion` 设备默认 `data-fx="low"` 并在 HUD 提示可随时切换；顶栏时钟初始化立即写入真实时间，首页统计与里程碑计数器加载前展示骨架条而非 `0`；补齐非首屏 `<img>` 的 `loading="lazy" decoding="async"` 与宽高/比例约束，新增零依赖 `scripts/optimize-images.mjs` 输出 `>150 KB` 大图巡检报告
- [x] **性能自动化回归与体积实测 (`scripts/test-perf.mjs`, `.github/workflows/ci.yml`)**：新增 7 项端到端用例覆盖 `br`/`gzip`、304、`Range` 放行、SSE 无压缩直推、`immutable` 缓存、静态请求零触发 `attachUser` 及首屏首次传输体积降幅验证并接入 CI

### Sprint 17 · 全站 UI/UX 精细打磨（`feat/ui-polish`）
- [x] **桌宠 NEON-NEKO 智能避让、沉浸缩边与三身份文案 (`public/js/modules/pet/index.js`, `registry.js`, `public/css/style.css`)**：新增 ≤4 次/秒节流障碍避让引擎（自动避让 `[data-pet-avoid]` 及全部 `button`/`a`/`input`/`[role=button]`）；模态框、作品检视舱、游戏舱、跑团桌面与聊天室自动缩回屏幕边缘变 40px 半透明小头像，关闭后恢复；移动端 `≤768px` 默认最小化为底栏上方 40px 圆标；首次访问访客默认安静模式（仅悬停或主动互动说话）并新增右键「隐藏 24 小时」；按访客/登录成员/站长区分三类口吻（修正聊天室门禁提示与「眯一小会儿」错别字）
- [x] **首页、移动端 390×844 与数据体验打磨 (`src/routes/arcade.js`, `src/routes/guestbook.js`, `FlagshipShowcase.js`, `fx.js`, `app.js`, `style.css`)**：全部排行榜接口（战神榜 / 详情 / 分数榜）按 `COALESCE(user_id, nickname)` 去重仅取每人最佳一条；主打街机角标挪至右上角、箭头居外沿杜绝重叠；氛围音景画布按 `devicePixelRatio` + `ResizeObserver` 像素解耦零拉伸；首页「精选造物」视觉类作品优先；留言板新增站长可编辑「置顶寄语」（复用 `site_settings`）与空态引导；移动端底栏防遮挡页脚 `STATUS`、小按钮透明伪元素扩区 ≥44px、横向滚动条隐藏+左右渐隐遮罩+鼠标滚轮横向滚动
- [x] **作品 / OSS / 跑团 / 游戏舱与贪吃蛇打磨 (`works.js`, `arcade.js`, `trpg.js`, `ModelViewer.js`, `blackout-express.svg`, `neon-snake/index.html`, `style.css`)**：作品集 6 件精选自适应 3×2、缩略图底色占位淡入、工具徽章完整展示不截断、「每页」选择器不折行；OSS 语言下拉框限宽防挤行；跑团 1024px 保持双栏不掉档、5 张海报满行不出现 3+2、「零点黑匣」SVG 标题内收零裁剪；游戏舱按 `container-type: size` + 声明比例最大化舞台减少上下留白；贪吃蛇居中半透明遮罩卡片开局平滑淡出且不压蛇身；游戏厅加载文案 300ms 延迟防闪现
- [x] **自动化回归与三视口×三模式验收 (`scripts/test-ui-polish.mjs`, `.github/workflows/ci.yml`)**：新增回归测试验证桌宠文案、排行榜去重与留言板置顶寄语并接入 CI，在 `1440×900` / `1024×768` / `390×844` × `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]` 完成浏览器全量走查

### Sprint 18 · 玩家体系：成就、档案、每日周赛与通知中心（`feat/player-system`）
- [x] **阶段 1 · 成就持久化 (`src/db/init.js`, `src/utils/arcade.js`, `src/routes/arcade.js`, `arcade-bridge.js`, `arcade.js`, `arcade-studio.js`, `arcade-prompts.js`, 4 款内置游戏)**：幂等新建 `game_achievements` 表（唯一索引 `(game_id, user_id, ach_id)`）与 `games.achievements_json` 白名单列并遵守 `admin_edited` 保护；新增 `GET/POST /api/arcade/games/:slug/achievements`（白名单强校验并忽略客户端文案、每人每游戏 10 次/分钟限流、幂等 `already: true`、支持游客、全站解锁率、`hidden` 成就未解锁脱敏为 `???`）；前端实现首次解锁霓虹横幅动画、游戏舱侧栏「🏆 成就」Tab、工作室 Tab 1 白名单编辑器与 AI 提示词规范；为 `neon-snake`、`mine-flags`、`cyber-pinball`、`quantum-2048` 4 款内置游戏接入 5–6 项成就并通过 `--strict` 零警告校验
- [x] **阶段 2 · 玩家档案页 `#u/<username>` (`src/db/init.js`, `src/routes/players.js`, `src/routes/auth.js`, `src/routes/arcade.js`, `src/routes/arcade-rooms.js`, `public/js/modules/player.js`, `app.js`, `cmdk.js`, `lounge.js`, `FlagshipShowcase.js`)**：`users` 表幂等新增 `profile_public`（默认 1）；新增 `GET /api/players/:username`（仅返回公开字段，聚合总游玩局数/时长、最常玩 5 款游戏、各游戏最佳成绩、按游戏分组成就墙、按 `arcade_room_events` 结算统计联机胜场并无数据时省略、动态计算跨游戏徽章；关闭公开或游客账号对他人严格 404）与 `GET /api/players?q=` 检索；前端实现懒加载 `#u/<username>` 档案页、账号中心隐私开关、排行榜/聊天室/联机房间昵称直达档案及 `Ctrl+K` 玩家搜索
- [x] **阶段 3 · 每日挑战 / 周赛 (`src/db/init.js`, `src/utils/arcade.js`, `src/routes/arcade.js`, `neon-game-sdk.js`, `arcade-bridge.js`, `arcade.js`, `FlagshipShowcase.js`, 3 款单机游戏)**：`games` 表新增 `supports_daily`；实现 `GET /api/arcade/games/:slug/daily`（UTC+8 日期 + `HMAC(sessionSecret, slug + 日期)` 8 位十六进制种子）与 `GET /api/arcade/daily-challenge`（每日确定性轮换）；`POST /scores` 校验 `daily:YYYY-MM-DD` 必为当日且每人每天仅保留最佳一条，周赛榜 `weekly:YYYY-Www` 自动从同周每日成绩聚合；SDK 新增 `NeonGame.daily`（体积增量仅 +499 B，单机零异常）；游戏厅顶部新增「今日挑战」卡片，首页升级「本周周赛榜」；`neon-snake`、`quantum-2048`、`cyber-pinball` 3 款单机游戏接入 Mulberry32 确定性种子每日挑战并通过 `--strict` 校验
- [x] **阶段 4 · 站内通知中心与全量回归 (`src/db/init.js`, `src/utils/notifications.js`, `src/routes/notifications.js`, `guestbook.js`, `lounge.js`, `arcade.js`, `arcade-rooms.js`, `trpg.js`, `public/js/modules/notifications.js`, `scripts/test-player-system.mjs`, `.github/workflows/ci.yml`)**：新建 `notifications` 表（索引 `(user_id, read_at, id DESC)`，每用户自动保留最近 200 条）与 `GET /api/notifications/stream`（20s 心跳、单用户上限 3 条连接超限 429）、分页列表与已读接口；接入联机房间用户名邀请、留言站长回复、聊天室 `@昵称`、周榜第一被超越、跑团密语/定向线索/KP 点名与 `<5%` 稀有成就 6 大触发点（严守隐私铁律：密语与私密线索绝不泄露正文/标题）；前端实现顶栏头像未读红点（`99+`）、桌面下拉面板/移动端底部抽屉、`document.title` 未读前缀 `(N)` 与房间邀请表单；新增 24 项用例的 `scripts/test-player-system.mjs` 接入 CI

### Sprint 19 · 站长视角与增长：错误监控、无 IP 统计、花园/RSS/SEO 与账号自助（`feat/ops-growth`）
- [x] **阶段 1 · 前端错误上报 (`src/db/init.js`, `src/routes/telemetry.js`, `public/js/modules/telemetry.js`, `api.js`, `arcade-bridge.js`, `arcade.js`, `app.js`)**：新建 `client_errors` 表（按「消息 + 首行堆栈 + 来源」指纹累加计数，30 天未复发自动清理）；前端统一监听 `window.error`、`unhandledrejection`、`api()` 5xx/网络异常及游戏 iframe 转发异常（仅 `slug`/`version`/错误信息与前 2 KB 堆栈，零用户信息），60 秒同指纹去重、每页上限 20 条、`sendBeacon` 静默上报；后端 `POST /api/telemetry/error` 强制 JSON、按 IP 限流与字段截断
- [x] **阶段 2 · 自托管访问统计与站长数据看板 (`src/db/init.js`, `src/routes/telemetry.js`, `src/server.js`, `public/js/modules/telemetry.js`, `index.html`, `app.js`, `style.css`)**：新建 `page_views_daily(day, route, views, uniques)`（内存每日随机盐 `HMAC(盐, IP+UA)` 去重 UV，数据库零 IP/零指纹落库，60s 攒批 + 进程退出前刷盘）；站长控制台新增「📈 数据」Tab，原生 SVG 绘制近 30 天 PV/UV 双折线图，展示板块排行、游戏游玩 Top 10、作品浏览 Top 10、新注册用户数及可展开堆栈/一键标为已处理的前端错误 Top 10；`/api/health` 零暴露统计数据
- [x] **阶段 3 · 数字花园 + RSS + SEO 落地页 (`src/db/init.js`, `src/routes/sparks.js`, `src/routes/growth.js`, `public/favicon.svg`, `public/js/modules/garden.js`, `sparks.js`, `arcade.js`, `oss.js`, `index.html`, `app.js`)**：`sparks` 幂等追加 `is_public`，仅站长可从灵感卡片 `⋯` 菜单发布/撤回；新增顶栏「陈列 ▾ → 🌱 数字花园 (`#garden`)」时间流与标签云（沿用安全 Markdown）；实现 RSS 2.0 (`GET /feed.xml`，最近 30 条公开灵感/作品/游戏，全量 XML 实体转义)、自托管 SVG Favicon、首页完整 OG/Twitter/description 元标签、`/robots.txt`、动态 `/sitemap.xml`，以及零内联脚本的 `/g/:slug`（游戏）与 `/o/:slug`（OSS）OG 分享落地页并接入前端分享按钮
- [x] **阶段 4 · 账号自助与全量回归 (`src/routes/account.js`, `src/server.js`, `index.html`, `app.js`, `style.css`, `scripts/test-ops-growth.mjs`, `.github/workflows/ci.yml`, `AGENTS.md`)**：实现 `GET /api/account/export`（单 JSON 下载完整个人数据，严格排除密码哈希、加密 API 密钥与他人数据）、`POST /api/account/upgrade`（临时游客 `is_guest=1` 无损升级正式账号，保留全部战绩/存档/成就）与 `POST /api/account/delete`（站长禁止 403、二次确认+重输密码、改名 `deleted_<id>` / 「已注销用户」、个人数据软删、`token_version + 1` 吊销全部旧会话并匿名保留游戏成绩）；新增 18 项用例的 `scripts/test-ops-growth.mjs` 接入 CI

### Sprint 20 · PWA 与离线能力（`feat/pwa`）
- [x] **Web App Manifest 与自托管赛博图标 (`public/manifest.webmanifest`, `public/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `public/index.html`)**：配置完整 `manifest.webmanifest`（`short_name: NEON`、`display: standalone`、NETRUNNER 深空主题色、192/512/maskable 自托管 PNG 图标、3 项快捷方式与 `share_target` `/share`），首页接入 `manifest` 与 `apple-touch-icon`
- [x] **零依赖原生 Service Worker (`public/sw.js`, `src/middleware/compress.js`, `src/server.js`, `public/js/modules/pwa.js`)**：服务端为 `/sw.js` 注入 `ASSET_VERSION` 并返回 `Cache-Control: no-cache` + `Service-Worker-Allowed: /`（不经 `attachUser`）；外壳缓存随版本号迭代自动清理旧缓存；严格直连网络绝不缓存 `/api/*`、`/media/*`、SSE、`/w/`、`/g/`、`/o/`、`Range` 与 `/play/*/draft-*`；已发布单机游戏 `/play/<slug>/v<num>/*` 与 `/games/_sdk/*` 首次游玩后原样 `res.clone()` 缓存（零改写隔离 CSP）；导航离线回退 `index.html` 并展示「离线模式」横条；新版本由用户点击「NEON OS 有新版本 · 点击刷新」主动触发 `SKIP_WAITING`
- [x] **离线灵感队列与系统分享入口 (`src/db/init.js`, `src/routes/sparks.js`, `public/js/modules/spark-offline-queue.js`, `sparks.js`, `BentoCommandGrid.js`, `app.js`, `style.css`)**：`sparks` 表幂等新增 `client_id` 列与按用户维度部分唯一索引，支持 `POST /api/sparks` 幂等补交；「灵感一闪」与首页 `MOD_02` 断网写入自动进入原生 IndexedDB 队列并展示「待同步」/「重试」状态，`online` / `visibilitychange` / 登录后顺序自动同步；实现 `/share?title=&text=&url=` 系统分享入口，未登录暂存并引导登录、登录后弹出预填好的快速记灵感弹窗
- [x] **PWA 专项自动化测试与 CI 接入 (`scripts/test-pwa.mjs`, `.github/workflows/ci.yml`, `AGENTS.md`)**：新增 5 项测试校验 Manifest/PNG 图标、`/sw.js` 响应头与零鉴权、SW 源码静态安全规则、`/share` 零内联脚本与 `sparks.client_id` 幂等，并接入 CI

### Sprint 21 · 工程维护与可持续性（`chore/maintenance`）
- [x] **无损拆分超大 CSS (`public/css/base.css`, `public/css/modules/*.css`, `public/js/app.js`, `src/middleware/compress.js`, `public/sw.js`, `scripts/test-perf.mjs`)**：将 22,110 行（452.6 KB）单体 `style.css` 按原始层叠顺序无损拆分为 `base.css` + 13 个 `modules/*.css`（首屏仅同步加载 `base.css` + `home.css` + `pet.css` 约 153 KB），其余模块 CSS 接入路由懒加载器并在视图展示前加载完毕（零 FOUC），完整保留选择器优先级与三主题一致表现
- [x] **拆分视图 HTML 静态模板 (`public/index.html`, `public/views/*.html`, `public/js/app.js`, `src/middleware/compress.js`, `public/sw.js`)**：提取 11 个非首页视图模板与 4 个模块顶层浮层模板至 `public/views/`，`index.html` 从 3,541 行（203.1 KB）缩减至 1,053 行（59.4 KB，首屏 HTML 瘦身 71%），首次进入路由时按需 `fetch` 缓存并注入（动态数据渲染与 `escapeHtml` 逻辑零变更）
- [x] **四大超长 JS 模块目录化重构 (`public/js/modules/{oss,works-publish,trpg,arcade}/{state,render,api,events,index}.js`)**：按 `state / render / api / events / index` 无环结构拆分 `oss.js`、`works-publish.js`、`trpg.js`、`arcade.js`，原文件路径保留薄兼容 re-export 入口实现外部 `import` 零修改，同步升级 `test-arcade.mjs` 与 `test-trpg-ai-regression.mjs` 的全目录静态安全审计
- [x] **文档同步、CI 补漏与视觉巡检清单 (`AGENTS.md`, `docs/SPRINT_BOARD.md`, `README.md`, `.github/workflows/ci.yml`, `docs/VISUAL_QA_CHECKLIST.md`)**：补录 Sprint 15.x 增量迭代（含真实提交号），更新 `AGENTS.md` 模块地图与 `README.md` 环境变量/功能表；将遗漏的 `scripts/test-works-showcase.mjs`、`seed-trpg-scripts.mjs` 与 `public/sw.js` 语法检查补齐至 `.github/workflows/ci.yml` 并与 `AGENTS.md` 第 5 节 100% 对齐；新增零依赖发版前视觉走查规范 `docs/VISUAL_QA_CHECKLIST.md`

### Sprint 22 · 全量游戏成就/每日挑战、三款旗舰新游戏与 NEON FOUNDRY（F0 + F1）
- [x] **方案 1 · 40 款存量内置游戏补齐成就 + 每日挑战与 `--strict` 全量达标 (`public/games/*`)**：为全部 40 款存量未接入游戏（含补齐 `mine-flags` 每日挑战与修复 17 款缺少 `NeonGame.submitScore` / `--ng-primary` 缺口）定制 5–6 项可触发赛博成就（各含 1 个 `hidden: true` 彩蛋）与 Mulberry32 确定性种子每日挑战，连通 `#u/<username>` 奖杯墙与每日/周赛榜，全站 47 款内置游戏（46 公开 + 1 自检）均通过 `verify-arcade-games.mjs` 及逐款 `--strict` 零警告体检
- [x] **方案 2 · 3 款旗舰新游戏上线与主打街机舞台排序 (`public/games/{cyber-blood-poker,blackwall-spire,darknet-werewolf}/*`, `public/js/modules/arcade/{state,render}.js`)**：开发上线《赛博血契扑克》（2–6 人德州 + 黑客技能卡 + 严格手牌防偷看与掉线托管）、《黑墙爬塔》（3 层分支地图 + 24+ 卡牌 + 10+ 遗物构筑 + 每日独立存档槽冲榜）、《暗网卧底》（4–6 人赛博狼人杀 + Bot 补位 + 双狼密聊/审计员查验/旁观隔离），均配备 16:9 自包含 SVG 封面与 `--strict` 合规；更新 `computeFeaturedTop5` 按 `featured DESC, sort_order ASC` 优先并升级 `#arcadeFeaturedStage` 主打街机舞台展示，新增 `scripts/test-arcade-flagship.mjs` 回归接入 CI
- [x] **方案 6 · NEON FOUNDRY F0 底座 + F1 情报站落地 (`src/db/init.js`, `src/routes/{foundry,oss,growth,chat}.js`, `src/utils/{foundrySchemas,foundryPublishers,foundryOssPublisher,oss}.js`, `public/js/modules/admin-foundry.js`, `public/js/modules/garden.js`, `scripts/foundry/**`)**：
  - **F0 底座**：幂等新增 `foundry_drafts` 表与 `oss_projects.status` 草稿隔离列；实现 `/api/foundry/*`（`FOUNDRY_TOKEN` ≥32 字节开关守卫与未启用 404、512KB 体限制 413、SHA-256 `timingSafeEqual` 鉴权先于 60 次/分限流 429、9 种 `kind` Schema 与危险协议拦截、`dedupe_key` 幂等、驳回理由与修改字段 `/feedback` 回传、零泄密 `/context/:kind`）；站长控制台按需懒加载「🧪 AI 工坊」草稿箱，通过发布前强制过 `loungeGuard` 敏感词拦截
  - **F1 情报站 & 本机 Runner**：落地 `scripts/foundry/`（严格 Hub `free_only` 模式守卫、JSON 提取校验与 `followup` 返修、独立本地 Git 归档仓 `neon-foundry-data`、Windows 计划任务注册脚本）与 `intel` / `intel-weekly` 三段式流水线（GitHub/HN/arXiv/RSS 多源抓取、粗筛→精读→交叉挑错与 `quotes` 原文核查），打通 `#garden` 情报站筛选、`/intel` 聊天指令及 `oss_candidate` 草稿补图公开全链路；新增 `scripts/test-foundry.mjs` 回归接入 CI 并同步更新 `.gitignore`、`deploy.ps1`、`AGENTS.md` 与 `SPRINT_BOARD.md`

### Sprint 23 · 跑团剧本宇宙、Cyber Atelier 跨模态策展季与 NEON-NEKO 桌宠多伙伴进化
- [x] **方案 3 · 跑团/剧本杀 6 套原创长篇剧本包扩容 (`scripts/trpg-seed-data/*.json`, `public/images/trpg/*.svg`, `scripts/seed-trpg-scripts.mjs`, `scripts/test-trpg-scripts.mjs`)**：新增《白雾断网》《九号时间环》《朱砂伶人》（3 套剧本杀）与《深渊七号井》《霓虹冥婚》《泰坦号叛乱》（3 套跑团），全站精选剧场扩容至 **11 套（5 剧本杀 + 6 跑团，44 名 AI NPC 零重名）**，均配 5 幕推进、8 条分幕线索、`1 auto + 3 mention` 防共振配置、`<16 KB` `gen_meta` 与定制 16:9 赛博电影感零脚本 SVG 海报，并通过防剧透与一键开房回归校验
- [x] **方案 4 · Cyber Atelier 跨模态数字策展季 (`scripts/works-seed-data/*`, `scripts/seed-works-showcase.mjs`, `scripts/test-works-showcase.mjs`)**：新增 13 件跨模态展品（4 件程序化 PBR 3D 雕塑 `.glb` + 2×2 SSAA Bloom 封面、5 首零依赖多轨合成赛博黑胶音乐 `.wav` + 128 桶真实波形 `waveform_json` + 1024×1024 黑胶封面、3 幅 Nano Banana 概念原画 + 1 幅 1920×1080 HDR 算法巨构海报《黑墙巨门》），使美术馆样板库扩容至 **23 件全五模态完整陈列**（7 模型 / 5 音频 / 3 视频 / 8 图像 + 11 剧本），通过双跑幂等与 HTTP `/media/works` 200 / Range 206 流式校验
- [x] **方案 5 · `NEON-NEKO` 桌宠多伙伴、羁绊养成与激光点互动彩蛋 (`public/js/modules/pet/{svg,registry,index}.js`, `public/css/modules/pet.css`, `arcade-bridge.js`, `todos.js`, `sparks.js`, `scripts/test-pet-companion.mjs`)**：扩展至 5 位可切换赛博伙伴（赛博黑猫 / 全息柴犬 / 悬浮战术无人机 / 像素故障幽灵 / 机械红熊猫）、10 级羁绊称号体系与 4 款随等级解锁配饰（护目镜 / 光环 / 皇冠 / 过载光翼）、每日签到与算力零食投喂、全站成就/番茄钟/待办/灵感实时联动 `neon:pet-reward` 掉落与 15 秒实时追逐激光点互动小游戏，保持 Sprint 17 避让/缩边/双主题/390px 移动适配，新增 `scripts/test-pet-companion.mjs` 接入 CI

### Sprint 24 · 独立模块「📼 复古卡带馆 // NEON RETRO」（开源免费卡带架 + FC/NES WebRTC P2P 双人联机）
- [x] **纯内存复古房间与 WebRTC 定向信令底座 (`src/config.js`, `src/routes/arcade-retro.js`, `src/routes/arcade.js`, `src/utils/arcade.js`, `src/routes/telemetry.js`)**：新增 `/api/arcade/retro/*`（建房/入座/离房/元信息/SSE 定向信令流/40次每秒限流与 16KB 载荷校验/断线宽限清理）及 `/ice-config`（内置国内优先 STUN 并支持 Coturn `RETRO_TURN_SECRET` 6 小时动态 HMAC-SHA1 凭证），新增游戏保留 slug 防冲突（`retro`/`room`）与 `retro` PV 统计路由，零新增 npm 依赖、零表结构污染、零放宽主站与 `/play/*` CSP
- [x] **自托管模拟核心、10 款核验开源卡带架与原创测试卡 (`public/vendor/jsnes/*`, `public/vendor/retro-roms/{catalog.json,CREDITS.md,*.nes,covers/*.png}`)**：自托管 Apache-2.0 纯 JS `jsnes` v3.1.0 单文件 ESM（支持 21 种主流 Mapper，无 `eval`/无 WASM）；甄选并逐一完成许可证核验与真机跑帧测试的 **10 款开源自制 NES 作品**（`RHDE: 家具大作战`、`Thwaite: 像素导弹防空`、`记忆配对室`、`松鼠诺瓦大冒险`、`钢铁要塞 3D (NFPS)`、`Annalog: 逻辑遗迹`、`赛博过山车`、`极速下坠`、`像素疾跑者`、`双龙奇兵`）+ 本站原创 24 KB《霓虹乒乓 2P》，全套配齐 512×480 实机像素封面与 `CREDITS.md` 许可溯源清单
- [x] **独立一级模块 `#retro` 复古卡带馆与 WebRTC 双通道联机舱 (`public/index.html`, `public/views/retro.html`, `retro-overlays.html`, `public/css/modules/retro.css`, `public/js/modules/retro/*`, `public/js/app.js`, `cmdk.js`)**：接入顶栏「互动 ▾ → 📼 复古卡带馆」与 `Ctrl+K` 命令面板（保留 `#arcade/retro` 自动兼容）；复刻 Steam 双栏游戏库风格，支持玩法/协议筛选、搜索、右侧实时悬停详情与醒目「📜 开源来源与许可溯源」外链卡片、一键单机插卡或一键插卡开 2P 联机房、自备 `.nes` 空卡槽拖放；全屏联机舱支持 60Hz 固定步长模拟、2×/3× 最近邻像素推流画布、`AudioWorklet` / `ScriptProcessorNode` 纯 HTTP 自动降级音频、2P 不可靠 UDP 5 字节位掩码通道 + 50ms 心跳 + 500ms 卡键清零、免注册游客一键开房/入座、一键互换 1P/2P、4 槽即时存档、自定义改键/Turbo/手柄/虚拟手柄与链路诊断面板
- [x] **端到端专项测试与运维手册 (`scripts/test-arcade-retro.mjs`, `docs/ARCADE_RETRO_GUIDE.md`, `.github/workflows/ci.yml`, `AGENTS.md`)**：新增 6 大类自动化端到端测试（含 11 张卡带全量真机 45 帧兼容与溯源字段校验、SSE 信令隔离、Coturn HMAC 校验、频控/413）接入 CI，附带 Coturn TURN 自建配置模板与 Phase 2 扩展规范
- [x] **Phase 2 进阶扩展 · FC 确定性帧同步（Lockstep）与街机 Neo Geo WASM 引擎 (`public/vendor/fbneo/*`, `public/js/modules/retro/{lockstep,neogeo-engine,nes-engine,rtc-transport,lobby,ui,index}.js`, `src/routes/arcade-retro.js`, `src/server.js`, `scripts/test-arcade-retro.mjs`)**：
  - **FC 帧同步引擎（~4 KB/s 无损联机）**：新增 `RetroLockstepSession`（`0x02` 4 帧冗余 UDP 协议、可调 `2/3/4/6` 帧输入缓冲、站内开源卡带凭 `catalogId` 自动同卡拉取、180 帧 WRAM+CPU FNV-1a 校验漂移检测与 `gzip` 分片状态快照自动纠偏），支持大厅与舱内随时在 `📺 推流` 与 `⚡ 帧同步` 之间切换
  - **街机 Neo Geo（FBNeo 单线程 WASM）**：自托管 `@mantou/fbneo` v0.0.4 单线程核心（零 `SharedArrayBuffer`/零 `Atomics`/零 `eval`，纯 HTTP 与 HTTPS 通用），主站 CSP 精准放开 `'wasm-unsafe-eval'`（`/play/*` 零放宽）；新增 `FbNeoAdapter`（44.1kHz 立体声、2×/3× 像素推流、4 槽存档、`COIN / START / A / B / C / D` 街机手柄）、`IndexedDB` 本地 `neogeo.zip` BIOS 缓存与多文件 `.zip` 一键拖入，支持《合金弹头》《拳皇》等 Neo Geo 街机 ROM 异地双打；补充 3 项 Phase 2 自动化端到端测试（多机种/双同步后端校验、双 `jsnes` 帧同步确定性与人为漂移 gzip 自动拉齐、FBNeo WASM 真机编译实例化与 `mslug` 驱动探针）
- [x] **Phase 2.5 · FC 3–4 人 Four Score 星型联机与开源多人卡带扩容 (`public/vendor/retro-roms/*`, `public/js/modules/retro/*`, `src/routes/arcade-retro.js`, `scripts/test-arcade-retro.mjs`)**：
  - **标准 NES Four Score 4P 协议与星型 1 对多 WebRTC**：为 `JsNesAdapter` 补齐 24-bit Four Score 移位寄存器协议（`$4016` 1P+3P+`0x10`、`$4017` 2P+4P+`0x20`）及 4 端口输入；升级后端房间支持 `maxPlayers: 2 | 4` 与 `fourScore` 标记、独立座位掉线宽限回收及 4 座位定向信令隔离；前端升级为 `1 Host ↔ 3 Peers` 星型并发推流拓扑与 4 座位舱内管理 UI
  - **开源多人卡带架扩容至 17 款（15 开源 + 2 原创，含 10 款多人 / 3 款 4P）**：新增 5 款经许可证核验与真机实测的开源多人卡带（`Super Tilt Bro.` WTFPL v2 平台格斗、`DABG` Zlib 4P 四人泡泡龙、`Zap Ruder` 2P 空气曲棍球、`NES Pong` BSD-3-Clause、`Allpads 4P` Zlib 四手柄验机台）+ 本站原创 24 KB 6502 汇编 4P 卡带《霓虹四方乒乓 4P》，新增大厅「🔥 3–4P 四人联机」筛选与一键开 4P 房，并新增 Test 10 覆盖 4P 建房/满员 409/跨座位信令严密隔离与 `DABG`/`霓虹四方乒乓 4P` 真机四手柄驱动验收

### Sprint 25A · 独立一级模块「🏛 巨构实验室 // MEGASTRUCTURE」（`feat/megastructure-core`）
- [x] **全站导航、懒加载路由、命令面板、桌宠避让与遥测接入 (`public/index.html`, `public/js/app.js`, `cmdk.js`, `pet/{index,registry}.js`, `src/routes/telemetry.js`)**：在顶栏「陈列 ▾」末尾接入「🏛 巨构实验室 (`#mega`)」，支持 `#mega/<sceneId>` 深链与 `#megastructure` 别名归整跳转；离开路由自动调用 `leaveMegaIfLoaded()` 销毁 WebGL 并复原粒子与桌宠状态；`Ctrl+K` 新增直达入口与 `/mega` 注册表检索；桌宠进入全屏沉浸舱自动缩边避让并补充 `mega` 三身份文案；`POST /api/telemetry/pv` 白名单放行 `mega` 与 `mega/<sceneId>`
- [x] **巨构大厅与全屏沉浸舱骨架 (`public/views/mega.html`, `mega-overlays.html`, `public/css/modules/mega.css`)**：大厅零常驻重型 WebGL，包含环境 WebGL2/WebGL1/降级态实时探测芯片、唯一实心主 CTA「⚡ 启动主推巨构」、Featured Bay 主推横幅、状态/标签筛选条与 5 座巨构序列矩阵（1 已上线 + 4 蓝图槽位）；全屏沉浸舱（100vw × 100dvh）配备四角极简 HUD、可折叠 4Hz 遥测芯片、三档画质切换、暂停/复位/PNG 截图/`H` 纯净模式/全屏及 `≤900px` 自动转底部的玻璃态参数抽屉；`mega.css` 100% 语义 CSS 变量零硬编码主色调，完整适配 `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]` / `prefers-reduced-motion` 与 `390×844` 移动端 ≥44px 触控
- [x] **插槽式 WebGL 引擎底座与首个验证原型 (`public/js/modules/mega/{registry,engine,hud,ui,index}.js`, `public/js/modules/mega/scenes/iso-console.js`)**：基于自托管 `three@0.169.0` 实现 `MegaHostEngine`（单 `WebGLRenderer`、高≤2/中≤1.5/低1 DPR 钳位、即时帧 PNG 截图、统一 `rAF` 与 `document.hidden` 休眠、主题 `MutationObserver` 色板解析、零麦克风权限 `fx.js` / 本地离线音频桥接预留、`disposeObject3D` 递归释放与上下文丢失赛博降级卡）；落地首个原型 `01 · 等距赛博控制台 (iso-console)`（正交等距相机 + `OrbitControls` 三档预设、程序化分层控制台与发光等距地基网格、悬浮多面体晶核、3 层自定义 GLSL 扫描光效 3D 霓虹指标环、脉冲数据光柱与自适应微粒、`#megaSceneOverlaySlot` 站点实时脉冲玻璃卡片与 5 项声明式调校控件）
- [x] **开发手册、自动化回归与三视口实机验收 (`docs/MEGASTRUCTURE_GUIDE.md`, `scripts/test-mega.mjs`, `.github/workflows/ci.yml`, `AGENTS.md`)**：输出插件接口协议与「3 步新增巨构场景」指南；新增 `scripts/test-mega.mjs` 覆盖安全红线/零硬编码主题色/注册表协议/`/api/telemetry/pv` 并接入 CI，完成 `1440×900` / `1024×768` / `390×844` × `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]` 全量浏览器验收


