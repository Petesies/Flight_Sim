# Aerie flight sim launcher (Windows PowerShell).
# Right-click this file and choose "Run with PowerShell", or use the desktop shortcut
# created by tools\install-shortcut.ps1. Starts the local server and opens your browser.
# Close this window (or press Ctrl+C) to stop the sim.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Host.UI.RawUI.WindowTitle = 'Aerie flight sim (close this window to stop)'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host ''
    Write-Host '  Aerie needs Node.js 18 or newer, and it was not found.' -ForegroundColor Yellow
    Write-Host '  Install it from https://nodejs.org (the LTS version), then run this again.'
    Write-Host ''
    Read-Host '  Press Enter to close'
    exit 1
}
$version = (& $node.Source --version).TrimStart('v').Split('.')[0]
if ([int]$version -lt 18) {
    Write-Host "  Node.js $(& $node.Source --version) is too old. Aerie needs version 18 or newer." -ForegroundColor Yellow
    Read-Host '  Press Enter to close'
    exit 1
}
& $node.Source (Join-Path $PSScriptRoot 'server\serve.mjs') --open
