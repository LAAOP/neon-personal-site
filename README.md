# NEON // 赛博朋克个人空间（全栈版）

基于 **Node.js 24 + Express + 原生 SQLite (`node:sqlite`)** 构建的赛博朋克风格个人全栈网站，低内存稳定运行在 `9000` 端口。

## 核心板块与功能

1. **完整用户系统与账号自助**
   - 注册、登录、临时游客一键入座、个人资料/霓虹头像色自定义、改密（含默认管理员密码安全警示条）
   - 账号自助：一键导出个人全量 JSON 数据（严格脱敏）、临时游客无损升级正式账号（保留全部战绩/存档/成就）、二次确认注销账号（软删个人数据、匿名保留成绩并吊销旧会话）
2. **个人主页（偏游戏旗舰舰桥 + 8 模板人物面板 + 留言板）**
   - `NETRUNNER` / `OVERDRIVE` 双主题切换 + 低配设备自动降级 `[data-fx="low"]`、3D 赛博空间背景、8 套用户专属人物模板 HUD、主打街机舞台、精选造物/本周周赛榜、氛围音景画布、黑客交互终端与置顶寄语留言板
   - 可扩展赛博黑猫桌宠 **NEON-NEKO**（智能避让、模态/游戏舱缩边、三身份文案、隐藏 24 小时）
3. **成果展示 (`#works` / OG 短链 `/w/:id`)**
   - Cyber Atelier Gallery 五态差异化陈列：**图像、视频、3D 模型（自托管 Three.js）、音频、剧本文字** + 服务端分页与全屏检视舱
   - 站长专属三步式发布抽屉（流式进度上传、自动提取 A1111/ComfyUI 参数、视频挑帧、离屏 3D 封面、音频波形、剧本机密封面），详见 [docs/WORKS_GUIDE.md](docs/WORKS_GUIDE.md)
4. **开源软件推荐 (`#oss` / OG 短链 `/o/:slug`) & 数字花园 (`#garden` / RSS `/feed.xml`)**
   - Steam 商店风格开源项目推荐（内置 16 款精选种子、防 SSRF GitHub 元数据抓取、截图画廊与安全 Markdown）
   - 数字花园公开站长精选灵感时间流与标签云，支持 RSS 2.0 (`/feed.xml`)、`robots.txt` 与动态 `sitemap.xml`
5. **日常待办 (`#todos`) & 灵感一闪 (`#sparks`)**
   - 待办三栏工作台、优先级矩阵、拖拽看板与番茄钟；灵感 12 周热力图、标签树、双向转待办/发展为作品
   - 原生 IndexedDB 离线灵感队列 + `client_id` 后端幂等补交，断网写作联网自动同步
6. **聊天助手 (`#chat`) & 赛博聊天室 (`#lounge`)**
   - AI 助手支持 SSE 流式对话、站内上下文注入与斜杠指令（`/todo` `/spark` `/review` `/newroom` `/roll` `/status`）
   - 赛博聊天室仅限正式注册用户接入，支持三频道原生 SSE、纯文本安全链接、敏感词防绕过与多层防刷屏风控
7. **剧本杀 / 跑团 (`#trpg`)**
   - Steam 分屏剧场大厅（内置 5 套原创剧本包一键开房）+ 1440×900 一屏三栏桌面、原生 SSE 实时推演流、AI KP 随时召唤与多 AI NPC 五层防共振调度器，详见 [docs/TRPG_AI_GUIDE.md](docs/TRPG_AI_GUIDE.md)
8. **霓虹游戏厅 (`#arcade` / OG 短链 `/g/:slug`)、玩家档案 (`#u/<username>`) 与通知中心**
   - 44 款内置单机/联机游戏、Steam 商店风大厅、隔离沙箱游戏舱（`sandbox="allow-scripts allow-pointer-lock"` + 专属 `/play/*` CSP）
   - 支持 2–6 人按座位隐私隔离 SSE 联机房、成就持久化、每日确定性种子挑战/周赛榜、玩家公开档案/成就墙/动态徽章，以及 6 大触发点站内通知中心，详见 [docs/ARCADE_GUIDE.md](docs/ARCADE_GUIDE.md)
9. **运维观测、首屏性能与 PWA 离线能力**
   - 零依赖 `br/gzip` LRU 压缩、静态资源零鉴权、CSS/HTML/JS 路由级按需懒加载；前端错误指纹上报与无 Cookie/无 IP 落库 PV/UV 站长「📈 数据」看板
   - 原生 Service Worker（外壳缓存 + 已玩单机游戏离线游玩 + 新版本用户自主刷新）、Web App Manifest 与 `/share` 系统分享快速记灵感入口

## 环境变量配置（`.env`）

复制 `.env.example` 为 `.env` 后按部署场景配置：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 服务监听地址；直连暴露端口用 `0.0.0.0`，接入本机 Caddy/Nginx 反代后建议改为 `127.0.0.1` |
| `PORT` | `9000` | HTTP 监听端口 |
| `TRUST_PROXY` | `false` | Express `trust proxy` 设置；**直连暴露端口时必须为 `false`** 防 XFF 伪造绕过限流；接本机反代后设为 `loopback`（也支持跳数或逗号分隔 IP/CIDR） |
| `COOKIE_SECURE` | `0` | 设为 `1` 时会话 Cookie 追加 `Secure`（仅在启用 HTTPS 反代后开启） |
| `HSTS` | `0` | 设为 `1` 时响应头追加 `Strict-Transport-Security: max-age=15552000`（仅 HTTPS 启用后开启） |
| `DB_PATH` | `./data/site.db` | SQLite WAL 数据库文件路径（测试请使用独立临时路径） |
| `SESSION_SECRET` | 自动持久化 | 会话签名密钥；未配或仍为示例值时首次启动会持久化随机密钥至 `data/.session-secret`（建议显式配置 64 位随机串） |
| `ADMIN_USER` | `admin` | 首次初始化创建的站长用户名 |
| `ADMIN_PASSWORD` | `admin123456` | 首次初始化站长密码；使用默认密码时控制台与顶栏均会发出高危警示，请登录后立即修改 |

## 备份与异地同步说明

- 系统每日自动在 `data/backups/` 生成 SQLite 一致性快照（`VACUUM INTO`，保留最近 7 份）与作品文件完整性清单 `works-manifest-*.json`（包含每个文件的相对路径、字节数与 `sha256`）。
- **重要**：数据库备份**不包含** `data/works/`、`data/games/`（站长粘贴发布的各版本单文件游戏源码）与 `data/uploads/` 下的静态文件，请务必定期将这些目录与 `data/backups/` 同步至异地磁盘或对象存储。在站长控制台「🛡 运维与备份」Tab 中可实时查看 `data/works/` 与 `data/games/` 的总大小和文件数。

### 一键异地拉取备份与 Windows 计划任务（推荐）

项目提供 `scripts/pull-backup.ps1`（复用本地 `.env.deploy` 配置），通过 SSH/SCP 自动在远端触发一次一致性 SQLite 热备与作品清单生成、拉取到本机 `backups/<yyyy-MM-dd>/`、用 `robocopy` 镜像同步 `data/works` / `data/uploads` / `data/games` 至 `backups/_mirror/`，并自动只保留最近 14 天的日期快照：

```powershell
# 手动执行一次异地备份拉取
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pull-backup.ps1
```

**注册为本机 Windows 计划任务（每天凌晨 03:30 自动拉取异地备份）**：

```powershell
$projectDir = (Resolve-Path .).Path
$scriptPath = Join-Path $projectDir 'scripts\pull-backup.ps1'

# 方式 A：使用 schtasks 一键创建每日定时任务
schtasks /Create /TN "personal-site-daily-backup" /SC DAILY /ST 03:30 /F /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""

# 方式 B：使用 PowerShell Register-ScheduledTask（支持唤醒/失败重试与工作目录设置）
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`"" -WorkingDirectory $projectDir
$trigger = New-ScheduledTaskTrigger -Daily -At 3:30am
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName 'personal-site-daily-backup' -Action $action -Trigger $trigger -Settings $settings -Force
```

### Windows PowerShell 异地同步示例

**方式一：使用系统内置 `robocopy` 镜像到异地磁盘 / SMB 共享盘**

```powershell
# 1. 同步作品媒体目录（排除上传临时目录 .tmp）
$srcWorks = "C:\agents\work\personal-site\data\works"
$dstWorks = "D:\Backups\personal-site\works"
robocopy $srcWorks $dstWorks /MIR /XD ".tmp" /R:3 /W:5 /MT:4 /NP /LOG+:"D:\Backups\personal-site\works-sync.log"

# 2. 同步站长上传的游戏源码版本库（data/games/）
$srcGames = "C:\agents\work\personal-site\data\games"
$dstGames = "D:\Backups\personal-site\games"
robocopy $srcGames $dstGames /MIR /XD ".tmp" /R:3 /W:5 /MT:4 /NP /LOG+:"D:\Backups\personal-site\games-sync.log"

# 3. 同步数据库与完整性清单备份
$srcDb = "C:\agents\work\personal-site\data\backups"
$dstDb = "D:\Backups\personal-site\backups"
robocopy $srcDb $dstDb /MIR /R:3 /W:5 /NP
```

**方式二：使用 `rclone` 同步至对象存储（S3 / OSS / COS / WebDAV / OneDrive）**

```powershell
# 假设已在 rclone 中配置名为 remote-backup 的远端存储
rclone sync "C:\agents\work\personal-site\data\works" "remote-backup:personal-site/works" --exclude ".tmp/**" --transfers 4 --checkers 8 --fast-list
rclone sync "C:\agents\work\personal-site\data\games" "remote-backup:personal-site/games" --exclude ".tmp/**" --transfers 4 --checkers 8 --fast-list
rclone sync "C:\agents\work\personal-site\data\backups" "remote-backup:personal-site/backups"
```

## 服务器部署与敏捷协作

- **远程路径**：`C:\agents\work\personal-site`
- **监听端口**：`9000`
- **计划任务**：`agent-personal-site`
- **敏捷迭代看板**：见 [docs/SPRINT_BOARD.md](docs/SPRINT_BOARD.md)
- **发版前视觉巡检清单**：见 [docs/VISUAL_QA_CHECKLIST.md](docs/VISUAL_QA_CHECKLIST.md)
- **HTTPS 反代接入指南**：见 [docs/HTTPS_GUIDE.md](docs/HTTPS_GUIDE.md)
- **一键部署与回滚步骤**：
  1. 复制 `.env.deploy.example` 为 `.env.deploy` 并填写真实服务器 SSH 配置（`.env.deploy` 已被 `.gitignore` 忽略，不会进入 Git 仓库）。
  2. 执行部署（自动归档最近 5 份历史 release，健康检查 10×2s 失败自动回滚）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1
```

  3. 手动一键回滚到最近一份历史 release：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1 -Rollback
```
