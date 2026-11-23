#!/usr/bin/env bash
# M1 端到端冒烟：登录 → 分片上传（含断点）→ 秒传 → 列表 → Range/ETag → 配额/重名
set -uo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
EMAIL="${SHIQ_ADMIN_EMAIL:-admin@shiqu.local}"
PASSWORD="${SHIQ_ADMIN_PASSWORD:-shiqu-dev-password}"

TMP="$(mktemp -d)"
COOKIE="$TMP/cookies.txt"
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0

check() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    printf '  ok   %-46s %s\n' "$desc" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL %-46s expected=%s actual=%s\n' "$desc" "$expected" "$actual"
    fail=$((fail + 1))
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

json_get() {
  python3 -c "import json,sys;d=json.load(sys.stdin);print(d$1)" 2>/dev/null
}

echo "== 登录 =="
code=$(curl -s -o "$TMP/login-bad.json" -w '%{http_code}' -X POST "$BASE/api/v1/auth/login" \
  -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"wrong-password\"}")
check "错误密码返回 401" "401" "$code"

code=$(curl -s -c "$COOKIE" -o "$TMP/login.json" -w '%{http_code}' -X POST "$BASE/api/v1/auth/login" \
  -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")
check "正确密码返回 200" "200" "$code"
check "/auth/me 可用" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' "$BASE/api/v1/auth/me")"
check "未登录访问文件列表 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/nodes")"

echo "== 造一个 20MiB 的“视频” =="
SRC="$TMP/sample.mp4"
dd if=/dev/urandom of="$SRC" bs=1m count=20 status=none
SIZE=$(wc -c <"$SRC" | tr -d ' ')
SRC_SHA=$(sha256_of "$SRC")
echo "  大小 ${SIZE}，sha256 ${SRC_SHA:0:16}…"

NAME="smoke-$(date +%s).mp4"

create=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME\",\"size\":$SIZE,\"sha256\":\"$SRC_SHA\"}")
UPLOAD_ID=$(printf '%s' "$create" | json_get "['id']")
CHUNK_SIZE=$(printf '%s' "$create" | json_get "['chunkSize']")
CHUNK_COUNT=$(printf '%s' "$create" | json_get "['chunkCount']")
check "建上传会话" "3" "$CHUNK_COUNT"
echo "  upload=$UPLOAD_ID chunk=${CHUNK_SIZE}B count=$CHUNK_COUNT"

echo "== 断点：先传 0 和 2，再补 1 =="
split_chunk() {
  local idx="$1" path="$TMP/chunk-$1.bin"
  dd if="$SRC" of="$path" bs="$CHUNK_SIZE" skip="$idx" count=1 status=none
  printf '%s' "$path"
}

for idx in 0 2; do
  path=$(split_chunk "$idx")
  code=$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X PUT \
    "$BASE/api/v1/uploads/$UPLOAD_ID/chunks/$idx" \
    -H 'content-type: application/octet-stream' --data-binary "@$path")
  check "上传分片 $idx" "200" "$code"
done

received=$(curl -s -b "$COOKIE" "$BASE/api/v1/uploads/$UPLOAD_ID" | json_get "['received']")
check "会话记录已收分片" "[0, 2]" "$received"

# 重复传同一个分片应当幂等
path=$(split_chunk 0)
check "分片 0 重传幂等" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X PUT \
  "$BASE/api/v1/uploads/$UPLOAD_ID/chunks/0" -H 'content-type: application/octet-stream' --data-binary "@$path")"

path=$(split_chunk 1)
check "补传分片 1" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X PUT \
  "$BASE/api/v1/uploads/$UPLOAD_ID/chunks/1" -H 'content-type: application/octet-stream' --data-binary "@$path")"

complete=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$UPLOAD_ID/complete")
NODE_ID=$(printf '%s' "$complete" | json_get "['nodeId']")
DEDUPED=$(printf '%s' "$complete" | json_get "['deduped']")
check "完成上传" "False" "$DEDUPED"
echo "  node=$NODE_ID"

echo "== 列表 =="
list=$(curl -s -b "$COOKIE" "$BASE/api/v1/nodes")
found=$(printf '%s' "$list" | python3 -c \
  "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$NODE_ID'))")
check "列表里能找到刚传的文件" "1" "$found"

echo "== 下载与 Range =="
curl -s -b "$COOKIE" -o "$TMP/downloaded.mp4" "$BASE/api/v1/nodes/$NODE_ID/content"
check "整包 sha256 一致" "$SRC_SHA" "$(sha256_of "$TMP/downloaded.mp4")"

headers=$(curl -s -b "$COOKIE" -I "$BASE/api/v1/nodes/$NODE_ID/content")
status=$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -I "$BASE/api/v1/nodes/$NODE_ID/content")
check "HEAD 200" "200" "$status"
check "Accept-Ranges: bytes" "1" "$(printf '%s' "$headers" | grep -ci 'accept-ranges: bytes')"
etag=$(printf '%s' "$headers" | awk 'BEGIN{IGNORECASE=1} /^etag:/{gsub(/\r/,""); print $2}')
check "ETag 是强校验（sha256）" "\"$SRC_SHA\"" "$etag"

ranged=$(curl -s -b "$COOKIE" -D "$TMP/range.head" -o "$TMP/range.bin" -H 'Range: bytes=1000-1999' \
  "$BASE/api/v1/nodes/$NODE_ID/content" -w '%{http_code}')
check "Range 命中 206" "206" "$ranged"
check "Content-Range 正确" "1" "$(grep -ci "content-range: bytes 1000-1999/$SIZE" "$TMP/range.head")"
check "分片长度 1000" "1000" "$(wc -c <"$TMP/range.bin" | tr -d ' ')"

suffix=$(curl -s -b "$COOKIE" -D "$TMP/suffix.head" -o "$TMP/suffix.bin" -w '%{http_code}' \
  -H 'Range: bytes=-500' "$BASE/api/v1/nodes/$NODE_ID/content")
check "后缀 Range 206" "206" "$suffix"
check "后缀长度 500" "500" "$(wc -c <"$TMP/suffix.bin" | tr -d ' ')"

check "越界 Range 416" "416" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -H 'Range: bytes=999999999-' "$BASE/api/v1/nodes/$NODE_ID/content")"

check "If-Range 不匹配 → 200 全量" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -H 'If-Range: "not-the-etag"' -H 'Range: bytes=0-99' "$BASE/api/v1/nodes/$NODE_ID/content")"
check "If-Range 匹配 → 206" "206" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -H "If-Range: $etag" -H 'Range: bytes=0-99' "$BASE/api/v1/nodes/$NODE_ID/content")"
check "If-None-Match → 304" "304" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -H "If-None-Match: $etag" "$BASE/api/v1/nodes/$NODE_ID/content")"

echo "== 秒传：同内容换个名字 =="
NAME2="smoke-dup-$(date +%s).mp4"
create2=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME2\",\"size\":$SIZE,\"sha256\":\"$SRC_SHA\"}")
UPLOAD2=$(printf '%s' "$create2" | json_get "['id']")
for idx in 0 1 2; do
  path=$(split_chunk "$idx")
  curl -s -b "$COOKIE" -o /dev/null -X PUT "$BASE/api/v1/uploads/$UPLOAD2/chunks/$idx" \
    -H 'content-type: application/octet-stream' --data-binary "@$path"
done
complete2=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$UPLOAD2/complete")
check "第二次上传命中秒传" "True" "$(printf '%s' "$complete2" | json_get "['deduped']")"

used=$(curl -s -b "$COOKIE" "$BASE/api/v1/nodes" | json_get "['quota']['usedBytes']")
echo "  配额已用 ${used}（2 × ${SIZE}）"

echo "== 重名 =="
create3=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME\",\"size\":$SIZE}")
UPLOAD3=$(printf '%s' "$create3" | json_get "['id']")
for idx in 0 1 2; do
  path=$(split_chunk "$idx")
  curl -s -b "$COOKIE" -o /dev/null -X PUT "$BASE/api/v1/uploads/$UPLOAD3/chunks/$idx" \
    -H 'content-type: application/octet-stream' --data-binary "@$path"
done
complete3=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$UPLOAD3/complete")
BASE_NAME="${NAME%.*}"
EXT_NAME="${NAME##*.}"
check "同名自动加后缀" "$BASE_NAME (2).$EXT_NAME" "$(printf '%s' "$complete3" | json_get "['node']['name']")"
NODE3=$(printf '%s' "$complete3" | json_get "['nodeId']")

echo "== 非法文件名 =="
check "带斜杠的名字被拒" "400" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d '{"name":"../etc/passwd","size":10}')"
check "Windows 保留名被拒" "400" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d '{"name":"CON.txt","size":10}')"

echo "== 配额 =="
HUGE=$((1024 * 1024 * 1024 * 1024))
# 注意：不要把带转义引号的 JSON 直接写进 check 的 "$( ... )" 里，
# bash 3.2 在外层双引号内会错判内层引号，把一条命令拆成两条。
quota_code=$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' \
  -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"huge.bin\",\"size\":$HUGE}")
check "超配额 507" "507" "$quota_code"

echo "== 清理 =="
NODE2=$(printf '%s' "$complete2" | json_get "['nodeId']")
for id in "$NODE_ID" "$NODE2" "$NODE3"; do
  [ -n "$id" ] || continue
  curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/nodes/$id"
  curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/trash/$id"
done

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
