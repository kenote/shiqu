#!/usr/bin/env bash
# 部署石渠到服务器：rsync 代码 → 远端构建 → compose 起服务。
#
#   ./scripts/deploy-server.sh your-server
#   ./scripts/deploy-server.sh your-server --no-build
#   ./scripts/deploy-server.sh your-server --pull
#
# 访问方式（默认只绑 127.0.0.1，ufw 不放行 8080）：
#   ssh -L 8080:127.0.0.1:8080 your-server
#   浏览器打开 http://127.0.0.1:8080
set -Eeuo pipefail

HOST="${1:-${SHIQ_HOST:-your-server}}"
REMOTE="${REMOTE_DIR:-/mnt/data/shiqu}"
BUILD_FLAG="--build"
PULL_IMAGES=0
case "${2:-}" in
  --no-build) BUILD_FLAG="" ;;
  --pull) BUILD_FLAG=""; PULL_IMAGES=1 ;;
  "") ;;
  *) echo "用法：$0 <ssh-host> [--no-build|--pull]" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# 这台机器的 SSH 握手有时很慢，给足超时并保活，避免 rsync/部署半路断开
SSH_OPTS=(-o ConnectTimeout=30 -o ServerAliveInterval=10 -o ServerAliveCountMax=3)

echo "[deploy] 同步代码 → $HOST:$REMOTE/app"
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p $REMOTE/app $REMOTE/drive $REMOTE/pg $REMOTE/backups"

rsync -az --delete -e "ssh -o ConnectTimeout=30 -o ServerAliveInterval=10" \
  --exclude node_modules --exclude '*/node_modules' \
  --exclude dist --exclude '*/dist' \
  --exclude .git --exclude .env --exclude 'backups' --exclude '.DS_Store' \
  "$ROOT/" "$HOST:$REMOTE/app/"

echo "[deploy] 远端生成配置（已存在则保留）"
ssh "${SSH_OPTS[@]}" "$HOST" "REMOTE=$REMOTE BUILD_FLAG='$BUILD_FLAG' PULL_IMAGES='$PULL_IMAGES' bash -s" <<'REMOTE_SCRIPT'
set -Eeuo pipefail
cd "$REMOTE/app"
ENV_FILE="$REMOTE/app/.env"

if [ ! -f "$ENV_FILE" ]; then
  ADMIN_PASS="$(openssl rand -base64 12 | tr -d '/+=' | head -c 16)"
  cat > "$ENV_FILE" <<EOF
POSTGRES_USER=shiqu
POSTGRES_PASSWORD=$(openssl rand -hex 16)
POSTGRES_DB=shiqu
ARIA2_RPC_SECRET=$(openssl rand -hex 16)
INTERNAL_TOKEN=$(openssl rand -hex 24)
APP_SECRET=$(openssl rand -hex 32)
COOKIE_SECRET=$(openssl rand -hex 32)
METRICS_TOKEN=$(openssl rand -hex 16)
SHIQ_ADMIN_EMAIL=admin@shiqu.local
SHIQ_ADMIN_PASSWORD=$ADMIN_PASS
SHIQ_VERSION=0.1.0
TZ=Asia/Shanghai
# 阶段 B：Caddy 反代 + TLS
TRUST_PROXY=true
COOKIE_SECURE=true
EOF
  chmod 600 "$ENV_FILE"
  echo
  echo "================ 首次部署，管理员凭据 ================"
  echo "  邮箱：admin@shiqu.local"
  echo "  密码：$ADMIN_PASS"
  echo "  已写入 $ENV_FILE（600），请立刻保存并考虑改掉"
  echo "====================================================="
  echo
else
  echo "[deploy] 已有 .env，沿用（要重建请先删除 $ENV_FILE）"
fi

cd "$REMOTE/app"
if [ "$PULL_IMAGES" = "1" ]; then
  echo "[deploy] 拉取 GHCR 镜像（需先在 .env 设置 SHIQ_API_IMAGE / SHIQ_DOWNLOADER_IMAGE）"
  docker compose --env-file "$ENV_FILE" -f deploy/compose.server.yaml pull api downloader
  docker compose --env-file "$ENV_FILE" -f deploy/compose.server.yaml up -d
else
  docker compose --env-file "$ENV_FILE" -f deploy/compose.server.yaml up -d $BUILD_FLAG
fi
docker compose --env-file "$ENV_FILE" -f deploy/compose.server.yaml ps
REMOTE_SCRIPT

echo
echo "[deploy] 健康检查"
ssh "${SSH_OPTS[@]}" "$HOST" 'sleep 5; curl -s -o /dev/null -w "health=%{http_code}\n" http://127.0.0.1:8080/healthz || true'

echo
echo "访问：https://shiqu.example.com（阶段 B，Caddy + TLS）"
echo "调试：ssh -L 8080:127.0.0.1:8080 $HOST"
echo "注意：已开 COOKIE_SECURE，用 http 隧道登录不会保留会话，只能在 https 下用浏览器。"
