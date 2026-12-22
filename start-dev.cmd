@echo off
setlocal
cd /d "%~dp0"

echo Starting DevDesk in development mode...
echo Press Ctrl+C in this window to stop it.
echo.

rem Use an isolated build cache and release dev profile. The shared debug target
rem on this machine fails in the MSVC SQLite build with cl.exe D8050.
set "CARGO_TARGET_DIR=%TEMP%\devdesk-targets\open-fresh"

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
