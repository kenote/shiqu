# 石渠 · 个人云盘开发文档 v0.3

> v0.3 基于 v0.2 + 技术评审（见 [technical-review-v0.2.zh-CN.md](technical-review-v0.2.zh-CN.md)）修订。
> 两个已拍板：**① 下完即停、不做种；② 暂不启用域名与 Caddy，内网 IP:端口直连。**

## 0. 相对 v0.2 的变更

| # | 项 | v0.2 | v0.3 |
|---|---|---|---|
| 1 | 做种 | 两个分叉待定 | **不做种**。`import()` 只有 `move` 一条路径，删掉 copy/双份空间规划 |
| 2 | 入口 | Caddy 反代 + 域名 + 自动 HTTPS | **无 Caddy**。api 直接监听 `:8080`，兼任静态托管；TLS 与反向代理进附录 |
| 3 | 配额记账 | 一个 `used_bytes`，口径含混 | 拆三个量：逻辑用量 / staging 预留 / 物理占用 |
| 4 | SSRF | URL 黑名单 | 网络层出网策略为主，应用层校验为辅；BT/torrent 路径清洗 |
| 5 | WebDAV 认证 | argon2id 每请求验证 | 随机串直接 `sha256` 存储 + 恒定时间比较 + 进程内缓存 |
| 6 | WebDAV 锁 | "仅顾问性" | **真执行**，未带 token 写入返回 423 |
| 7 | DELETE | `Depth: 1` 才递归 | 集合一律按 infinity 递归（RFC 4918 §9.6.1） |
| 8 | 目录结构 | 只有 `parent_id` | 增加物化路径 `nodes.path`，PROPFIND/MOVE/递归删除/祖先锁全部降为索引查询 |
| 9 | 分享保护 | `nodes.shared` 布尔 | 改为 shares 行存在性判断，无标记漂移 |
| 10 | 分享排期 | MVP 有、却排到 M6 | 挪到 M2（M6 只剩限速/审计/备份/监控） |
| 11 | 用户内容 | 与主站同源、按类型返回 | `nosniff` + 默认 attachment + 白名单 inline + 响应级 `CSP: sandbox` |
| 12 | 存储自检 | 假定同卷 rename 原子 | 启动时 EXDEV 探针，跨挂载拒绝启动 |
| 13 | aria2 | 无状态持久化 | `--save-session` + 启动对账 |
| 14 | 版本 | PG 16 | PG 17（与现网一致） |
| 15 | 项目名 | 未定 | **石渠 / Shiqu**（见 §1） |

---

## 1. 命名与仓库结构

**项目名：石渠 / Shiqu。** 取自汉代皇家藏书阁「石渠阁」，《石渠宝笈》为清代内府书画著录——语义即"个人收藏的档案库"。

| 用途 | 名称 |
|---|---|
| 仓库 / 镜像前缀 | `shiqu` |
| 容器 | `shiqu-api`、`shiqu-downloader` |
| CLI | `shiqu serve / migrate / gc / import` |
| 数据卷 | `shiqu_pgdata`、`shiqu_drive` |
| 数据库 | `shiqu` |
| 子域（阶段 B） | `shiqu.example.com` |

命名禁忌：不用 `pan`（Usenet 下载器）、`drive`（Google）、`vault`（HashiCorp）、`alist` 这类被占用的通用词——搜 issue、装包、写文档时都会被淹。

### 1.1 仓库布局

```text
shiqu/
├── apps/
│   ├── api/                  # Fastify：REST + /dav + SSE + 静态托管
│   │   └── src/{routes,webdav,services,storage}/
│   └── web/                  # React + Vite + Tailwind，构建产物进 api 镜像
├── packages/
│   ├── core/                 # nodes/blobs 领域服务（REST 与 WebDAV 共用）
│   └── shared/               # 类型、DTO、参数校验
├── migrations/               # SQL 迁移，0001_init.sql 起递增
├── docker/
│   ├── api.Dockerfile
│   └── downloader.Dockerfile
├── compose.yaml
├── .env.example
└── docs/                     # 开发文档、评审记录
```

三条结构约束：

1. `apps/api` 与 `apps/web` 同仓同版本号；阶段 A 前端产物由 api 托管，不再单独起 web 容器。
2. **WebDAV 适配层只允许依赖 `packages/core`，禁止直接 `import 'node:fs'`**——用 ESLint `no-restricted-imports` 卡死。否则"不碰磁盘"的约定会在第一次赶工时破掉，回收站和配额随之被绕过。
3. `packages/core` 是唯一知道 `blobs/`、`staging/` 路径的地方，`StorageDriver` 接口在这里定义，`s3` 实现将来插进来不动上层。

## 2. 范围

**MVP**
- 邮箱登录、单用户配额
- 文件夹树、回收站、拖拽上传、分片断点续传
- Web 预览：图片、PDF、文本/代码、视频/音频（Range 拖动）
- 分享链接（有效期 / 提取码 / 次数限制）
- WebDAV：rclone / RaiDrive / macOS Finder 可挂载（Windows 资源管理器待 TLS 后验收，见 §7.4）
- 离线下载：磁力/BT/HTTP 直链（aria2）＋ 视频网站（yt-dlp）

**不做**
- 原生同步客户端、多端冲突合并
- DRM 加密视频（Netflix/Disney+ 这类技术上下不来）
- 团队空间、在线协同编辑
- **BT 做种**（下完即停，见 §9.1）
- 公网暴露与 TLS 终结（阶段 A 不做，附录 预留）

---

## 3. 技术栈

| 层 | 选择 | 备注 |
|---|---|---|
| 元数据 | Postgres 17 | 与现网一致 |
| 文件本体 | 本地卷 `/data/blobs`，`ab/cd/abcdef…`（sha256） | `StorageDriver` 接口，留 `s3` 实现 |
| 暂存区 | `/data/staging`，**与 blobs 同一个挂载点** | 只挂一个 `/data`，代码派生子目录 |
| 后端 | Node 20 + Fastify + TS | Fastify 兼任静态托管与 `/dav` |
| 前端 | React + Vite + Tailwind | 构建产物由 api 托管，同源，无 CORS |
| WebDAV | 自研适配层 | 不把现成 server 指到磁盘；PROPFIND/锁自研，XML 手写 |
| 离线下载 | aria2 + yt-dlp + ffmpeg | JSON-RPC + WebSocket |
| 反代 | **暂无** | 阶段 A 直连；阶段 B 见附录 |

---

## 4. 架构（阶段 A）

```
浏览器 / WebDAV 客户端 ──HTTP──> api :8080
                                    ├─ 静态资源（Vite 构建产物）
                                    ├─ /api/v1/*  （含 SSE /tasks/stream）
                                    ├─ /dav/*     （同进程独立路由）
                                    ├─> Postgres
                                    ├─> /data/blobs（内容寻址）
                                    └─> /data/staging

downloader（aria2 + yt-dlp + ffmpeg）
   写 /data/staging ──完成──> 回调 api /internal/import（内网 + HMAC）
                                    └─> rename ──> /data/blobs
```

必须守住的四点（v0.3 修订）：

1. **downloader 与 api 不同容器、同卷**。*同卷 ≠ 同 mount*：容器里只挂一个 `/data`，`staging/`、`blobs/` 都是它的子目录，否则 `rename` 直接 `EXDEV`。启动时用探针文件自检，跨设备拒绝启动。
2. **WebDAV 不碰磁盘**，全部翻译成 nodes/blobs 的 service 调用。
3. **进度走 SSE** `/api/v1/tasks/stream`，15 秒心跳；无代理时不需要额外配置，上 Caddy 后要 `flush_interval -1`。
4. **aria2 只监听内网**：RPC 6800 不 publish、带 secret；仅 6881-6999 对外（BT 入站）。

单实例假设：SSE 扇出、任务表、令牌桶、WebDAV 锁全在进程内/PG 里，**MVP 只跑一个 api 副本**。扩副本前必须把这几样挪到 Redis。

---

## 5. 存储与导入

```
/data/blobs/ab/cd/abcd…（64 位 sha256）   # 只读，ref_count 管理
/data/staging/<task_id>/…                 # 下载中
/data/staging/upload/<upload_id>/…        # Web 上传中
/data/thumb/…                             # 缩略图，可重建
```

### 5.1 三个用量口径（v0.3 核心修正）

| 量 | 语义 | 用途 |
|---|---|---|
| `users.used_bytes` | `sum(nodes.size)`，逻辑大小 | 用户配额、容量条 |
| `download_tasks.reserved_bytes` | staging 预留额 | 防并发任务撑爆磁盘 |
| `sum(blobs.size)` | 物理占用 | 容量告警，**不参与用户配额** |

- 配额判定：`used_bytes + reserved_bytes + new_size <= quota_bytes`
- 去重命中：`used_bytes` 照加（用户视角确实多一份），物理不变
- 导入成功（同一事务）：`reserved_bytes -= r; used_bytes += size`
- **上传会话同样预扣**：`POST /uploads` 时按 `size` 计入预留，`complete`/过期时释放，否则并发大文件上传能把盘撑满
- 磁盘检查：`free_bytes - Σreserved >= need`，先扣再下

### 5.2 `import()` 流程

```
1. 校验 staging 文件：大小匹配、流式算 sha256
2. 文件 fsync
3. 事务：
   a. blobs 按 sha256 查 / insert on conflict
      · 已存在 → ref_count + 1，删 staging 副本
      · 不存在 → rename(staging → blobs/ab/cd/sha)，insert blobs 行
   b. 建 nodes 行（path 由父节点 path + name 计算）
   c. used_bytes += size；reserved_bytes -= r
4. commit
5. fsync 目标目录；删 staging 目录（失败交给 GC）
```

- **顺序是 rename 在前、commit 在后**：中间崩只产生孤儿 blob（无行），安全；反向会丢数据。
- `ref_count` 与 nodes 行**必须同事务**，加 `CHECK (ref_count >= 0)`。
- 多文件种子：建目录节点 + 子节点，共用同一事务。
- **不做种**：download 完成后先 `aria2.remove` 并确认句柄释放，再 rename。BT 多文件搬整个目录，过滤 `*.aria2`、`.torrent` 等中间产物。

### 5.3 回收

| 对象 | 触发 | 规则 |
|---|---|---|
| staging 孤儿 | 每日 | `status NOT IN ('queued','running','paused','importing')` 且 mtime > 24h；暂停中的任务不能删 |
| blobs 孤儿 | 每周 | 目录里有、表里没有；或 `ref_count = 0` 且无 nodes 引用 |
| 对账 | 每周 | `sum(nodes.size)` vs `used_bytes`；`ref_count` vs 实际引用数，漂移即告警 |
| 锁过期 | 每分钟 | `delete from webdav_locks where expires_at < now()` |

---

## 6. 数据模型

```sql
create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text not null,
  quota_bytes   bigint not null default 107374182400,
  used_bytes    bigint not null default 0,          -- 逻辑用量
  created_at    timestamptz not null default now()
);

create table blobs (
  sha256           text primary key,
  size             bigint not null,
  ref_count        int not null default 0 check (ref_count >= 0),
  created_at       timestamptz not null default now(),
  last_verified_at timestamptz
);

create table nodes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id),
  parent_id    uuid references nodes(id),
  name         text not null,
  path         text not null,                       -- '/根/子'，根为 '/'
  is_dir       boolean not null default false,
  size         bigint not null default 0,           -- 逻辑大小
  content_hash text references blobs(sha256),
  mime         text,
  props        jsonb not null default '{}',         -- PROPPATCH 落地
  trashed_at   timestamptz,
  trash_root   uuid,                                -- 还原锚点
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index nodes_parent      on nodes (parent_id) where trashed_at is null;
create unique index nodes_name on nodes (parent_id, lower(name)) where trashed_at is null;
create index nodes_path        on nodes (path text_pattern_ops);
create index nodes_trash       on nodes (user_id, trashed_at) where trashed_at is not null;

-- 上传会话（服务端状态，IndexedDB 只存 upload_id + 位图）
create table uploads (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id),
  parent_id     uuid references nodes(id),
  name          text not null,
  size          bigint not null,
  chunk_size    int not null default 8388608,
  chunk_count   int not null,
  sha256        text,
  received      int not null default 0,
  status        text not null default 'active'
                check (status in ('active','assembling','done','failed','expired')),
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);
create table upload_chunks (
  upload_id uuid not null references uploads(id) on delete cascade,
  idx       int  not null,
  size      int  not null,
  primary key (upload_id, idx)
);

-- 应用专用密码：WebDAV 用，可单独吊销
create table app_passwords (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id),
  label         text not null,
  secret_sha256 bytea not null unique,              -- 24 位随机串的 sha256，查表用
  scope         text not null default 'webdav' check (scope in ('webdav','api')),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);

-- 分享：不做 shared 布尔，直接查行
create table shares (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id),
  node_id        uuid not null references nodes(id),
  token          text not null unique,
  code_hash      text,                              -- 提取码，可空
  expires_at     timestamptz,
  max_downloads  int,
  download_count int not null default 0,
  revoked_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index shares_node on shares (node_id) where revoked_at is null;

-- 离线下载
create table download_tasks (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id),
  kind           text not null check (kind in ('http','magnet','torrent','video')),
  source         text not null,
  engine         text not null check (engine in ('aria2','ytdlp')),
  status         text not null default 'queued'
                 check (status in ('queued','running','paused','importing','done','failed','canceled')),
  progress       double precision not null default 0 check (progress between 0 and 1),
  total_bytes    bigint,
  done_bytes     bigint not null default 0,
  speed_bps      bigint not null default 0,
  eta_seconds    int,
  reserved_bytes bigint not null default 0,
  aria2_gid      text,
  target_parent  uuid references nodes(id),
  staging_dir    text,
  error          text,
  created_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index tasks_user_status on download_tasks (user_id, status);
create index tasks_status      on download_tasks (status);

create table download_files (
  task_id    uuid not null references download_tasks(id) on delete cascade,
  idx        int  not null,
  path       text not null,
  size       bigint not null,
  done_bytes bigint not null default 0,
  selected   boolean not null default true,
  primary key (task_id, idx),
  unique (task_id, path)
);

-- WebDAV 锁：带 path，祖先锁一次索引范围查询
create table webdav_locks (
  token      text primary key,                     -- 'opaquelocktoken:…'
  node_id    uuid not null references nodes(id) on delete cascade,
  node_path  text not null,
  depth      int  not null,                        -- 0 或 -1（infinity）
  owner      text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index locks_path on webdav_locks (node_path text_pattern_ops);
create index locks_exp  on webdav_locks (expires_at);

-- 审计：登录、分享访问、WebDAV 写操作
create table audit_log (
  id      bigserial primary key,
  user_id uuid,
  action  text not null,
  target  text,
  scope   text,
  ip      inet,
  ua      text,
  at      timestamptz not null default now()
);
```

---

## 7. WebDAV 规格

### 7.1 方法

| 方法 | 要点 |
|---|---|
| `OPTIONS` | `DAV: 1, 2`、`Allow` 全列、`MS-Author-Via: DAV`；支持 `OPTIONS *` |
| `PROPFIND` | `Depth: 0/1` 必做，`infinity` → 403（带 `propfind-finite-depth`）；**深度 1 一条 SQL 查整层**；href 加 `/dav` 前缀并 URL 编码 |
| `GET` | 支持 Range、If-Range、ETag、Last-Modified；HEAD 返回同样头部无 body |
| `PUT` | 流式写 staging 再 import；无 `Content-Length` 时按 chunked 收；新建 201、覆盖 204 |
| `MKCOL` | 父不存在 → 409；已存在 → 405；body 非空 → 415 |
| `DELETE` | **集合一律递归，忽略 Depth 头**；走回收站（软删整棵子树，`trash_root` 指向根）；不存在的子项不报错（207 可选） |
| `MOVE` | `Destination` 校验同源；移入子孙 → **409**；目标存在且 `Overwrite: F` → **412**；跨 scheme/host/port/前缀 → **502** |
| `COPY` | `Depth: 0` 或 `infinity`，`1` → 400；配额不足 → **507**；复制只增 `ref_count`，不复制 blob |
| `LOCK` | 返回 `opaquelocktoken:`，超时 3600s；无 body + `If` 头 = 刷新，返回 200；`PROPFIND` 对已锁节点返回 `lockdiscovery` |
| `UNLOCK` | 校验 `Lock-Token` 与属主，成功 204 |
| `PROPPATCH` | 写 `nodes.props`；`resourcetype`/`getetag`/`getcontentlength` → 403；`Win32*`、`getlastmodified` 等无害只读属性**假成功返回 200**，避免 Explorer 重试 |

### 7.2 锁是真执行，不是顾问性的

写方法（PUT/DELETE/MOVE/COPY/PROPPATCH/MKCOL）在动节点前必须检查：

```sql
select 1 from webdav_locks
where (node_path = $p or ($p like node_path || '/%' and depth = -1))
  and expires_at > now();
```

有锁且请求的 `If:` 头里没有匹配 token → **423 Locked**。`Depth: infinity` 的集合锁通过 `node_path` 前缀命中子项。

### 7.3 认证

- Basic + **应用专用密码**（界面生成 24 位随机串，可单独吊销，记 `last_used_at`）。
- **不用 argon2 逐请求验证**：24 位随机串熵足够，直接存 `sha256(secret)`，`timingSafeEqual` 比较；进程内 LRU 缓存已验证凭据 5 分钟，吊销时清缓存。Finder 一次目录浏览会连发上百个 PROPFIND，argon2 会把 3 秒变成 30 秒。
- 失败限速：同一 IP+用户名 5 次/分钟，超出 429 并写 `audit_log`。
- `/dav` 不接受会话 Cookie，只接受 Basic（避免 XSS 顺带写入）。

### 7.4 无 TLS 的后果与对策（阶段 A）

| 客户端 | 现状 | 对策 |
|---|---|---|
| rclone / RaiDrive | 正常 | 直接用 `http://<ip>:8080/dav` |
| macOS Finder | 可用（会明文传密码） | 仅限内网；也可用 mkcert 自签 + 导入信任 |
| Windows 资源管理器 | **默认拒绝明文 Basic**（`0x800700DF` 是另一个坑） | 改 `BasicAuthLevel=2`，或本机 `mkcert` 自签 + 导入「受信任的根证书」+ hosts 指向主机名 |

`BasicAuthLevel` 与 `FileSizeLimitInBytes` 的注册表命令见用户文档；**WebDAV 的 Windows 验收推迟到上 TLS 之后**，M3 以 rclone + curl + litmus 为准。

### 7.5 三个仍然成立的坑

- **Windows WebClient 单文件 50MB 上限**（默认 50000000），超了报 `0x800700DF`。文档必须写死，并推荐 rclone / RaiDrive。
- **Finder 大量 `Depth: 1` PROPFIND**。不要加服务端 30 秒缓存（会把改名/删除吞掉），要的是索引 + 单 SQL，p95 < 200ms，并返回 `quota-available-bytes`/`quota-used-bytes`。
- **WebDAV 的 PUT 不支持分片续传**，断线整个文件重传。续传只在自家 Web UI 保证；服务端至少要保证"全有或全无"。

---

## 8. 断点续传与 Range

### 8.1 上传（Web UI）

- 分片 8MB，并发 3，服务端会话（`uploads` + `upload_chunks`），24 小时过期。
- `POST /uploads` 建会话 → 先校验配额与磁盘余量（按 §5.1 预扣），再返回 `upload_id` + 已收分片位图 → 客户端只传缺的。
- `PUT /uploads/:id/chunks/:idx` 幂等：同一 idx 重复上传直接 204。
- `POST /uploads/:id/complete`：拼装到 `staging/upload/<id>/part`，流式算 sha256，与声明值比对后 `import()`。
- IndexedDB 只存 `upload_id`、文件名、位图；刷新后先 `GET /uploads/:id` 对账，服务端是唯一真相。

### 8.2 下载 / 播放（一套实现三处复用）

```
GET /api/v1/nodes/:id/content
  200 + Content-Length + Accept-Ranges: bytes + ETag: "<sha256>" + Last-Modified
  Range: bytes=1000-      → 206 + Content-Range: bytes 1000-999/1000
  Range 不可满足          → 416 + Content-Range: bytes */<size>
  If-Range: "<旧sha256>"  → 不匹配返回 200 全量，匹配返回 206
  HEAD                    → 同头部、无 body
```

- ETag 用 sha256，强校验；去重后同内容 ETag 一致。
- 多段 Range（`bytes=0-99,200-299`）直接回 200 全量（允许忽略 Range）。
- 用 `fs.createReadStream(path, {start, end})`，交给 Fastify 做背压，不缓冲整个文件。
- 令牌桶限速按用户，默认不限；限速实现用 `stream.pause()/resume()`，不要 `setInterval` 切块。
- 响应头：`X-Content-Type-Options: nosniff`；非白名单类型 `Content-Disposition: attachment`；全部内容响应加 `Content-Security-Policy: sandbox`（XSS 兜底）。

---

## 9. 离线下载

### 9.1 引擎与做种

| 来源 | 引擎 | 说明 |
|---|---|---|
| 磁力 / .torrent | aria2 | DHT + PEX + LPD，`listen-port 6881-6999` |
| HTTP/HTTPS/FTP 直链 | aria2 | 多连接、限速、续传 |
| 视频网站 | yt-dlp | HLS/DASH，ffmpeg 合流 |
| 需登录站点 | yt-dlp + cookies | 界面导入 `cookies.txt`，加密存库 |

**做种策略：下完即停。** 不用 `copy`，不保留做种副本，磁盘按 `总大小 × 1.2`（BT）/ `× 2.2`（视频合流）预留。导入前的顺序固定：`aria2.remove` → 确认句柄释放 → `rename` → import。

### 9.2 状态机

```
queued ──> running ──> importing ──> done
  │           │            └──────> failed
  │           ├──> paused ──> running
  │           └──> canceled
  └──> canceled
```

- 并发：全局 3、每用户 2。
- 开始前同时检查配额与磁盘：`used + reserved + need <= quota` 且 `free - Σreserved >= need`，不够直接 `failed` 并给出原因与数字。
- 进度：aria2 走 WebSocket 推；yt-dlp 用 `--newline --progress-template "download:%(progress.downloaded_bytes)s/%(progress.total_bytes_estimate)s"`，**不要解析 `_percent_str`**（带 ANSI 码且不稳定），最终路径用 `--print-to-file`。
- 暂停/继续：aria2 原生；yt-dlp 只能重来，UI 明确标注。

### 9.3 可恢复性

- aria2 必须 `--save-session=/data/staging/aria2.session --save-session-interval=30 --input-file`；启动时 `tellActive`/`tellStopped` 对账，对不上的任务标 `failed` 并清理 staging。
- 进程重启后 `status in ('running','importing')` 的任务一律先置 `failed`，避免永久卡死。
- yt-dlp 的 DASH `.frag` 能续一部分，UI 不要写成"进度作废"。

### 9.4 合规

- 只接受用户自己提交的链接，不提供内置索引/搜索/推荐。
- 每个任务记录 `source`、`user_id`、创建时间，可追溯。
- 单用户可见，不对外提供"公共下载站"形态。
- 每日新增任务数上限（防被当免费代理）。

---

## 10. 安全清单

### 10.1 SSRF（离线下载）

应用层黑名单只是第一道筛子，**真正的防线在网络层**：

- downloader 容器独立 network，**不用 host 网络**；nftables/iptables 默认放行公网出站，DROP `10/8`、`172.16/12`、`192.168/16`、`127/8`、`169.254/16`、`100.64/10`、`::1`、`fc00::/7`、`fe80::/10`（例外：backend 网段内的 api/pg 与 DNS）。
- 应用层：scheme 白名单（http/https/ftp/magnet），解析后 IP 校验（含 `::ffff:` 映射地址），30x 跳到内网同样拦。
- 禁用 yt-dlp `--exec`（等于远程命令执行）。
- torrent/种子内路径清洗：拒绝绝对路径、`..`、NUL、控制字符，落盘后 `realpath` 复查前缀。
- BT/DHT 无法逐地址校验，只能靠网络层隔离。

### 10.2 其余

- `Destination` 头：必须绝对 URI、同 scheme/host/port、路径前缀 `/dav`，解码后再判（防 `%252e%252e`）。
- 文件名校验：≤255 字节、拒绝 `/ \ : * ? " < > |` 与控制字符、拒绝 `.` `..`、拒绝尾随点/空格、拒绝 Windows 保留名（`CON PRN AUX NUL COM1-9 LPT1-9`）、统一 NFC。
- 分享：过期 410、提取码错 5 次限速、**校验通过前不泄露标题/缩略图**。
- 分享/回收站保护：彻底删除前检查 `shares` 有未撤销未过期的行。
- 内容预览：见 §8.2 的 nosniff / attachment / CSP sandbox；分享页后续挪到独立源。
- 登录与应用密码：失败限速、审计；主密码永不出现在 WebDAV。
- 密钥：`APP_SECRET`、aria2 RPC secret、cookies 加密 key 全部走环境变量/secret，不入库不进镜像。
- 备份：`pg_dump` → `rsync blobs`（顺序不能反）；`thumb/` 不备份；恢复后跑对账。

---

## 11. 部署（阶段 A：无 Caddy）

```yaml
services:
  api:
    build: .                       # 多阶段：构建前端 + 后端，产物同镜像
    ports: ["8080:8080"]           # 仅内网/VPN 可达，不做公网映射
    volumes: [drive:/data]         # 只挂一个 /data
    depends_on: [postgres]
    environment:
      - DATABASE_URL=postgres://pan:***@postgres:5432/pan
      - APP_SECRET=***
      - STORAGE_ROOT=/data
    networks: [backend]

  downloader:
    image: pan-downloader          # aria2 + yt-dlp + ffmpeg
    volumes: [drive:/data]
    ports: ["6881-6999:6881-6999/tcp", "6881-6999:6881-6999/udp"]   # 仅 BT 入站
    cap_add: [NET_ADMIN]           # 装出网策略
    environment:
      - ARIA2_RPC_SECRET=***
      - API_INTERNAL=http://api:8080
    networks: [backend]

  postgres:
    image: postgres:17
    volumes: [pgdata:/var/lib/postgresql/data]
    networks: [backend]

volumes:
  pgdata:
  drive:      # blobs / staging / thumb
```

- `pgdata` 与 `drive` **尽量不同盘**：盘满时 PG 会 panic shutdown，而盘满恰恰由 `drive` 引起。
- 前端构建产物由 api 托管：`http://<lan-ip>:8080/`；API 同源 `/api/v1`，无 CORS。
- 首次启动自动跑 migration；`/healthz` 返回 db 连通、卷可写、剩余空间。
- 水位告警：85% 提示、95% 拒绝新上传并告警（cron + webhook 即可）。
- 备份：`pg_dump` 每日 + `rsync --delete` 增量；单独验证一次"只拿 blobs + dump 能否恢复"。

**阶段 A 的已知代价**（接受，记录在案）：

1. 无 TLS —— 密码明文过内网，只允许内网/VPN 访问；Windows WebDAV 受限。
2. api 单进程同时扛静态、SSE、大文件、WebDAV，CPU 争抢要靠背压与限速，不能无脑并发。
3. 无限流网关，防爆破/限速全靠应用层中间件。

---

## 12. 里程碑

| 阶段 | 内容 | 完成标志 |
|---|---|---|
| M0 | 骨架、compose、migration、`/healthz`、静态托管、EXDEV 自检、出网策略、GC 骨架 | 一条命令起全栈，探针自检通过 |
| M1 | 认证、分片上传/续传、下载、**Range/206**、ETag | 传 5GB 断网续传成功、sha256 一致；视频能拖 |
| M2 | 文件夹树、移动、回收站、配额、**分享链接** | 文件管理器日常可用；分享过期 410 |
| M3a | WebDAV 只读：OPTIONS/PROPFIND/GET + 认证 | rclone 能列目录、能拉文件；1000 项目录 p95 < 200ms |
| M3b | WebDAV 写：PUT/MKCOL/MOVE/COPY/DELETE/LOCK | rclone 能建能删能改名；锁冲突返回 423 |
| M4 | 离线下载 aria2（磁力/BT/直链） | 磁力下完自动进目录，staging 清空 |
| M5 | yt-dlp + 缩略图/预览 | 视频站链接能下、能预览 |
| M6 | 限速、审计、备份、监控、加固 | 可长期无人值守跑 |

M3 拆两段：只读和写入是两个失败面，混在一起排障会互相干扰。M4 之前出网策略必须已落地。

---

## 13. 验收标准

**当前（无 TLS）可测**

- 上传 5GB 中途断网，重连续传成功，sha256 一致。
- 视频拖到 50% 位置秒开（206 生效）；`curl -I` 有 `Accept-Ranges: bytes`、强 ETag、无 `Content-Encoding`。
- 同一文件上传 3 次：`blobs` 只有 1 行，`used_bytes` 是 3 倍大小。
- 删除其中 2 份后 `used_bytes` 下降、`blobs` 仍 1 行（被引用）。
- rclone 挂载 `http://<ip>:8080/dav` → 列目录、上传 60MB、改名、删除 → 全部成功，回收站可见。
- PROPFIND 1000 项目录 p95 < 200ms，只发 1 条 SQL。
- 磁力任务：进度实时、下完自动出现在指定目录、staging 已清空、任务状态 `done`。
- 磁力下到一半磁盘满 → `failed`、staging 清理、水位告警触发。
- SSRF：`http://127.0.0.1:6379`、`http://[::1]`、`http://169.254.169.254`、302 跳内网的公网域名、校验后改解析的域名 → 全部拒绝，且 < 30 秒返回。
- 上传 `x.html` 后访问 → 触发下载而非渲染。
- `kill -9` api 正在 import → 重启后无半行 nodes、无 blob 泄漏，对账 job 自愈。
- 分享链接过期 → 410；提取码错 5 次 → 限速；未过码时不泄露标题。

**等 TLS 后（附录）**

- Windows 资源管理器挂载 → 建文件夹 → 拖 60MB 文件进 → 能删能重命名。
- macOS Finder 打开 500 文件目录 < 3 秒（含 `quota-*` 属性）。
- 加 Caddy 后 Range/206 与 ETag 回归通过。

---

## 14. 拍板记录

| # | 议题 | 决定 | 影响 |
|---|---|---|---|
| 1 | 做种策略 | **不做种，下完即停** | import 只有 move；磁盘按 1.2×/2.2× 预留；无 copy 分支 |
| 2 | 域名 / Caddy | **暂不启用**，内网 IP:端口 | api 兼任静态；Windows WebDAV 延后验收；TLS 方案见附录 |
| 3 | 单文件上限 | 暂定 20GB / 单用户 100GB（可改），Windows 50MB 限制写入用户文档 | 配额与预留参数 |
| 4 | 视频站 cookies | 做，界面导入 `cookies.txt`，AES-256-GCM 加密存库 | M5 范围内 |

第 3、4 项为暂定值，随时可改；改 3 需同步 `users.quota_bytes` 与前端文案。

---

## 15. 附录：以后加 Caddy（阶段 B）

```caddyfile
pan.example.com {
    # 媒体与 WebDAV 必须排除编码：被 encode 的响应没有 Content-Length / Accept-Ranges，
    # ETag 还会被追加 "-gzip"，Range 与 If-Range 全部失效。
    @noencode path /api/v1/nodes/*/content /dav/*
    encode zstd gzip {
        not @noencode
    }

    request_body { max_size 100GB }   # 大文件上传；0 的语义需实测

    reverse_proxy api:8080 {
        flush_interval -1             # SSE 必须
        transport http {
            read_timeout 1h
            write_timeout 1h
        }
    }
}
```

- 加 Caddy 后**必须回归**：`curl -I` 2GB 文件仍是 `Accept-Ranges: bytes` + 强 ETag + 无 `Content-Encoding`；视频拖到 50% 秒开。
- 站点块放 `import /etc/caddy/sites/*.caddy`，别写进会被安装器重写的 Caddyfile。
- 上 TLS 再验收 Windows 资源管理器；`FileSizeLimitInBytes` 与 `BasicAuthLevel` 写进用户文档。
