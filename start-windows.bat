@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 需要先装 Node.js：https://nodejs.org  装完再双击一次
  pause
  exit /b 1
)
echo 正在启动期货模拟盘...
start "" http://127.0.0.1:8901
node server.mjs
pause
