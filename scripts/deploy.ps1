param(
  [string]$KeyPath = $env:DEPLOY_SSH_KEY,
  [string]$RemoteHost = $env:DEPLOY_REMOTE_HOST,
  [string]$RemoteDir = $env:DEPLOY_REMOTE_DIR,
  [string]$TaskName = $env:DEPLOY_TASK_NAME,
  [string]$HealthUrl = $env:DEPLOY_HEALTH_URL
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

$TempTar = Join-Path $env:TEMP 'personal-site-deploy.tar.gz'
if (Test-Path $TempTar) { Remove-Item -Force $TempTar }

Write-Host '[1/4] 打包项目代码（排除 .git / node_modules / data / logs / .env*）...'
Push-Location $ProjectRoot
try {
  tar -czf $TempTar --exclude=.git --exclude=node_modules --exclude=data --exclude=logs --exclude=.env --exclude=.env.deploy .
} finally {
  Pop-Location
}

Write-Host '[2/4] 上传到远程服务器...'
ssh -i $KeyPath -o IdentitiesOnly=yes -o BatchMode=yes $RemoteHost "if not exist `"$RemoteDir`" mkdir `"$RemoteDir`""
scp -i $KeyPath -o IdentitiesOnly=yes -o BatchMode=yes $TempTar "${RemoteHost}:C:/agents/work/personal-site-deploy.tar.gz"
Remove-Item -Force $TempTar

Write-Host '[3/4] 解压、安装依赖并通过计划任务重启服务...'
$remotePs = @"
`$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath '$RemoteDir'
tar -xzf 'C:\agents\work\personal-site-deploy.tar.gz' -C '$RemoteDir'
Remove-Item -Force 'C:\agents\work\personal-site-deploy.tar.gz'
npm install --omit=dev --no-audit --no-fund
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { `$_.CommandLine -and `$_.CommandLine -like '*personal-site*server.js*' } |
  ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500
Start-ScheduledTask -TaskName '$TaskName'
Start-Sleep -Seconds 4
Invoke-RestMethod -Uri '$HealthUrl' | ConvertTo-Json -Compress
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($remotePs))
ssh -i $KeyPath -o IdentitiesOnly=yes -o BatchMode=yes $RemoteHost "powershell -NoProfile -EncodedCommand $encoded"

Write-Host '[4/4] 部署完成！'
