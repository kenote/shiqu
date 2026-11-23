-- 0001_init.sql —— 石渠 v0.3 数据模型（对应开发文档 §6）
-- 约定：所有时间 UTC；nodes.path 为物化路径 '/a/b/c'，根节点 path = '/'

-- ---------------------------------------------------------------- 用户
create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text not null,
  quota_bytes   bigint not null default 107374182400 check (quota_bytes > 0),
  -- 逻辑用量 = sum(nodes.size)，不含 staging 预留
  used_bytes    bigint not null default 0 check (used_bytes >= 0),
  created_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- 文件本体
create table blobs (
  sha256           text primary key check (sha256 ~ '^[a-f0-9]{64}$'),
  size             bigint not null check (size >= 0),
  ref_count        int not null default 0 check (ref_count >= 0),
  created_at       timestamptz not null default now(),
  last_verified_at timestamptz
);

-- ---------------------------------------------------------------- 节点（文件/目录）
create table nodes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id) on delete cascade,
  parent_id    uuid references nodes(id) on delete cascade,
  name         text not null check (length(name) between 1 and 255),
  path         text not null,
  is_dir       boolean not null default false,
  size         bigint not null default 0 check (size >= 0),
  content_hash text references blobs(sha256),
  mime         text,
  props        jsonb not null default '{}'::jsonb,
  trashed_at   timestamptz,
  trash_root   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- 文件必须有内容，目录必须没有
  constraint nodes_content_chk check (
    (is_dir and content_hash is null and size = 0) or
    (not is_dir and content_hash is not null)
  )
);

create index nodes_parent on nodes (parent_id) where trashed_at is null;
create unique index nodes_name_sibling on nodes (parent_id, lower(name)) where trashed_at is null;
create unique index nodes_name_root on nodes (user_id, lower(name)) where parent_id is null and trashed_at is null;
create unique index nodes_path_user on nodes (user_id, path);
create index nodes_path_pattern on nodes (path text_pattern_ops);
create index nodes_trash on nodes (user_id, trashed_at) where trashed_at is not null;

-- ---------------------------------------------------------------- 上传会话
create table uploads (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  parent_id   uuid references nodes(id) on delete cascade,
  name        text not null,
  size        bigint not null check (size > 0),
  chunk_size  int not null default 8388608 check (chunk_size > 0),
  chunk_count int not null check (chunk_count > 0),
  sha256      text,
  received    int not null default 0 check (received >= 0),
  status      text not null default 'active'
              check (status in ('active', 'assembling', 'done', 'failed', 'expired')),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index uploads_active on uploads (user_id, status) where status = 'active';
create index uploads_expiry on uploads (expires_at);

create table upload_chunks (
  upload_id uuid not null references uploads(id) on delete cascade,
  idx       int not null check (idx >= 0),
  size      int not null check (size > 0),
  primary key (upload_id, idx)
);

-- ---------------------------------------------------------------- 应用专用密码（WebDAV）
create table app_passwords (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  label         text not null,
  -- 24 位随机串的 sha256：查表 O(1)，不逐请求跑 argon2
  secret_sha256 bytea not null unique,
  scope         text not null default 'webdav' check (scope in ('webdav', 'api')),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index app_passwords_user on app_passwords (user_id) where revoked_at is null;

-- ---------------------------------------------------------------- 分享
create table shares (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id) on delete cascade,
  node_id        uuid not null references nodes(id) on delete cascade,
  token          text not null unique,
  code_hash      text,
  expires_at     timestamptz,
  max_downloads  int check (max_downloads is null or max_downloads > 0),
  download_count int not null default 0 check (download_count >= 0),
  revoked_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index shares_node on shares (node_id) where revoked_at is null;
create index shares_user on shares (user_id);

-- ---------------------------------------------------------------- 离线下载
create table download_tasks (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id) on delete cascade,
  kind           text not null check (kind in ('http', 'magnet', 'torrent', 'video')),
  source         text not null,
  engine         text not null check (engine in ('aria2', 'ytdlp')),
  status         text not null default 'queued'
                 check (status in ('queued', 'running', 'paused', 'importing', 'done', 'failed', 'canceled')),
  progress       double precision not null default 0 check (progress between 0 and 1),
  total_bytes    bigint check (total_bytes is null or total_bytes >= 0),
  done_bytes     bigint not null default 0 check (done_bytes >= 0),
  speed_bps      bigint not null default 0 check (speed_bps >= 0),
  eta_seconds    int check (eta_seconds is null or eta_seconds >= 0),
  -- staging 预留额：配额与磁盘检查共用，导入成功时释放
  reserved_bytes bigint not null default 0 check (reserved_bytes >= 0),
  aria2_gid      text,
  target_parent  uuid references nodes(id) on delete set null,
  staging_dir    text,
  error          text,
  created_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index tasks_user_status on download_tasks (user_id, status);
create index tasks_status on download_tasks (status);
create unique index tasks_gid on download_tasks (aria2_gid) where aria2_gid is not null;

create table download_files (
  task_id    uuid not null references download_tasks(id) on delete cascade,
  idx        int not null check (idx >= 0),
  path       text not null,
  size       bigint not null check (size >= 0),
  done_bytes bigint not null default 0 check (done_bytes >= 0),
  selected   boolean not null default true,
  primary key (task_id, idx),
  unique (task_id, path)
);

-- ---------------------------------------------------------------- WebDAV 锁
create table webdav_locks (
  token      text primary key,
  node_id    uuid not null references nodes(id) on delete cascade,
  -- 冗余存储路径：祖先锁一次索引范围查询，不递归 CTE
  node_path  text not null,
  depth      int not null check (depth in (0, -1)),
  owner      text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index locks_path on webdav_locks (node_path text_pattern_ops);
create index locks_exp on webdav_locks (expires_at);

-- ---------------------------------------------------------------- 审计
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
create index audit_user_time on audit_log (user_id, at desc);

-- ---------------------------------------------------------------- 触发器：updated_at
create or replace function touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger nodes_touch_updated_at
  before update on nodes
  for each row execute function touch_updated_at();
