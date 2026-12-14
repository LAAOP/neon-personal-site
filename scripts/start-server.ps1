$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot

$LogDir = Join-Path $ProjectRoot 'logs'
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir | Out-Null
}
$OutLog = Join-Path $LogDir 'server.out.log'
$ErrLog = Join-Path $LogDir 'server.err.log'

# 避免重复启动多个实例：检查是否已有同项目 src/server.js 在运行
$existing = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like '*personal-site*server.js*' }
if ($existing) {
  exit 0
}

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$serverJs = Join-Path $ProjectRoot 'src\server.js'

Start-Process -FilePath $nodeExe `
  -ArgumentList "`"$serverJs`"" `
  -WorkingDirectory $ProjectRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog
