param(
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'DevDesk\cargo-target'),
  [string]$BaseName = 'dev-release'
)

$ErrorActionPreference = 'Stop'
$Root = [System.IO.Path]::GetFullPath($Root)
New-Item -ItemType Directory -Force -Path $Root | Out-Null

$statePath = Join-Path $Root 'active-target.txt'
$currentName = $BaseName
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
  $stored = (Get-Content -LiteralPath $statePath -Raw -ErrorAction SilentlyContinue)
  if ($stored) {
    $stored = $stored.Trim()
    if ($stored -match '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
      $currentName = $stored
    }
  }
}

function Test-ReleaseCacheHealthy([string]$targetPath) {
  $libsqlite = Join-Path $targetPath 'release\build\libsqlite3-sys'
  if (-not (Test-Path -LiteralPath $libsqlite -PathType Container)) {
    return $true
  }
  foreach ($hashDir in @(Get-ChildItem -LiteralPath $libsqlite -Directory -ErrorAction SilentlyContinue)) {
    $outDir = Join-Path $hashDir.FullName 'out'
    $runDir = Join-Path $hashDir.FullName 'run'
    $hasBuildScriptRun = Test-Path -LiteralPath $runDir -PathType Container
    $hasCompiledSqlite =
      (Test-Path -LiteralPath (Join-Path $outDir 'sqlite3.lib') -PathType Leaf) -or
      (Test-Path -LiteralPath (Join-Path $outDir 'libsqlite3.a') -PathType Leaf) -or
      (Test-Path -LiteralPath (Join-Path $outDir 'sqlite3.o') -PathType Leaf)
    if (($hasBuildScriptRun -or $hasCompiledSqlite) -and
        -not (Test-Path -LiteralPath (Join-Path $outDir 'bindgen.rs') -PathType Leaf)) {
      return $false
    }
  }
  return $true
}

$targetPath = Join-Path $Root $currentName
if (-not (Test-ReleaseCacheHealthy $targetPath)) {
  # Cargo can keep a build-script fingerprint while its output file is gone. Do not
  # clean or reuse a cache that has compiled sqlite artifacts but no bindgen.rs:
  # keep it for diagnosis and point this launcher at a new persistent directory.
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $newName = "$BaseName-$stamp"
  $suffix = 2
  while (Test-Path -LiteralPath (Join-Path $Root $newName)) {
    $newName = "$BaseName-$stamp-$suffix"
    $suffix++
  }
  [Console]::Error.WriteLine(
    "Build cache $targetPath is missing libsqlite3-sys bindgen.rs. Keeping it unchanged and starting a fresh cache: $newName"
  )
  $currentName = $newName
  $targetPath = Join-Path $Root $currentName
}

New-Item -ItemType Directory -Force -Path $targetPath | Out-Null
Set-Content -LiteralPath $statePath -Value $currentName -Encoding Ascii
[Console]::Out.WriteLine($targetPath)
exit 0
