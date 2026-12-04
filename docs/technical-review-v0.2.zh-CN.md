# 个人云盘 v0.2 · 技术评审

评审范围：`个人云盘 · 开发文档 v0.2` 全文（范围、技术栈、架构、存储导入、数据模型、WebDAV、断点续传、离线下载、安全、部署、里程碑、验收）。
结论：**架构方向是对的，四个"必须守住的点"里第 1/2/3 条站得住，第 4 条把防线放错了层。** 真正会让项目返工的是四件事——离线下载的出网策略、去重与配额的记账口径、WebDAV 的锁语义与认证性能、Caddy 的 `encode` 会直接废掉 Range。文档里另有 9 处规格错误/自相矛盾，多数是 RFC 语义和状态码，写错了会在联调期以"某个客户端就是不工作"的形式出现。

---

## 0. 一句话风险排序

1. **SSRF** —— 唯一可能造成外部损失（被当跳板打内网）的问题，且当前方案挡不住。
2. **配额/去重记账** —— 口径不定，用户会"删了文件容量不降"，严重时误删 blob。
3. **WebDAV 锁 + 认证性能** —— 直接决定 M3 能否验收，且是"能挂载"和"能用"的分界线。
4. **Caddy encode** —— 修复成本极低，但会伪装成"后端 206 写错了"，最费排查时间。

---

## 1. P0：上线即事故 / 返工代价高

### 1.1 离线下载的 SSRF 防线放错了层

文档 §9 只写了"URL 做黑名单"。问题在于**做校验的是 api 进程，真正发请求的是 aria2 / yt-dlp**，中间有三条绕过路径：

- **DNS rebinding**：api 校验时域名解析到公网 IP，aria2 真正连接时解析到 `127.0.0.1`。校验和请求是两次独立的 DNS 解析。
- **30x 重定向**：提交一个公网 URL，响应 302 到 `http://169.254.169.254/latest/meta-data/` 或内部服务。aria2 默认跟随重定向。
- **BT/DHT 本身就连接任意地址**：磁力链接里的 peer 可以是内网地址，PEX/DHT 更无法预判。

同时漏了：`file://` / `gopher://` / `data:` 等 scheme 未列入白名单（应只允许 `http`、`https`、`ftp`、`magnet`）；`.torrent` 文件内的路径可含 `../`，aria2 会按 torrent 内声明的路径落盘，直接越出 `staging/<task_id>`。

**改法：防线放到网络层，应用层只做第一道筛子。**

- downloader 容器单独 network，**不走 host 网络**；出网用 nftables 只放行公网，DROP `10/8`、`172.16/12`、`192.168/16`、`127/8`、`169.254/16`、`100.64/10`、`::1`、`fc00::/7`、`fe80::/10`。
- api 侧校验：scheme 白名单 + 解析后 IP 校验（含 `::ffff:127.0.0.1` 这类映射地址）+ 禁用 `--exec`（yt-dlp 的 `--exec` 等于远程命令执行）。
- torrent 落盘路径清洗：拒绝绝对路径、`..`、NUL、控制字符，且落盘后再 `realpath` 复查前缀。
- downloader → api 的回调走内网 + HMAC 签名，不开公网入口（架构图那条箭头也画反了，见 §3）。

> 应用层黑名单是"尽力而为"，网络层隔离才是"保证"。这条如果留到最后做，就是架构改动。

### 1.2 去重与配额的记账口径自相矛盾

§4 步骤 2 说"sha256 已存在 → `ref_count++`，删 staging 副本"，步骤 5 说 `used_bytes += 实际占用`；§7 又强调 ETag = sha256、去重后内容一致。两句放一起，`实际占用` 没有唯一解释：

- 按**物理**记：用户删了 A 文件、B 文件还引用同一 blob 时，`ref_count` 不为 0、物理没释放，配额却不减 → "我删了为什么还满"。
- 按**逻辑**记：需要至少三个独立计数器，文档只有一个 `used_bytes`。

另外 §4 说"配额要算 staging"，但导入时又 `used_bytes += 实际占用`——**staging 那段会重复计一次**。5GB 文件在导入瞬间占 10GB，配额检查会在 import 中途失败，甚至让用户卡在"删不掉也传不进"的状态。

**改法：三个量分开记，各自单一职责。**

| 量 | 语义 | 谁在用 |
|---|---|---|
| `users.used_bytes` | 逻辑用量 = `sum(nodes.size)` | 用户配额、前端容量条 |
| `download_tasks.reserved_bytes` | staging 预留（1.2× / 2.2×） | 防止并发任务撑爆磁盘 |
| `sum(blobs.size)` | 物理占用 | 容量告警，**不参与用户配额** |

- 配额判定：`used_bytes + reserved_bytes + new_size <= quota`
- import 成功时只做：`reserved_bytes -= r; used_bytes += size`（同一事务）
- 去重命中时：`used_bytes` 照加（用户视角确实多了一份），物理不变

配套：

- `ref_count` 的增减必须与 nodes 行**同事务**，否则漂移 → 提前删 blob = 数据丢失。加 `CHECK (ref_count >= 0)`，加每周对账 job。
- 单用户场景下跨用户去重不存在，但 `user_id` 已在 schema 里。若将来加人，"上传即知库里有没有这个文件"是信息侧信道。现在就得决定：真单用户就把它简化掉，别留半套。

### 1.3 WebDAV 两个硬伤：argon2 每请求验证、广播 `DAV: 2` 却不执行锁

**(a) 认证性能。** Finder 打开一个目录会连发几十上百个 PROPFIND，每个请求都带一次 Basic 认证。argon2id 单次验证约 50–100ms，串行下来就是几十秒 → 客户端超时、重试、雪崩。§12 "500 文件目录 < 3 秒"在这种实现下不可能达成。

更根本的问题是：**argon2 是给低熵人类密码用的**。24 位随机串（>128 bit 熵）本身就是高熵密钥，直接存 `sha256(secret)`、恒定时间比较即可。文档选 argon2id 在这里是负优化。

- 若坚持 argon2：加 `secret_sha256` 列做 O(1) 查找，argon2 只做首次校验，进程内 LRU 缓存已验证凭据 5 分钟，吊销时清缓存。
- 建议：`sha256` 单列 + 恒定时间比较，够用且快一个数量级。

**(b) 锁语义。** `OPTIONS` 返回 `DAV: 1, 2` 等于**声明"我支持并执行锁"**。文档写"仅顾问性"，两者冲突。后果很具体：Office 保存时 A 的锁挡不住 B 的 PUT → 静默丢更新；Explorer 覆盖写入也会互相踩。

- 二选一：真执行（写方法检查 node 自身 + 祖先的 `depth=infinity` 未过期锁，未带匹配 `If:` token 返回 **423 Locked**；LOCK 刷新是无 body 的 LOCK + `If` 头；PROPFIND 对已锁项返回 `lockdiscovery`），或者只广播 `DAV: 1`。
- 真执行大约 150 行，**建议做**——Windows/Office 是文档点名的目标客户端。

### 1.4 Caddy 的 `encode` 会把 Range/206 和 ETag 一起废掉

Caddy 官方文档明确写着：被编码的响应**没有 `Content-Length` 也没有 `Accept-Ranges`**，客户端无法对其发起范围请求；强 ETag 还会被追加编码后缀（`"abc"` → `"abc-gzip"`），也就是每种编码一个不同的 ETag（[encode (Caddyfile directive)](https://caddyserver.com/docs/caddyfile/directives/encode)）。

现有 Caddyfile 是 `encode zstd gzip` 全站生效。视频走 `/api/v1/nodes/:id/content`，一旦被编码：

- `Accept-Ranges` 消失 → 浏览器不发 Range；
- 强 ETag 变成 `"<sha256>-gzip"`，且随 `Accept-Encoding` 变化 → `If-Range` 永远对不上；
- 响应变 chunked → 后端返回的 206 被抹平。

结果是**拖动进度条直接 200 全量**，而现象看起来像"后端 206 没写对"，很容易白查两天。

- 改法：给 `/api/v1/nodes/*/content` 与 `/dav/*` 关掉 encode（matcher 排除或 `route` + `not path`）；`/api/v1/tasks/stream` 设 `flush_interval -1` + 长 `write_timeout`。
- 这条必须在 M1 验收里出现，否则会拖到 M3 才炸。

### 1.5 用户内容与主站同源 → 存储型 XSS

预览图片/PDF/文本/代码，意味着 `/content` 会按上传内容返回 `text/html`、`image/svg+xml`、`application/pdf`。同源下就是一个存储型 XSS：上传一个 `.html`，自己或分享链接的接收者一打开，就能拿会话调 API。

- `/content` 默认 `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`；
- 只有白名单类型 inline（位图、PDF、音视频），SVG 一律当下载；
- 预览页用 `<iframe sandbox>`；
- 更彻底：用户内容放 `usercontent.<domain>` 独立源，Cookie 天然隔离。分享页尤其要独立源。

### 1.6 `rename` 的假设要守住，另外缺 blobs 孤儿回收

- **同卷 ≠ 同 mount。** 如果 compose 里把 `/data/staging` 和 `/data/blobs` 写成两次 bind mount（同一宿主目录的两个子路径），容器里就是两个 mountpoint，`rename` 直接 `EXDEV`。必须只挂一个 `/data`，代码里派生 `staging/`、`blobs/`。加启动自检：启动时试 rename 一个探针文件，跨设备就拒绝启动（比运行到 M4 才发现好）。
- **崩溃一致性。** `rename` 后、插 blobs 行前崩 → 孤儿 blob，无行。方向是安全的（不丢数据），但文档只写了 staging 孤儿清理，**没写 blobs 孤儿回收**。加每周扫描：`blobs` 目录 vs `blobs` 表。
- **fsync。** rename 前 `fsync` 文件、rename 后 `fsync` 目标目录。否则掉电可能得到"长度对、内容错"的 blob；sha256 能兜住，但会变成读时才发现。

---

## 2. P1：会显著增加返工

### 2.1 `nodes` 建议加物化路径，否则 WebDAV 一路是递归 CTE

现在只有 `parent_id`。而 WebDAV 需要：href 构造（要全路径）、MOVE 成环检测（要判后代）、递归 DELETE、祖先锁查询、深目录 PROPFIND。每一样都是递归 CTE。

加 `nodes.path text`（`/a/b/c`，根 `/`）+ `(path text_pattern_ops)` 索引后：

- 成环检测 = `$dest LIKE $src || '/%'`
- MOVE 子树 = 一条 `UPDATE nodes SET path = $new || substr(path, length($old)+1) WHERE path LIKE $old || '/%'`
- 祖先锁 = `WHERE node_path = $p OR ($p LIKE node_path || '/%' AND depth = -1)`

MOVE 变成一条批量 UPDATE（500 文件目录也就一条语句），换其余一切从 O(depth) 递归变 O(1) 索引。MVP 阶段加，比 M4 之后改便宜得多。同级重名靠 `(parent_id, lower(name))` 唯一索引兜。

### 2.2 `nodes.shared boolean` 表达不了"标记期"

布尔标记需要定时任务清，并发创建/撤销分享时必然漂移；"已过期但还没清理"的窗口里删了就丢数据。

改法：彻底删除时直接查 shares 行是否存在（`revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`），一条 `NOT EXISTS` 子查询，无状态、无 job、无漂移。`shared` 字段删掉。

### 2.3 aria2 / yt-dlp 的可恢复性

- **aria2 重启 GID 全丢**，文档没有 session 持久化 → 进程重启后一堆任务永远卡在 `running`。加 `--save-session=/data/staging/aria2.session --save-session-interval=30 --input-file`，启动时用 `tellActive`/`tellStopped` 对账，对不上的标 failed 并清理。
- **"下完即停 + rename" 有顺序坑**：必须先 `aria2.remove` 并确认句柄释放，再 rename；直接 rename 会让 aria2 报错甚至重建 0 字节文件。BT 多文件搬整个目录，并过滤 `*.aria2`、`.torrent`、`--bt-save-metadata` 产物。
- **yt-dlp 进度**：`%(progress._percent_str)s` 带 ANSI 反色码且字段不稳定。用 `--progress-template` 只取 `%(progress.downloaded_bytes)s` / `%(progress.total_bytes_estimate)s`，配合 `--newline`；最终路径用 `--print-to-file`，别解析 stdout 猜文件名。
- **"yt-dlp 只能断点重来"** 大致成立，但 DASH 的 `.part`/`frag` 是能续的。UI 上别写成"进度作废"，会诱导用户重复下载。

### 2.4 磁盘检查有竞态，视频合流系数也不够

- 全局并发 3，每个任务各自 `free > need` 都能过，三个一起下就撑爆。用 1.2 里的 `reserved_bytes` 做预留台账，先扣再下。
- 1.2× 对 BT 够；对 yt-dlp DASH 不够：视频流 + 音频流 + 合流输出，峰值接近 2×，之后才删中间文件。`video` 类型用 2.2×，或分阶段扣。

### 2.5 staging 清理会误删暂停中的任务

"孤儿文件超 24h 删除"若只看 mtime，用户暂停一天回来文件没了。清理条件必须是 `status NOT IN ('queued','running','paused','importing')` 且 `mtime > 24h`；导入失败的保留 24h 允许重试。

### 2.6 单实例假设没写出来

SSE、任务表、令牌桶、锁、限流都是进程内状态。Caddy + 2 个 api 副本立刻坏。文档补一句：MVP 单实例；扩副本需要把 SSE 扇出、任务表、限流挪到 Redis/PG。

### 2.7 `webdav-server` 这个选项要重新评估

§2 写"`webdav-server` 库做协议壳，读写走我们的 service"。查了下仓库现状：npm 上 `2.6.2` 发布于 2019-12，**中间空了 6 年半**，`2.6.3` 是 2026-08 才补的一个版本；单维护者，依赖 `xml-js`（同样是老库），测试只有自带的 `test/root.js`。

这不代表不能用，但意味着：协议层的 bug 只能自己修。而我们要的恰好是"协议壳 + 自定义 resource adapter"，这个 adaptor 接口就是最容易跟库的抽象打架的地方（它的 file-system resource 假定 `contentLength` 同步可得，而我们的内容在 blob 里、要查表）。

建议：**先花半天写个 200 行的 PROPFIND 生成器做 PoC**（`fast-xml-parser` 只用来解析请求体，响应手写字符串即可），能跑通 Finder + Explorer 再决定是自研还是用库。PROPFIND/PROPPATCH 的 XML 是固定结构，自研的可控性明显更好；LOCK 的 XML 稍复杂但也就一个 `activelock` 元素。

### 2.8 备份顺序、磁盘布局、告警

- 正确顺序：`pg_dump` → `rsync blobs`。内容寻址不可变，rsync 期间新增的 blob 只是多备份一份，无害；反过来会多出"有行无文件"的风险。恢复后跑一次 `ref_count` 对账。
- `pgdata` 与 `drive` 不要同一块盘：盘满时 PG 会 panic shutdown，而盘满恰恰是 `drive` 增长导致的。
- `thumb/` 不进备份（可重建）。
- §12 要求"磁盘水位有告警"，但全文没有采集手段。补 `/healthz`（pg 连通 + 卷可写 + 水位）+ cron/webhook 或 Prometheus。

---

## 3. 规格错误 / 文档自相矛盾

| 位置 | 问题 | 怎么改 |
|---|---|---|
| §6 DELETE | "`Depth: 1` 时递归" | RFC 4918 §9.6.1：对集合的 DELETE **必须视作 `Depth: infinity`**，`Depth` 头应忽略。按文档实现，客户端删目录后会残留子项（客户端常不带 `Depth` 或带 `0`）。 |
| §6 LOCK | "仅顾问性"却返回 `DAV: 1, 2` | 要么真执行锁，要么只报 `DAV: 1`。谎报 class 2 会让 Office 用户丢更新。 |
| §6 PROPFIND | 没写 207 多状态体、`quota-*`、`lockdiscovery` | Finder 靠 `quota-available-bytes`/`quota-used-bytes` 画容量条；Office 靠 `lockdiscovery`；`getlastmodified` 必须是 RFC 1123 GMT 格式，否则某些客户端直接忽略条目。 |
| §6 MOVE/COPY | 只说"必须拒绝"，没给状态码 | 移入子孙 → **409 Conflict**；目标存在且 `Overwrite: F` → **412**；`Destination` 跨 scheme/host/port/前缀 → **502 Bad Gateway**（不是 403）。 |
| §6 Finder | "缓存 30 秒以上" 方向反了 | **不要**加服务端 30s PROPFIND 缓存，会把改名/删除吞掉。要的是单条 SQL + 索引把 PROPFIND 压到 p95 < 200ms，并保证 `Depth: 1` 一次查整层。 |
| §4 vs §5 | `used_bytes += 实际占用` 与去重矛盾 | 见 1.2。 |
| §5 vs §9 | `shared` 布尔 vs "标记期内" | 见 2.2。 |
| §2 vs §11 | MVP 含分享链接，但分享排在 M6 | 范围与里程碑不一致：分享挪到 M2，或从 MVP 划掉，二选一。 |
| §3 架构图 | "download" 的回调箭头挂在 Caddy 下 | 回调是 downloader → api（内网），不经过 Caddy。画错会诱导运维开公网入口。 |
| §5 | `status` 枚举只写在注释里；进度无约束 | 加 `CHECK (status IN (...))`、`CHECK (progress BETWEEN 0 AND 1)`、`(user_id, status)` 索引。 |
| §5 | 缺 `blobs` 表、缺上传会话表 DDL | §2 说 v0.1 保留，但本文档是唯一规格，应给出，否则 M1 无据可依。 |
| §7 | 没写 HEAD、416、多段 Range、`If-Range` 日期分支 | HEAD 同头无体；不可满足 → **416** + `Content-Range: bytes */size`；多段 Range 直接 200 全量（允许忽略 Range）；`If-Range` 传 HTTP-date 时与 `Last-Modified` 比。 |
| §10 | `request_body { max_size 0 }` 语义存疑 | Caddy 里 0 是否等价"不限"要实测；更稳的是给 `/dav` 单独 `max_size 100GB`。 |
| §2/§10 | Postgres 16，现有部署是 17 | 统一到 17，省一次升级。 |

---

## 4. 建议补的 DDL 片段

```sql
-- 物化路径：WebDAV 的 href / MOVE / 递归删除 / 祖先锁全靠它
alter table nodes add column path text not null;            -- '/根/子'
create index nodes_path_pattern on nodes (path text_pattern_ops);
create unique index nodes_sibling_name on nodes (parent_id, lower(name))
  where deleted_at is null;

-- 应用密码：查表用 sha256，argon2 只做首验（或直接去掉）
alter table app_passwords add column secret_sha256 bytea not null unique;

-- 下载预留：配额与磁盘检查共用
alter table download_tasks add column reserved_bytes bigint not null default 0;

-- 锁：带 path，祖先锁一次索引范围查询
create table webdav_locks (
  token      text primary key,
  node_id    uuid not null references nodes(id) on delete cascade,
  node_path  text not null,
  depth      int  not null,            -- 0 或 -1(infinity)
  owner      text,
  expires_at timestamptz not null
);
create index webdav_locks_path on webdav_locks (node_path text_pattern_ops);
create index webdav_locks_exp  on webdav_locks (expires_at);
```

---

## 5. 四个拍板项的建议

**① 做种策略 —— 选"下完即停"，但把 `mode` 做成参数。**
`import(source, mode: 'move' | 'copy')`，第一天就两条分支（copy 走同卷临时名 + rename，不留半截）。做种是运营选择，不该成为架构选择；存档 PT 的用户改一个开关即可，不用改代码。

**② 域名 —— 复用 `pan.example.com`，但拆配置 + 并行切换。**
Caddy 自动证书已覆盖。两件事：
- 现有 Caddyfile 会被 OpenMausBot 安装器重写（你 snippet 里自己写了这个注释），把站点块拆到 `import /etc/caddy/sites/*.caddy`，让安装器别碰这个目录。
- 新旧系统并行跑一周：`pan2.example.com` 先上，稳定后切主域。WebDAV 客户端回滚成本高（用户已经在 Finder/Explorer 里挂了盘）。

**③ Windows 50MB —— 必须硬写进用户文档，并给命令。**
`FileSizeLimitInBytes` 默认 50000000，超了报 `0x800700DF`。用户文档给三行 `reg add` + 重启 WebClient，并明确推荐 rclone / RaiDrive。这不是"要不要说明"的问题，是不说明就必然来工单。

**④ cookies —— 做，成本很低。**
不做等于砍掉 B 站/YouTube 会员内容一整块。实现：上传 `cookies.txt` → AES-256-GCM 加密存库（key 走 secret，别和 DB 同机）→ 按站点/任务关联 → 过期提醒。UI 上标明风险（账号可能被风控，别用主账号）。`--cookies-from-browser` 在服务器上不可用，别做。

---

## 6. 里程碑调整

- **M0** 加两项：`StorageDriver` 的跨设备（EXDEV）自检、blobs 孤儿回收 job 骨架。后补很痛。
- **M1** 验收加一条"Caddy 前置下 206 生效"，否则 §1.4 的坑拖到 M3 才炸。
- **M3 拆成两段**：M3a 只读（OPTIONS/PROPFIND/GET + 认证 + Finder 能挂能浏览），M3b 写（PUT/MKCOL/MOVE/COPY/DELETE/LOCK）。"能挂载"和"能写入"是两个失败面，混在一起排障会互相干扰。
- **M4 之前**先落地出网策略，否则 SSRF 验收那条在最后一天会变成架构改动。

---

## 7. 验收标准补充

- PROPFIND 1000 项目录 **p95 < 200ms**（k6 压测），且只发 1 条 SQL。
- 并发 3 个下载任务不超预留；`kill -9` api 正在 import → 重启后无半行 nodes、无 blob 泄漏（对账 job 跑完自愈）。
- 同一文件上传 3 次：`blobs` 只有 1 行，`used_bytes` 是 3 倍大小（验证 §1.2 口径）。
- `curl -I` 一个 2GB 文件：`Accept-Ranges: bytes`、`Content-Length`、强 ETag、**无 `Content-Encoding`**。
- 上传 `x.html` 后访问 → 必须触发下载而不是渲染（验证 §1.5）。
- WebDAV PUT 中断（断网 30s）：客户端报错，但服务端不留半截文件——WebDAV 不支持续传，服务端至少要保证"全有或全无"。
- SSRF 一组用例：`http://127.0.0.1:6379`、`http://[::1]`、`http://169.254.169.254`、302 跳内网的公网域名、校验后改解析的域名，全部拒绝且 < 30s 返回。
