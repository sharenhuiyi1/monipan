#!/bin/sh
# 双击启动期货模拟盘，关掉终端窗口就停止
cd "$(dirname "$0")" || exit 1
URL="http://127.0.0.1:8901"
if lsof -nP -iTCP:8901 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "模拟盘已经在跑 → $URL"
  open "$URL"
  sleep 1
  exit 0
fi
echo "正在启动 → $URL（关掉这个窗口就停止服务）"
open "$URL" 2>/dev/null
exec node server.mjs
