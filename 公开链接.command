#!/bin/sh
# 双击：起服务 + 起公网隧道，打印一个 https 链接，发给朋友就能点开玩
cd "$(dirname "$0")" || exit 1
BIN="./bin/cloudflared"

if [ ! -x "$BIN" ]; then
  mkdir -p bin
  ARCH=$(uname -m)
  case "$ARCH" in
    arm64) A=arm64 ;;
    *) A=amd64 ;;
  esac
  echo "第一次用，先下载 cloudflared（约 40MB，只下一次）…"
  curl -L --max-time 300 -o /tmp/cloudflared.tgz \
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$A.tgz" || {
    echo "下载失败，检查网络后重试"; exit 1; }
  tar -xzf /tmp/cloudflared.tgz -C bin cloudflared || exit 1
  chmod +x "$BIN"
  rm -f /tmp/cloudflared.tgz
fi

if ! curl -s -o /dev/null --max-time 3 http://127.0.0.1:8901/; then
  echo "启动本地服务…"
  HOST=0.0.0.0 nohup node server.mjs > server.log 2>&1 &
  sleep 2
fi

echo "正在建立公网隧道，等 10 秒左右…"
echo

"$BIN" tunnel --url http://127.0.0.1:8901 --no-autoupdate 2>&1 | while IFS= read -r line; do
  case "$line" in
    *https://*.trycloudflare.com*)
      URL=$(echo "$line" | grep -o 'https://[a-z0-9.-]*\.trycloudflare\.com' | head -1)
      printf '\n  ================================================\n'
      printf '   发给朋友的链接：\n\n   %s\n\n' "$URL"
      printf '   打开后先填个昵称，排行榜上就能看到彼此\n'
      printf '   这个窗口别关，关了链接就失效\n'
      printf '  ================================================\n\n'
      ;;
    *"ERR"*)
      echo "  [隧道] $line"
      ;;
  esac
done
