param(
  [string]$KeyPath = $env:DEPLOY_SSH_KEY,
  [string]$RemoteHost = $env:DEPLOY_REMOTE_HOST,
  [string]$RemoteDir = $env:DEPLOY_REMOTE_DIR,
  [string]$TaskName = $env:DEPLOY_TASK_NAME,
  [string]$HealthUrl = $env:DEPLOY_HEALTH_URL,
  [switch]$Rollback
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot

# 自动加载本地未提交的 .env.deploy
$deployEnv = Join-Path $ProjectRoot '.env.deploy'
if (Test-Path $deployEnv) {
  Get-Content $deployEnv | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith('#')) { return }
    $idx = $line.IndexOf('=')
    if ($idx -le 0) { return }
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim()
    if (-not (Get-Item "env:$k" -ErrorAction SilentlyContinue)) {
      Set-Item "env:$k" $v
    }
  }
}

if (-not $KeyPath) { $KeyPath = $env:DEPLOY_SSH_KEY }
if (-not $RemoteHost) { $RemoteHost = $env:DEPLOY_REMOTE_HOST }
if (-not $RemoteDir) { $RemoteDir = if ($env:DEPLOY_REMOTE_DIR) { $env:DEPLOY_REMOTE_DIR } else { 'C:\agents\work\personal-site' } }
if (-not $TaskName) { $TaskName = if ($env:DEPLOY_TASK_NAME) { $env:DEPLOY_TASK_NAME } else { 'agent-personal-site' } }
if (-not $HealthUrl) { $HealthUrl = if ($env:DEPLOY_HEALTH_URL) { $env:DEPLOY_HEALTH_URL } else { 'http://127.0.0.1:9000/api/health' } }

if (-not $KeyPath -or -not $RemoteHost) {
  throw '缺少部署配置：请复制 .env.deploy.example 为 .env.deploy 并填写 DEPLOY_SSH_KEY 与 DEPLOY_REMOTE_HOST。'
}

$RemoteDirTrimmed = $RemoteDir.TrimEnd('\', '/')
$RemoteParent = Split-Path -Parent $RemoteDirTrimmed
$ReleasesDir = "$RemoteDirTrimmed-releases"
$RemoteUploadTar = Join-Path $RemoteParent 'personal-site-deploy.tar.gz'
$RemoteUploadScpPath = $RemoteUploadTar -replace '\\', '/'
$sshOpts = @('-i', $KeyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3')

# 通过临时 UTF-8 BOM 脚本上传执行，彻底规避 Windows cmd 8191 字符限制与中文编码问题
function Invoke-RemotePowerShellFile([string]$ScriptContent) {
  $id = [Guid]::NewGuid().ToString('N').Substring(0, 10)
  $localScript = Join-Path $env:TEMP "ps-deploy-$id.ps1"
  $remoteScriptWin = Join-Path $RemoteParent ".ps-deploy-$id.ps1"
  $remoteScriptScp = $remoteScriptWin -replace '\\', '/'

  $utf8Bom = New-Object System.Text.UTF8Encoding($true)
  [System.IO.File]::WriteAllText($localScript, $ScriptContent, $utf8Bom)
  $remoteCode = 1
  try {
    & scp @sshOpts $localScript "${RemoteHost}:${remoteScriptScp}" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw '上传远端执行脚本失败'
    }
    & ssh @sshOpts $RemoteHost "powershell -NoProfile -ExecutionPolicy Bypass -File `"$remoteScriptWin`"" | Out-Host
    $remoteCode = $LASTEXITCODE
  } finally {
    Remove-Item -Force -LiteralPath $localScript -ErrorAction SilentlyContinue
    & ssh @sshOpts $RemoteHost "if exist `"$remoteScriptWin`" del /f /q `"$remoteScriptWin`"" 2>$null | Out-Null
  }
  return $remoteCode
}

# 复用的远端 PowerShell 片段（重启服务与 10x2s 健康检查）
$remoteHelpers = @"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Restart-SiteService {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { `$_.CommandLine -and (`$_.CommandLine -like '*personal-site*server.js*' -or `$_.CommandLine -like '*$RemoteDirTrimmed*') } |
    ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 500
  Start-ScheduledTask -TaskName '$TaskName'
}

function Test-SiteHealth {
  for (`$i = 1; `$i -le 10; `$i++) {
    Start-Sleep -Seconds 2
    try {
      `$resp = Invoke-RestMethod -Uri '$HealthUrl' -TimeoutSec 5
      if (`$resp -and `$resp.status -eq 'ok') {
        Write-Host ("[Health] 第 {0}/10 次检查通过：{1}" -f `$i, (`$resp | ConvertTo-Json -Compress))
        return `$true
      }
      Write-Host ("[Health] 第 {0}/10 次检查响应异常：{1}" -f `$i, (`$resp | ConvertTo-Json -Compress))
    } catch {
      Write-Host ("[Health] 第 {0}/10 次检查未就绪：{1}" -f `$i, `$_.Exception.Message)
    }
  }
  return `$false
}
"@

if ($Rollback) {
  Write-Host "[回滚模式] 连接远端并恢复最近一份 release（目录：$ReleasesDir）..."
  $rollbackPs = @"
`$ErrorActionPreference = 'Stop'
$remoteHelpers

if (-not (Test-Path -LiteralPath '$ReleasesDir')) {
  Write-Error "未找到历史版本目录：$ReleasesDir"
  exit 1
}

`$latestRelease = Get-ChildItem -Path '$ReleasesDir' -Filter '*.tar.gz' -File |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not `$latestRelease) {
  Write-Error "历史版本目录中无可用 release 归档：$ReleasesDir"
  exit 1
}

Write-Host "[1/3] 解压历史版本：`$(`$latestRelease.Name)（保留 data / node_modules / .env）..."
Set-Location -LiteralPath '$RemoteDirTrimmed'
& tar -xzf `$latestRelease.FullName -C '$RemoteDirTrimmed'
if (`$LASTEXITCODE -ne 0) {
  Write-Error '解压历史 release 归档失败'
  exit 1
}

Write-Host '[2/3] 校验依赖并重启服务...'
npm install --omit=dev --no-audit --no-fund
if (`$LASTEXITCODE -ne 0) {
  Write-Error 'npm install 执行失败'
  exit 1
}
Restart-SiteService

Write-Host '[3/3] 执行健康检查（每 2 秒一次，最多 10 次）...'
if (-not (Test-SiteHealth)) {
  Write-Error '回滚后健康检查仍未通过，请登录服务器排查日志。'
  exit 1
}
Write-Host ("回滚成功！当前已恢复至：{0}" -f `$latestRelease.Name)
"@

  $rbCode = Invoke-RemotePowerShellFile $rollbackPs
  if ($rbCode -ne 0) {
    exit $rbCode
  }
  exit 0
}

$TempTar = Join-Path $env:TEMP 'personal-site-deploy.tar.gz'
if (Test-Path $TempTar) { Remove-Item -Force $TempTar }

Write-Host '[1/4] 打包项目代码（排除 .git / node_modules / data / logs / backups / .env*）...'
Push-Location $ProjectRoot
try {
  & tar -czf $TempTar --exclude=.git --exclude=node_modules --exclude=data --exclude=logs --exclude=backups --exclude=.env --exclude=.env.deploy --exclude=.env.foundry --exclude=scripts/foundry/.env.foundry --exclude=scripts/foundry/.env.foundry.* .
  if ($LASTEXITCODE -ne 0) { throw '本地打包代码失败' }
} finally {
  Pop-Location
}

Write-Host '[2/4] 上传代码包到远程服务器...'
& ssh @sshOpts $RemoteHost "if not exist `"$RemoteDirTrimmed`" mkdir `"$RemoteDirTrimmed`" & if not exist `"$ReleasesDir`" mkdir `"$ReleasesDir`""
if ($LASTEXITCODE -ne 0) { throw '远端目录准备失败' }
& scp @sshOpts $TempTar "${RemoteHost}:${RemoteUploadScpPath}"
$scpCode = $LASTEXITCODE
Remove-Item -Force $TempTar -ErrorAction SilentlyContinue
if ($scpCode -ne 0) { throw '上传部署包失败' }

Write-Host '[3/4] 归档当前线上版本、解压新代码、安装依赖并重启健康检查...'
$remotePs = @"
`$ErrorActionPreference = 'Stop'
$remoteHelpers

New-Item -ItemType Directory -Force -Path '$RemoteDirTrimmed' | Out-Null
New-Item -ItemType Directory -Force -Path '$ReleasesDir' | Out-Null
Set-Location -LiteralPath '$RemoteDirTrimmed'

`$backupTar = ''
if (Test-Path -LiteralPath (Join-Path '$RemoteDirTrimmed' 'package.json')) {
  `$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  `$backupTar = Join-Path '$ReleasesDir' "`$stamp.tar.gz"
  Write-Host "[Release] 归档当前代码到 `$backupTar（排除 data / node_modules / .env）..."
  & tar -czf `$backupTar --exclude=data --exclude=node_modules --exclude=.env --exclude=.env.deploy --exclude=logs --exclude=backups .
  if (`$LASTEXITCODE -ne 0) {
    throw '归档当前线上版本失败，已中止本次部署以保护线上环境'
  }
  # 仅保留最近 5 份 release
  `$oldReleases = Get-ChildItem -Path '$ReleasesDir' -Filter '*.tar.gz' -File |
    Sort-Object Name -Descending | Select-Object -Skip 5
  foreach (`$old in `$oldReleases) {
    Remove-Item -Force -LiteralPath `$old.FullName -ErrorAction SilentlyContinue
  }
}

function Invoke-AutoRollback {
  `$rollbackTar = `$backupTar
  if (-not `$rollbackTar -or -not (Test-Path -LiteralPath `$rollbackTar)) {
    `$latest = Get-ChildItem -Path '$ReleasesDir' -Filter '*.tar.gz' -File -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending | Select-Object -First 1
    if (`$latest) { `$rollbackTar = `$latest.FullName }
  }
  if (`$rollbackTar -and (Test-Path -LiteralPath `$rollbackTar)) {
    Write-Host "[Rollback] 自动解压上一份 release：`$rollbackTar ..."
    & tar -xzf `$rollbackTar -C '$RemoteDirTrimmed'
    npm install --omit=dev --no-audit --no-fund | Out-Null
    Restart-SiteService
    Start-Sleep -Seconds 3
    Write-Host '部署失败，已回滚'
  } else {
    Write-Host '部署失败（无可回滚的历史 release）'
  }
  exit 1
}

try {
  & tar -xzf '$RemoteUploadTar' -C '$RemoteDirTrimmed'
  if (`$LASTEXITCODE -ne 0) { throw '解压新部署包失败' }
  Remove-Item -Force -LiteralPath '$RemoteUploadTar' -ErrorAction SilentlyContinue

  npm install --omit=dev --no-audit --no-fund
  if (`$LASTEXITCODE -ne 0) { throw 'npm install 失败' }

  Restart-SiteService
  if (-not (Test-SiteHealth)) {
    throw '健康检查连续 10 次未返回 {"status":"ok"}'
  }
} catch {
  Write-Host ("[DeployError] {0}" -f `$_.Exception.Message)
  Remove-Item -Force -LiteralPath '$RemoteUploadTar' -ErrorAction SilentlyContinue
  Invoke-AutoRollback
}
"@

$deployCode = Invoke-RemotePowerShellFile $remotePs
if ($deployCode -ne 0) {
  Write-Error '部署失败，已触发回滚或中止流程（非 0 退出）。'
  exit $deployCode
}

Write-Host '[4/4] 部署完成且健康检查通过！'
