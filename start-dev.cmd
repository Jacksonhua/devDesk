@echo off
setlocal
cd /d "%~dp0"

echo Starting DevDesk in development mode...
echo Press Ctrl+C in this window to stop it.
echo.

rem Use a persistent isolated build cache and release dev profile. Do not put it
rem under %TEMP%: temporary-cleanup tools have removed libsqlite3-sys bindgen.rs.
rem The helper also rotates away from a cache that already lost that file, while
rem keeping the bad directory intact for diagnosis.
set "CARGO_TARGET_DIR="
for /f "usebackq delims=" %%T in (`powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start-dev-target.ps1"`) do set "CARGO_TARGET_DIR=%%T"
if not defined CARGO_TARGET_DIR (
  echo.
  echo Could not prepare the DevDesk build cache. See the message above.
  pause
  exit /b 1
)
echo Build cache: %CARGO_TARGET_DIR%

rem One launcher owns both Vite (port 1420) and the native window. Close any old
rem DevDesk dev session first so a second Vite cannot fail on the port lock.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start-dev-cleanup.ps1"
if errorlevel 1 (
  echo.
  echo Could not close the old DevDesk dev session. See the message above.
  pause
  exit /b 1
)

call pnpm --dir "%~dp0apps\desktop" tauri dev --release
if errorlevel 1 (
  echo.
  echo DevDesk dev mode exited with an error. See the messages above.
  pause
)

endlocal
