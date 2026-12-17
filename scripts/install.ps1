<#
.SYNOPSIS
  Install or update the quota-monitor Antigravity plugin into %USERPROFILE%\.gemini\config\plugins\quota-monitor.
#>
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeModules = Join-Path $projectRoot 'node_modules'
$distServer = Join-Path $projectRoot 'dist\server.cjs'
$distHtml = Join-Path $projectRoot 'dist\dashboard.html'

if (-not (Test-Path $distServer) -or -not (Test-Path $distHtml)) {
  Push-Location $projectRoot
  try {
    if (-not (Test-Path $nodeModules)) {
      Write-Host 'Installing npm dependencies...' -ForegroundColor Cyan
      npm install
    }
    Write-Host 'Building plugin bundle...' -ForegroundColor Cyan
    npm run build
  } finally {
    Pop-Location
  }
}

$targetDir = Join-Path $env:USERPROFILE '.gemini\config\plugins\quota-monitor'
New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $targetDir 'dist') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $targetDir 'assets') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $targetDir 'skills\quota-monitor') | Out-Null

Copy-Item -Force (Join-Path $projectRoot 'plugin.json') (Join-Path $targetDir 'plugin.json')
Copy-Item -Force (Join-Path $projectRoot 'mcp_config.json') (Join-Path $targetDir 'mcp_config.json')
Copy-Item -Force (Join-Path $projectRoot 'README.md') (Join-Path $targetDir 'README.md')
Copy-Item -Force (Join-Path $projectRoot 'assets\logo.svg') (Join-Path $targetDir 'assets\logo.svg')
Copy-Item -Force (Join-Path $projectRoot 'skills\quota-monitor\SKILL.md') (Join-Path $targetDir 'skills\quota-monitor\SKILL.md')
Copy-Item -Force $distServer (Join-Path $targetDir 'dist\server.cjs')
Copy-Item -Force $distHtml (Join-Path $targetDir 'dist\dashboard.html')
$distHelper = Join-Path $projectRoot 'dist\run-hidden.exe'
if (Test-Path $distHelper) {
  Copy-Item -Force $distHelper (Join-Path $targetDir 'dist\run-hidden.exe')
}

Write-Host "Installed quota-monitor plugin to: $targetDir" -ForegroundColor Green
Write-Host 'Next steps:' -ForegroundColor Yellow
Write-Host '  1. If agy CLI is not installed yet, run: irm https://antigravity.google/cli/install.ps1 | iex'
Write-Host '  2. Run `agy` once in terminal to sign in with your Google account.'
Write-Host '  3. Open Antigravity App -> side pane "+" menu or left sidebar -> "额度监控".'
