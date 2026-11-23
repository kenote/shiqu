#!/usr/bin/env bash
# M2 端到端：建目录 / 移动重命名 / 防环 / 软删 / 同名重建 / 还原冲突 / 彻底删除与配额回落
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
    printf '  ok   %-44s %s\n' "$desc" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL %-44s expected=%s actual=%s\n' "$desc" "$expected" "$actual"
    fail=$((fail + 1))
  fi
}

jget() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d$1)" 2>/dev/null; }
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

api() { curl -s -b "$COOKIE" "$@"; }

# 上传一个小文件，回显 nodeId
upload_file() {
  local path="$1" parent="$2" name="$3"
  local size sha up id
  size=$(wc -c <"$path" | tr -d ' ')
  sha=$(sha256_of "$path")
  if [ -n "$parent" ]; then
    up=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
      -d "{\"name\":\"$name\",\"size\":$size,\"sha256\":\"$sha\",\"parentId\":\"$parent\"}")
  else
    up=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
      -d "{\"name\":\"$name\",\"size\":$size,\"sha256\":\"$sha\"}")
  fi
  id=$(printf '%s' "$up" | jget "['id']")
  curl -s -b "$COOKIE" -o /dev/null -X PUT "$BASE/api/v1/uploads/$id/chunks/0" \
    -H 'content-type: application/octet-stream' --data-binary "@$path"
  curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$id/complete" | jget "['nodeId']"
}

echo "== 登录 =="
curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"

USED0=$(api "$BASE/api/v1/nodes" | jget "['quota']['usedBytes']")
echo "  起始用量 ${USED0}B"

echo "== 建目录 =="
P="t$(date +%s)"
PA="${P}A"; PB="${P}B"; PC="${P}C"; PD="${P}D"
A=$(api -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' -d "{\"name\":\"$PA\"}" | jget "['id']")
check "根下建 A" "1" "$([ -n "$A" ] && echo 1 || echo 0)"
B=$(api -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' -d "{\"name\":\"$PB\",\"parentId\":\"$A\"}" | jget "['id']")
check "A 下建 B" "1" "$([ -n "$B" ] && echo 1 || echo 0)"
check "A 里能看到 B" "1" "$(api "$BASE/api/v1/nodes?parentId=$A" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$B'))")"
code=$(api -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' -d "{\"name\":\"$PA\"}")
check "同名目录 409" "409" "$code"

echo "== 移动 / 重命名 =="
check "把 B 移到根" "200" "$(api -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/v1/nodes/$B" -H 'content-type: application/json' -d '{"parentId":null}')"
check "B 现在在根" "1" "$(api "$BASE/api/v1/nodes" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$B'))")"
code=$(api -X PATCH "$BASE/api/v1/nodes/$B" -H 'content-type: application/json' -d "{\"name\":\"$PC\"}" | jget "['name']")
check "B 重命名为 C" "$PC" "$code"

C=$(api "$BASE/api/v1/nodes" | python3 -c "import json,sys;print([i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='$PC'][0])")
D=$(api -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' -d "{\"name\":\"$PD\",\"parentId\":\"$C\"}" | jget "['id']")
check "防环：把 C 移进 D" "409" "$(api -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/v1/nodes/$C" -H 'content-type: application/json' -d "{\"parentId\":\"$D\"}")"
check "把 C 移进自己" "409" "$(api -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/v1/nodes/$C" -H 'content-type: application/json' -d "{\"parentId\":\"$C\"}")"
check "移动后子节点路径正确" "/$PC/$PD" "$(api "$BASE/api/v1/nodes/$D" | jget "['path']")"

echo "== 上传一个 1MiB 文件到 C =="
dd if=/dev/urandom of="$TMP/f.bin" bs=1m count=1 status=none
F=$(upload_file "$TMP/f.bin" "$C" "inside.bin")
check "文件已入库" "1" "$([ -n "$F" ] && echo 1 || echo 0)"
USED1=$(api "$BASE/api/v1/nodes" | jget "['quota']['usedBytes']")
check "用量增加了 1MiB" "1048576" "$((USED1 - USED0))"

echo "== 软删 =="
check "删除整个 C" "204" "$(api -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/nodes/$C")"
check "根目录看不到 C" "0" "$(api "$BASE/api/v1/nodes" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$C'))")"
trash=$(api "$BASE/api/v1/trash")
check "回收站里有 C" "1" "$(printf '%s' "$trash" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$C'))")"
check "回收站统计子树大小" "1048576" "$(printf '%s' "$trash" | python3 -c "import json,sys;print([i['totalSize'] for i in json.load(sys.stdin)['items'] if i['id']=='$C'][0])")"
check "回收站统计文件数" "1" "$(printf '%s' "$trash" | python3 -c "import json,sys;print([i['fileCount'] for i in json.load(sys.stdin)['items'] if i['id']=='$C'][0])")"

echo "== 同名重建（验证路径唯一索引已排除已删） =="
code=$(api -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/folders" -H 'content-type: application/json' -d "{\"name\":\"$PC\"}")
check "再建一个 C" "201" "$code"

echo "== 还原 =="
check "同名冲突时还原 409" "409" "$(api -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/trash/$C/restore")"

echo "== 彻底删除 =="
purge=$(api -X DELETE "$BASE/api/v1/trash/$C")
check "释放 1MiB" "1048576" "$(printf '%s' "$purge" | jget "['freedBytes']")"
check "删掉 1 个 blob" "1" "$(printf '%s' "$purge" | jget "['removedBlobs']")"
check "用量回到起点" "$USED0" "$(api "$BASE/api/v1/nodes" | jget "['quota']['usedBytes']")"
check "回收站里没有了" "0" "$(api "$BASE/api/v1/trash" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['id']=='$C'))")"

echo "== 根目录保护 =="
ROOT=$(api "$BASE/api/v1/nodes" | jget "['ancestors'][0]['id']")
check "不能删根目录" "400" "$(api -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/nodes/$ROOT")"
check "不能移动根目录" "400" "$(api -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/v1/nodes/$ROOT" -H 'content-type: application/json' -d '{"name":"x"}')"

echo "== 清理 =="
LEFT=$(api "$BASE/api/v1/nodes" | python3 -c "import json,sys;print([i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='$PA'][0])" 2>/dev/null)
if [ -n "$LEFT" ]; then
  api -o /dev/null -X DELETE "$BASE/api/v1/nodes/$LEFT"
  api -o /dev/null -X DELETE "$BASE/api/v1/trash/$LEFT"
  NEWC=$(api "$BASE/api/v1/nodes" | python3 -c "import json,sys;print([i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='$PC'][0])" 2>/dev/null)
  [ -n "$NEWC" ] && api -o /dev/null -X DELETE "$BASE/api/v1/nodes/$NEWC" && api -o /dev/null -X DELETE "$BASE/api/v1/trash/$NEWC"
fi

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
