# NEON RETRO // 复古卡带馆架构与运维手册

本手册说明独立一级模块 **「📼 复古卡带馆（`#retro`）」** 的 Phase 1 + Phase 2 完整架构、10 款开源免费 NES 卡带架溯源规范、FC 帧同步（Lockstep）与 Neo Geo 街机（FBNeo WASM）异地双打原理，以及自建 Coturn TURN 中继配置。

---

## 1. 架构概览（Phase 1 + Phase 2 · FC / NES & 街机 Neo Geo）

- **双机种统一模拟器适配器（零改原版、零服务器算力）**：
  - **FC / NES 核心（`JsNesAdapter`）**：房主（P1）浏览器本地运行自托管纯 JS 模拟器 `jsnes` v3.1.0（Apache-2.0，位于 `public/vendor/jsnes/`），以 60Hz 固定步长渲染 `256×240` 像素画面与立体声音频，支持 **21 种主流 Mapper** 与 **标准 NES Four Score 24-bit 四手柄协议**（1P–4P 同时游玩）。
  - **街机 Neo Geo 核心（`FbNeoAdapter`，Phase 2）**：浏览器按需懒加载自托管单线程 `@mantou/fbneo` v0.0.4（位于 `public/vendor/fbneo/fbneo-neogeo.{js,wasm}`，~2.1 MB），**零 `SharedArrayBuffer` / 零 `Atomics` / 零 `eval`**，纯 HTTP 与 HTTPS 均可运行；原生支持《合金弹头 Metal Slug》系列、《拳皇 KOF 97/98》等 Neo Geo MVS/AES `.zip` 街机 ROM。玩家自行导入的 `neogeo.zip` BIOS 仅缓存在本地浏览器 `IndexedDB`（支持一键清除），绝不上传至服务器。
- **双联机同步模式与 2–4 人星型拓扑（Phase 2 / 2.5）**：
  - **📺 像素推流模式（`stream`，支持 FC 2–4P / Neo Geo 2P）**：房主将画面做 **2× / 3× 最近邻整数放大**后经 **WebRTC MediaStream 星型 1 对多拓扑（1 Host ↔ 最多 3 位客机）**并发推送给 2P/3P/4P，客机无需下载任何 ROM 或 BIOS 即可零门槛入座，通过不可靠乱序 DataChannel（`input`, `ordered: false, maxRetransmits: 0`）发送按键位掩码至对应 2P/3P/4P 端口（含 50ms 心跳与房主侧 500ms 断线清零防卡键）。
  - **⚡ 确定性帧同步模式（`lockstep`，FC 2P 专属）**：主客机双方本地各自运行 `jsnes` 引擎（站内开源卡带凭 `catalogId` 自动静默拉取同款卡带），每帧仅交换 6 字节输入（附带 4 帧冗余包抗丢包，**带宽仅 ~4 KB/s**，可调 `2f/3f/4f/6f` 输入缓冲延迟），每 180 帧比对 WRAM + CPU FNV-1a 哈希并支持 `gzip` 分片快照自动纠偏。
- **路由与安全隔离**：
  - 独立后端模块：`src/routes/arcade-retro.js`（挂载于 `/api/arcade/retro/*`），支持 `platform: 'nes' | 'neogeo'`、`maxPlayers: 2 | 4`、`fourScore: boolean`、`syncMode: 'stream' | 'lockstep'`（Neo Geo 与 4P 自动锁定 `stream`）、`inputDelay`（1–8 帧）与 `catalogId`；纯内存房间池，SDP/ICE 候选永不落盘且严格按座位定向投递（未入座旁观者与非目标座位零接收）；
  - **独立前端懒加载模块**：`#view-retro`（顶栏「互动 ▾ → 📼 复古卡带馆」）、`public/views/retro.html` + `retro-overlays.html`、`public/js/modules/retro/*`、`public/css/modules/retro.css`，同时兼容 `#arcade/retro` 旧路径自动跳转；主站 CSP 仅精准放开 `script-src 'self' 'wasm-unsafe-eval'` 用于编译同源 FBNeo WASM，绝不开 `unsafe-eval`，且**完全不放宽普通第三方游戏 `/play/*` 的零联网沙箱**；
  - **版权与隐私红线**：站内开源卡带架（`public/vendor/retro-roms/`）仅收录 **15 款经许可证核验的开源免费自制 NES 作品**（`MIT / GPL-3.0 / Zlib / WTFPL v2 / BSD-3-Clause / CC-BY-4.0 / GNU All-Permissive`，含 `Super Tilt Bro.`、`DABG 4P`、`Allpads 4P` 等 8 款多人游戏）与 **2 款本站原创测试卡带**（《霓虹乒乓 2P》与《霓虹四方乒乓 4P》），全部在站内卡片、悬停面板、联机舱内及 `public/vendor/retro-roms/CREDITS.md` 中完整标注作者、开源协议与原项目仓库链接。玩家自备的 `.nes` / `.zip` 游戏 ROM 与 `neogeo.zip` BIOS 仅驻留本地浏览器内存或 `IndexedDB`，绝不上传或托管在服务器。

---

## 2. 玩家使用与按键说明

- **快捷入口**：顶栏「互动 ▾ → `📼 复古卡带馆`」、游戏厅入口横幅、`Ctrl+K` 命令面板，或直接访问 `#retro` / `#retro/room/<6位房间码>` / `/?retroRoom=<6位房间码>`（同时兼容 `#arcade/retro` 旧链）。
- **顶部双机种切换**：
  - `🕹 FC / 红白机卡带架`：浏览 10 款开源卡带 + 原创测试卡，在右侧详情面板可一键切换 `📺 推流` 或 `⚡ 帧同步` 后开房；也可直接拖入本地 `.nes` 卡带。
  - `🔥 街机 Neo Geo 联机舱`：首次使用先导入本地 `neogeo.zip` BIOS（自动写入浏览器 `IndexedDB`，下次免重复导入），再拖入《合金弹头 `mslug.zip`》等 Neo Geo ROM（支持同时多选拖入 `neogeo.zip + mslug.zip`），即可本地单/双打或一键开 2P 异地联机房（客机无需 ROM 与 BIOS）。
- **默认键位（支持侧栏「⌨ 键位与存档」逐键自定义，自动落 `localStorage`）**：
  - 方向：`W/A/S/D` 或 `↑/↓/←/→`
  - **FC 模式**：`A / B`（`J / K`）、连发 `Turbo A / Turbo B`（`U / I`）、`START / SELECT`（`Enter / Right Shift`）
  - **Neo Geo 街机模式**：`A / B / C / D`（`J / K / U / I`）、**投币 `COIN`**（`Right Shift` / `Backspace`）、**开始 `START`**（`Enter`）
  - 物理手柄：接入 Xbox / PS / Switch / 复古 USB 手柄后按任意键自动生效；手机端自动按当前机种切换 FC 或 Neo Geo 投币/ABCD 触控虚拟手柄。
- **特色玩法**：
  - **本地单人 / 本地双人同屏**：未开房时直接拖入卡带试玩，支持 4 槽即时存档/读档（SL），勾选「本地同屏双人」可用 `WASD+JKUI` 与 `方向键+小键盘1/2` 同屏双打；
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

> 若仅使用静态账密，可改配 `RETRO_TURN_USER` 与 `RETRO_TURN_PASS`。带宽提示：1 路 60fps 像素推流约占 0.8–2.5 Mbps；若使用 FC **⚡ 帧同步模式**，中继带宽仅 **~4 KB/s**，即使在 1 Mbps 小水管云主机中继下也能流畅双打。

---

## 4. 常见问题与排错提示

- **Neo Geo 提示缺少 `sm1.sm1` / `sfix.sfix` / `000-lo.lo`**：说明尚未导入完整的 `neogeo.zip`（FBNeo 兼容 BIOS 集合包），请确认 BIOS 与游戏 ROM 均为 FBNeo ROMset（支持直接把 `neogeo.zip` 与 `mslug.zip` 一起拖入）。
- **FC 帧同步模式提示卡顿或偶发纠偏**：可在联机舱侧栏将「帧同步延迟缓冲」从 `3f (50ms)` 调大到 `4f (67ms)` 或 `6f (100ms)`；跨运营商波动较大时也可随时切回「📺 推流」模式（仅需房主侧运行，零帧同步等待）。
