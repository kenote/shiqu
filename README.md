# Shiqu

**English** · [简体中文](README.zh-CN.md)

[![CI](https://github.com/kenote/shiqu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kenote/shiqu/actions/workflows/ci.yml) [![Docker](https://github.com/kenote/shiqu/actions/workflows/docker.yml/badge.svg?branch=main)](https://github.com/kenote/shiqu/actions/workflows/docker.yml)

A personal cloud drive. The name comes from the Han dynasty imperial archive "Shiqu Pavilion" (石渠阁) — literally "a personal archive of collected records".

Content-addressed storage + WebDAV + offline downloads (aria2 / yt-dlp). Multi-user, self-hosted.

## Status

**M0 complete**: skeleton, migrations, `/healthz`, storage self-check, compose.
**M1 complete**: login sessions, chunked upload (8MB chunks × 3 concurrent, IndexedDB resume, automatic retry on failure, live upload speed, pause/resume/delete, re-select the original file to continue after a refresh), instant upload via sha256 deduplication,
downloads with `Range`/`206`/`416`/`If-Range`/`ETag`, quotas and reservations, file listing and preview.
**M2a complete**: directory tree and breadcrumbs, new folder creation, rename/move (cycle prevention, whole-subtree path rewrite),
trash (soft delete / restore / permanent delete + blob reference reclamation), quota rollback.
**M2b complete**: share links (expiry / access code / download count / revocation), public share pages with access-code validation,
files that are being shared cannot be deleted, Range requests are not counted.
**M3a complete**: read-only WebDAV — OPTIONS / PROPFIND (Depth 0·1, infinity returns 403) / GET·HEAD (including Range),
app-specific password authentication (managed via CLI), rclone can mount it read-only.
**M3b complete**: WebDAV writes — PUT (create/overwrite), MKCOL, MOVE, COPY (including Depth 0 / recursive), DELETE (goes to the trash),
PROPPATCH (props jsonb), LOCK/UNLOCK (30 minutes, genuinely enforced: writes without the token return 423).
**M4 complete**: offline downloads — magnet / BT / http(s) direct links through aria2, progress synced by 2-second polling,
completed files imported automatically into the target directory (a directory is created automatically for multi-file torrents), progress pushed over SSE,
pause/resume/cancel, concurrency limits (3 globally / 2 per user), daily task limit, duplicate-link rejection.
**M5 complete**: video sites via yt-dlp (YouTube / Bilibili / Vimeo etc. auto-detected, or explicit `kind: video`),
quality selection (1080p / 720p / 480p / best, default 1080p, using yt-dlp's `-f` selector and muxing into mp4),
site cookies import (Netscape format, encrypted in the DB with AES-256-GCM, temporary plaintext deleted as soon as the task ends),
ffmpeg muxing; progress also goes over SSE; video thumbnails are extracted by ffmpeg inside the downloader and cached at `/data/thumb/<sha>.jpg`,
shown directly in grid view. **M6 complete**: per-user download rate limiting (token bucket, covering Web / share / WebDAV GET), audit logs (login, share, WebDAV writes,
bulk operations), `/metrics` Prometheus metrics, `scripts/backup.sh` backups, automatic 30-day trash cleanup, one-click empty trash,
automatic suffix on import name collisions (`a.txt` → `a (2).txt`).

**UI**: previews cover images / video / audio / PDF / Markdown / code, plus in-browser preview of Word (`.docx`) and Excel (`.xlsx`)
(parsed locally; the original file never goes through server-side conversion).
**Internationalization**: the UI can switch between Chinese / English (source strings are the keys; missing English falls back to Chinese; API errors are translated to English by error code; common success messages and verification emails also support English).
The owner can create users in Settings → "User Management", generate invite links (`/join/<token>`; the new user registers with email/password and is logged in automatically; defaults are 50GB, 7 days, 1 person; revocable), change quotas, disable/enable, reset passwords, and permanently delete users (which cleans up files, blob references, shares, keys, and temporary files); the sidebar has a separate "Private files" area: a 4–8 digit numeric PIN can be set (setting/changing/removing it requires an email verification code; unlock on entry, immediate re-lock when leaving the private directory, auto-lock after 30 minutes; not exposed over WebDAV), private items cannot be shared, and items that have share links must have those links revoked before they can be moved in; moving items into private files does not require unlocking first, but moving them out or viewing private content still requires the PIN; moving out restores a normal file; sharing supports files and folders (directories can be browsed online, single files downloaded, or the whole folder downloaded as a zip); online extraction of `.zip` archives is supported (directory structure preserved, `..`/absolute paths blocked, name collisions in the same directory get an automatic index suffix; default limit 2000 files / 4GB) along with bundle downloads (multi-select / a single directory streamed into a zip, not counted against quota); the settings page lets you change your login email and password; "Forgot password" on the login page resets via an email verification code (requires SMTP to be configured; when it is not, the owner resets it), and all existing sessions are invalidated after a reset. **Changing email**: with SMTP configured, a verification code is sent to both the old and the new address and the change takes effect only when both pass; no password is needed;
without SMTP, the current password is used. **Changing password**: with SMTP configured, a verification code sent to the current email is used; otherwise the current password is used;
passwords must be ≥8 characters, contain both letters and digits, and have no sequential characters (such as 123, abc); the input can toggle plaintext and shows strength. Changing the password keeps the current session and signs out other devices.
**Passkeys**: a Passkey can be added/deleted in settings (WebAuthn — fingerprint / Touch ID / security key), and the login page supports passwordless sign-in;
the private key stays on the device and the server stores only the public key; the RP ID is derived from the access domain by default (overridable with `WEBAUTHN_RP_ID` / `WEBAUTHN_ORIGIN`). Three themes are supported: light / dark / follow system (switchable from both the settings page and the sidebar, with no white flash on first paint),
offline tasks are grouped by "in progress / completed", and finished tasks' records can be deleted;
file management supports multi-select (checkboxes / Ctrl·⌘ click / select all in the list), bulk move and bulk move to trash;
the "Settings" page gathers WebDAV connection info, app-password generation/revocation, and the 50 most recent personal audit log entries; the system owner has a separate "Activity log" entry in the sidebar (filter by user/action, paginated, and logs can be purged by user/action/cutoff time).

**Preview**: images / video (ArtPlayer, with speed control, picture-in-picture, page fullscreen) / audio / PDF / plain text / Markdown
(rendered/source toggle, GFM tables and task lists, content sanitized with DOMPurify before being inserted into the DOM).

## Deployment

Live site: **https://shiqu.example.com** (Caddy + Let's Encrypt, phase B).
Deploying to a server:

```bash
./scripts/deploy-server.sh your-server
```

See [docs/server-deploy.md](docs/server-deploy.md) for details.

## Container images

On pushes to `main`, pushes of `v*` tags, or manual triggers, GitHub Actions builds and pushes to GHCR automatically:

```bash
docker pull ghcr.io/kenote/shiqu-api:latest
docker pull ghcr.io/kenote/shiqu-downloader:latest
```

Tags such as `sha-<commit>`, branch names, and `v1.2.3` / `1.2` (for `v*` tags) are also provided. Images are `linux/amd64` only by default; `postgres:17` can be used for the database.

After the first release, if the repository is public, it is recommended to set visibility to Public in both GitHub package settings; otherwise pulling requires `docker login ghcr.io`.

When deploying with GHCR images, set the following in the server's `.env`:

```bash
SHIQ_API_IMAGE=ghcr.io/kenote/shiqu-api:latest
SHIQ_DOWNLOADER_IMAGE=ghcr.io/kenote/shiqu-downloader:latest
```

Then use `--pull` mode so nothing is built on the server:

```bash
./scripts/deploy-server.sh your-server --pull
```

The local compose setup supports the same two environment variables; it still uses local `build` by default.

## Quick start

```bash
cp .env.example .env      # replace change-me, and set SHIQ_ADMIN_EMAIL / SHIQ_ADMIN_PASSWORD
docker compose up -d --build
open http://localhost:8080          # on a LAN use http://<LAN IP>:8080
curl -s localhost:8080/healthz      # self-check: db, storage writable, disk headroom
```

The first start creates the admin from `SHIQ_ADMIN_*`; to change the password later:

```bash
pnpm --filter @shiqu/api user passwd --email you@example.com --password 'new-password'
```

Phase A has no TLS or reverse proxy; **run it only on a LAN/VPN**. Read the appendix of the development doc before exposing it publicly.

## Local development

```bash
pnpm install
pnpm build:libs                     # build dist for core/shared first; api depends on it

# start a test database
docker run -d --name shiqu-pg -e POSTGRES_PASSWORD=test -e POSTGRES_USER=shiqu \
  -e POSTGRES_DB=shiqu -p 127.0.0.1:5432:5432 postgres:17

pnpm --filter @shiqu/api dev        # tsx watch; self-check + auto-migrate on startup
pnpm dev:web                        # Vite :5173, proxies /api to :8080
```

Common commands:

```bash
pnpm doctor     # print config, disk, rename self-check, DB latency, migration count
pnpm migrate    # run migrations only
pnpm gc         # manually clean up orphaned staging entries
pnpm typecheck  # repo-wide type check (builds libs first)
./scripts/smoke.sh        # M1: login/resumable upload/instant upload/Range/quota, 30 items
./scripts/smoke-tree.sh   # M2a: directories/move/cycle prevention/trash/quota rollback, 25 items
./scripts/smoke-share.sh  # M2b: share/access code/count/revocation/expiry/deletion protection, 24 items
./scripts/smoke-webdav.sh       # M3a: WebDAV auth/PROPFIND/GET/Range, 21 items
./scripts/smoke-webdav-write.sh # M3b: WebDAV write/copy/move/lock, 27 items
./scripts/smoke-downloads.sh    # M4: offline downloads/SSRF/concurrency/SSE, 10 items
./scripts/smoke-m5.sh           # M5: yt-dlp download/import/thumbnails, 7 items
./scripts/smoke-cookies.sh      # M5b: cookies format/encrypted storage/deletion, 7 items
```

## WebDAV (phase A)

WebDAV uses an **app-specific password**, not your login password (clients store it in plaintext locally).

```bash
docker exec shiqu-api node apps/api/dist/cli.js apppass create --email you@example.com --label rclone
# the string after SECRET= in the output is the password; it is shown only once

rclone lsd :webdav: \
  --webdav-url http://<LAN IP>:8080/dav \
  --webdav-vendor other \
  --webdav-user you@example.com \
  --webdav-pass "$(rclone obscure 'the password from above')"
```

Read and write are supported: `OPTIONS GET HEAD PROPFIND PUT MKCOL DELETE MOVE COPY PROPPATCH LOCK UNLOCK`.

A few behavioral conventions:

- `DELETE` always goes to the trash (collections recursively); it is not a physical delete
- The `Destination` of `MOVE`/`COPY` must be same-origin and under `/dav`; cross-site requests get a 502 directly
- Overwriting = swapping blobs: new content is recorded, the old blob's reference count is decremented, and the node path stays the same
- `LOCK` is genuinely enforced: once locked, PUT/DELETE/MOVE without `If: (<token>)` return 423; locks expire automatically after 30 minutes
- Windows Explorer's 50MB limit and the plaintext Basic limitation still apply; acceptance will be done once TLS is in place

## Upgrading downloader tools

"Settings → Downloader tools" can upgrade aria2 / ffmpeg / yt-dlp directly and show the current versions.

- **yt-dlp** is installed in `/data/tools/py` (persistent volume) and loaded first via `PYTHONPATH`; upgrades take effect immediately,
  and a container rebuild does not roll it back
- **aria2 / ffmpeg** go through `apt-get --only-upgrade`; the downloader container must be restarted after an upgrade
- The version in the image is determined by `ARG YTDLP_VERSION` in `docker/downloader.Dockerfile`;
  rebuilding pulls the tools back to the image version (the newer version in `/data/tools/py` still overrides it)

## Operations

```bash
# backup: pg_dump + pack the drive volume (writes to ./backups/<timestamp> by default)
./scripts/backup.sh

# metrics (optional token, see METRICS_TOKEN in .env)
curl -s localhost:8080/metrics

# rate limit: bytes/second per user, 0 = unlimited
DOWNLOAD_LIMIT_BPS=1048576

# audit: 50 most recent entries (login / share / WebDAV writes / bulk operations)
curl -s -b cookie localhost:8080/api/v1/audit?limit=50
```

Restore order: restore the database first, then unpack the drive — blobs are append-only and never modified, and the extra orphans will be collected by GC.

## Offline downloads

`ARIA2_RPC_SECRET` comes from `.env` and is shared by api and downloader. aria2's port 6800 is **not published**;
it is reachable only inside the `shiqu_backend` network, and RPC calls carry `token:`. Note that aria2 must use `--rpc-listen-all=true`
(with `false` it only listens on 127.0.0.1 and the api container cannot connect).

The egress policy lives in `scripts/egress.sh`: only public networks and the backend subnet are allowed. The application layer also rejects internal addresses
(including cases where DNS resolution lands on a private network).

Video sites are driven by `control.py` in the downloader, which wraps yt-dlp (port 6900, also backend-internal only,
with `INTERNAL_TOKEN`). For sites that require login, upload `cookies.txt` in "Settings → Site cookies";
the file is stored encrypted in the DB and decrypted to `staging/cookies/<taskId>.txt` (0600) when a task is created, then deleted as soon as the task ends.
The encryption key is `COOKIE_SECRET` (falling back to `APP_SECRET` when unset).

## Decisions

| Topic | Decision |
|---|---|
| Seeding | No seeding; stop as soon as the download finishes; `import()` only ever uses `rename` |
| Domain / Caddy | Not enabled in phase A; direct LAN access via `http://<ip>:8080` |
| Concurrency | Single instance; SSE, locks, and rate limiting all live in-process/PG |
| Disk reservation | No seeding means no double storage; BT reserves 1.2×, video muxing 2.2× |
| Upload verification | The server computes sha256 while streaming (the value sent by the client is used only for comparison, never trusted) |

## Layout

```text
shiqu/
├── apps/
│   ├── api/          # Fastify: /healthz + static hosting (/dav in M3)
│   └── web/          # React + Vite + Tailwind
├── packages/
│   ├── core/         # config / db / migrate / StorageDriver / GC
│   └── shared/       # contract types
├── migrations/       # starting at 0001_init.sql
├── docker/           # api.Dockerfile / downloader.Dockerfile
├── scripts/          # egress.sh (egress policy), downloader entrypoint
├── compose.yaml
└── docs/
```

Constraint: the WebDAV layer must not `import 'node:fs'` directly; it may only go through `packages/core`; only core knows the `blobs/` and `staging/` paths.

Storage conventions:

- Paths are materialized paths `/a/b/c`; a move rewrites the whole subtree with a single prefix-based `UPDATE`
- Soft delete only sets `trashed_at` + `trash_root` and keeps the path; the unique index carries `where trashed_at is null`, so a file with the same name can be uploaded again after deletion
- Permanent deletion commits the transaction first, then deletes the blob files: a crash can only leave orphan files (collectable by GC), whereas the reverse order would lose data

## Documentation

- [Documentation index](docs/README.md) — all guides in English and Chinese
- [Development doc v0.3](docs/development-v0.3.md) — the single source of truth
- [v0.2 technical review](docs/technical-review-v0.2.md) — the issue list and the rationale for the revisions

## License

Copyright (C) 2026 shiqu contributors

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)**; see [LICENSE](LICENSE) for the full terms.

- You may freely use, modify, self-host, and distribute it
- If you modify it and offer it to users over a network, you must provide those users with the corresponding source code under the AGPL
- The AGPL does not allow distributing modified code as closed source; for closed-source commercial needs, a separate license must be obtained
