-- 0007：标记系统所有者账号 + 邮箱验证码
alter table users add column is_owner boolean not null default false;
update users set is_owner = true
 where id = (select id from users order by created_at asc limit 1);

create table auth_codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  purpose     text not null check (purpose in ('password', 'email')),
  code_hash   text not null,
  expires_at  timestamptz not null,
  attempts    int not null default 0,
  consumed_at timestamptz,
  created_at  timestamptz not null default now()
);
create index auth_codes_lookup on auth_codes (user_id, purpose, created_at desc);
