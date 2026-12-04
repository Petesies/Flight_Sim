@echo off
rem Aerie flight sim launcher for Windows machines where batch files are allowed.
rem If this window flashes and closes, or says the command prompt is disabled, use the
rem desktop shortcut (tools\install-shortcut.ps1) or Start-Aerie.ps1 instead.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Aerie needs Node.js 18 or newer: https://nodejs.org
  echo.
  pause
  exit /b 1
)
title Aerie flight sim - close this window to stop
node server\serve.mjs --open
pause
