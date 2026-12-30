# BATON thin-shell trial launcher (PowerShell mirror of start-baton.cmd).
# Starts the local shell server on port 3717, waits for /api/health, then opens the browser.
# The shell wraps the local Claude Code CLI; optional .env (repo root or %USERPROFILE%\.baton\.env)
# is read by scripts/start-baton.mjs and never printed.
# Usage: powershell -ExecutionPolicy Bypass -File .\start-baton.ps1 [--no-open] [--port 3717]
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "[BATON] 没有找到 Node.js。请先安装 Node.js 24 或更高版本：https://nodejs.org/ ，然后重试。"
  exit 1
}

& node (Join-Path $PSScriptRoot "scripts\start-baton.mjs") @args
exit $LASTEXITCODE
