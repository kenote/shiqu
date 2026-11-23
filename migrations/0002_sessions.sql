-- 0002_sessions.sql —— 登录会话
-- 只存 token 的 sha256，明文只活在浏览器 cookie 里

create table sessions (
  token_sha256 bytea primary key,
  user_id      uuid not null references users(id) on delete cascade,
  ua           text,
  ip           inet,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null
);

create index sessions_user on sessions (user_id);
create index sessions_exp on sessions (expires_at);

-- 每个用户一个根目录节点，path 固定为 '/'（parent_id 为 null 且 path='/'）
create unique index nodes_root on nodes (user_id) where parent_id is null and path = '/';
