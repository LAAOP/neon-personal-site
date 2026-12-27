param(
  [string]$KeyPath = $env:DEPLOY_SSH_KEY,
  [string]$RemoteHost = $env:DEPLOY_REMOTE_HOST,
  [string]$RemoteDir = $env:DEPLOY_REMOTE_DIR,
  [string]$BackupRoot = '',
  [int]$RetentionDays = 14,
  [switch]$SkipTrigger
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$StartTime = Get-Date

# 自动加载本地未提交的 .env.deploy（与 deploy.ps1 保持一致）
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
if (-not $BackupRoot) { $BackupRoot = Join-Path $ProjectRoot 'backups' }
if ($RetentionDays -lt 1) { $RetentionDays = 14 }

if (-not $KeyPath -or -not $RemoteHost) {
  throw '缺少备份配置：请复制 .env.deploy.example 为 .env.deploy 并填写 DEPLOY_SSH_KEY 与 DEPLOY_REMOTE_HOST。'
}

$RemoteDirTrimmed = $RemoteDir.TrimEnd('\', '/')
$RemoteParent = Split-Path -Parent $RemoteDirTrimmed
$DateStamp = Get-Date -Format 'yyyy-MM-dd'
$DayDir = Join-Path $BackupRoot $DateStamp
$MirrorDir = Join-Path $BackupRoot '_mirror'
New-Item -ItemType Directory -Force -Path $DayDir | Out-Null
New-Item -ItemType Directory -Force -Path $MirrorDir | Out-Null

$sshOpts = @('-i', $KeyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3')
$triggerFlag = if ($SkipTrigger) { '0' } else { '1' }

# 通过临时 UTF-8 BOM 脚本上传执行，彻底规避 Windows cmd 8191 字符限制与中文编码问题
function Invoke-RemotePowerShellCapture([string]$ScriptContent) {
  $id = [Guid]::NewGuid().ToString('N').Substring(0, 10)
  $localScript = Join-Path $env:TEMP "ps-pull-$id.ps1"
  $remoteScriptWin = Join-Path $RemoteParent ".ps-pull-$id.ps1"
  $remoteScriptScp = $remoteScriptWin -replace '\\', '/'

  $utf8Bom = New-Object System.Text.UTF8Encoding($true)
  [System.IO.File]::WriteAllText($localScript, $ScriptContent, $utf8Bom)
  try {
    & scp @sshOpts $localScript "${RemoteHost}:${remoteScriptScp}" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw '上传远端备份脚本失败'
    }
    $output = & ssh @sshOpts $RemoteHost "powershell -NoProfile -ExecutionPolicy Bypass -File `"$remoteScriptWin`""
    if ($LASTEXITCODE -ne 0) {
      throw "远端备份脚本执行失败（退出码：$LASTEXITCODE）：$($output -join "`n")"
    }
    return $output
  } finally {
    Remove-Item -Force -LiteralPath $localScript -ErrorAction SilentlyContinue
    & ssh @sshOpts $RemoteHost "if exist `"$remoteScriptWin`" del /f /q `"$remoteScriptWin`"" 2>$null | Out-Null
  }
}

Write-Host "[1/4] 连接远端并准备数据库快照、作品清单与媒体归档..."
$remotePrepPs = @"
`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location -LiteralPath '$RemoteDirTrimmed'
`$trigger = '$triggerFlag' -eq '1'
`$triggered = `$false
`$triggerWarn = ''

if (`$trigger) {
  try {
    `$nodeCode = "import { initDatabase } from './src/db/init.js'; import { createSqliteBackup, createWorksArchiveManifest } from './src/db/backup.js'; initDatabase(); createSqliteBackup('pull'); createWorksArchiveManifest('pull');"
    node --input-type=module -e `$nodeCode | Out-Null
    if (`$LASTEXITCODE -eq 0) {
      `$triggered = `$true
    } else {
      `$triggerWarn = '远端即时备份返回非零退出码，已回退使用最新现存快照'
    }
  } catch {
    `$triggerWarn = "远端即时备份失败（`$(`$_.Exception.Message)），已回退使用最新现存快照"
  }
}

`$backupDir = Join-Path '$RemoteDirTrimmed' 'data\backups'
`$latestDb = Get-ChildItem -Path `$backupDir -Filter '*.db' -File -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not `$latestDb) {
  throw "远端未找到任何 SQLite 备份文件：`$backupDir"
}

`$latestManifest = Get-ChildItem -Path `$backupDir -Filter 'works-manifest-*.json' -File -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending | Select-Object -First 1

`$mediaTargets = @()
foreach (`$sub in @('data/works', 'data/uploads', 'data/games')) {
  `$abs = Join-Path '$RemoteDirTrimmed' (`$sub -replace '/', '\')
  if (Test-Path -LiteralPath `$abs) {
    `$mediaTargets += `$sub
  }
}

`$mediaTar = ''
`$mediaTarSize = 0
if (`$mediaTargets.Count -gt 0) {
  `$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  `$mediaTar = Join-Path `$env:TEMP "personal-site-media-`$stamp.tar.gz"
  if (Test-Path -LiteralPath `$mediaTar) { Remove-Item -Force -LiteralPath `$mediaTar }
  & tar -czf `$mediaTar --exclude='data/works/.tmp' --exclude='data/games/.tmp' --exclude='.tmp' `$mediaTargets
  if (`$LASTEXITCODE -ne 0) {
    throw '远端打包媒体目录失败'
  }
  `$mediaTarSize = (Get-Item -LiteralPath `$mediaTar).Length
}

`$result = [ordered]@{
  triggered = `$triggered
  triggerWarn = `$triggerWarn
  dbPath = `$latestDb.FullName
  dbName = `$latestDb.Name
  dbSize = `$latestDb.Length
  manifestPath = if (`$latestManifest) { `$latestManifest.FullName } else { '' }
  manifestName = if (`$latestManifest) { `$latestManifest.Name } else { '' }
  mediaTarPath = `$mediaTar
  mediaTarSize = `$mediaTarSize
  mediaDirs = `$mediaTargets
}
`$result | ConvertTo-Json -Compress
"@

$prepRaw = Invoke-RemotePowerShellCapture $remotePrepPs

$jsonLine = ($prepRaw | Where-Object { $_ -and $_.Trim().StartsWith('{') } | Select-Object -Last 1)
if (-not $jsonLine) {
  throw "未能解析远端备份输出：$($prepRaw -join "`n")"
}
$meta = $jsonLine | ConvertFrom-Json
if ($meta.triggerWarn) {
  Write-Warning $meta.triggerWarn
}

function Format-ScpPath([string]$winPath) {
  return ($winPath -replace '\\', '/')
}

$localDbPath = Join-Path $DayDir $meta.dbName
$localManifestPath = ''
$localMediaTar = ''

try {
  Write-Host "[2/4] 下载数据库快照与作品清单到 $DayDir ..."
  $remoteDbScp = "${RemoteHost}:$(Format-ScpPath $meta.dbPath)"
  & scp @sshOpts $remoteDbScp $localDbPath
  if ($LASTEXITCODE -ne 0) { throw '下载数据库快照失败' }

  if ($meta.manifestPath) {
    $localManifestPath = Join-Path $DayDir $meta.manifestName
    $remoteManifestScp = "${RemoteHost}:$(Format-ScpPath $meta.manifestPath)"
    & scp @sshOpts $remoteManifestScp $localManifestPath
    if ($LASTEXITCODE -ne 0) { throw '下载作品完整性清单失败' }
  }

  Write-Host "[3/4] 同步媒体与游戏目录（data/works、data/uploads、data/games）..."
  if ($meta.mediaTarPath) {
    $localMediaTar = Join-Path $DayDir "media-$DateStamp.tar.gz"
    $remoteMediaScp = "${RemoteHost}:$(Format-ScpPath $meta.mediaTarPath)"
    & scp @sshOpts $remoteMediaScp $localMediaTar
    if ($LASTEXITCODE -ne 0) { throw '下载媒体压缩归档失败' }

    # 解压至临时目录后使用 robocopy /MIR 增量同步到本地 _mirror 镜像目录
    $stageDir = Join-Path $env:TEMP ("ps-backup-stage-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    try {
      & tar -xzf $localMediaTar -C $stageDir
      if ($LASTEXITCODE -ne 0) { throw '本地解压媒体归档失败' }
      $stageData = Join-Path $stageDir 'data'
      if (Test-Path -LiteralPath $stageData) {
        & robocopy $stageData $MirrorDir /MIR /XD '.tmp' /R:2 /W:3 /NP /NFL /NDL /NJH /NJS | Out-Null
        if ($LASTEXITCODE -ge 8) {
          throw "robocopy 增量镜像同步失败（退出码：$LASTEXITCODE）"
        }
      }
    } finally {
      if (Test-Path -LiteralPath $stageDir) {
        Remove-Item -Recurse -Force -LiteralPath $stageDir -ErrorAction SilentlyContinue
      }
    }
  } else {
    Write-Host '  远端暂无可同步的媒体目录，已跳过。'
  }
} finally {
  # 清理远端临时媒体 tar 包，避免占满服务器磁盘
  if ($meta.mediaTarPath) {
    & ssh @sshOpts $RemoteHost "if exist `"$($meta.mediaTarPath)`" del /f /q `"$($meta.mediaTarPath)`"" 2>$null | Out-Null
  }
}

Write-Host "[4/4] 清理超过 $RetentionDays 天的本地历史备份..."
$cutoffDate = (Get-Date).Date.AddDays(-$RetentionDays)
$dateDirs = Get-ChildItem -Path $BackupRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}$' } |
  Sort-Object Name -Descending

$prunedCount = 0
for ($i = 0; $i -lt $dateDirs.Count; $i++) {
  $dir = $dateDirs[$i]
  $isDate = $false
  $parsedDate = [DateTime]::MinValue
  try {
    $parsedDate = [DateTime]::ParseExact($dir.Name, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $isDate = $true
  } catch {
    $isDate = $false
  }
  if ($i -ge $RetentionDays -or ($isDate -and $parsedDate -lt $cutoffDate)) {
    Remove-Item -Recurse -Force -LiteralPath $dir.FullName
    $prunedCount += 1
  }
}

$elapsed = [Math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
$dbSizeKB = [Math]::Round($meta.dbSize / 1024, 1)
$mediaSizeMB = [Math]::Round($meta.mediaTarSize / (1024 * 1024), 2)
$remainingDays = (Get-ChildItem -Path $BackupRoot -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}$' }).Count

Write-Host ''
Write-Host '================ 异地备份完成汇总 ================'
Write-Host "备份日期目录 : $DayDir"
Write-Host "增量镜像目录 : $MirrorDir"
Write-Host "远端即时触发 : $(if ($meta.triggered) { '已触发新快照' } else { '使用现有最新快照' })"
Write-Host "数据库快照   : $($meta.dbName) ($dbSizeKB KB)"
Write-Host "作品清单     : $(if ($meta.manifestName) { $meta.manifestName } else { '无' })"
Write-Host "媒体归档     : $(if ($localMediaTar) { "$(Split-Path -Leaf $localMediaTar) ($mediaSizeMB MB)" } else { '无' })"
Write-Host "历史清理     : 删除 $prunedCount 份过期目录，当前保留 $remainingDays 天（上限 $RetentionDays 天）"
Write-Host "总耗时       : ${elapsed}s"
Write-Host '=================================================='
