#!/usr/bin/env bash
# M4 端到端：离线下载（SSRF 拦截 / HTTP 直链→自动入库 / 并发限制 / SSE / 取消）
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

create() {
  local parent="${2:-}"
  if [ -n "$parent" ]; then
    curl -s -b "$COOKIE" -o "$TMP/resp.json" -w '%{http_code}' -X POST "$BASE/api/v1/downloads" \
      -H 'content-type: application/json' -d "{\"source\":\"$1\",\"targetParentId\":\"$parent\"}"
  else
    curl -s -b "$COOKIE" -o "$TMP/resp.json" -w '%{http_code}' -X POST "$BASE/api/v1/downloads" \
      -H 'content-type: application/json' -d "{\"source\":\"$1\"}"
  fi
}

echo "== SSRF 拦截 =="
check "127.0.0.1 400" "400" "$(create 'http://127.0.0.1:6379')"
check "169.254.169.254 400" "400" "$(create 'http://169.254.169.254/latest/meta-data/')"
check "file:// 400" "400" "$(create 'file:///etc/passwd')"
check "内网域名解析 400" "400" "$(create 'http://localhost:8080/healthz')"

echo "== HTTP 直链下载 =="
# 下到独立目录里，避免和已有 index.html 重名
FOLDER=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' \
  -d "{\"name\":\"dl-smoke-$$\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
code=$(create 'https://example.com/' "$FOLDER")
check "建任务 201" "201" "$code"
TASK=$(python3 -c "import json;print(json.load(open('$TMP/resp.json'))['id'])")

status=""
for _ in $(seq 1 20); do
  sleep 2
  status=$(curl -s -b "$COOKIE" "$BASE/api/v1/downloads/$TASK" | python3 -c "import json,sys;print(json.load(sys.stdin)['status'])")
  case "$status" in done|failed) break;; esac
done
check "任务完成" "done" "$status"

NODE=$(curl -s -b "$COOKIE" "$BASE/api/v1/nodes?parentId=$FOLDER" | python3 -c "
import json,sys
print(next((i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='index.html'),''))
")
check "文件已自动入库" "1" "$([ -n "$NODE" ] && echo 1 || echo 0)"
if [ -n "$NODE" ]; then
  check "内容正确" "1" "$(curl -s -b "$COOKIE" "$BASE/api/v1/nodes/$NODE/content" | grep -c 'Example Domain')"
fi

echo "== 并发限制 =="
# 三个不同的 infohash，避免被「重复链接」拦截误判
M1='magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=one'
M2='magnet:?xt=urn:btih:1111111111111111111111111111111111111111&dn=two'
M3='magnet:?xt=urn:btih:2222222222222222222222222222222222222222&dn=three'
c1=$(create "$M1")
c2=$(create "$M2")
# 前两个可能已失败（无 peer），失败的不占并发；所以这里用「连续快速提交」观察 429
c3=$(create "$M3")
echo "  三次提交：$c1 $c2 $c3"
check "至少有一次被并发限制拒绝" "1" "$(printf '%s %s %s' "$c1" "$c2" "$c3" | grep -c '429')"

echo "== SSE =="
sse=$(timeout 4 curl -s -N -b "$COOKIE" "$BASE/api/v1/tasks/stream" | head -c 120)
check "收到 tasks 事件" "1" "$(printf '%s' "$sse" | grep -c 'event: tasks')"

echo "== 清理 =="
for id in $(curl -s -b "$COOKIE" "$BASE/api/v1/downloads" | python3 -c "
import json,sys
print(' '.join(t['id'] for t in json.load(sys.stdin)['items'] if t['status'] in ('running','paused','queued')))
"); do
  curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/downloads/$id"
done

curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/nodes/$FOLDER"
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/trash/$FOLDER"

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
