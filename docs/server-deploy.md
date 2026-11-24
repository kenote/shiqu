# 服务器部署（阶段 A）

目标机：**Hermas**（104.204.69.177，Ubuntu 24.04 / x86_64 / Docker Compose v5）。
不启用域名与 TLS，8080 只绑 `127.0.0.1`，通过 SSH 隧道访问。

## 目录

```
/mnt/data/shiqu/
├── app/          # rsync 上去的代码 + .env（600）
├── drive/        # blobs / staging / thumb（api 与 downloader 共挂）
├── pg/           # Postgres 数据
└── backups/      # pg_dump + drive 打包
```

## 首次部署 / 更新

```bash
# 本地仓库根目录
./scripts/deploy-server.sh Hermas          # 同步 + 构建 + 起服务
./scripts/deploy-server.sh Hermas --no-build   # 只同步代码并重启
```

脚本行为：
1. `rsync` 代码到 `/mnt/data/shiqu/app`（排除 node_modules / dist / .env）
2. 远端 `.env` 不存在时用 `openssl rand` 生成所有密钥，并打印一次管理员密码
3. `docker compose -f deploy/compose.server.yaml up -d --build`
4. 跑一次 `/healthz`

## 访问

**已启用 TLS**：<https://shiqu.kenote.site>（Let's Encrypt 证书，自动续期）。
Caddy 反代 `172.17.0.1:8080`（docker0 网关的静态地址，不依赖容器名解析），
api 同时绑 `127.0.0.1:8080` 与 `172.17.0.1:8080`。

> 曾经用容器名 `shiqu-api:8080` 做上游，容器重建后一度丢失 Caddy 所在网络，导致 Caddy
> 解析失败返回 502。改静态地址后与容器网络解耦。

调试用途：

```bash
ssh -L 8080:127.0.0.1:8080 Hermas
# http://127.0.0.1:8080 只适合看 /healthz /metrics；
# 因为 COOKIE_SECURE=true，http 下浏览器登录不会保留会话
```

管理员邮箱 `admin@shiqu.local`，初始密码在首次部署时打印，也存在 `/mnt/data/shiqu/app/.env` 的
`SHIQ_ADMIN_PASSWORD`。改密：

```bash
ssh Hermas 'docker exec shiqu-api node apps/api/dist/cli.js user passwd \
  --email admin@shiqu.local --password "新密码"'
```

## 常用运维

```bash
ssh Hermas
cd /mnt/data/shiqu/app

# 状态 / 日志
docker compose -f deploy/compose.server.yaml ps
docker compose -f deploy/compose.server.yaml logs -f api

# 重启
docker compose -f deploy/compose.server.yaml restart api

# 备份（PG 走容器，drive 走目录）
DRIVE_PATH=/mnt/data/shiqu/drive DEST=/mnt/data/shiqu/backups/$(date +%F) \
  ./scripts/backup.sh

# 指标
curl -s http://127.0.0.1:8080/metrics
```

建议加一条每日备份的 cron：

```cron
15 3 * * * cd /mnt/data/shiqu/app && DRIVE_PATH=/mnt/data/shiqu/drive \
  DEST=/mnt/data/shiqu/backups/$(date +\%F) ./scripts/backup.sh >> /var/log/shiqu-backup.log 2>&1
```

## 磁盘水位

`/healthz` 在 85% 告警、95% 拒绝写入；`/metrics` 里有 `shiqu_storage_free_bytes`。
`drive` 与 `pg` 在同一块盘（`/mnt/data`，1TB），盘满会同时打死数据库与导入，建议到 85% 就处理。

## 阶段 B：上公网（TLS）— 已完成

已上线：`shiqu.kenote.site → 104.204.69.177`，证书由 Caddy 自动签发。
下面是当时的操作记录，重装/迁移时照做。

1) **放行端口**

```bash
ufw allow 80/tcp && ufw allow 443/tcp
```

2) **加 Caddy 站点块**

仓库里的 `deploy/Caddyfile` 已用 `caddy validate` 验过。把 `{$SHIQ_DOMAIN}` 换成真实域名后追加到
宿主的 Caddyfile（`/mnt/data/openmausbot/Caddyfile`）：

```bash
sed 's/{$SHIQ_DOMAIN}/shiqu.kenote.site/' deploy/Caddyfile >> /mnt/data/openmausbot/Caddyfile
docker exec openmausbot-caddy-1 caddy reload --config /etc/caddy/Caddyfile
```

注意：OpenMausBot 安装器可能重写那个 Caddyfile，升级后要检查这段还在不在。

3) **打开反代相关开关**

在 `/mnt/data/shiqu/app/.env` 里加：

```
TRUST_PROXY=true
COOKIE_SECURE=true
```

然后 `docker compose -f deploy/compose.server.yaml up -d api`（API 仍然只绑 127.0.0.1，由 Caddy 反代）。

4) **必须回归的检查**

```bash
curl -sI https://shiqu.kenote.site/api/v1/nodes/<id>/content -b cookie.txt |   grep -iE 'HTTP/|accept-ranges|etag|content-encoding'
# 期望：Accept-Ranges: bytes、强 ETag、没有 Content-Encoding
```

再打开视频拖到 50% 看是否秒开（206）。**`encode` 一旦没排除媒体路径，这里就会退化成 200 全量**。

5) **客户端验收**

- Windows 资源管理器：`https://shiqu.kenote.site/dav`，用户名 + 应用专用密码；注意 50MB 单文件上限
- macOS Finder：`https://shiqu.kenote.site/dav`
- rclone：`--webdav-url https://shiqu.kenote.site/dav`

## 已知限制

- 8080 只绑本机，所以**不能**用 `http://<公网IP>:8080` 直接访问；要公网必须先走阶段 B
- BT 入站端口没有在服务器版 compose 里发布（ufw 默认也挡着），BT 的连接率会偏低
