import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import type { NodeDto } from './nodes.js';
import { toNodeDto } from './nodes.js';

export class CopyError extends Error {
  override name = 'CopyError';
  constructor(
    readonly code: 'not_found' | 'quota',
    message: string,
  ) {
    super(message);
  }
}

interface NodeRow {
  id: string;
  parent_id: string | null;
  name: string;
  path: string;
  is_dir: boolean;
  size: string;
  content_hash: string | null;
  mime: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * 递归复制。文件只增引用不复制内容；目录按 BFS 逐层建。
 * 整个复制在一个事务里：要么全成，要么一个节点都不留。
 */
export async function copyNode(
  pool: Pool,
  _driver: StorageDriver,
  input: {
    userId: string;
    source: NodeDto;
    destParentId: string | null;
    destPath: string;
  },
): Promise<{ root: NodeDto; copied: number; totalSize: number }> {
  const client = await pool.connect();
  try {
    await client.query('begin');

    const subtree = await client.query<NodeRow>(
      `with recursive tree as (
         select * from nodes where id = $1 and user_id = $2 and trashed_at is null
         union all
         select n.* from nodes n join tree t on n.parent_id = t.id where n.trashed_at is null
       )
       select * from tree order by path`,
      [input.source.id, input.userId],
    );
    const rows = subtree.rows;
    if (rows.length === 0) throw new CopyError('not_found', '源节点不存在');

    const totalSize = rows.reduce((sum, row) => sum + (row.is_dir ? 0 : Number(row.size)), 0);
    const user = await client.query<{ quota_bytes: string; used_bytes: string }>(
      'select quota_bytes, used_bytes from users where id = $1 for update',
      [input.userId],
    );
    const quota = user.rows[0];
    if (!quota) throw new CopyError('not_found', '用户不存在');
    if (Number(quota.used_bytes) + totalSize > Number(quota.quota_bytes)) {
      throw new CopyError('quota', '配额不足');
    }

    const idMap = new Map<string, string>();
    const pathMap = new Map<string, string>();
    let rootId = '';

    for (const row of rows) {
      const isRoot = row.id === input.source.id;
      const parentId = isRoot ? input.destParentId : (idMap.get(row.parent_id ?? '') ?? null);
      const name = isRoot ? input.destPath.split('/').pop()! : row.name;
      const nodePath = isRoot
        ? input.destPath
        : `${pathMap.get(row.parent_id ?? '')}/${name}`;

      const inserted = await client.query<{ id: string }>(
        `insert into nodes (user_id, parent_id, name, path, is_dir, size, content_hash, mime)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id`,
        [
          input.userId,
          parentId,
          name,
          nodePath,
          row.is_dir,
          Number(row.size),
          row.content_hash,
          row.mime,
        ],
      );
      const newId = inserted.rows[0]!.id;
      idMap.set(row.id, newId);
      pathMap.set(row.id, nodePath);
      if (isRoot) rootId = newId;

      if (row.content_hash) {
        await client.query('update blobs set ref_count = ref_count + 1 where sha256 = $1', [row.content_hash]);
      }
    }

    await client.query('update users set used_bytes = used_bytes + $2 where id = $1', [
      input.userId,
      totalSize,
    ]);

    const created = await client.query<NodeRow>(`select * from nodes where id = $1`, [rootId]);
    await client.query('commit');

    return { root: toNodeDto(created.rows[0]!), copied: rows.length, totalSize };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
