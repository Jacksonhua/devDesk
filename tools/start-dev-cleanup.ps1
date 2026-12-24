$ErrorActionPreference = 'Continue'

$repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$targetRoot = if ($env:CARGO_TARGET_DIR) {
  [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR)
} else {
  $statePath = Join-Path $env:LOCALAPPDATA 'DevDesk\cargo-target\active-target.txt'
  $targetName = 'dev-release'
  if (Test-Path -LiteralPath $statePath -PathType Leaf) {
    $stored = (Get-Content -LiteralPath $statePath -Raw -ErrorAction SilentlyContinue)
    if ($stored) {
      $stored = $stored.Trim()
      if ($stored -match '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
        $targetName = $stored
      }
    }
  }
  Join-Path $env:LOCALAPPDATA "DevDesk\cargo-target\$targetName"
}
$targetExe = [System.IO.Path]::GetFullPath((Join-Path $targetRoot 'release\devdesk.exe'))

function Stop-ProcessTree([int]$ProcessId, [string]$Label) {
  $running = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (-not $running) { return }
  Write-Host ("  closing {0} (PID {1})" -f $Label, $ProcessId)
  & taskkill.exe /PID $ProcessId /T /F *> $null
}

Write-Host 'Checking for an old DevDesk dev session...'

# The tauri CLI/pnpm/Vite wrappers are Node processes whose command lines contain
# this repo's apps/desktop path. Restrict the match to dev-server processes so an
# unrelated test runner or editor helper is never touched.
$nodeProcesses = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object {
    $_.CommandLine -and
    $_.CommandLine.IndexOf($repo, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    (
      $_.CommandLine -match '(?i)\\vite\\bin\\vite\.js' -or
      ($_.CommandLine -match '(?i)tauri' -and $_.CommandLine -match '(?i)\bdev\b')
    )
  }

$stoppedPids = @{}
foreach ($process in @($nodeProcesses | Sort-Object ParentProcessId, ProcessId)) {
  if ($stoppedPids.ContainsKey([int]$process.ProcessId)) { continue }
  $stoppedPids[[int]$process.ProcessId] = $true
  Stop-ProcessTree ([int]$process.ProcessId) $process.Name
}

# Also cover an old app window left behind after its Vite/CLI parent disappeared.
$targetApps = Get-CimInstance Win32_Process -Filter "Name = 'devdesk.exe'" |
  Where-Object {
    $_.ExecutablePath -and
    [System.IO.Path]::GetFullPath($_.ExecutablePath) -ieq $targetExe
  }
foreach ($process in @($targetApps)) {
  if ($stoppedPids.ContainsKey([int]$process.ProcessId)) { continue }
  $stoppedPids[[int]$process.ProcessId] = $true
  Stop-ProcessTree ([int]$process.ProcessId) $process.Name
}

$deadline = (Get-Date).AddSeconds(8)
do {
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 1420 -ErrorAction SilentlyContinue)
  if ($listeners.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)

if ($listeners.Count -gt 0) {
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($ownerPid in $owners) {
    $owner = Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $ownerPid) -ErrorAction SilentlyContinue
    if ($owner) {
      Write-Host ("  port 1420 is still held by {0} (PID {1}). Close it first." -f $owner.Name, $ownerPid)
    } else {
      Write-Host ("  port 1420 is still held by PID {0}. Close it first." -f $ownerPid)
    }
  }
  exit 1
}

Write-Host 'Old dev session is closed (or none was running).'
exit 0
