#!/usr/bin/env bash
# M5 端到端：yt-dlp 视频下载（自动入库）+ 缩略图 + 暂停语义
set -uo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
EMAIL="${SHIQ_ADMIN_EMAIL:-admin@shiqu.local}"
PASSWORD="${SHIQ_ADMIN_PASSWORD:-shiqu-dev-password}"

TMP="$(mktemp -d)"
COOKIE="$TMP/c.txt"
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0
check() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    printf '  ok   %-40s %s\n' "$desc" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL %-40s expected=%s actual=%s\n' "$desc" "$expected" "$actual"
    fail=$((fail + 1))
  fi
}

curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"

echo "== 准备目标目录 =="
FOLDER=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' \
  -d "{\"name\":\"m5-$$\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")

echo "== 提交 yt-dlp 任务（强制 video 类型）=="
RESP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/downloads" -H 'content-type: application/json' \
  -d "{\"source\":\"https://www.w3schools.com/html/mov_bbb.mp4\",\"kind\":\"video\",\"targetParentId\":\"$FOLDER\"}")
TASK=$(printf '%s' "$RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
check "引擎是 ytdlp" "ytdlp" "$(printf '%s' "$RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['engine'])")"
check "类型是 video" "video" "$(printf '%s' "$RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['kind'])")"

status=""
for _ in $(seq 1 30); do
  sleep 2
  status=$(curl -s -b "$COOKIE" "$BASE/api/v1/downloads/$TASK" | python3 -c "import json,sys;print(json.load(sys.stdin)['status'])")
  case "$status" in done|failed|canceled) break;; esac
done
check "任务完成" "done" "$status"

NODE=$(curl -s -b "$COOKIE" "$BASE/api/v1/nodes?parentId=$FOLDER" | python3 -c "
import json,sys
print(next((i['id'] for i in json.load(sys.stdin)['items'] if (i['mime'] or '').startswith('video/')),''))
")
check "视频已入库" "1" "$([ -n "$NODE" ] && echo 1 || echo 0)"

if [ -n "$NODE" ]; then
  check "缩略图 200" "200" "$(curl -s -b "$COOKIE" -o "$TMP/t.jpg" -w '%{http_code}' "$BASE/api/v1/nodes/$NODE/thumb")"
  check "缩略图是 JPEG" "1" "$(file "$TMP/t.jpg" | grep -c 'JPEG image data')"
fi

echo "== yt-dlp 不支持暂停 =="
check "暂停返回 400" "400" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/downloads/$TASK/pause")"

echo "== 清理 =="
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/nodes/$FOLDER"
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/trash/$FOLDER"

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
