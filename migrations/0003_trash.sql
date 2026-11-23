-- 0003_trash.sql —— 回收站
-- 软删后路径仍保留原值，所以路径唯一索引必须把已删节点排除，
-- 否则删掉 a.txt 后再传同名文件会撞唯一约束。

drop index if exists nodes_path_user;
create unique index nodes_path_user on nodes (user_id, path) where trashed_at is null;

create index if not exists nodes_trash_root on nodes (trash_root) where trash_root is not null;
