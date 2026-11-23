#!/bin/sh
# downloader 出网策略：默认放行公网，丢弃内网与链路本地段。
# 这是 SSRF 的主防线 —— 应用层的 URL 黑名单挡不住 DNS rebinding、302 跳转和 BT peer。
set -eu

BACKEND_CIDR="${EGRESS_BACKEND_CIDR:-172.28.0.0/16}"

if ! command -v nft >/dev/null 2>&1; then
  echo "[egress] 警告：未安装 nft，跳过出网策略（内网可被访问）" >&2
  exit 0
fi

if ! nft list ruleset >/dev/null 2>&1; then
  echo "[egress] 警告：无 NET_ADMIN 权限，跳过出网策略（内网可被访问）" >&2
  exit 0
fi

# 只重建自己的表。绝不能 nft flush ruleset：docker 在容器的 nat 表里
# 为 127.0.0.11 的 DNS 写了 DNAT 规则，flush 会把名字解析一起干掉。
nft delete table inet egress 2>/dev/null || true
nft add table inet egress
nft add chain inet egress output '{ type filter hook output priority 0; policy accept; }'

# 回环（含 docker 内嵌 DNS 127.0.0.11）
nft add rule inet egress output oif lo accept

# 后端网段：api / postgres 的回调必须可达
nft add rule inet egress output ip daddr "$BACKEND_CIDR" accept

# docker 内嵌 DNS（127.0.0.11）落在 127/8 里，必须显式放行。
# 注意不要写 dport 53：nat 的 DNAT 会把端口改成随机高位，匹配不到。
nft add rule inet egress output ip daddr 127.0.0.11 accept

# 私网 / CGNAT / 链路本地 / 回环
for cidr in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 169.254.0.0/16 100.64.0.0/10 0.0.0.0/8; do
  nft add rule inet egress output ip daddr "$cidr" drop
done

# IPv6：回环、ULA、链路本地
for cidr in ::1/128 fc00::/7 fe80::/10; do
  nft add rule inet egress output ip6 daddr "$cidr" drop
done

echo "[egress] 已启用出网策略：放行公网 + ${BACKEND_CIDR}，其余内网段丢弃"
