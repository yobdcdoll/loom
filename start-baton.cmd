@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto :nonode
node "%~dp0scripts/start-baton.mjs" %*
set "BATON_EXIT=%ERRORLEVEL%"
if not "%BATON_EXIT%"=="0" goto :failed
exit /b %BATON_EXIT%
:nonode
echo.
echo [BATON] Node.js was not found.
echo Please install Node.js 24 or newer from https://nodejs.org/ and double-click start-baton.cmd again.
echo.
pause
exit /b 1
:failed
echo.
echo [BATON] Launcher exited with code %BATON_EXIT%. See the message above.
echo [BATON] BATON starts the local shell server on port 3717 by default; it wraps the Claude Code CLI you already have installed.
echo.
pause
exit /b %BATON_EXIT%
