# HTTPS 与 Caddy 反向代理部署指南（Windows 服务器）

本指南说明如何在 Windows 服务器上使用 **Caddy** 为 `personal-site` 启用自动 HTTPS（Let's Encrypt 证书自动签发与续期），并将 Node 服务收敛至本机回环地址 `127.0.0.1:9000`。

> **安全提醒**：以下全部配置均使用 `example.com` 占位域名，实际部署时请替换为你的真实域名；切勿在文档或公开仓库中写入真实服务器 IP、SSH 账号或私钥路径。

---

## 1. 目标架构

```text
用户浏览器 (HTTPS 443 / HTTP 80 自动跳转)
        │
        ▼
Caddy 反向代理 (监听 80 / 443，自动 TLS + HSTS + X-Forwarded-For)
        │  本机回环 127.0.0.1:9000（SSE 路由关闭响应缓冲）
        ▼
Node.js personal-site (HOST=127.0.0.1, TRUST_PROXY=loopback, COOKIE_SECURE=1, HSTS=1)
```

---

## 2. 域名与合规前置提醒（中国大陆机房必读）

- **ICP 备案**：如果服务器位于中国大陆地域（例如腾讯云北京/上海/广州/成都等机房），**域名必须先完成工信部 ICP 备案并接入对应云厂商**，否则 80/443 端口流量会被机房拦截，Let's Encrypt 的 HTTP-01 / TLS-ALPN-01 证书校验也无法通过。
- **公安联网备案**：按国内法规，网站上线后 30 日内还需在「全国互联网安全管理服务平台」完成公安联网备案。
- **DNS 解析**：在域名解析控制台添加 `A` 记录，将 `example.com` 指向你的服务器公网 IP，待解析生效后再启动 Caddy 申请证书。

---

## 3. 配置 Node 环境变量（`personal-site/.env`）

接入 Caddy 反向代理后，请在服务器上的 `personal-site/.env` 中配置以下安全组合：

```dotenv
# 仅监听本机回环，防止公网绕过 Caddy 直接访问 9000 端口
HOST=127.0.0.1
PORT=9000

# 仅信任来自本机回环 (127.0.0.1 / ::1) 反代的 X-Forwarded-For，杜绝客户端伪造
TRUST_PROXY=loopback

# 仅在 HTTPS 下传输会话 Cookie（追加 Secure 属性）
COOKIE_SECURE=1

# 响应头追加 Strict-Transport-Security: max-age=15552000（180 天）
HSTS=1

# 强随机 64 位十六进制会话密钥（切勿使用示例值）
SESSION_SECRET=请替换为随机生成的64位十六进制密钥
```

> **重要**：如果尚未上 HTTPS、仍是 HTTP 直连 `9000` 端口，**切勿**开启 `COOKIE_SECURE=1` 或 `HSTS=1`，且必须保持 `TRUST_PROXY=false`（或不设置），否则浏览器将无法在 HTTP 下携带登录 Cookie。

---

## 4. 安装 Caddy 与编写 `Caddyfile`

1. 前往 Caddy 官方发布页下载 Windows AMD64 版本（`caddy.exe`），放到固定目录，例如 `C:\caddy\caddy.exe`。
2. 在 `C:\caddy\Caddyfile` 创建如下配置（将 `example.com` 替换为你的域名）：

```caddyfile
{
    # 用于接收 Let's Encrypt 证书到期或异常提醒
    email admin@example.com
}

example.com {
    # 启用常规内容压缩（SSE 路由在下方独立处理）
    encode zstd gzip

    # 1. SSE 长连接与流式推送路由：必须关闭响应缓冲（flush_interval -1）
    @sse {
        path /api/chat/* /api/trpg/*/stream /api/arcade/rooms/*/stream /api/lounge/stream
    }
    handle @sse {
        reverse_proxy 127.0.0.1:9000 {
            flush_interval -1
            header_up X-Real-IP {remote_host}
            transport http {
                read_timeout 0
                write_timeout 0
            }
        }
    }

    # 2. 其余 API、静态资源、作品媒体流与游戏隔离路由 /play/*
    handle {
        reverse_proxy 127.0.0.1:9000 {
            header_up X-Real-IP {remote_host}
            transport http {
                read_timeout 120s
                write_timeout 120s
            }
        }
    }

    log {
        output file C:\caddy\logs\access.log {
            roll_size 20mb
            roll_keep 5
        }
    }
}
```

### 关键配置说明
- `flush_interval -1`：确保 AI 聊天流式打字机（`/api/chat/*`）、跑团实时推演（`/api/trpg/*/stream`）、游戏厅联机房（`/api/arcade/rooms/*/stream`）与赛博聊天室（`/api/lounge/stream`）的 SSE 事件**即时推送**，不被代理缓冲卡住。
- `read_timeout 0` / `write_timeout 0`：避免 SSE 长连接因空闲被反代提前断开。
- 无需在 Caddyfile 中重复配置 CSP，Node 端已针对主站与 `/play/*` 隔离路由下发不同强度的安全响应头与 CSP。

---

## 5. 将 Caddy 注册为 Windows 服务（开机自启）

### 方式一：使用系统自带 `sc.exe`（以管理员身份运行 PowerShell）

```powershell
New-Item -ItemType Directory -Force -Path C:\caddy\logs | Out-Null

# 先做语法校验
C:\caddy\caddy.exe validate --config C:\caddy\Caddyfile

# 注册为 Windows 系统服务并开机自动启动
sc.exe create Caddy binPath= "`"C:\caddy\caddy.exe`" run --config `"C:\caddy\Caddyfile`"" start= auto DisplayName= "Caddy Reverse Proxy"
sc.exe description Caddy "HTTPS Reverse Proxy for personal-site"
sc.exe failure Caddy reset= 86400 actions= restart/5000/restart/10000/restart/30000
sc.exe start Caddy
```

> 如遇 `sc.exe` 托管非原生服务控制句柄报错 `1053`，建议使用 **NSSM** 或 **WinSW** 托管：

### 方式二：使用 NSSM（推荐，日志与守护最稳定）

```powershell
nssm install Caddy "C:\caddy\caddy.exe"
nssm set Caddy AppParameters "run --config C:\caddy\Caddyfile"
nssm set Caddy AppDirectory "C:\caddy"
nssm set Caddy AppStdout "C:\caddy\logs\service-stdout.log"
nssm set Caddy AppStderr "C:\caddy\logs\service-stderr.log"
nssm set Caddy Start SERVICE_AUTO_START
nssm start Caddy
```

后续修改 `Caddyfile` 后可零停机热重载：

```powershell
C:\caddy\caddy.exe reload --config C:\caddy\Caddyfile
```

---

## 6. 腾讯云安全组与 Windows 防火墙配置

1. **Windows 防火墙**：放行入站 TCP `80`、`443`，并可移除之前对公网放开的 `9000` 入站规则：
   ```powershell
   New-NetFirewallRule -DisplayName "Caddy HTTP 80" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow
   New-NetFirewallRule -DisplayName "Caddy HTTPS 443" -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow
   ```
2. **腾讯云控制台 -> 轻量应用服务器/云服务器 -> 防火墙 / 安全组**：
   - 新增入站放行：`TCP:80`（来源 `0.0.0.0/0`，用于 HTTP 自动跳转与 ACME 证书续期校验）；
   - 新增入站放行：`TCP:443`（来源 `0.0.0.0/0`，HTTPS 业务流量）；
   - **删除或禁用 `TCP:9000` 入站放行规则**（配合 `HOST=127.0.0.1` 形成双保险，彻底阻断绕过反代的直连访问）。

---

## 7. 上线验收清单

完成上述步骤并重启 `personal-site` 计划任务后，执行以下检查：

1. **HTTP 自动跳转与 HSTS**：
   ```powershell
   curl.exe -I https://example.com/api/health
   ```
   确认返回 `HTTP/2 200`、响应体 `{"status":"ok"}`，且响应头包含 `Strict-Transport-Security: max-age=15552000`。
2. **Secure Cookie 验证**：在浏览器访问 `https://example.com` 登录后，打开 DevTools -> Application -> Cookies，确认 `ps_session` 同时勾选了 `HttpOnly`、`Secure` 与 `SameSite=Lax`。
3. **SSE 实时性验证**：测试聊天助手流式输出、赛博聊天室与跑团/联机房 SSE 推送，确认逐字或毫秒级即时到达，无卡顿积压。
4. **9000 端口封闭验证**：从外部网络访问 `http://<域名>:9000/api/health`，应连接超时或被拒绝；本机 SSH 内执行 `Invoke-RestMethod http://127.0.0.1:9000/api/health` 仍返回 `{"status":"ok"}`（确保 `scripts/deploy.ps1` 健康检查不受影响）。
