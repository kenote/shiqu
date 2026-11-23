-- 0005_cookies.sql —— 每个用户一份站点 cookies（Netscape 格式），AES-256-GCM 加密存储
create table cookie_jars (
  user_id    uuid primary key references users(id) on delete cascade,
  iv         bytea not null,
  tag        bytea not null,
  ciphertext bytea not null,
  domains    int not null default 0,
  updated_at timestamptz not null default now()
);
