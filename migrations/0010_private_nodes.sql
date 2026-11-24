-- 0010：私密文件（sidebar 独立入口，禁止分享）
alter table nodes add column is_private boolean not null default false;

-- 每个用户只会有一棵私密文件树（根节点带标记，子节点靠路径继承）
create unique index nodes_one_private_root on nodes (user_id) where is_private;
