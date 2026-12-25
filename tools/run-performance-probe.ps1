param(
    [string]$TargetDir = $(if ($env:CARGO_TARGET_DIR) {
            $env:CARGO_TARGET_DIR
        } else {
            Join-Path $env:TEMP 'devdesk-targets\0034'
        }),
    [ValidateSet('debug', 'release')]
    [string]$Profile = 'release'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$manifest = Join-Path $repoRoot 'apps\desktop\src-tauri\Cargo.toml'
$env:CARGO_TARGET_DIR = $TargetDir

cargo build --manifest-path $manifest --profile $Profile --example performance_probe
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$exe = Join-Path $TargetDir "$Profile\examples\performance_probe.exe"
$stdout = Join-Path $TargetDir "0034-probe-$Profile.log"
$stderr = Join-Path $TargetDir "0034-probe-$Profile.stderr.log"
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$process = Start-Process -FilePath $exe -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
if ($null -eq $process) { throw 'Could not start performance_probe.exe' }
# Opening the handle before the process exits makes ExitCode available reliably
# on Windows PowerShell 5.1 even when stdout/stderr are redirected.
$null = $process.Handle
$peakWorkingSet = 0L
$cpuMs = 0.0

while (-not $process.HasExited) {
    try {
        $process.Refresh()
        if ($process.PeakWorkingSet64 -gt $peakWorkingSet) {
            $peakWorkingSet = $process.PeakWorkingSet64
        }
        $cpuMs = [Math]::Max($cpuMs, $process.TotalProcessorTime.TotalMilliseconds)
    } catch {
        # The process may exit between HasExited and Refresh.
    }
    Start-Sleep -Milliseconds 25
}
$process.WaitForExit()
$stopwatch.Stop()
$exitCode = $process.ExitCode
try {
    $process.Refresh()
    $cpuMs = [Math]::Max($cpuMs, $process.TotalProcessorTime.TotalMilliseconds)
} catch {
    # Keep the last sampled CPU time.
}

Write-Output (
    'DEV_DESK_PROBE_RUN profile={0} exit={1} elapsedMs={2} cpuMs={3} peakWorkingSetMiB={4} log={5}' -f
    $Profile, $exitCode, [Math]::Round($stopwatch.Elapsed.TotalMilliseconds),
    [Math]::Round($cpuMs), [Math]::Round($peakWorkingSet / 1MB, 1), $stdout
)
if ($exitCode -ne 0) {
    Get-Content $stderr -Tail 40
}
exit $exitCode
