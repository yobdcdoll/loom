@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto :nonode
node "%~dp0scripts/start-loom.mjs" %*
set "LOOM_EXIT=%ERRORLEVEL%"
if not "%LOOM_EXIT%"=="0" goto :failed
exit /b %LOOM_EXIT%
:nonode
echo.
echo [LOOM] Node.js was not found.
echo Please install Node.js 24 or newer from https://nodejs.org/ and double-click start-loom.cmd again.
echo.
pause
exit /b 1
:failed
echo.
echo [LOOM] Launcher exited with code %LOOM_EXIT%. See the message above.
echo [LOOM] LOOM starts the local shell server on port 3717 by default; it wraps the Claude Code CLI you already have installed.
echo.
pause
exit /b %LOOM_EXIT%
