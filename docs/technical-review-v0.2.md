# Personal Cloud Drive v0.2 · Technical Review

Review scope: the full text of `Personal Cloud Drive · Development Document v0.2` (scope, tech stack, architecture, storage import, data model, WebDAV, resumable upload, offline download, security, deployment, milestones, acceptance).
Conclusion: **The architectural direction is right; of the four "points that must hold", items 1/2/3 stand up, but item 4 puts the line of defense at the wrong layer.** What will actually cause rework is four things—the egress policy for offline downloads, the accounting basis for deduplication and quota, WebDAV's lock semantics and authentication performance, and the fact that Caddy's `encode` directly kills Range. The document also contains 9 specification errors/self-contradictions, mostly around RFC semantics and status codes; written wrong, they will surface during integration as "some client just doesn't work".

---

## 0. One-line risk ranking

1. **SSRF** — the only issue that can cause external damage (being used as a jump host to attack the internal network), and the current design cannot stop it.
2. **Quota/dedup accounting** — the basis is undefined; users will find that "deleting files doesn't free capacity", and in severe cases blobs are deleted by mistake.
3. **WebDAV locks + auth performance** — directly determines whether M3 passes acceptance, and is the dividing line between "can mount" and "usable".
4. **Caddy encode** — extremely cheap to fix, but disguises itself as "the backend wrote 206 wrong", costing the most troubleshooting time.

---

## 1. P0: Incident on launch / high rework cost

### 1.1 The SSRF defense for offline downloads is at the wrong layer

Document §9 only says "blacklist the URL". The problem is that **the api process does the validation, but aria2 / yt-dlp actually makes the request**, and there are three bypass paths in between:

- **DNS rebinding**: at validation time the domain resolves to a public IP; when aria2 actually connects, it resolves to `127.0.0.1`. Validation and request are two independent DNS resolutions.
- **30x redirects**: submit a public URL whose response 302s to `http://169.254.169.254/latest/meta-data/` or an internal service. aria2 follows redirects by default.
- **BT/DHT inherently connect to arbitrary addresses**: peers in a magnet link can be internal addresses, and PEX/DHT are even less predictable.

Also missed: schemes such as `file://` / `gopher://` / `data:` are not on the allowlist (only `http`, `https`, `ftp`, `magnet` should be allowed); paths inside a `.torrent` file can contain `../`, and aria2 writes to disk according to the path declared in the torrent, escaping `staging/<task_id>` directly.

**Fix: put the defense at the network layer; the application layer is only the first sieve.**

- Put the downloader container on its own network, **not host networking**; for egress use nftables to allow only public ranges, DROP `10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `100.64/10`, `::1`, `fc00::/7`, `fe80::/10`.
- api-side validation: scheme allowlist + post-resolution IP validation (including mapped addresses such as `::ffff:127.0.0.1`) + disable `--exec` (yt-dlp's `--exec` amounts to remote command execution).
- torrent write-path sanitization: reject absolute paths, `..`, NUL, control characters; after writing to disk, `realpath` and re-check the prefix.
- downloader → api callbacks go over the internal network + HMAC signature, with no public entry (that arrow in the architecture diagram is also drawn backwards; see §3).

> An application-layer blacklist is "best effort"; network-layer isolation is the "guarantee". If this is left until the end, it becomes an architecture change.

### 1.2 The accounting basis for dedup and quota contradicts itself

§4 step 2 says "sha256 already exists → `ref_count++`, delete the staging copy", step 5 says `used_bytes += actual usage`; §7 also stresses that ETag = sha256 and that content is identical after dedup. Put the two together, and `actual usage` has no single interpretation:

- Count **physically**: when the user deletes file A while file B still references the same blob, `ref_count` is not 0 and nothing physical is freed, yet the quota does not decrease → "why is it still full after I deleted something?"
- Count **logically**: this needs at least three independent counters; the document has only one `used_bytes`.

In addition, §4 says "quota must count staging", but at import it does `used_bytes += actual usage` again—**the staging portion is counted twice**. A 5GB file occupies 10GB at the instant of import; the quota check fails midway through the import, and users can even get stuck in a state where they "can't delete it and can't upload it".

**Fix: track three quantities separately, each with a single responsibility.**

| Quantity | Semantics | Used by |
|---|---|---|
| `users.used_bytes` | Logical usage = `sum(nodes.size)` | User quota, frontend capacity bar |
| `download_tasks.reserved_bytes` | staging reservation (1.2× / 2.2×) | Prevents concurrent tasks from blowing up the disk |
| `sum(blobs.size)` | Physical occupancy | Capacity alerts, **not part of user quota** |

- Quota check: `used_bytes + reserved_bytes + new_size <= quota`
- On successful import, only: `reserved_bytes -= r; used_bytes += size` (same transaction)
- On a dedup hit: `used_bytes` still increments (from the user's perspective there really is another copy), physical usage unchanged

Supporting measures:

- Increments/decrements of `ref_count` must be **in the same transaction** as the nodes row, otherwise it drifts → premature blob deletion = data loss. Add `CHECK (ref_count >= 0)` and a weekly reconciliation job.
- In a single-user setup there is no cross-user dedup, but `user_id` is already in the schema. If users are added later, "uploading immediately reveals whether the file is already in the library" is an information side channel. Decide now: if it is genuinely single-user, simplify it away—don't leave half a design.

### 1.3 WebDAV's two hard flaws: argon2 verified on every request, and advertising `DAV: 2` without enforcing locks

**(a) Authentication performance.** When Finder opens a directory it fires dozens to hundreds of PROPFINDs, each request carrying Basic auth. A single argon2id verification costs about 50–100ms; serially that adds up to tens of seconds → client timeouts, retries, avalanche. §12's "500-file directory < 3 seconds" is unachievable with this implementation.

The more fundamental problem: **argon2 is designed for low-entropy human passwords**. A 24-character random string (>128 bits of entropy) is itself a high-entropy key; just store `sha256(secret)` and compare in constant time. Choosing argon2id here is a negative optimization.

- If you insist on argon2: add a `secret_sha256` column for O(1) lookup, use argon2 only for first-time verification, cache verified credentials in an in-process LRU for 5 minutes, and clear the cache on revocation.
- Recommendation: a single `sha256` column + constant-time comparison; sufficient and an order of magnitude faster.

**(b) Lock semantics.** `OPTIONS` returning `DAV: 1, 2` is equivalent to **declaring "I support and enforce locks"**. The document says "advisory only"; the two conflict. The consequences are concrete: when Office saves, A's lock does not stop B's PUT → silent lost update; Explorer overwrites step on each other as well.

- Choose one: enforce for real (write methods check the node itself and its ancestors for unexpired `depth=infinity` locks; return **423 Locked** when the matching `If:` token is absent; LOCK refresh is a bodyless LOCK + `If` header; PROPFIND returns `lockdiscovery` for locked items), or advertise only `DAV: 1`.
- Real enforcement is about 150 lines; **recommended**—Windows/Office are the target clients named in the document.

### 1.4 Caddy's `encode` kills Range/206 and ETag together

Caddy's official documentation states explicitly: encoded responses **have neither `Content-Length` nor `Accept-Ranges`**, so clients cannot issue range requests against them; a strong ETag also gets an encoding suffix appended (`"abc"` → `"abc-gzip"`), i.e. a different ETag for each encoding ([encode (Caddyfile directive)](https://caddyserver.com/docs/caddyfile/directives/encode)).

The existing Caddyfile has `encode zstd gzip` applied site-wide. Video goes through `/api/v1/nodes/:id/content`; once it is encoded:

- `Accept-Ranges` disappears → the browser does not send Range;
- the strong ETag becomes `"<sha256>-gzip"`, and varies with `Accept-Encoding` → `If-Range` never matches;
- the response becomes chunked → the backend's 206 is flattened.

The result is that **dragging the progress bar triggers a full 200**, while the symptom looks like "the backend wrote 206 wrong", easily wasting two days of investigation.

- Fix: disable encode for `/api/v1/nodes/*/content` and `/dav/*` (matcher exclusion or `route` + `not path`); for `/api/v1/tasks/stream` set `flush_interval -1` + a long `write_timeout`.
- This must appear in M1 acceptance, otherwise it will blow up at M3.

### 1.5 User content on the same origin as the main site → stored XSS

Previewing images/PDFs/text/code means `/content` returns `text/html`, `image/svg+xml`, `application/pdf` according to the uploaded content. On the same origin that is stored XSS: upload an `.html` file, and when you or the recipient of a share link opens it, it can use the session to call the API.

- `/content` defaults to `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`;
- inline only for allowlisted types (bitmaps, PDF, audio/video); SVG is always treated as a download;
- preview pages use `<iframe sandbox>`;
- more thorough: put user content on a separate origin `usercontent.<domain>`; cookies are naturally isolated. Share pages especially need a separate origin.

### 1.6 The `rename` assumption must be defended, and blob orphan reclamation is missing

- **Same volume ≠ same mount.** If compose writes `/data/staging` and `/data/blobs` as two bind mounts (two subpaths of the same host directory), they are two mountpoints inside the container, and `rename` immediately hits `EXDEV`. Mount only one `/data`, and derive `staging/`, `blobs/` in code. Add a startup self-check: try renaming a probe file at startup, and refuse to start if it is cross-device (better than only discovering it at M4).
- **Crash consistency.** Crash after `rename` but before inserting the blobs row → orphan blob with no row. The direction is safe (no data loss), but the document only covers staging orphan cleanup, **not blob orphan reclamation**. Add a weekly scan: `blobs` directory vs `blobs` table.
- **fsync.** `fsync` the file before rename, and `fsync` the target directory after rename. Otherwise a power loss can produce a blob with the "right length, wrong content"; sha256 catches it, but only at read time.

---

## 2. P1: Significantly increases rework

### 2.1 `nodes` should add a materialized path, otherwise WebDAV is recursive CTEs all the way

Right now there is only `parent_id`. But WebDAV needs: href construction (full path), MOVE cycle detection (must test descendants), recursive DELETE, ancestor lock queries, deep-directory PROPFIND. Every one of them is a recursive CTE.

After adding `nodes.path text` (`/a/b/c`, root `/`) + a `(path text_pattern_ops)` index:

- cycle detection = `$dest LIKE $src || '/%'`
- MOVE subtree = one `UPDATE nodes SET path = $new || substr(path, length($old)+1) WHERE path LIKE $old || '/%'`
- ancestor lock = `WHERE node_path = $p OR ($p LIKE node_path || '/%' AND depth = -1)`

MOVE becomes a single batch UPDATE (a 500-file directory is still one statement), trading everything else from O(depth) recursion to O(1) index lookups. Add it during MVP; it is much cheaper than changing it after M4. Sibling name collisions are covered by a `(parent_id, lower(name))` unique index.

### 2.2 `nodes.shared boolean` cannot express the "mark period"

A boolean flag needs a scheduled job to clear it, and concurrent creation/revocation of shares inevitably drifts; in the window where it is "expired but not yet cleaned up", deleting it loses data.

Fix: on permanent deletion, simply check whether a shares row exists (`revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`)—one `NOT EXISTS` subquery, stateless, no job, no drift. Drop the `shared` field.

### 2.3 aria2 / yt-dlp recoverability

- **aria2 loses all GIDs on restart**, and the document has no session persistence → after a process restart a pile of tasks are stuck in `running` forever. Add `--save-session=/data/staging/aria2.session --save-session-interval=30 --input-file`, and reconcile with `tellActive`/`tellStopped` at startup; mark mismatches as failed and clean them up.
- **"Stop when done + rename" has an ordering trap**: you must `aria2.remove` and confirm the handle is released before renaming; renaming directly makes aria2 error out or even recreate a 0-byte file. For multi-file BT, move the whole directory and filter out `*.aria2`, `.torrent`, and `--bt-save-metadata` artifacts.
- **yt-dlp progress**: `%(progress._percent_str)s` carries ANSI reverse-video codes and the field is unstable. Use `--progress-template` to take only `%(progress.downloaded_bytes)s` / `%(progress.total_bytes_estimate)s`, together with `--newline`; for the final path use `--print-to-file`, and do not parse stdout to guess filenames.
- **"yt-dlp can only restart from scratch"** is roughly true, but DASH `.part`/`frag` can resume. Do not write "progress is void" in the UI—it induces users to download again.

### 2.4 The disk check has a race, and the video muxing factor is insufficient

- Global concurrency is 3, and each task individually passing `free > need` can all pass; three downloading together blow up the disk. Use `reserved_bytes` from 1.2 as a reservation ledger: deduct first, then download.
- 1.2× is enough for BT; it is not enough for yt-dlp DASH: video stream + audio stream + muxed output peaks near 2×, and only then are the intermediate files deleted. Use 2.2× for the `video` type, or deduct in stages.

### 2.5 staging cleanup will mistakenly delete paused tasks

If "delete orphan files older than 24h" only looks at mtime, a user who pauses for a day comes back to find the file gone. The cleanup condition must be `status NOT IN ('queued','running','paused','importing')` AND `mtime > 24h`; failed imports are retained for 24h to allow retry.

### 2.6 The single-instance assumption is not written down

SSE, the task table, token buckets, locks, and rate limiting are all in-process state. Caddy + 2 api replicas breaks immediately. Add a sentence to the document: MVP is single-instance; scaling replicas requires moving SSE fan-out, the task table, and rate limiting to Redis/PG.

### 2.7 The `webdav-server` option should be re-evaluated

§2 says "the `webdav-server` library for the protocol shell, with reads/writes going through our service". I checked the repo's current state: on npm `2.6.2` was published in 2019-12, **then nothing for six and a half years**, and `2.6.3` only landed in 2026-08; single maintainer, depends on `xml-js` (also an old library), and the only tests are the bundled `test/root.js`.

That does not mean it is unusable, but it does mean: protocol-layer bugs are yours to fix. And what we want happens to be "protocol shell + custom resource adapter", which is exactly where the adaptor interface clashes with the library's abstractions (its file-system resource assumes `contentLength` is synchronously available, whereas our content lives in blobs and requires a table lookup).

Recommendation: **spend half a day writing a 200-line PROPFIND generator as a PoC first** (`fast-xml-parser` only to parse request bodies; responses can be hand-written strings), and decide self-built vs. library only after it works with Finder + Explorer. PROPFIND/PROPPATCH XML is a fixed structure, and self-built is clearly more controllable; LOCK's XML is a bit more complex but it is just one `activelock` element.

### 2.8 Backup order, disk layout, alerting

- Correct order: `pg_dump` → `rsync blobs`. Content addressing is immutable, so blobs added during rsync are simply backed up twice—harmless; the reverse leaves a risk of "row present, file missing". Run a `ref_count` reconciliation after restore.
- Do not put `pgdata` and `drive` on the same disk: when the disk fills, PG panics and shuts down, and a full disk is exactly what `drive` growth causes.
- `thumb/` is not backed up (it can be rebuilt).
- §12 requires "disk watermark alerting", but the whole document has no collection mechanism. Add `/healthz` (pg connectivity + volume writable + watermark) + cron/webhook or Prometheus.

---

## 3. Specification errors / document self-contradictions

| Location | Problem | How to fix |
|---|---|---|
| §6 DELETE | "recursive when `Depth: 1`" | RFC 4918 §9.6.1: DELETE on a collection **must be treated as `Depth: infinity`**; the `Depth` header should be ignored. Implemented as documented, clients that delete a directory leave children behind (clients often omit `Depth` or send `0`). |
| §6 LOCK | "advisory only" yet returns `DAV: 1, 2` | Either enforce locks for real, or report only `DAV: 1`. Falsely claiming class 2 makes Office users lose updates. |
| §6 PROPFIND | does not specify a 207 multistatus body, `quota-*`, `lockdiscovery` | Finder draws its capacity bar from `quota-available-bytes`/`quota-used-bytes`; Office relies on `lockdiscovery`; `getlastmodified` must be in RFC 1123 GMT format, otherwise some clients ignore the entry entirely. |
| §6 MOVE/COPY | only says "must reject", no status codes | Move into a descendant → **409 Conflict**; target exists and `Overwrite: F` → **412**; `Destination` cross scheme/host/port/prefix → **502 Bad Gateway** (not 403). |
| §6 Finder | "cache for 30+ seconds" is the wrong direction | **Do not** add a server-side 30s PROPFIND cache—it swallows renames/deletes. What is needed is a single SQL + index that brings PROPFIND to p95 < 200ms, and a guarantee that `Depth: 1` queries the whole level in one go. |
| §4 vs §5 | `used_bytes += actual usage` contradicts dedup | See 1.2. |
| §5 vs §9 | `shared` boolean vs "mark period" | See 2.2. |
| §2 vs §11 | MVP includes share links, but sharing is scheduled for M6 | Scope and milestones are inconsistent: move sharing to M2, or cut it from MVP—pick one. |
| §3 architecture diagram | the "download" callback arrow hangs under Caddy | The callback is downloader → api (internal network) and does not go through Caddy. Drawn wrong, it induces ops to open a public entry. |
| §5 | the `status` enum is only in comments; progress has no constraint | Add `CHECK (status IN (...))`, `CHECK (progress BETWEEN 0 AND 1)`, and a `(user_id, status)` index. |
| §5 | missing `blobs` table, missing upload session table DDL | §2 says v0.1 retains it, but this document is the only spec; it should be provided, otherwise M1 has nothing to build on. |
| §7 | no HEAD, 416, multipart Range, or `If-Range` date branch specified | HEAD: same headers, no body; unsatisfiable → **416** + `Content-Range: bytes */size`; multipart Range → just 200 full (ignoring Range is allowed); when `If-Range` carries an HTTP-date, compare it with `Last-Modified`. |
| §10 | `request_body { max_size 0 }` semantics are doubtful | Whether 0 in Caddy is equivalent to "unlimited" needs testing; safer is a separate `max_size 100GB` for `/dav`. |
| §2/§10 | Postgres 16, existing deployment is 17 | Standardize on 17, saving one upgrade. |

---

## 4. Suggested DDL snippets

```sql
-- materialized path: WebDAV href / MOVE / recursive delete / ancestor locks all rely on it
alter table nodes add column path text not null;            -- '/root/child'
create index nodes_path_pattern on nodes (path text_pattern_ops);
create unique index nodes_sibling_name on nodes (parent_id, lower(name))
  where deleted_at is null;

-- app passwords: sha256 lookup, argon2 only for first verification (or drop it)
alter table app_passwords add column secret_sha256 bytea not null unique;

-- download reservation: shared by quota and disk checks
alter table download_tasks add column reserved_bytes bigint not null default 0;

-- locks: with path, ancestor locks use one indexed range query
create table webdav_locks (
  token      text primary key,
  node_id    uuid not null references nodes(id) on delete cascade,
  node_path  text not null,
  depth      int  not null,            -- 0 or -1 (infinity)
  owner      text,
  expires_at timestamptz not null
);
create index webdav_locks_path on webdav_locks (node_path text_pattern_ops);
create index webdav_locks_exp  on webdav_locks (expires_at);
```

---

## 5. Recommendations on the four decision items

**① Seeding policy — choose "stop when done", but make `mode` a parameter.**
`import(source, mode: 'move' | 'copy')`, with both branches from day one (copy uses a temp name on the same volume + rename, leaving no half-finished file). Seeding is an operations choice, not an architecture choice; users archiving PT content just flip a switch, with no code change.

**② Domain — reuse `pan.example.com`, but split the config + switch over in parallel.**
Caddy's automatic certificate already covers it. Two things:
- The existing Caddyfile will be rewritten by the OpenMausBot installer (you wrote this comment yourself in the snippet); split the site block into `import /etc/caddy/sites/*.caddy`, so the installer leaves that directory alone.
- Run the old and new systems in parallel for a week: bring up `pan2.example.com` first, and switch the main domain after it is stable. WebDAV client rollback is expensive (users already have drives mounted in Finder/Explorer).

**③ Windows 50MB — must be written explicitly into the user documentation, with the command.**
`FileSizeLimitInBytes` defaults to 50000000, and exceeding it reports `0x800700DF`. The user documentation should give the three `reg add` lines + restart WebClient, and explicitly recommend rclone / RaiDrive. This is not a question of "whether to document it"—not documenting it guarantees support tickets.

**④ cookies — do it, the cost is very low.**
Not doing it cuts out an entire block of Bilibili/YouTube member content. Implementation: upload `cookies.txt` → AES-256-GCM encrypt and store in the DB (key from secrets, not on the same machine as the DB) → associate by site/task → expiry reminder. Mark the risk in the UI (the account may be risk-controlled; don't use the main account). `--cookies-from-browser` is unavailable on a server; don't do it.

---

## 6. Milestone adjustments

- **M0** add two items: `StorageDriver` cross-device (EXDEV) self-check, and the skeleton of the blob orphan reclamation job. Painful to add later.
- **M1** acceptance adds one item: "206 works behind Caddy", otherwise the §1.4 trap blows up at M3.
- **M3 split into two parts**: M3a read-only (OPTIONS/PROPFIND/GET + auth + Finder can mount and browse), M3b write (PUT/MKCOL/MOVE/COPY/DELETE/LOCK). "Can mount" and "can write" are two different failure surfaces; mixing them makes troubleshooting interfere with itself.
- **Before M4** land the egress policy, otherwise the SSRF acceptance item turns into an architecture change on the last day.

---

## 7. Acceptance criteria additions

- PROPFIND on a 1000-item directory **p95 < 200ms** (k6 load test), and it issues only 1 SQL statement.
- 3 concurrent download tasks do not exceed reservations; `kill -9` the api during an import → after restart there are no half-written nodes and no blob leak (the reconciliation job self-heals once it runs).
- Upload the same file 3 times: `blobs` has only 1 row, and `used_bytes` is 3× the size (validates §1.2's accounting).
- `curl -I` a 2GB file: `Accept-Ranges: bytes`, `Content-Length`, strong ETag, **no `Content-Encoding`**.
- After uploading `x.html`, accessing it → must trigger a download rather than render (validates §1.5).
- WebDAV PUT interrupted (network down 30s): the client reports an error, but the server leaves no half file—WebDAV does not support resume; the server must at least guarantee "all or nothing".
- A set of SSRF cases: `http://127.0.0.1:6379`, `http://[::1]`, `http://169.254.169.254`, a public domain that 302s to the internal network, and a domain that changes resolution after validation—all rejected and returned in < 30s.
