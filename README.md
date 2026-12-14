# NEON // 赛博朋克个人空间（全栈版）

基于 **Node.js 24 + Express + 原生 SQLite (`node:sqlite`)** 构建的赛博朋克风格个人全栈网站，低内存稳定运行在 `9000` 端口。

## 核心板块与功能

1. **完整用户系统**
   - 注册、登录、登出、个人资料与霓虹头像色自定义、密码修改
   - 区分站长 (`admin`) 与普通用户 (`user`) 权限，个人数据按账号独立持久化
2. **个人主页（首屏大画幅精选照片轮换 + 访客留言板）**
   - 电影级宽屏精选照片轮播（自动播放、暂停、缩略图切换、HUD 进度条）
   - 站长可在「系统配置 / 管理轮播图」直接上传本地照片或填写图片 URL
   - 完整保留访客留言板（游客可直接留言，登录用户带专属身份徽章）
3. **日常待办 (`#todos`)**
   - 优先级矩阵（`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`）、分类、截止时间、状态筛选与霓虹完成充能条
4. **聊天助手 (`#chat`)**
   - 多会话持久化记录
   - 开箱即用内置赛博指令：`/todo` 建待办、`/spark` 记灵感、`/roll 1d100` 掷骰、`/status` 态势简报
   - 站长在「系统配置 -> AI 聊天模型 API」中填入任意 OpenAI 兼容接口与 Key 后可无缝接入大模型
5. **灵感一闪 (`#sparks`)**
   - 极速捕捉（`Ctrl+Enter` 秒存）、霓虹色标、标签过滤、关键词搜索、置顶与**一键转为日常待办**
6. **剧本杀 / 跑团 (`#trpg`)**
   - 剧本大厅与自由开房、角色卡（含仅自己可见的秘密底牌）、公开线索板
   - 3 秒自动同步剧情日志（`IC 角色扮演` / `OOC 场外` / `KP 旁白`）与后端真随机防作弊掷骰器

## 服务器部署与敏捷协作

- **远程路径**：`C:\agents\work\personal-site`
- **监听端口**：`9000`
- **计划任务**：`agent-personal-site`
- **敏捷迭代看板**：见 [docs/SPRINT_BOARD.md](docs/SPRINT_BOARD.md)
- **一键部署步骤**：
  1. 复制 `.env.deploy.example` 为 `.env.deploy` 并填写真实服务器 SSH 配置（`.env.deploy` 已被 `.gitignore` 忽略，不会进入 Git 仓库）。
  2. 执行部署：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1
```
