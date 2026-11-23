#!/usr/bin/env bash
# M3b 端到端：WebDAV 写入（PUT 覆盖 / MKCOL / MOVE / COPY / DELETE / PROPPATCH / LOCK）
set -uo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
EMAIL="${SHIQ_ADMIN_EMAIL:-admin@shiqu.local}"

TMP="$(mktemp -d)"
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

echo "== 应用专用密码 =="
CREATED=$(docker exec shiqu-api node apps/api/dist/cli.js apppass create --email "$EMAIL" --label "smoke-write-$$" 2>/dev/null)
SECRET=$(printf '%s' "$CREATED" | sed -n 's/^SECRET=//p' | tr -d '[:space:]')
APID=$(printf '%s' "$CREATED" | sed -n 's/^APID=//p' | tr -d '[:space:]')
check "生成应用密码" "24" "${#SECRET}"
U="$EMAIL:$SECRET"
DIR="wdw-$$"
D="$BASE/dav/$DIR"

echo "== MKCOL =="
check "建目录 201" "201" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X MKCOL "$D")"
check "重复建目录 405" "405" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X MKCOL "$D")"
check "父目录不存在 409" "409" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X MKCOL "$BASE/dav/no-such-parent/x")"

echo "== PUT =="
printf 'hello webdav' > "$TMP/a.txt"
check "新建 201" "201" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT --data-binary "@$TMP/a.txt" -H 'Content-Type: text/plain' "$D/a.txt")"
check "读回一致" "hello webdav" "$(curl -s -u "$U" "$D/a.txt")"
check "覆盖 204" "204" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT --data-binary 'hello v2' "$D/a.txt")"
check "覆盖后内容" "hello v2" "$(curl -s -u "$U" "$D/a.txt")"
check "PUT 到不存在的父目录 409" "409" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT --data-binary 'x' "$BASE/dav/nope/x.txt")"

echo "== COPY / MOVE =="
check "COPY 201" "201" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X COPY -H "Destination: $D/b.txt" "$D/a.txt")"
check "副本内容一致" "hello v2" "$(curl -s -u "$U" "$D/b.txt")"
check "COPY Overwrite:F 412" "412" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X COPY -H "Destination: $D/b.txt" -H 'Overwrite: F' "$D/a.txt")"
check "MOVE 201" "201" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X MOVE -H "Destination: $D/c.txt" "$D/b.txt")"
check "源已不在 404" "404" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" "$D/b.txt")"
check "MOVE 后内容" "hello v2" "$(curl -s -u "$U" "$D/c.txt")"
check "MOVE 进子孙 409" "409" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X MOVE -H "Destination: $D/a.txt/x" "$D/a.txt")"

echo "== PROPPATCH =="
PP=$(curl -s -o "$TMP/pp.xml" -w '%{http_code}' -u "$U" -X PROPPATCH -H 'Content-Type: text/xml' \
  --data-binary '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:test"><D:set><D:prop><Z:color>blue</Z:color></D:prop></D:set></D:propertyupdate>' \
  "$D/a.txt")
check "PROPPATCH 207" "207" "$PP"
check "返回 200 propstat" "1" "$(grep -c '200 OK' "$TMP/pp.xml")"

echo "== LOCK =="
LOCKINFO='<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner>smoke</D:owner></D:lockinfo>'
curl -s -D "$TMP/lock.head" -o /dev/null -u "$U" -X LOCK -H 'Timeout: Second-600' -H 'Depth: 0' -H 'Content-Type: text/xml' \
  --data-binary "$LOCKINFO" "$D/a.txt"
TOKEN=$(grep -i '^lock-token:' "$TMP/lock.head" | sed 's/^[Ll]ock-[Tt]oken: *//' | tr -d '\r' | tr -d '<>')
check "LOCK 拿到 token" "1" "$([ -n "$TOKEN" ] && echo 1 || echo 0)"
check "锁定时 PUT 423" "423" "$(printf 'x' | curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT --data-binary @- "$D/a.txt")"
check "带 If 的 PUT 204" "204" "$(printf 'locked' | curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT -H "If: (<$TOKEN>)" --data-binary @- "$D/a.txt")"
check "PROPFIND 显示锁" "1" "$(curl -s -u "$U" -X PROPFIND -H 'Depth: 0' "$D/a.txt" | grep -c '<D:activelock>')"
check "UNLOCK 204" "204" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X UNLOCK -H "Lock-Token: <$TOKEN>" "$D/a.txt")"
check "解锁后 PUT 204" "204" "$(printf 'free' | curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PUT --data-binary @- "$D/a.txt")"

echo "== 删除集合 =="
check "DELETE 204" "204" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X DELETE "$D")"
check "集合已不在 404" "404" "$(curl -s -o /dev/null -w '%{http_code}' -u "$U" -X PROPFIND -H 'Depth: 0' "$D")"

echo "== 回收站里能找到 =="
COOKIE="$TMP/c.txt"
curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"${SHIQ_ADMIN_PASSWORD:-shiqu-dev-password}\"}"
check "回收站含该目录" "1" "$(curl -s -b "$COOKIE" "$BASE/api/v1/trash" | python3 -c "import json,sys;print(sum(1 for i in json.load(sys.stdin)['items'] if i['name']=='$DIR'))")"
TID=$(curl -s -b "$COOKIE" "$BASE/api/v1/trash" | python3 -c "import json,sys;print([i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='$DIR'][0])")
curl -s -b "$COOKIE" -o /dev/null -X DELETE "$BASE/api/v1/trash/$TID"

echo "== 清理应用密码 =="
[ -n "${APID:-}" ] && docker exec shiqu-api node apps/api/dist/cli.js apppass revoke --email "$EMAIL" --id "$APID" >/dev/null 2>&1

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
