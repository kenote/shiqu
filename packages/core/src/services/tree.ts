import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { toNodeDto, type NodeDto } from './nodes.js';
import { validateName } from './names.js';
import { isInPrivateTree } from './privacy.js';
import { hasActiveShareInSubtree } from './shares.js';

export type NodeErrorCode =
  | 'not_found'
  | 'not_dir'
  | 'name_taken'
  | 'cycle'
  | 'root_protected'
  | 'restore_conflict'
  | 'not_trashed'
  | 'in_share';

export class NodeError extends Error {
  override name = 'NodeError';
  constructor(
    readonly code: NodeErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

const COLUMNS = `id, parent_id, name, path, is_dir, size, content_hash, mime, is_private, created_at, updated_at`;

interface NodeRow {
  id: string;
  parent_id: string | null;
  name: string;
  path: string;
  is_dir: boolean;
  size: string;
  content_hash: string | null;
  mime: string | null;
  is_private: boolean;
  created_at: Date;
  updated_at: Date;
}

async function resolveParent(
  client: { query: Pool['query'] },
  userId: string,
  parentId: string | null,
): Promise<{ id: string; path: string; is_private: boolean }> {
  if (parentId) {
    const { rows } = await client.query<{ id: string; path: string; is_dir: boolean; is_private: boolean }>(
      `select id, path, is_dir, is_private from nodes where id = $1 and user_id = $2 and trashed_at is null`,
      [parentId, userId],
    );
    const row = rows[0];
    if (!row) throw new NodeError('not_found', '目标目录不存在');
    if (!row.is_dir) throw new NodeError('not_dir', '目标不是目录');
    return { id: row.id, path: row.path, is_private: row.is_private };
  }
  const { rows } = await client.query<{ id: string; path: string; is_private: boolean }>(
    `select id, path, is_private from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
    [userId],
  );
  const root = rows[0];
  if (!root) throw new NodeError('not_found', '根目录不存在');
  return root;
}

export async function createFolder(
  pool: Pool,
  input: { userId: string; parentId: string | null; name: string },
): Promise<NodeDto> {
  const name = validateName(input.name);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const parent = await resolveParent(client, input.userId, input.parentId);
    const nodePath = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`;
    const { rows } = await client.query<NodeRow>(
      `insert into nodes (user_id, parent_id, name, path, is_dir)
       values ($1, $2, $3, $4, true)
       returning ${COLUMNS}`,
      [input.userId, parent.id, name, nodePath],
    );
    await client.query('commit');
    return toNodeDto(rows[0]!);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    if ((err as { code?: string }).code === '23505') {
      throw new NodeError('name_taken', `同名条目已存在：${name}`, { cause: err });
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 重命名 / 移动。路径是物化路径，子树靠一次带前缀的 UPDATE 整体挪走。
 * 防环：目标目录不能是自己或自己的子孙。
 */
export async function moveNode(
  pool: Pool,
  input: { userId: string; nodeId: string; parentId?: string | null; name?: string },
): Promise<NodeDto> {
  const client = await pool.connect();
  try {
    await client.query('begin');

    const found = await client.query<NodeRow>(
      `select ${COLUMNS} from nodes where id = $1 and user_id = $2 and trashed_at is null for update`,
      [input.nodeId, input.userId],
    );
    const node = found.rows[0];
    if (!node) throw new NodeError('not_found', '节点不存在');
    if (node.path === '/') throw new NodeError('root_protected', '根目录不能移动或重命名');

    const nextName = input.name === undefined ? node.name : validateName(input.name);
    if (node.is_private) {
      throw new NodeError('root_protected', '「私密文件」目录不能移动或重命名');
    }
    // parentId 为 null 表示"移动到根"，不是"把节点变成根节点"
    const nextParentId = input.parentId === undefined ? node.parent_id : input.parentId;
    const parent = await resolveParent(client, input.userId, nextParentId);
    if (parent.id === node.id || parent.path === node.path || parent.path.startsWith(`${node.path}/`)) {
      throw new NodeError('cycle', '不能把目录移动到它自己或它的子目录里');
    }

    // 移入私密文件树后公开链接必须失效，所以有生效中的分享时直接拒绝
    const targetPrivate = await isInPrivateTree(pool, input.userId, {
      path: parent.path,
      is_private: parent.is_private,
    });
    if (targetPrivate) {
      const shared = await hasActiveShareInSubtree(pool, input.userId, { id: node.id, path: node.path });
      if (shared) {
        throw new NodeError('in_share', '这个条目还有未撤销的分享链接，请先撤销再移入私密文件');
      }
    }

    const nextPath = parent.path === '/' ? `/${nextName}` : `${parent.path}/${nextName}`;
    if (nextPath === node.path) {
      await client.query('commit');
      return toNodeDto(node);
    }

    // 先改自身（名称/父节点），再整体重写子树路径
    await client.query('update nodes set parent_id = $2, name = $3 where id = $1', [
      node.id,
      parent.id,
      nextName,
    ]);
    await client.query(
      `update nodes
          set path = $2 || substr(path, $3::int)
        where user_id = $1
          and trashed_at is null
          and (id = $4 or path like $5)`,
      [input.userId, nextPath, node.path.length + 1, node.id, `${node.path}/%`],
    );

    const updated = await client.query<NodeRow>(`select ${COLUMNS} from nodes where id = $1`, [node.id]);
    await client.query('commit');
    return toNodeDto(updated.rows[0]!);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    if ((err as { code?: string }).code === '23505') {
      throw new NodeError('name_taken', '目标目录下已有同名条目', { cause: err });
    }
    throw err;
  } finally {
    client.release();
  }
}

/** 软删：整棵子树打上 trashed_at，trash_root 指向子树根 */
export async function trashNode(pool: Pool, input: { userId: string; nodeId: string }): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const found = await client.query<{ path: string; trashed_at: Date | null; is_private: boolean }>(
      `select path, trashed_at, is_private from nodes where id = $1 and user_id = $2 for update`,
      [input.nodeId, input.userId],
    );
    const node = found.rows[0];
    if (!node) throw new NodeError('not_found', '节点不存在');
    if (node.path === '/') throw new NodeError('root_protected', '根目录不能删除');
    if (node.is_private) throw new NodeError('root_protected', '「私密文件」目录不能删除');
    if (node.trashed_at) {
      await client.query('commit');
      return;
    }

    const shared = await client.query(
      `select 1 from shares s join nodes n on n.id = s.node_id
        where n.user_id = $1 and (n.id = $2 or n.path like $3)
          and s.revoked_at is null and (s.expires_at is null or s.expires_at > now())
        limit 1`,
      [input.userId, input.nodeId, `${node.path}/%`],
    );
    if (shared.rowCount) {
      throw new NodeError('in_share', '这个条目还有未撤销的分享链接，请先在「分享」里撤销');
    }

    await client.query(
      `update nodes
          set trashed_at = now(), trash_root = $3
        where user_id = $1
          and trashed_at is null
          and (id = $3 or path like $2)`,
      [input.userId, `${node.path}/%`, input.nodeId],
    );
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface TrashItem extends NodeDto {
  trashedAt: string;
  totalSize: number;
  fileCount: number;
}

export async function listTrash(pool: Pool, userId: string): Promise<TrashItem[]> {
  const { rows } = await pool.query<
    NodeRow & { trashed_at: Date; total_size: string; file_count: string }
  >(
    `select n.${COLUMNS.replace(/, /g, ', n.')}, n.trashed_at,
            coalesce(s.total_size, 0)::text as total_size,
            coalesce(s.file_count, 0)::text as file_count
       from nodes n
       left join lateral (
         select sum(c.size) filter (where not c.is_dir) as total_size,
                count(*) filter (where not c.is_dir) as file_count
           from nodes c
          where c.trash_root = n.id
       ) s on true
      where n.user_id = $1 and n.trash_root = n.id
      order by n.trashed_at desc`,
    [userId],
  );

  return rows.map((row) => ({
    ...toNodeDto(row),
    trashedAt: row.trashed_at.toISOString(),
    totalSize: Number(row.total_size),
    fileCount: Number(row.file_count),
  }));
}

export async function restoreNode(pool: Pool, input: { userId: string; nodeId: string }): Promise<NodeDto> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const found = await client.query<{ id: string; parent_id: string | null; name: string; path: string }>(
      `select id, parent_id, name, path
         from nodes
        where id = $1 and user_id = $2 and trashed_at is not null and trash_root = id
        for update`,
      [input.nodeId, input.userId],
    );
    const node = found.rows[0];
    if (!node) throw new NodeError('not_found', '回收站里没有这个条目');

    const parent = await resolveParent(client, input.userId, node.parent_id);

    const conflict = await client.query(
      `select 1 from nodes
        where user_id = $1 and parent_id = $2 and trashed_at is null
          and lower(name) = lower($3) and trash_root is distinct from $4
        limit 1`,
      [input.userId, parent.id, node.name, input.nodeId],
    );
    if (conflict.rowCount) {
      throw new NodeError('restore_conflict', '原位置已有同名条目，先改名再还原');
    }

    await client.query(
      `update nodes set trashed_at = null, trash_root = null where trash_root = $1`,
      [input.nodeId],
    );
    const restored = await client.query<NodeRow>(`select ${COLUMNS} from nodes where id = $1`, [node.id]);
    await client.query('commit');
    return toNodeDto(restored.rows[0]!);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface PurgeResult {
  freedBytes: number;
  removedBlobs: number;
}

/**
 * 彻底删除：删节点 → 减 ref_count → 归零的 blob 删行，提交后再删文件。
 * 先提交后删文件，崩了只会留下孤儿文件，GC 能收；反过来会丢数据。
 */
export async function purgeNode(
  pool: Pool,
  driver: StorageDriver,
  input: { userId: string; nodeId: string },
): Promise<PurgeResult> {
  const client = await pool.connect();
  let removedFiles: string[] = [];
  let freedBytes = 0;
  try {
    await client.query('begin');
    const found = await client.query(
      `select 1 from nodes where id = $1 and user_id = $2 and trashed_at is not null and trash_root = id`,
      [input.nodeId, input.userId],
    );
    if (!found.rowCount) throw new NodeError('not_trashed', '只能彻底删除回收站里的条目');

    const shared = await client.query(
      `select 1 from shares s join nodes n on n.id = s.node_id
        where n.user_id = $1 and n.trash_root = $2
          and s.revoked_at is null and (s.expires_at is null or s.expires_at > now())
        limit 1`,
      [input.userId, input.nodeId],
    );
    if (shared.rowCount) {
      throw new NodeError('in_share', '这个条目还有未撤销的分享链接，请先在「分享」里撤销');
    }

    const stats = await client.query<{ total: string }>(
      `select coalesce(sum(size), 0)::text as total
         from nodes where user_id = $1 and trash_root = $2 and not is_dir`,
      [input.userId, input.nodeId],
    );
    freedBytes = Number(stats.rows[0]?.total ?? '0');

    const hashes = await client.query<{ content_hash: string }>(
      `select distinct content_hash
         from nodes
        where user_id = $1 and trash_root = $2 and content_hash is not null`,
      [input.userId, input.nodeId],
    );

    await client.query(`delete from nodes where user_id = $1 and trash_root = $2`, [
      input.userId,
      input.nodeId,
    ]);

    const hashList = hashes.rows.map((row) => row.content_hash);
    if (hashList.length > 0) {
      await client.query(
        `update blobs set ref_count = greatest(ref_count - 1, 0) where sha256 = any($1::text[])`,
        [hashList],
      );
      const dropped = await client.query<{ sha256: string }>(
        `delete from blobs where sha256 = any($1::text[]) and ref_count <= 0 returning sha256`,
        [hashList],
      );
      removedFiles = dropped.rows.map((row) => row.sha256);
    }

    await client.query(`update users set used_bytes = greatest(used_bytes - $2, 0) where id = $1`, [
      input.userId,
      freedBytes,
    ]);

    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  for (const sha of removedFiles) {
    await driver.deleteBlob(sha).catch(() => {});
  }

  return { freedBytes, removedBlobs: removedFiles.length };
}

/** 面包屑：从根到当前节点的链路（含自己），前端直接用 */
export async function getAncestors(
  pool: Pool,
  userId: string,
  nodeId: string,
): Promise<Array<{ id: string; name: string; path: string }>> {
  const { rows } = await pool.query<{ id: string; name: string; path: string }>(
    `with recursive chain as (
       select id, parent_id, name, path, 0 as depth
         from nodes where id = $1 and user_id = $2
       union all
       select n.id, n.parent_id, n.name, n.path, c.depth + 1
         from nodes n join chain c on c.parent_id = n.id
     )
     select id, name, path from chain order by depth desc`,
    [nodeId, userId],
  );
  return rows;
}


/** 清掉回收站里超过 retentionDays 的条目，返回清理数量与释放字节 */
export async function purgeExpiredTrash(
  pool: Pool,
  driver: StorageDriver,
  retentionDays: number,
): Promise<{ purged: number; freedBytes: number }> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from nodes
      where trash_root = id and trashed_at is not null
        and trashed_at < now() - ($1 || ' days')::interval
      order by trashed_at
      limit 500`,
    [String(retentionDays)],
  );

  let freedBytes = 0;
  let purged = 0;
  for (const row of rows) {
    try {
      const result = await purgeNode(pool, driver, { userId: (await ownerOf(pool, row.id))!, nodeId: row.id });
      freedBytes += result.freedBytes;
      purged += 1;
    } catch {
      // 单条失败不影响其余
    }
  }
  return { purged, freedBytes };
}

async function ownerOf(pool: Pool, nodeId: string): Promise<string | null> {
  const { rows } = await pool.query<{ user_id: string }>('select user_id from nodes where id = $1', [nodeId]);
  return rows[0]?.user_id ?? null;
}
