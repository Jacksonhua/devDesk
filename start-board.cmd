@echo off
setlocal
cd /d "%~dp0"

echo Starting DevDesk task board at http://127.0.0.1:4317/
echo Press Ctrl+C in this window to stop it.
echo.

node tools\task-board\server.mjs --port 4317
endlocal
