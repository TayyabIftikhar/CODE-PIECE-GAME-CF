@echo off
title Rung online server
cd /d "%~dp0"
where node >nul 2>nul
if not errorlevel 1 (
  node server.js --open
  goto done
)
rem No Node installed: VS Code ships with one, so borrow it.
set "VSCODE=%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe"
if not exist "%VSCODE%" set "VSCODE=%ProgramFiles%\Microsoft VS Code\Code.exe"
if exist "%VSCODE%" (
  set ELECTRON_RUN_AS_NODE=1
  "%VSCODE%" server.js --open
  goto done
)
echo Please install Node.js from https://nodejs.org and run this file again.
:done
pause
