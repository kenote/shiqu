-- 0015：私密文件夹短密码
alter table users add column private_password_hash text;
alter table users add column private_password_set_at timestamptz;
alter table sessions add column private_unlocked_until timestamptz;
