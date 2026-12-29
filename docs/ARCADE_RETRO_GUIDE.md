# NEON RETRO // 复古卡带馆架构与运维手册

本手册说明独立一级模块 **「📼 复古卡带馆（`#retro`）」** 的工作原理、10 款开源免费 NES 卡带架的来源溯源规范、自建 Coturn TURN 中继配置，以及 Phase 2 演进接口约定。

---

## 1. 架构概览（Phase 1 · FC / NES 红白机异地联机）

- **零改原版、零服务器算力、零不同步**：
  - 房主（P1）浏览器本地运行自托管纯 JS 模拟器 `jsnes` v3.1.0（Apache-2.0，位于 `public/vendor/jsnes/`），以 60Hz 固定步长渲染 `256×240` 像素画面与立体声音频；
  - 建立联机后，房主将原生画面做 **2× (`512×480`) 或 3× (`768×720`) 最近邻整数放大**后经 **WebRTC MediaStream** 推送给 2P，避免低分辨率编码发糊；
  - 客机（P2）无需下载 ROM，打开分享链接输入昵称即可免注册入座 2P，通过不可靠乱序 **DataChannel (`input`, `ordered: false, maxRetransmits: 0`)** 发送 5 字节全量按键位掩码（含 50ms 心跳与房主侧 500ms 断线清零防卡键），并经可靠通道 `ctrl` 同步延迟 RTT、插卡名称、互换 1P/2P 与快捷气泡。
- **路由与安全隔离**：
  - 独立后端模块：`src/routes/arcade-retro.js`（挂载于 `/api/arcade/retro/*`），采用纯内存房间池，SDP/ICE 候选永不落盘且严格按座位定向投递（未入座旁观者零接收）；
  - **独立前端懒加载模块**：`#view-retro`（顶栏「互动 ▾ → 📼 复古卡带馆」）、`public/views/retro.html` + `retro-overlays.html`、`public/js/modules/retro/*`、`public/css/modules/retro.css`，同时兼容 `#arcade/retro` 旧路径自动跳转，不放宽普通第三方游戏 `/play/*` 的零联网沙箱，且 Phase 1 纯 JS 模拟器**零放宽主站全局 CSP**；
  - **版权与隐私红线**：站内开源卡带架（`public/vendor/retro-roms/`）仅收录 **10 款经许可证核验的开源免费自制 NES 作品**（`MIT / GPL-3.0 / Zlib / CC-BY-4.0 / GNU All-Permissive`）与 1 款本站原创 24 KB《霓虹乒乓 2P》测试卡带，全部在站内卡片、悬停面板、联机舱内及 `public/vendor/retro-roms/CREDITS.md` 中完整标注作者、开源协议与原项目仓库链接。玩家自行拖入的 `.nes` 卡带仅驻留房主浏览器内存，绝不上传至服务器。

---

## 2. 玩家使用与按键说明

- **快捷入口**：顶栏「互动 ▾ → `📼 复古卡带馆`」、游戏厅入口横幅、`Ctrl+K` 命令面板，或直接访问 `#retro` / `#retro/room/<6位房间码>` / `/?retroRoom=<6位房间码>`（同时兼容 `#arcade/retro` 旧链）。
- **默认键位（支持侧栏「⌨ 键位与存档」逐键自定义，自动落 `localStorage`）**：
  - 方向：`W/A/S/D` 或 `↑/↓/←/→`
  - `A / B`：`J / K`（或 `X / Z`）
  - **连发 `Turbo A / Turbo B`**：`U / I`（或 `C / V`）
  - `START / SELECT`：`Enter` / `Right Shift`（或 `Backspace`）
  - 物理手柄：接入 Xbox / PS / Switch / 复古 USB 手柄后按任意键自动生效；手机端自动展示红白机多点触控虚拟手柄。
- **特色玩法**：
  - **本地单人 / 本地双人同屏**：未开房时直接拖入 `.nes` 试玩，支持 4 槽即时存档/读档（SL），勾选「本地同屏双人」可用 `WASD+JK` 与 `方向键+小键盘1/2` 同屏双打；
  - **一键互换 1P / 2P 端口**：联机中途房主点击顶栏 `⇄ 互换 1P/2P`，可随时把主机 1P 控制权交给远程群友（非常适合轮流玩的单人经典关卡）。

---

## 3. WebRTC NAT 穿透与自建 Coturn TURN 中继配置（可选）

默认内置国内外可用公共 STUN（`stun.miwifi.com:3478`、`stun.qq.com:3478`、`stun.l.google.com:19302`），可覆盖约 70%–85% 宽带直连。

如果部分群友处于严格对称 NAT（如部分校园网 / 移动 4G/5G / 多层企业路由）导致诊断面板提示 P2P 穿透失败，可在具备公网 IP 的服务器部署开源 **Coturn** 并配置到 `.env`：

### 3.1 Coturn 配置模板（`/etc/turnserver.conf`）

```ini
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=REPLACE_WITH_LONG_RANDOM_SECRET
realm=turn.example.com
# 云服务器 NAT 后需填写公网 IP（格式：公网IP/内网IP）
external-ip=YOUR_PUBLIC_IP/YOUR_PRIVATE_IP
min-port=49152
max-port=49352
no-multicast-peers
no-loopback-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
```

> 安全提醒：防火墙需放行 `3478/udp`、`3478/tcp` 及 `49152-49352/udp`；务必保留 `denied-peer-ip` 防止 SSRF 转发到内网服务。

### 3.2 在 `personal-site/.env` 中启用

```dotenv
RETRO_STUN_URLS=stun:stun.miwifi.com:3478,stun:stun.qq.com:3478
RETRO_TURN_URL=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
# 推荐使用 use-auth-secret（服务端为每位已登录用户动态签发 6 小时短期 HMAC-SHA1 凭证，永不暴露原密钥）
RETRO_TURN_SECRET=REPLACE_WITH_LONG_RANDOM_SECRET
```

> 若仅使用静态账密，可改配 `RETRO_TURN_USER` 与 `RETRO_TURN_PASS`。带宽提示：1 路 60fps 像素推流约占 0.8–2.5 Mbps，如个人云服务器出口带宽有限，可将房主画质调至「流畅 800k」。

---

## 4. Phase 2 演进接口预留

- **按键帧同步 / 回滚模式（Netplay）**：复用同一套 `/api/arcade/retro/rooms/*` 房间与 WebRTC DataChannel，新增 `LockstepTransport` 只同步每帧 2 字节按键与 `nes.toJSON()` 校验快照，将中继带宽从 Mbps 降至几 KB/s。
- **Neo Geo（合金弹头）扩展**：前端模拟核心已抽象为适配器模式（当前为 `JsNesAdapter`），后续上线 HTTPS 后可按独立路由挂载裁剪后的单线程 `FbNeoWasmAdapter`（需在该路由单独允许 `script-src 'self' 'wasm-unsafe-eval'`），房间、联机与手柄系统 100% 复用。
