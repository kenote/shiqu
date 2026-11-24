-- 0009：通行密钥（WebAuthn / Passkey）
create table passkeys (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  -- base64url 编码的 credential id，浏览器回来的就是它
  credential_id text not null unique,
  public_key    bytea not null,
  counter       bigint not null default 0,
  transports    text[] not null default '{}',
  name          text not null,
  device_type   text,
  backed_up     boolean not null default false,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index passkeys_user on passkeys (user_id);

-- 注册/登录的一次性 challenge，5 分钟过期，用完即删
create table webauthn_challenges (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references users(id) on delete cascade,
  kind        text not null check (kind in ('registration', 'authentication')),
  challenge   text not null,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index webauthn_challenges_exp on webauthn_challenges (expires_at);
