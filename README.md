# NEON // 赛博朋克个人空间（全栈版）

基于 **Node.js 24 + Express + 原生 SQLite (`node:sqlite`)** 构建的赛博朋克风格个人全栈网站，低内存稳定运行在 `9000` 端口。

## 核心板块与功能

1. **完整用户系统**
   - 注册、登录、登出、个人资料与霓虹头像色自定义、密码修改
   - 区分站长 (`admin`) 与普通用户 (`user`) 权限，个人数据按账号独立持久化
2. **个人主页（神经中控台 + 最新造物胶片带 + 精选影像画廊 + 访客留言板）**
   - `NETRUNNER` / `OVERDRIVE` 双主题切换、3D 赛博空间背景、角色义体 HUD、四大模块 Bento 实时数据舱与黑客交互终端
   - 最新公开造物横向胶片带、电影级精选照片轮播与访客留言板
3. **成果展示 (`#works` / 分享短链 `/w/:id`)**
   - 展示 AI 生成与原创的 5 类造物：**图像、视频、3D 模型（自托管 Three.js）、音频、剧本文字**
   - 站长专属三步式发布抽屉（流式进度上传、自动提取 A1111/ComfyUI 参数、视频挑帧、离屏 3D 统计与封面、音频 1000 桶波形、剧本机密封面），详见 [docs/WORKS_GUIDE.md](docs/WORKS_GUIDE.md)
4. **日常待办 (`#todos`)**
   - 优先级矩阵（`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`）、分类、截止时间、状态筛选与霓虹完成充能条
5. **聊天助手 (`#chat`)**
   - 多会话持久化记录，自动注入待办、灵感、跑团与成果展示实时上下文
   - 开箱即用内置赛博指令：`/todo` 建待办、`/spark` 记灵感、`/review week` 周报、`/roll 1d100` 掷骰、`/status` 态势简报
   - 站长在「系统配置 -> AI 聊天模型 API」中填入任意 OpenAI 兼容接口与 Key 后可无缝接入大模型
6. **灵感一闪 (`#sparks`)**
   - 极速捕捉（`Ctrl+Enter` 秒存）、霓虹色标、标签过滤、关键词搜索、置顶、一键转待办与**发展为成果造物**
7. **剧本杀 / 跑团 (`#trpg`)**
   - 剧本大厅与自由开房（支持从成果剧本一键开房）、角色卡（含仅自己可见的秘密底牌）、公开/私密线索板
   - 原生 SSE 实时推演流、后端真随机防作弊掷骰器，以及一键将复盘战报归档为剧本作品
8. **霓虹游戏厅 (`#arcade` / 深链 `#arcade/<slug>`)**
   - 零依赖隔离沙箱宿主框架（`<iframe sandbox="allow-scripts allow-pointer-lock">` + 专属 `/play/:slug/:version/*` CSP 响应头，严禁 `allow-same-origin`）
   - 内置 `neon-game-sdk.js` 通信桥、街机机台大厅、全屏游戏舱、娱乐排行榜、多点触控虚拟手柄，以及站长「游戏仓库」抽屉（粘贴单文件 HTML → 静态体检 → 沙箱试玩 → 截封面 → 发布/Diff/回滚 + 一键生成 Gemini 提示词），详见 [docs/ARCADE_GUIDE.md](docs/ARCADE_GUIDE.md)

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
