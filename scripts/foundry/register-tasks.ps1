[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [switch]$Unregister,
  [string]$ProjectRoot = '',
  [string]$NodePath = 'node'
)

$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) {
  $ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
}

$Tasks = @(
  @{
    Name = 'NEON-Foundry-Intel'
    Description = 'NEON FOUNDRY F1 每日情报站流水线 (08:30)'
    Arguments = 'scripts/foundry/run.mjs intel --limit 40'
    TriggerKind = 'Daily'
    At = '08:30'
  },
  @{
    Name = 'NEON-Foundry-IntelWeekly'
    Description = 'NEON FOUNDRY F1 每周情报周刊流水线 (周日 21:00)'
    Arguments = 'scripts/foundry/run.mjs intel-weekly'
    TriggerKind = 'Weekly'
    DaysOfWeek = 'Sunday'
    At = '21:00'
  }
)

if ($Unregister) {
  foreach ($t in $Tasks) {
    $existing = Get-ScheduledTask -TaskName $t.Name -ErrorAction SilentlyContinue
    if ($null -eq $existing) {
      Write-Host "[Foundry] 计划任务不存在，跳过删除：$($t.Name)"
      continue
    }
    if ($PSCmdlet.ShouldProcess($t.Name, '注销 Windows 计划任务')) {
      Unregister-ScheduledTask -TaskName $t.Name -Confirm:$false
      Write-Host "[Foundry] 已删除计划任务：$($t.Name)"
    }
  }
  exit 0
}

$resolvedNode = $NodePath
if ($NodePath -eq 'node') {
  $candidates = @()
  $dshNode = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
  if (Test-Path $dshNode) { $candidates += $dshNode }
  $wbDir = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
  if (Test-Path $wbDir) {
    Get-ChildItem $wbDir -Directory | Sort-Object Name -Descending | ForEach-Object {
      $p = Join-Path $_.FullName 'node.exe'
      if (Test-Path $p) { $candidates += $p }
    }
  }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }

  foreach ($cand in $candidates) {
    try {
      $verStr = (& $cand -v 2>$null) -replace '^v', ''
      $major = [int]($verStr.Split('.')[0])
      if ($major -ge 22) {
        $resolvedNode = $cand
        break
      }
    } catch { }
  }
  if ($resolvedNode -eq 'node' -and $cmd) {
    $resolvedNode = $cmd.Source
  }
}

foreach ($t in $Tasks) {
  $action = New-ScheduledTaskAction -Execute $resolvedNode -Argument $t.Arguments -WorkingDirectory $ProjectRoot
  if ($t.TriggerKind -eq 'Daily') {
    $trigger = New-ScheduledTaskTrigger -Daily -At $t.At
  } else {
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $t.DaysOfWeek -At $t.At
  }
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

  if ($PSCmdlet.ShouldProcess($t.Name, "注册计划任务 ($($t.Description))")) {
    Register-ScheduledTask -TaskName $t.Name -Action $action -Trigger $trigger -Settings $settings -Description $t.Description -Force | Out-Null
    Write-Host "[Foundry] 已注册计划任务：$($t.Name) -> $resolvedNode $($t.Arguments) (工作目录: $ProjectRoot)"
  }
}
