-- 0013：邀请链接注册
create table invites (
  id uuid primary key default gen_random_uuid(),
  token_sha256 bytea not null unique,
  created_by uuid not null references users(id) on delete cascade,
  quota_bytes bigint check (quota_bytes is null or quota_bytes > 0),
  max_uses integer not null default 1 check (max_uses between 1 and 100),
  used_count integer not null default 0 check (used_count >= 0 and used_count <= max_uses),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index invites_created on invites (created_by, created_at desc);
create index invites_expiry on invites (expires_at);
