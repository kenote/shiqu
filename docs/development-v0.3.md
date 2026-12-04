# Shiqu · Personal Cloud Drive Development Document v0.3

> v0.3 is a revision based on v0.2 plus the technical review (see [Personal Cloud Drive v0.2 Technical Review](technical-review-v0.2.md)).
> Two decisions have been made: **① Stop when the download finishes; no seeding; ② No domain and no Caddy for now — direct connection over LAN IP:port.**

## 0. Changes Relative to v0.2

| # | Item | v0.2 | v0.3 |
|---|---|---|---|
| 1 | Seeding | Two forks, undecided | **No seeding.** `import()` has only one path, `move`; the copy / double-space planning is deleted |
| 2 | Entry point | Caddy reverse proxy + domain + automatic HTTPS | **No Caddy.** The api listens directly on `:8080` and also serves static assets; TLS and reverse proxying go to the appendix |
| 3 | Quota accounting | A single `used_bytes` with muddled semantics | Split into three quantities: logical usage / staging reservation / physical occupancy |
| 4 | SSRF | URL blacklist | Network-layer egress policy as the primary defense, application-layer validation as a supplement; BT/torrent path sanitization |
| 5 | WebDAV auth | argon2id verified on every request | Random string stored as a direct `sha256` + constant-time comparison + in-process cache |
| 6 | WebDAV locks | "Advisory only" | **Actually enforced**; a write without a token returns 423 |
| 7 | DELETE | Recursive only with `Depth: 1` | Collections are always recursive as infinity (RFC 4918 §9.6.1) |
| 8 | Directory structure | Only `parent_id` | Adds a materialized path `nodes.path`; PROPFIND/MOVE/recursive delete/ancestor locks all reduce to index queries |
| 9 | Share protection | `nodes.shared` boolean | Decided by the existence of a shares row; no flag drift |
| 10 | Share scheduling | In MVP yet scheduled for M6 | Moved to M2 (M6 keeps only rate limiting/audit/backup/monitoring) |
| 11 | User content | Same origin as the main site, returned by type | `nosniff` + attachment by default + inline allowlist + response-level `CSP: sandbox` |
| 12 | Storage self-check | Assumes a same-volume rename is atomic | EXDEV probe at startup; refuses to start across mounts |
| 13 | aria2 | No state persistence | `--save-session` + reconciliation at startup |
| 14 | Version | PG 16 | PG 17 (matches the current production environment) |
| 15 | Project name | Undecided | **Shiqu** (see §1) |

---

## 1. Naming and Repository Structure

**Project name: Shiqu.** Taken from the Shiqu Pavilion (石渠阁), the Han-dynasty imperial library; the *Shiqu Baoji* (石渠宝笈) is a Qing-dynasty record of the imperial palace's painting and calligraphy collection — semantically, "an archive of one's personal collection".

| Purpose | Name |
|---|---|
| Repository / image prefix | `shiqu` |
| Containers | `shiqu-api`, `shiqu-downloader` |
| CLI | `shiqu serve / migrate / gc / import` |
| Data volumes | `shiqu_pgdata`, `shiqu_drive` |
| Database | `shiqu` |
| Subdomain (Phase B) | `shiqu.example.com` |

Naming taboos: avoid occupied generic words such as `pan` (Usenet downloader), `drive` (Google), `vault` (HashiCorp), `alist` — they get drowned out when searching issues, installing packages, or writing docs.

### 1.1 Repository Layout

```text
shiqu/
├── apps/
│   ├── api/                  # Fastify: REST + /dav + SSE + static hosting
│   │   └── src/{routes,webdav,services,storage}/
│   └── web/                  # React + Vite + Tailwind; build output goes into the api image
├── packages/
│   ├── core/                 # nodes/blobs domain services (shared by REST and WebDAV)
│   └── shared/               # types, DTOs, parameter validation
├── migrations/               # SQL migrations, incrementing from 0001_init.sql
├── docker/
│   ├── api.Dockerfile
│   └── downloader.Dockerfile
├── compose.yaml
├── .env.example
└── docs/                     # development docs, review records
```

Three structural constraints:

1. `apps/api` and `apps/web` live in the same repo with the same version number; in Phase A the frontend build is served by the api, and no separate web container is started.
2. **The WebDAV adapter layer may depend only on `packages/core`; it must never `import 'node:fs'` directly** — enforce this with ESLint `no-restricted-imports`. Otherwise the "never touch the disk" agreement will break the first time someone is under deadline pressure, and the trash and quota will be bypassed along with it.
3. `packages/core` is the only place that knows the `blobs/` and `staging/` paths; the `StorageDriver` interface is defined here, so an `s3` implementation can be plugged in later without touching the upper layers.

## 2. Scope

**MVP**
- Email login, single-user quota
- Folder tree, trash, drag-and-drop upload, chunked resumable upload
- Web preview: images, PDF, text/code, video/audio (Range seeking)
- Share links (expiry / extraction code / download-count limit)
- WebDAV: mountable by rclone / RaiDrive / macOS Finder (Windows Explorer to be accepted after TLS, see §7.4)
- Offline download: magnet/BT/HTTP direct links (aria2) + video sites (yt-dlp)

**Not doing**
- Native sync clients, multi-device conflict merging
- DRM-encrypted video (Netflix/Disney+ and the like are technically out of reach)
- Team spaces, online collaborative editing
- **BT seeding** (stop when the download finishes, see §9.1)
- Public internet exposure and TLS termination (not in Phase A, reserved in the appendix)

---

## 3. Tech Stack

| Layer | Choice | Notes |
|---|---|---|
| Metadata | Postgres 17 | Matches the current production environment |
| File payload | Local volume `/data/blobs`, `ab/cd/abcdef…` (sha256) | `StorageDriver` interface, `s3` implementation reserved |
| Staging area | `/data/staging`, **on the same mount point as blobs** | Mount only one `/data`; derive subdirectories in code |
| Backend | Node 20 + Fastify + TS | Fastify also handles static hosting and `/dav` |
| Frontend | React + Vite + Tailwind | Build output served by the api, same origin, no CORS |
| WebDAV | In-house adapter layer | Do not point an off-the-shelf server at the disk; PROPFIND/locks are self-written, XML is hand-written |
| Offline download | aria2 + yt-dlp + ffmpeg | JSON-RPC + WebSocket |
| Reverse proxy | **None for now** | Direct connection in Phase A; Phase B in the appendix |

---

## 4. Architecture (Phase A)

```
Browser / WebDAV client ──HTTP──> api :8080
                                    ├─ static assets (Vite build output)
                                    ├─ /api/v1/*  (incl. SSE /tasks/stream)
                                    ├─ /dav/*     (separate routes in the same process)
                                    ├─> Postgres
                                    ├─> /data/blobs (content-addressed)
                                    └─> /data/staging

downloader (aria2 + yt-dlp + ffmpeg)
    writes /data/staging ──done──> calls back api /internal/import (internal network + HMAC)
                                    └─> rename ──> /data/blobs
```

Four points that must hold (v0.3 revisions):

1. **downloader and api run in different containers on the same volume**. *Same volume ≠ same mount*: inside the container only a single `/data` is mounted, and `staging/` and `blobs/` are its subdirectories; otherwise `rename` fails outright with `EXDEV`. Self-check with a probe file at startup and refuse to start across devices.
2. **WebDAV never touches the disk**; everything is translated into nodes/blobs service calls.
3. **Progress goes over SSE** at `/api/v1/tasks/stream`, with a 15-second heartbeat; without a proxy no extra configuration is needed, but once Caddy is added you need `flush_interval -1`.
4. **aria2 listens on the internal network only**: RPC 6800 is not published and carries a secret; only 6881-6999 are exposed (BT inbound).

Single-instance assumption: SSE fan-out, the task table, token buckets, and WebDAV locks all live in-process/in PG; **the MVP runs a single api replica**. Before scaling out, these must move to Redis.

---

## 5. Storage and Import

```
/data/blobs/ab/cd/abcd… (64-char sha256)   # read-only, managed by ref_count
/data/staging/<task_id>/…                 # downloading
/data/staging/upload/<upload_id>/…        # Web upload in progress
/data/thumb/…                             # thumbnails, rebuildable
```

### 5.1 Three Usage Measures (core v0.3 correction)

| Measure | Semantics | Use |
|---|---|---|
| `users.used_bytes` | `sum(nodes.size)`, logical size | User quota, capacity bar |
| `download_tasks.reserved_bytes` | Staging reservation | Prevents concurrent tasks from filling the disk |
| `sum(blobs.size)` | Physical occupancy | Capacity alerts, **does not participate in user quota** |

- Quota check: `used_bytes + reserved_bytes + new_size <= quota_bytes`
- Dedup hit: `used_bytes` still increases (from the user's perspective there really is another copy), physical usage is unchanged
- Import success (same transaction): `reserved_bytes -= r; used_bytes += size`
- **Upload sessions are pre-charged the same way**: `POST /uploads` counts `size` into the reservation, released on `complete`/expiry; otherwise concurrent large uploads can fill the disk
- Disk check: `free_bytes - Σreserved >= need`, deduct first, then download

### 5.2 `import()` Flow

```
1. Validate the staging file: size matches, compute sha256 while streaming
2. fsync the file
3. Transaction:
   a. look up / insert the blob by sha256 (on conflict)
      · already exists → ref_count + 1, delete the staging copy
      · does not exist → rename(staging → blobs/ab/cd/sha), insert blobs row
   b. create the nodes row (path computed from the parent node's path + name)
   c. used_bytes += size; reserved_bytes -= r
4. commit
5. fsync the target directory; delete the staging directory (failures are left to GC)
```

- **The order is rename first, commit after**: a crash in between produces only an orphan blob (with no row), which is safe; the reverse order loses data.
- `ref_count` and the nodes row **must be in the same transaction**; add `CHECK (ref_count >= 0)`.
- Multi-file torrents: create a directory node + child nodes, sharing the same transaction.
- **No seeding**: after the download completes, `aria2.remove` first and confirm the handle is released, then rename. For multi-file BT, move the whole directory and filter out intermediate artifacts such as `*.aria2` and `.torrent`.

### 5.3 Reclamation

| Object | Trigger | Rule |
|---|---|---|
| staging orphans | daily | `status NOT IN ('queued','running','paused','importing')` and mtime > 24h; paused tasks must not be deleted |
| blob orphans | weekly | present in the directory but not in the table; or `ref_count = 0` with no nodes referencing it |
| reconciliation | weekly | `sum(nodes.size)` vs `used_bytes`; `ref_count` vs the actual reference count; alert on any drift |
| lock expiry | every minute | `delete from webdav_locks where expires_at < now()` |

---

## 6. Data Model

```sql
create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text not null,
  quota_bytes   bigint not null default 107374182400,
  used_bytes    bigint not null default 0,          -- logical usage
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
  path         text not null,                       -- '/root/child', root is '/'
  is_dir       boolean not null default false,
  size         bigint not null default 0,           -- logical size
  content_hash text references blobs(sha256),
  mime         text,
  props        jsonb not null default '{}',         -- PROPPATCH land here
  trashed_at   timestamptz,
  trash_root   uuid,                                -- restore anchor
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index nodes_parent      on nodes (parent_id) where trashed_at is null;
create unique index nodes_name on nodes (parent_id, lower(name)) where trashed_at is null;
create index nodes_path        on nodes (path text_pattern_ops);
create index nodes_trash       on nodes (user_id, trashed_at) where trashed_at is not null;

-- Upload sessions (server-side state; IndexedDB stores only upload_id + bitmap)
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

-- App-specific passwords: used by WebDAV, revocable individually
create table app_passwords (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id),
  label         text not null,
  secret_sha256 bytea not null unique,              -- sha256 of the 24-char random string, used for lookup
  scope         text not null default 'webdav' check (scope in ('webdav','api')),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);

-- Shares: no shared boolean, just query the row
create table shares (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id),
  node_id        uuid not null references nodes(id),
  token          text not null unique,
  code_hash      text,                              -- extraction code, nullable
  expires_at     timestamptz,
  max_downloads  int,
  download_count int not null default 0,
  revoked_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index shares_node on shares (node_id) where revoked_at is null;

-- Offline download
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

-- WebDAV locks: carry path so ancestor locks are one indexed range query
create table webdav_locks (
  token      text primary key,                     -- 'opaquelocktoken:…'
  node_id    uuid not null references nodes(id) on delete cascade,
  node_path  text not null,
  depth      int  not null,                        -- 0 or -1 (infinity)
  owner      text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index locks_path on webdav_locks (node_path text_pattern_ops);
create index locks_exp  on webdav_locks (expires_at);

-- Audit: login, share access, WebDAV write operations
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

## 7. WebDAV Spec

### 7.1 Methods

| Method | Key points |
|---|---|
| `OPTIONS` | `DAV: 1, 2`, the full `Allow` list, `MS-Author-Via: DAV`; supports `OPTIONS *` |
| `PROPFIND` | `Depth: 0/1` required, `infinity` → 403 (with `propfind-finite-depth`); **depth 1 is one SQL query for the whole level**; href is prefixed with `/dav` and URL-encoded |
| `GET` | Supports Range, If-Range, ETag, Last-Modified; HEAD returns the same headers with no body |
| `PUT` | Stream into staging then import; accept chunked when there is no `Content-Length`; create 201, overwrite 204 |
| `MKCOL` | Parent missing → 409; already exists → 405; non-empty body → 415 |
| `DELETE` | **Collections are always recursive, ignoring the Depth header**; goes through the trash (soft-delete the whole subtree, `trash_root` points at the root); missing children are not an error (207 optional) |
| `MOVE` | Validate `Destination` as same-origin; moving into a descendant → **409**; target exists and `Overwrite: F` → **412**; cross scheme/host/port/prefix → **502** |
| `COPY` | `Depth: 0` or `infinity`; `1` → 400; insufficient quota → **507**; copying only increments `ref_count`, it does not copy the blob |
| `LOCK` | Returns `opaquelocktoken:`, timeout 3600s; no body + `If` header = refresh, returns 200; `PROPFIND` on a locked node returns `lockdiscovery` |
| `UNLOCK` | Validate `Lock-Token` and ownership, success 204 |
| `PROPPATCH` | Writes `nodes.props`; `resourcetype`/`getetag`/`getcontentlength` → 403; harmless read-only properties such as `Win32*` and `getlastmodified` **fake success with 200**, to stop Explorer from retrying |

### 7.2 Locks Are Actually Enforced, Not Advisory

Write methods (PUT/DELETE/MOVE/COPY/PROPPATCH/MKCOL) must check before touching a node:

```sql
select 1 from webdav_locks
where (node_path = $p or ($p like node_path || '/%' and depth = -1))
  and expires_at > now();
```

If a lock exists and the request's `If:` header has no matching token → **423 Locked**. A collection lock with `Depth: infinity` hits children through the `node_path` prefix.

### 7.3 Authentication

- Basic + **app-specific passwords** (the UI generates a 24-character random string, individually revocable, recording `last_used_at`).
- **No per-request argon2 verification**: a 24-character random string has enough entropy; store `sha256(secret)` directly and compare with `timingSafeEqual`; an in-process LRU caches validated credentials for 5 minutes, cleared on revocation. A single Finder directory browse fires hundreds of PROPFINDs, and argon2 would turn 3 seconds into 30.
- Failure rate limiting: 5 per minute per IP + username; beyond that, 429 and write to `audit_log`.
- `/dav` does not accept session cookies, only Basic (so an XSS cannot write on the side).

### 7.4 Consequences of No TLS and Countermeasures (Phase A)

| Client | Status | Countermeasure |
|---|---|---|
| rclone / RaiDrive | Works | Use `http://<ip>:8080/dav` directly |
| macOS Finder | Works (sends the password in plaintext) | LAN only; or use an mkcert self-signed cert + import trust |
| Windows Explorer | **Rejects plaintext Basic by default** (`0x800700DF` is another trap) | Set `BasicAuthLevel=2`, or self-sign locally with `mkcert` + import into "Trusted Root Certification Authorities" + point hosts at the hostname |

The registry commands for `BasicAuthLevel` and `FileSizeLimitInBytes` are in the user documentation; **Windows WebDAV acceptance is deferred until TLS is in place**, and M3 uses rclone + curl + litmus as the standard.

### 7.5 Three Pitfalls That Still Stand

- **Windows WebClient has a 50MB per-file limit** (default 50000000); exceeding it reports `0x800700DF`. The documentation must state this explicitly and recommend rclone / RaiDrive.
- **Finder issues a large number of `Depth: 1` PROPFINDs**. Do not add a 30-second server-side cache (it would swallow renames/deletes); what is needed is an index + a single SQL, p95 < 200ms, and returning `quota-available-bytes`/`quota-used-bytes`.
- **WebDAV PUT does not support chunked resumable upload**; a dropped connection re-uploads the entire file. Resumability is guaranteed only in our own Web UI; on the server side, at least guarantee all-or-nothing.

---

## 8. Resumable Upload and Range

### 8.1 Upload (Web UI)

- 8MB chunks, 3 concurrent, server-side session (`uploads` + `upload_chunks`), 24-hour expiry.
- `POST /uploads` creates a session → first validate quota and disk headroom (pre-charge per §5.1), then return `upload_id` + the bitmap of received chunks → the client sends only the missing ones.
- `PUT /uploads/:id/chunks/:idx` is idempotent: re-uploading the same idx returns 204 directly.
- `POST /uploads/:id/complete`: assemble into `staging/upload/<id>/part`, compute sha256 while streaming, compare against the declared value, then `import()`.
- IndexedDB stores only `upload_id`, the file name, and the bitmap; after a refresh, reconcile via `GET /uploads/:id` first — the server is the single source of truth.

### 8.2 Download / Playback (one implementation reused in three places)

```
GET /api/v1/nodes/:id/content
  200 + Content-Length + Accept-Ranges: bytes + ETag: "<sha256>" + Last-Modified
  Range: bytes=1000-      → 206 + Content-Range: bytes 1000-999/1000
  Range unsatisfiable     → 416 + Content-Range: bytes */<size>
  If-Range: "<old sha256>"  → mismatch returns 200 full body, match returns 206
  HEAD                    → same headers, no body
```

- ETag uses sha256, strong validation; deduplicated identical content has the same ETag.
- Multi-range requests (`bytes=0-99,200-299`) return the full 200 (ignoring Range is allowed).
- Use `fs.createReadStream(path, {start, end})` and let Fastify handle backpressure; never buffer the whole file.
- Token-bucket rate limiting is per user, unlimited by default; implement throttling with `stream.pause()/resume()`, not `setInterval` chunk slicing.
- Response headers: `X-Content-Type-Options: nosniff`; for non-allowlisted types, `Content-Disposition: attachment`; add `Content-Security-Policy: sandbox` to every content response (XSS backstop).

---

## 9. Offline Download

### 9.1 Engines and Seeding

| Source | Engine | Notes |
|---|---|---|
| Magnet / .torrent | aria2 | DHT + PEX + LPD, `listen-port 6881-6999` |
| HTTP/HTTPS/FTP direct links | aria2 | Multi-connection, rate limiting, resumption |
| Video sites | yt-dlp | HLS/DASH, ffmpeg muxing |
| Login-required sites | yt-dlp + cookies | Import `cookies.txt` in the UI, stored encrypted in the DB |

**Seeding policy: stop when the download completes.** No `copy`, no seeding copy retained; disk is reserved at `total size × 1.2` (BT) / `× 2.2` (video muxing). The order before import is fixed: `aria2.remove` → confirm the handle is released → `rename` → import.

### 9.2 State Machine

```
queued ──> running ──> importing ──> done
  │           │            └──────> failed
  │           ├──> paused ──> running
  │           └──> canceled
  └──> canceled
```

- Concurrency: 3 globally, 2 per user.
- Check quota and disk together before starting: `used + reserved + need <= quota` and `free - Σreserved >= need`; if short, go straight to `failed` with the reason and the numbers.
- Progress: aria2 pushes over WebSocket; yt-dlp uses `--newline --progress-template "download:%(progress.downloaded_bytes)s/%(progress.total_bytes_estimate)s"`, **do not parse `_percent_str`** (it carries ANSI codes and is unstable); get the final path with `--print-to-file`.
- Pause/resume: native in aria2; yt-dlp can only restart, and the UI must say so explicitly.

### 9.3 Recoverability

- aria2 must use `--save-session=/data/staging/aria2.session --save-session-interval=30 --input-file`; at startup reconcile with `tellActive`/`tellStopped`, mark unmatched tasks `failed`, and clean up staging.
- After a process restart, tasks with `status in ('running','importing')` are all set to `failed` first, to avoid being stuck forever.
- yt-dlp's DASH `.frag` files can partially resume; the UI must not claim "progress discarded".

### 9.4 Compliance

- Accept only links submitted by the user; no built-in index/search/recommendation.
- Record `source`, `user_id`, and creation time for every task so it is traceable.
- Visible to a single user only; never offered as a "public download site".
- Cap the number of new tasks per day (to prevent being used as a free proxy).

---

## 10. Security Checklist

### 10.1 SSRF (Offline Download)

The application-layer blacklist is only the first sieve; **the real defense is at the network layer**:

- The downloader container gets its own network and **does not use host networking**; nftables/iptables allow public egress by default and DROP `10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `100.64/10`, `::1`, `fc00::/7`, `fe80::/10` (exceptions: api/pg on the backend subnet and DNS).
- Application layer: scheme allowlist (http/https/ftp/magnet), IP validation after resolution (including `::ffff:` mapped addresses), and 30x redirects into the internal network blocked the same way.
- Disable yt-dlp `--exec` (equivalent to remote command execution).
- torrent/inside-torrent path sanitization: reject absolute paths, `..`, NUL, and control characters; after writing to disk, re-check the prefix with `realpath`.
- BT/DHT cannot be validated address by address; network-layer isolation is the only option.

### 10.2 The Rest

- `Destination` header: must be an absolute URI, same scheme/host/port, path prefix `/dav`, checked after decoding (to block `%252e%252e`).
- File name validation: ≤255 bytes, reject `/ \ : * ? " < > |` and control characters, reject `.` and `..`, reject trailing dots/spaces, reject Windows reserved names (`CON PRN AUX NUL COM1-9 LPT1-9`), normalize to NFC.
- Sharing: expired 410, wrong extraction code rate-limited after 5 attempts, **do not leak the title/thumbnail before validation passes**.
- Share/trash protection: before permanent deletion, check that `shares` has no unrevoked, unexpired row.
- Content preview: see §8.2's nosniff / attachment / CSP sandbox; the share page moves to a separate origin later.
- Login and app passwords: failure rate limiting, audit; the main password never appears in WebDAV.
- Secrets: `APP_SECRET`, the aria2 RPC secret, and the cookies encryption key all come from environment variables/secrets, never into the DB or the image.
- Backup: `pg_dump` → `rsync blobs` (the order cannot be reversed); `thumb/` is not backed up; run reconciliation after a restore.

---

## 11. Deployment (Phase A: No Caddy)

```yaml
services:
  api:
    build: .                       # multi-stage: build frontend + backend, same image
    ports: ["8080:8080"]           # reachable over LAN/VPN only, no public mapping
    volumes: [drive:/data]         # mount exactly one /data
    depends_on: [postgres]
    environment:
      - DATABASE_URL=postgres://pan:***@postgres:5432/pan
      - APP_SECRET=***
      - STORAGE_ROOT=/data
    networks: [backend]

  downloader:
    image: pan-downloader          # aria2 + yt-dlp + ffmpeg
    volumes: [drive:/data]
    ports: ["6881-6999:6881-6999/tcp", "6881-6999:6881-6999/udp"]   # BT inbound only
    cap_add: [NET_ADMIN]           # to install egress policy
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

- Put `pgdata` and `drive` **on different disks if possible**: when a disk fills up PG panics and shuts down, and a full disk is exactly what `drive` causes.
- The frontend build is served by the api: `http://<lan-ip>:8080/`; the API is same-origin at `/api/v1`, no CORS.
- Migrations run automatically on first start; `/healthz` returns db connectivity, volume writability, and free space.
- Watermark alerts: warn at 85%, reject new uploads and alert at 95% (cron + webhook is enough).
- Backup: `pg_dump` daily + `rsync --delete` incremental; separately verify once that "blobs + dump alone can restore".

**Known costs of Phase A** (accepted, on record):

1. No TLS — passwords cross the LAN in plaintext, so LAN/VPN access only; Windows WebDAV is limited.
2. The api single process simultaneously carries static assets, SSE, large files, and WebDAV; CPU contention must be handled with backpressure and rate limiting, not blind concurrency.
3. No rate-limiting gateway; brute-force protection/rate limiting rests entirely on application middleware.

---

## 12. Milestones

| Phase | Content | Completion criteria |
|---|---|---|
| M0 | Skeleton, compose, migration, `/healthz`, static hosting, EXDEV self-check, egress policy, GC skeleton | Entire stack up with one command, probe self-check passes |
| M1 | Auth, chunked upload/resume, download, **Range/206**, ETag | 5GB upload resumes after a network drop, sha256 matches; video seeking works |
| M2 | Folder tree, move, trash, quota, **share links** | File manager usable day to day; expired share returns 410 |
| M3a | WebDAV read-only: OPTIONS/PROPFIND/GET + auth | rclone can list directories and pull files; 1000-item directory p95 < 200ms |
| M3b | WebDAV write: PUT/MKCOL/MOVE/COPY/DELETE/LOCK | rclone can create, delete, and rename; lock conflicts return 423 |
| M4 | Offline download with aria2 (magnet/BT/direct) | Magnet completes and lands in the directory automatically, staging emptied |
| M5 | yt-dlp + thumbnails/preview | Video site links download and preview |
| M6 | Rate limiting, audit, backup, monitoring, hardening | Can run unattended long term |

M3 is split into two: read-only and write are two distinct failure surfaces, and mixing them makes troubleshooting interfere with itself. The egress policy must be in place before M4.

---

## 13. Acceptance Criteria

**Testable now (no TLS)**

- Upload 5GB with the network dropping midway; resuming succeeds and sha256 matches.
- Video seeks to 50% and plays instantly (206 works); `curl -I` shows `Accept-Ranges: bytes`, a strong ETag, and no `Content-Encoding`.
- Upload the same file 3 times: `blobs` has only 1 row, `used_bytes` is 3× the size.
- Delete 2 of the copies: `used_bytes` drops, `blobs` still has 1 row (still referenced).
- rclone mount `http://<ip>:8080/dav` → list, upload 60MB, rename, delete → all succeed, visible in the trash.
- PROPFIND on a 1000-item directory p95 < 200ms, issuing only 1 SQL statement.
- Magnet task: live progress, appears in the target directory automatically when done, staging emptied, task status `done`.
- Magnet download fills the disk halfway → `failed`, staging cleaned up, watermark alert triggered.
- SSRF: `http://127.0.0.1:6379`, `http://[::1]`, `http://169.254.169.254`, a public domain that 302-redirects into the internal network, a domain that re-resolves after validation → all rejected, and returned in < 30 seconds.
- Upload `x.html` and visit it → triggers a download instead of rendering.
- `kill -9` the api during an import → after restart there are no half-written nodes, no leaked blob, and the reconciliation job self-heals.
- Expired share link → 410; wrong extraction code 5 times → rate limited; the title is not leaked before the code passes.

**After TLS (appendix)**

- Windows Explorer mount → create a folder → drag a 60MB file in → can delete and rename.
- macOS Finder opens a 500-file directory in < 3 seconds (including the `quota-*` properties).
- After adding Caddy, Range/206 and ETag regression passes.

---

## 14. Decision Record

| # | Topic | Decision | Impact |
|---|---|---|---|
| 1 | Seeding policy | **No seeding; stop when the download completes** | import only has move; disk reserved at 1.2×/2.2×; no copy branch |
| 2 | Domain / Caddy | **Not enabled for now**, LAN IP:port | api also serves static assets; Windows WebDAV acceptance deferred; TLS plan in the appendix |
| 3 | Single-file limit | Tentative 20GB / 100GB per user (changeable); the Windows 50MB limit goes into the user docs | Quota and reservation parameters |
| 4 | Video site cookies | Yes; import `cookies.txt` in the UI, encrypted with AES-256-GCM and stored in the DB | Within M5 scope |

Items 3 and 4 are tentative and can change at any time; changing 3 requires syncing `users.quota_bytes` and the frontend copy.

---

## 15. Appendix: Adding Caddy Later (Phase B)

```caddyfile
pan.example.com {
    # Media and WebDAV must be excluded from encoding: an encoded response has no Content-Length / Accept-Ranges,
    # and ETag gets a "-gzip" suffix appended, so Range and If-Range all break.
    @noencode path /api/v1/nodes/*/content /dav/*
    encode zstd gzip {
        not @noencode
    }

    request_body { max_size 100GB }   # large uploads; the semantics of 0 need to be tested

    reverse_proxy api:8080 {
        flush_interval -1             # required for SSE
        transport http {
            read_timeout 1h
            write_timeout 1h
        }
    }
}
```

- After adding Caddy, **must regression-test**: `curl -I` a 2GB file still shows `Accept-Ranges: bytes` + a strong ETag + no `Content-Encoding`; video seeks to 50% and plays instantly.
- Put the site block in `import /etc/caddy/sites/*.caddy`, not in the Caddyfile that the installer rewrites.
- Accept Windows Explorer only after TLS; write `FileSizeLimitInBytes` and `BasicAuthLevel` into the user docs.
