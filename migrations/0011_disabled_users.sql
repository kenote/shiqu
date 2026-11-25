-- 0011：用户禁用（保留数据，阻断登录 / WebDAV / 通行密钥）
alter table users add column disabled_at timestamptz;
create index users_disabled on users (disabled_at) where disabled_at is not null;
