#!/usr/bin/env bash
# M2b 端到端：分享创建 / 提取码 / 次数限制 / 撤销 / 过期 / 删除保护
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
    printf '  ok   %-40s %s\n' "$desc" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL %-40s expected=%s actual=%s\n' "$desc" "$expected" "$actual"
    fail=$((fail + 1))
  fi
}
jget() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d$1)" 2>/dev/null; }
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"

echo "== 准备一个文件 =="
head -c 4096 /dev/urandom > "$TMP/f.bin"
SIZE=$(wc -c <"$TMP/f.bin" | tr -d ' ')
SHA=$(sha256_of "$TMP/f.bin")
NAME="share-$(date +%s).bin"
UP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME\",\"size\":$SIZE,\"sha256\":\"$SHA\"}")
UID_=$(printf '%s' "$UP" | jget "['id']")
curl -s -b "$COOKIE" -o /dev/null -X PUT "$BASE/api/v1/uploads/$UID_/chunks/0" \
  -H 'content-type: application/octet-stream' --data-binary "@$TMP/f.bin"
NODE=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$UID_/complete" | jget "['nodeId']")
check "文件上传" "1" "$([ -n "$NODE" ] && echo 1 || echo 0)"

echo "== 创建分享（提取码 1234，限 2 次，1 小时）=="
SHARE=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' \
  -d "{\"nodeId\":\"$NODE\",\"code\":\"1234\",\"expiresInHours\":1,\"maxDownloads\":2}")
TOKEN=$(printf '%s' "$SHARE" | jget "['token']")
check "分享 token 已生成" "1" "$([ -n "$TOKEN" ] && echo 1 || echo 0)"
check "分享列表可见" "1" "$(curl -s -b "$COOKIE" "$BASE/api/v1/shares" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['token']=='$TOKEN'))")"

echo "== 提取码 =="
check "无码 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN")"
check "错码 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' -H 'x-share-code: 9999' "$BASE/api/v1/s/$TOKEN")"
meta=$(curl -s -H 'x-share-code: 1234' "$BASE/api/v1/s/$TOKEN")
check "正确提取码可读元信息" "$NAME" "$(printf '%s' "$meta" | jget "['name']")"
check "无码时不泄露文件名" "0" "$(curl -s "$BASE/api/v1/s/$TOKEN" | grep -c "$NAME")"

echo "== 下载与次数 =="
curl -s -H 'x-share-code: 1234' -o "$TMP/d1.bin" "$BASE/api/v1/s/$TOKEN/content"
check "第一次下载内容一致" "$SHA" "$(sha256_of "$TMP/d1.bin")"
check "下载计数 +1" "1" "$(curl -s -H 'x-share-code: 1234' "$BASE/api/v1/s/$TOKEN" | jget "['downloadCount']")"
check "第二次下载仍可用" "200" "$(curl -s -H 'x-share-code: 1234' -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN/content")"
check "额度用尽后元信息也 410" "410" "$(curl -s -o /dev/null -w '%{http_code}' -H 'x-share-code: 1234' "$BASE/api/v1/s/$TOKEN")"
check "第三次被拒 410" "410" "$(curl -s -o /dev/null -w '%{http_code}' -H 'x-share-code: 1234' "$BASE/api/v1/s/$TOKEN/content")"

echo "== Range 不计次 =="
SHARE2=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' \
  -d "{\"nodeId\":\"$NODE\",\"maxDownloads\":1}")
TOKEN2=$(printf '%s' "$SHARE2" | jget "['token']")
check "Range 请求 206" "206" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Range: bytes=0-99' "$BASE/api/v1/s/$TOKEN2/content")"
check "Range 后计数仍为 0" "0" "$(curl -s "$BASE/api/v1/s/$TOKEN2" | jget "['downloadCount']")"
check "完整下载占用唯一额度" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN2/content")"
check "额度用尽后 410" "410" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN2/content")"

SHARE6=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' -d "{\"nodeId\":\"$NODE\"}")
TOKEN6=$(printf '%s' "$SHARE6" | jget "['token']")
curl -s -o /dev/null "$BASE/api/v1/s/$TOKEN6/content"
check "不限次数的分享可重复下载" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN6/content")"

echo "== 撤销 =="
SHARE3=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' -d "{\"nodeId\":\"$NODE\"}")
TOKEN3=$(printf '%s' "$SHARE3" | jget "['token']")
SID3=$(printf '%s' "$SHARE3" | jget "['id']")
check "撤销 204" "204" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/shares/$SID3")"
check "撤销后 410" "410" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN3")"

echo "== 过期 =="
SHARE4=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' \
  -d "{\"nodeId\":\"$NODE\",\"expiresInHours\":1}")
TOKEN4=$(printf '%s' "$SHARE4" | jget "['token']")
docker exec shiqu-postgres psql -U shiqu -d shiqu -q -c \
  "update shares set expires_at = now() - interval '1 minute' where token = '$TOKEN4';"
check "过期后 410" "410" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/s/$TOKEN4")"

echo "== 错码限速 =="
SHARE5=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/shares" -H 'content-type: application/json' \
  -d "{\"nodeId\":\"$NODE\",\"code\":\"8888\"}")
TOKEN5=$(printf '%s' "$SHARE5" | jget "['token']")
for _ in 1 2 3 4 5; do curl -s -o /dev/null -H 'x-share-code: 0000' "$BASE/api/v1/s/$TOKEN5"; done
check "连续错码后 429" "429" "$(curl -s -o /dev/null -w '%{http_code}' -H 'x-share-code: 0000' "$BASE/api/v1/s/$TOKEN5")"

echo "== 分享中的文件不能删 =="
check "删除被拦 409" "409" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/nodes/$NODE")"
for sid in $(curl -s -b "$COOKIE" "$BASE/api/v1/shares" | python3 -c "import json,sys;print(' '.join(i['id'] for i in json.load(sys.stdin)['items'] if i['nodeId']=='$NODE'))"); do
  curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/shares/$sid"
done
check "撤销后可删除 204" "204" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/nodes/$NODE")"
check "回收站可彻底删除 200" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/trash/$NODE")"

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
