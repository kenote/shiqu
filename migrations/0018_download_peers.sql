-- 0018：记录 aria2 的节点/做种数，磁力元数据阶段也能看到真实连接状态
alter table download_tasks add column connections integer not null default 0;
alter table download_tasks add column seeders integer not null default 0;
