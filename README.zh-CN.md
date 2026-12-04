# 石渠 / Shiqu

[English](README.md) · **简体中文**

[![CI](https://github.com/kenote/shiqu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kenote/shiqu/actions/workflows/ci.yml) [![Docker](https://github.com/kenote/shiqu/actions/workflows/docker.yml/badge.svg?branch=main)](https://github.com/kenote/shiqu/actions/workflows/docker.yml)

个人云盘。取自汉代皇家藏书阁「石渠阁」——语义就是"个人收藏的档案库"。

内容寻址存储 + WebDAV + 离线下载（aria2 / yt-dlp），多用户，自托管。

## 状态

**M0 完成**：骨架、迁移、`/healthz`、存储自检、compose。
**M1 完成**：登录会话、分片上传（8MB × 并发 3，IndexedDB 续传、失败自动重试、实时上传速度、暂停/继续/删除、刷新后选中原文件继续）、sha256 去重秒传、
下载与 `Range`/`206`/`416`/`If-Range`/`ETag`、配额与预留、文件列表与预览。
**M2a 完成**：目录树与面包屑、新建文件夹、重命名/移动（防环、子树路径整体重写）、
回收站（软删 / 还原 / 彻底删除 + blob 引用回收）、配额回落。
**M2b 完成**：分享链接（有效期 / 提取码 / 下载次数 / 撤销）、公开分享页与提取码校验、
分享中的文件禁止删除、Range 请求不计次。
**M3a 完成**：WebDAV 只读——OPTIONS / PROPFIND（Depth 0·1，infinity 返回 403）/ GET·HEAD（含 Range）、
应用专用密码认证（CLI 管理）、rclone 可挂载读取。
**M3b 完成**：WebDAV 写入——PUT（新建/覆盖）、MKCOL、MOVE、COPY（含 Depth 0 / 递归）、DELETE（进回收站）、
PROPPATCH（props jsonb）、LOCK/UNLOCK（30 分钟，真执行：未带 token 的写入返回 423）。
**M4 完成**：离线下载——磁力 / BT / http(s) 直链走 aria2，2 秒轮询同步进度，
完成后自动导入到指定目录（多文件自动建目录），SSE 推送进度，支持暂停/继续/取消、
并发上限（全局 3 / 单用户 2）、每日任务数上限、重复链接拦截。
**M5 完成**：视频站走 yt-dlp（YouTube / B站 / Vimeo 等自动识别，也可显式 `kind: video`），
支持画质选择（1080p / 720p / 480p / 最高，默认 1080p，用 yt-dlp 的 `-f` 选择器并按 mp4 合流）、
支持导入站点 cookies（Netscape 格式，AES-256-GCM 加密存库，任务结束即删临时明文），
ffmpeg 合流；进度同样走 SSE；视频缩略图由 downloader 里的 ffmpeg 抽帧，缓存在 `/data/thumb/<sha>.jpg`，
网格视图直接显示。**M6 完成**：单用户下载限速（令牌桶，覆盖 Web / 分享 / WebDAV GET）、审计日志（登录、分享、WebDAV 写操作、
批量操作）、`/metrics` Prometheus 指标、`scripts/backup.sh` 备份、回收站 30 天自动清理、支持一键清空、
导入重名自动加后缀（`a.txt` → `a (2).txt`）。

**界面**：预览支持图片 / 视频 / 音频 / PDF / Markdown / 代码，以及 Word（`.docx`）和 Excel（`.xlsx`）在线预览
**多语言**：界面支持中文 / English 切换（源字符串即键，缺失英文回退中文；API 错误按错误码翻译为英文，常见成功提示和验证邮件也支持英文）
（浏览器本地解析，原文件不经过服务端转换）；所有者可在设置页「用户管理」里创建用户、生成邀请链接（`/join/<token>`，新用户填邮箱/密码注册并自动登录，默认 50GB、7 天、1 人，可撤销）、改配额、禁用/启用、重置密码、彻底删除（会清理文件、blob 引用、分享、密钥与临时文件）；侧栏「私密文件」独立区域：可设置 4–8 位数字短密码（设置/修改/移除需邮箱验证码；进入时解锁、离开私密目录立即锁定、30 分钟后自动锁定，WebDAV 不暴露），不可分享、有分享链接的条目要先撤销才能移入，移入私密文件不需要先解锁，移出/查看私密内容仍需短密码；移出即恢复普通文件；分享支持文件与文件夹（目录可在线浏览、单文件下载、整包 zip 下载）；支持在线解压 `.zip`（保留目录结构、拦截 `..`/绝对路径，同目录重名自动加序号，默认上限 2000 个文件 / 4GB）和打包下载（多选 / 单个目录流式打 zip，不占配额）；设置页可以改登录邮箱和密码；登录页「忘记密码」通过邮箱验证码重置（需要配置 SMTP，未配置时由所有者重置），重置后所有已有会话失效。**改邮箱**：配置了 SMTP 时向原邮箱和新邮箱各发一个验证码，两个都通过才生效，不需要密码；
未配置 SMTP 时用当前密码。**改密码**：配置了 SMTP 时用发送到当前邮箱的验证码，未配置时用当前密码；
密码要求 ≥8 位、同时含字母和数字、不能有连续字符（如 123、abc），输入框可切换明文并显示强度。改密保留当前会话、踢掉其他设备。
**通行密钥**：设置页可添加 / 删除 Passkey（WebAuthn，指纹 / Touch ID / 安全密钥），登录页可免密登录；
私钥只在设备上，服务端只存公钥，默认按访问域名推导 RP ID（可用 `WEBAUTHN_RP_ID` / `WEBAUTHN_ORIGIN` 覆盖）。支持浅色 / 深色 / 跟随系统三套主题（设置页和侧边栏都能切，首屏无闪白），
离线任务按「进行中 / 已完成」分组，已结束的任务可以删除记录；
文件管理支持多选（复选框 / Ctrl·⌘ 点选 / 列表全选），批量移动与批量移到回收站；
「设置」页集中了 WebDAV 连接信息、应用专用密码的生成/吊销、最近 50 条个人审计日志；系统所有者在侧栏有独立的「活动日志」入口（按用户/操作筛选、分页，并可按用户/操作/截止时间清理日志）。

**预览**：图片 / 视频（ArtPlayer，支持倍速、画中画、网页全屏）/ 音频 / PDF / 纯文本 / Markdown
（渲染与源码切换，GFM 表格与任务列表，内容经 DOMPurify 清洗后才插入 DOM）。

## 部署

线上地址：**https://shiqu.example.com**（Caddy + Let's Encrypt，阶段 B）。
部署到服务器：

```bash
./scripts/deploy-server.sh your-server
```

细节见 [docs/server-deploy.zh-CN.md](docs/server-deploy.zh-CN.md)。

## 容器镜像

推送到 `main`、推送 `v*` tag 或手动触发时，GitHub Actions 自动构建并推送到 GHCR：

```bash
docker pull ghcr.io/kenote/shiqu-api:latest
docker pull ghcr.io/kenote/shiqu-downloader:latest
```

也提供 `sha-<commit>`、分支名和 `v1.2.3` / `1.2` 等 tag（`v*` tag 时）。镜像默认仅 `linux/amd64`；数据库可用 `postgres:17`。

首次发布后，如果仓库是 public，建议在 GitHub 的两个 package 设置里把可见性改成 Public，否则拉取需要 `docker login ghcr.io`。

用 GHCR 镜像部署时，在服务器 `.env` 设置：

```bash
SHIQ_API_IMAGE=ghcr.io/kenote/shiqu-api:latest
SHIQ_DOWNLOADER_IMAGE=ghcr.io/kenote/shiqu-downloader:latest
```

然后走 `--pull` 模式，不在服务器上构建：

```bash
./scripts/deploy-server.sh your-server --pull
```

本地 compose 同样支持这两个环境变量；默认仍使用本地 `build`。

## 快速开始

```bash
cp .env.example .env      # 改掉 change-me，并设好 SHIQ_ADMIN_EMAIL / SHIQ_ADMIN_PASSWORD
docker compose up -d --build
open http://localhost:8080          # 局域网用 http://<内网IP>:8080
curl -s localhost:8080/healthz      # 自检：db、存储可写、磁盘水位
```

首次启动会用 `SHIQ_ADMIN_*` 建管理员；之后改密：

```bash
pnpm --filter @shiqu/api user passwd --email you@example.com --password '新密码'
```

阶段 A 没有 TLS 和反代，**只在内网/VPN 里开**。公开访问前先看开发文档附录。

## 本地开发

```bash
pnpm install
pnpm build:libs                     # core/shared 先出 dist，api 依赖它

# 起一个测试库
docker run -d --name shiqu-pg -e POSTGRES_PASSWORD=test -e POSTGRES_USER=shiqu \
  -e POSTGRES_DB=shiqu -p 127.0.0.1:5432:5432 postgres:17

pnpm --filter @shiqu/api dev        # tsx watch，启动时自检 + 自动迁移
pnpm dev:web                        # Vite :5173，代理 /api 到 :8080
```

常用：

```bash
pnpm doctor     # 打印配置、磁盘、rename 自检、库延迟、迁移数
pnpm migrate    # 只跑迁移
pnpm gc         # 手动清 staging 孤儿
pnpm typecheck  # 全仓类型检查（会先构建 libs）
./scripts/smoke.sh        # M1：登录/断点续传/秒传/Range/配额，30 项
./scripts/smoke-tree.sh   # M2a：目录/移动/防环/回收站/配额回落，25 项
./scripts/smoke-share.sh  # M2b：分享/提取码/次数/撤销/过期/删除保护，24 项
./scripts/smoke-webdav.sh       # M3a：WebDAV 认证/PROPFIND/GET/Range，21 项
./scripts/smoke-webdav-write.sh # M3b：WebDAV 写入/复制/移动/锁，27 项
./scripts/smoke-downloads.sh    # M4：离线下载/SSRF/并发/SSE，10 项
./scripts/smoke-m5.sh           # M5：yt-dlp 下载/入库/缩略图，7 项
./scripts/smoke-cookies.sh      # M5b：cookies 格式/加密存储/删除，7 项
```

## WebDAV（阶段 A）

WebDAV 用**应用专用密码**，不是登录密码（客户端会明文存本地）。

```bash
docker exec shiqu-api node apps/api/dist/cli.js apppass create --email you@example.com --label rclone
# 输出里 SECRET= 后面那串就是密码，只显示一次

rclone lsd :webdav: \
  --webdav-url http://<内网IP>:8080/dav \
  --webdav-vendor other \
  --webdav-user you@example.com \
  --webdav-pass "$(rclone obscure '刚才的密码')"
```

已支持读写：`OPTIONS GET HEAD PROPFIND PUT MKCOL DELETE MOVE COPY PROPPATCH LOCK UNLOCK`。

几个行为约定：

- `DELETE` 一律进回收站（集合递归），不是物理删除
- `MOVE`/`COPY` 的 `Destination` 必须同源且在 `/dav` 下，跨站直接 502
- 覆盖写入 = 换 blob：新内容入账、旧 blob 引用减一，节点路径不变
- `LOCK` 是真执行：锁住后不带 `If: (<token>)` 的 PUT/DELETE/MOVE 返回 423，30 分钟自动过期
- Windows 资源管理器的 50MB 上限与明文 Basic 限制仍然存在，等上 TLS 后再验收

## 升级下载器工具

「设置 → 下载器工具」可以直接升级 aria2 / ffmpeg / yt-dlp，也能看当前版本。

- **yt-dlp** 装在 `/data/tools/py`（持久卷）并通过 `PYTHONPATH` 优先加载，升级后立即生效，
  容器重建也不会回退
- **aria2 / ffmpeg** 走 `apt-get --only-upgrade`，升级后需要重启 downloader 容器
- 镜像里的版本由 `docker/downloader.Dockerfile` 的 `ARG YTDLP_VERSION` 决定，
  重新构建会把工具拉回镜像版本（`/data/tools/py` 里的新版仍会覆盖它）

## 运维

```bash
# 备份：pg_dump + drive 卷打包（默认写到 ./backups/<时间戳>）
./scripts/backup.sh

# 指标（可选 token，见 .env 的 METRICS_TOKEN）
curl -s localhost:8080/metrics

# 限速：单用户字节/秒，0 = 不限
DOWNLOAD_LIMIT_BPS=1048576

# 审计：最近 50 条（登录 / 分享 / WebDAV 写 / 批量操作）
curl -s -b cookie localhost:8080/api/v1/audit?limit=50
```

恢复顺序：先 restore 数据库，再解包 drive —— blobs 只增不改，多出来的孤儿会被 GC 收走。

## 离线下载

`ARIA2_RPC_SECRET` 由 `.env` 提供，api 与 downloader 共用。aria2 的 6800 端口**不 publish**，
只在 `shiqu_backend` 内网可达，且 RPC 调用带 `token:`。注意 aria2 必须 `--rpc-listen-all=true`
（`false` 时只监听 127.0.0.1，api 容器连不上）。

出网策略在 `scripts/egress.sh`：只放行公网与 backend 网段。应用层还会拒绝内网地址
（含 DNS 解析后落在私网的情况）。

视频站由 downloader 里的 `control.py` 驱动 yt-dlp（端口 6900，同样只在 backend 内网，
带 `INTERNAL_TOKEN`）。需要登录的站点在「设置 → 站点 Cookies」上传 `cookies.txt`；
文件加密存库，创建任务时解密到 `staging/cookies/<taskId>.txt`（0600），任务结束即删。
加密密钥用 `COOKIE_SECRET`（缺省回退 `APP_SECRET`）。

## 已拍板

| 议题 | 决定 |
|---|---|
| 做种 | 不做种，下完即停，`import()` 只走 `rename` |
| 域名 / Caddy | 阶段 A 暂不启用，内网 `http://<ip>:8080` 直连 |
| 并发 | 单实例；SSE、锁、限流都在进程内/PG |
| 磁盘预留 | 不做种不占双份；BT 按 1.2×、视频合流按 2.2× |
| 上传校验 | 服务端流式算 sha256（客户端传的值只用于比对，不信任） |

## 布局

```text
shiqu/
├── apps/
│   ├── api/          # Fastify：/healthz + 静态托管（/dav 在 M3）
│   └── web/          # React + Vite + Tailwind
├── packages/
│   ├── core/         # config / db / migrate / StorageDriver / GC
│   └── shared/       # 契约类型
├── migrations/       # 0001_init.sql 起
├── docker/           # api.Dockerfile / downloader.Dockerfile
├── scripts/          # egress.sh（出网策略）、downloader 入口
├── compose.yaml
└── docs/
```

约束：WebDAV 层不得直接 `import 'node:fs'`，只能经 `packages/core`；只有 core 知道 `blobs/`、`staging/` 路径。

存储约定：

- 路径是物化路径 `/a/b/c`，移动靠一次带前缀的 `UPDATE` 整体重写
- 软删只打 `trashed_at` + `trash_root`，路径保留；唯一索引带 `where trashed_at is null`，所以删掉后能再传同名文件
- 彻底删除先提交事务、再删 blob 文件：崩了只会留孤儿文件（GC 可收），反过来会丢数据

## 文档

- [文档索引](docs/README.zh-CN.md)
- [开发文档 v0.3](docs/development-v0.3.zh-CN.md) —— 唯一规格
- [v0.2 技术评审](docs/technical-review-v0.2.zh-CN.md) —— 问题清单与修订依据

## License

Copyright (C) 2026 shiqu contributors

本项目采用 **GNU Affero General Public License v3.0 (AGPL-3.0-only)** 授权，完整条款见 [LICENSE](LICENSE)。

- 可以自由使用、修改、自托管和分发
- 如果修改后通过网络向用户提供服务，需要按 AGPL 向这些用户提供对应源码
- AGPL 不允许把修改后的代码闭源分发；如有闭源商业需求，需要另行获得授权
