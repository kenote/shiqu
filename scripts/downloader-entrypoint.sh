#!/bin/sh
# downloader 容器入口：先装出网策略，再拉起 aria2。
set -eu

: "${ARIA2_RPC_SECRET:?ARIA2_RPC_SECRET 必须设置}"

DOWNLOAD_DIR="${DOWNLOAD_DIR:-/data/staging/download}"
SESSION="${ARIA2_SESSION:-/data/staging/aria2.session}"

mkdir -p "$DOWNLOAD_DIR"
touch "$SESSION"

/usr/local/bin/egress.sh || echo "[downloader] 出网策略未生效，继续启动（风险见开发文档 §10.1）" >&2

# 控制面（yt-dlp / 缩略图）跑在后台，aria2 仍是主进程
python3 /usr/local/bin/control.py &

# --seed-time=0：下完即停，不做种（v0.3 决策）
# --rpc-listen-all=true 是必须的：false 时 aria2 只监听 127.0.0.1，api 容器连不上。
# 6800 端口没有 publish，只在 backend 内网可达，并带 secret。
set -- \
  --enable-rpc \
  --rpc-listen-all=true \
  --rpc-listen-port=6800 \
  --rpc-secret="$ARIA2_RPC_SECRET" \
  --dir="$DOWNLOAD_DIR" \
  --save-session="$SESSION" \
  --save-session-interval=30 \
  --listen-port=6881-6999 \
  --enable-dht=true \
  --disable-ipv6=true \
  --enable-peer-exchange=true \
  --bt-enable-lpd=true \
  --seed-time=0 \
  --bt-save-metadata=false \
  --continue=true \
  --log=- \
  --log-level=notice

if [ -s "$SESSION" ]; then
  set -- "$@" "--input-file=$SESSION"
fi

exec aria2c "$@"
