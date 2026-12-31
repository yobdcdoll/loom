# LOOM thin-shell trial launcher (PowerShell mirror of start-loom.cmd).
# Starts the local shell server on port 3717, waits for /api/health, then opens the browser.
# The shell wraps the local Claude Code CLI; optional .env (repo root or %USERPROFILE%\.loom\.env)
# is read by scripts/start-loom.mjs and never printed.
# Usage: powershell -ExecutionPolicy Bypass -File .\start-loom.ps1 [--no-open] [--port 3717]
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "[LOOM] Node.js was not found. Please install Node.js 24 or newer from https://nodejs.org/ and try again."
  exit 1
}

& node (Join-Path $PSScriptRoot "scripts\start-loom.mjs") @args
exit $LASTEXITCODE
