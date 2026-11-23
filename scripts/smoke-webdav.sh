#!/usr/bin/env bash
# M3a 端到端：WebDAV 只读（OPTIONS / PROPFIND / GET / Range）+ 应用密码认证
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
    printf '  ok   %-42s %s\n' "$desc" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL %-42s expected=%s actual=%s\n' "$desc" "$expected" "$actual"
    fail=$((fail + 1))
  fi
}
jget() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d$1)" 2>/dev/null; }
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

echo "== 应用专用密码 =="
CREATED=$(docker exec shiqu-api node apps/api/dist/cli.js apppass create --email "$EMAIL" --label "smoke-$$" 2>/dev/null)
SECRET=$(printf '%s' "$CREATED" | sed -n 's/^SECRET=//p' | tr -d '[:space:]')
APID=$(printf '%s' "$CREATED" | sed -n 's/^.*SECRET=//p' >/dev/null; true)
check "生成应用密码" "24" "${#SECRET}"

echo "== 认证 =="
check "无认证 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' -X PROPFIND "$BASE/dav")"
check "错误密码 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' -u "$EMAIL:wrong-pass" -X PROPFIND "$BASE/dav")"
check "401 带 WWW-Authenticate" "1" "$(curl -s -D - -o /dev/null -X PROPFIND "$BASE/dav" | grep -ci 'www-authenticate: basic')"

echo "== OPTIONS =="
headers=$(curl -s -D - -o /dev/null -u "$EMAIL:$SECRET" -X OPTIONS "$BASE/dav")
check "OPTIONS 200" "200" "$(curl -s -o /dev/null -w '%{http_code}' -u "$EMAIL:$SECRET" -X OPTIONS "$BASE/dav")"
check "声明 DAV: 1" "1" "$(printf '%s' "$headers" | grep -ci '^dav: 1')"
check "Allow 含 PROPFIND" "1" "$(printf '%s' "$headers" | grep -ci 'allow:.*PROPFIND')"
check "MS-Author-Via" "1" "$(printf '%s' "$headers" | grep -ci 'ms-author-via: DAV')"

echo "== PROPFIND =="
check "根 depth 0 → 207" "207" "$(curl -s -o "$TMP/p0.xml" -w '%{http_code}' -u "$EMAIL:$SECRET" -X PROPFIND -H 'Depth: 0' "$BASE/dav")"
check "根是集合" "1" "$(grep -c '<D:collection/>' "$TMP/p0.xml")"
check "带配额属性" "1" "$(grep -c 'quota-available-bytes' "$TMP/p0.xml")"

check "depth 1 → 207" "207" "$(curl -s -o "$TMP/p1.xml" -w '%{http_code}' -u "$EMAIL:$SECRET" -X PROPFIND -H 'Depth: 1' "$BASE/dav")"
check "depth 1 至少两层条目" "1" "$(python3 -c "
import re
xml=open('$TMP/p1.xml').read()
print(1 if len(re.findall(r'<D:response>', xml)) >= 2 else 0)")"

check "depth infinity → 403" "403" "$(curl -s -o "$TMP/pinf.xml" -w '%{http_code}' -u "$EMAIL:$SECRET" -X PROPFIND -H 'Depth: infinity' "$BASE/dav")"
check "403 带有限深度条件" "1" "$(grep -c 'propfind-finite-depth' "$TMP/pinf.xml")"
check "不存在的路径 404" "404" "$(curl -s -o /dev/null -w '%{http_code}' -u "$EMAIL:$SECRET" -X PROPFIND -H 'Depth: 0' "$BASE/dav/no-such-path")"

echo "== GET / Range =="
curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
head -c 2048 /dev/urandom > "$TMP/dav.bin"
SIZE=$(wc -c <"$TMP/dav.bin" | tr -d ' ')
SHA=$(sha256_of "$TMP/dav.bin")
NAME="dav-$(date +%s).bin"
UP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads" -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME\",\"size\":$SIZE,\"sha256\":\"$SHA\"}")
UID_=$(printf '%s' "$UP" | jget "['id']")
curl -s -b "$COOKIE" -o /dev/null -X PUT "$BASE/api/v1/uploads/$UID_/chunks/0" \
  -H 'content-type: application/octet-stream' --data-binary "@$TMP/dav.bin"
NODE=$(curl -s -b "$COOKIE" -X POST "$BASE/api/v1/uploads/$UID_/complete" | jget "['nodeId']")

check "GET 200" "200" "$(curl -s -o "$TMP/got.bin" -w '%{http_code}' -u "$EMAIL:$SECRET" "$BASE/dav/$NAME")"
check "内容 sha256 一致" "$SHA" "$(sha256_of "$TMP/got.bin")"
check "Range 206" "206" "$(curl -s -o /dev/null -w '%{http_code}' -u "$EMAIL:$SECRET" -H 'Range: bytes=0-99' "$BASE/dav/$NAME")"
check "Content-Range 正确" "1" "$(curl -s -D - -o /dev/null -u "$EMAIL:$SECRET" -H 'Range: bytes=0-99' "$BASE/dav/$NAME" | grep -ci "content-range: bytes 0-99/$SIZE")"
check "HEAD 200" "200" "$(curl -s -o /dev/null -w '%{http_code}' -I -u "$EMAIL:$SECRET" "$BASE/dav/$NAME")"

echo "== 清理 =="
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/nodes/$NODE"
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/trash/$NODE"

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
