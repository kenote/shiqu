#!/usr/bin/env bash
# M5b：cookies 导入（格式校验 / 加密存储 / 状态 / 删除）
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
    printf '  ok   %-38s %s\n' "$desc" "$actual"; pass=$((pass + 1))
  else
    printf '  FAIL %-38s expected=%s actual=%s\n' "$desc" "$expected" "$actual"; fail=$((fail + 1))
  fi
}

curl -s -c "$COOKIE" -o /dev/null -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"

printf '# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabc\n' > "$TMP/cookies.txt"

echo "== 上传 =="
check "合法 cookies 200" "200" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/cookies" -H 'content-type: text/plain' --data-binary "@$TMP/cookies.txt")"
check "状态：已配置" "true" "$(curl -s -b "$COOKIE" "$BASE/api/v1/cookies" | python3 -c "import json,sys;print(str(json.load(sys.stdin)['configured']).lower())")"
check "统计到 1 个域名" "1" "$(curl -s -b "$COOKIE" "$BASE/api/v1/cookies" | python3 -c "import json,sys;print(json.load(sys.stdin)['domains'])")"

echo "== 校验 =="
check "非 Netscape 格式 400" "400" "$(printf 'hello\n' | curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/cookies" -H 'content-type: text/plain' --data-binary @-)"
check "空内容 400" "400" "$(printf '' | curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/cookies" -H 'content-type: text/plain' --data-binary @-)"

echo "== 删除 =="
check "删除 204" "204" "$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/cookies")"
check "状态：未配置" "false" "$(curl -s -b "$COOKIE" "$BASE/api/v1/cookies" | python3 -c "import json,sys;print(str(json.load(sys.stdin)['configured']).lower())")"

echo
echo "通过 $pass 项，失败 $fail 项"
[ "$fail" -eq 0 ]
