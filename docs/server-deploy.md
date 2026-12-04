# Server Deployment (Phase A)

Target machine: **your-server** (public IP, Ubuntu 24.04 / x86_64 / Docker Compose v5).
No domain or TLS is enabled; 8080 binds only to `127.0.0.1` and is accessed over an SSH tunnel.

## Directory Layout

```
/mnt/data/shiqu/
├── app/          # code rsynced up + .env (600)
├── drive/        # blobs / staging / thumb (mounted by both api and downloader)
├── pg/           # Postgres data
└── backups/      # pg_dump + drive archives
```

## First Deployment / Updating

```bash
# Local repository root
./scripts/deploy-server.sh your-server          # sync + build + start services
./scripts/deploy-server.sh your-server --no-build   # only sync code and restart
```

Script behavior:
1. `rsync` the code to `/mnt/data/shiqu/app` (excluding node_modules / dist / .env)
2. If the remote `.env` does not exist, generate all secrets with `openssl rand` and print the admin password once
3. `docker compose -f deploy/compose.server.yaml up -d --build`
4. Hit `/healthz` once

## Access

**TLS is enabled**: <https://shiqu.example.com> (Let's Encrypt certificate, auto-renewed).
Caddy reverse-proxies to `172.17.0.1:8080` (the static address of the docker0 gateway, so it does not depend on container name resolution).
The api binds both `127.0.0.1:8080` and `172.17.0.1:8080`.

> We used to use the container name `shiqu-api:8080` as the upstream. After the container was recreated it
> briefly lost the network Caddy is on, so Caddy failed to resolve it and returned 502. Switching to the static
> address decoupled the two from the container network.

For debugging:

```bash
ssh -L 8080:127.0.0.1:8080 your-server
# http://127.0.0.1:8080 is only good for viewing /healthz /metrics;
# because COOKIE_SECURE=true, browser logins over http will not keep the session
```

The admin email is `admin@shiqu.local`; the initial password is printed on first deployment and also stored in
`/mnt/data/shiqu/app/.env` as `SHIQ_ADMIN_PASSWORD`. To change the password:

```bash
ssh your-server 'docker exec shiqu-api node apps/api/dist/cli.js user passwd \
  --email admin@shiqu.local --password "new-password"'
```

## Routine Operations

```bash
ssh your-server
cd /mnt/data/shiqu/app

# Status / logs
docker compose -f deploy/compose.server.yaml ps
docker compose -f deploy/compose.server.yaml logs -f api

# Restart
docker compose -f deploy/compose.server.yaml restart api

# Backup (PG via the container, drive via the directory)
DRIVE_PATH=/mnt/data/shiqu/drive DEST=/mnt/data/shiqu/backups/$(date +%F) \
  ./scripts/backup.sh

# Metrics
curl -s http://127.0.0.1:8080/metrics
```

We recommend adding a daily backup cron:

```cron
15 3 * * * cd /mnt/data/shiqu/app && DRIVE_PATH=/mnt/data/shiqu/drive \
  DEST=/mnt/data/shiqu/backups/$(date +\%F) ./scripts/backup.sh >> /var/log/shiqu-backup.log 2>&1
```

## Disk Watermarks

`/healthz` warns at 85% and rejects writes at 95%; `/metrics` exposes `shiqu_storage_free_bytes`.
`drive` and `pg` are on the same disk (`/mnt/data`, 1TB), so a full disk takes down both the database and imports
at once. We recommend dealing with it at 85%.

## Phase B: Going Public (TLS) — Completed

Live: `shiqu.example.com → your-server-ip`, with the certificate issued automatically by Caddy.
Below is the record of what was done at the time; follow it when reinstalling/migrating.

1) **Open the ports**

```bash
ufw allow 80/tcp && ufw allow 443/tcp
```

2) **Add the Caddy site block**

The repo's `deploy/Caddyfile` has already been validated with `caddy validate`. Replace `{$SHIQ_DOMAIN}` with the
real domain and append it to the host's Caddyfile (`/etc/caddy/Caddyfile`):

```bash
sed 's/{$SHIQ_DOMAIN}/shiqu.example.com/' deploy/Caddyfile >> /etc/caddy/Caddyfile
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Note: the OpenMausBot installer may rewrite that Caddyfile, so after upgrading check whether this block is still there.

3) **Turn on the reverse-proxy-related switches**

Add to `/mnt/data/shiqu/app/.env`:

```
TRUST_PROXY=true
COOKIE_SECURE=true
```

Then `docker compose -f deploy/compose.server.yaml up -d api` (the API still binds only 127.0.0.1 and is
reverse-proxied by Caddy).

4) **Checks that must be regression-tested**

```bash
curl -sI https://shiqu.example.com/api/v1/nodes/<id>/content -b cookie.txt |   grep -iE 'HTTP/|accept-ranges|etag|content-encoding'
# Expected: Accept-Ranges: bytes, a strong ETag, and no Content-Encoding
```

Then open a video and drag to 50% to see whether it starts instantly (206). **Once `encode` fails to exclude media
paths, this degrades to a full 200 response**.

5) **Client acceptance**

- Windows Explorer: `https://shiqu.example.com/dav`, username + app-specific password; note the 50MB per-file limit
- macOS Finder: `https://shiqu.example.com/dav`
- rclone: `--webdav-url https://shiqu.example.com/dav`

## Known Limitations

- 8080 binds only to the local machine, so you **cannot** access it directly via `http://<public-IP>:8080`; going public requires Phase B first
- The BT inbound port is not published in the server compose file (ufw blocks it by default too), so BT connection rates will be on the low side
