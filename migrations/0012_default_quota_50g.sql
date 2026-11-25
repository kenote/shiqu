-- 0012：新用户默认配额从 100GB 调整为 50GB（已有用户不受影响）
alter table users alter column quota_bytes set default 53687091200;
