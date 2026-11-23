import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { assertSha256 } from '../storage/paths.js';
import { uniqueName } from './naming.js';

export type ImportErrorCode = 'parent_not_found' | 'parent_not_dir' | 'name_taken' | 'blob_failed';

export class ImportError extends Error {
  override name = 'ImportError';
  constructor(
    readonly code: ImportErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface ImportInput {
  userId: string;
  parentId: string | null;
  name: string;
  size: number;
  sha256: string;
  /** staging 里的成品文件，导入后会被 rename 走 */
  stagingPath: string;
  mime?: string | null;
}

export interface ImportResult {
  nodeId: string;
  sha256: string;
  deduped: boolean;
}

async function fsyncFile(file: string): Promise<void> {
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function fsyncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // 某些文件系统（macOS/overlay）不支持目录 fsync，忽略
  }
}

/**
 * 把 staging 文件收进内容寻址仓库并建节点。
 *
 * 顺序是确定的：rename 在 commit 之前。中途崩只会留下"有文件、无行"的孤儿 blob，
 * 由 GC 回收；反过来会丢用户数据。
 *
 * ref_count 与 nodes 行必须在同一事务里，否则漂移会导致提前删 blob。
 */
export async function importStagedFile(
  pool: Pool,
  driver: StorageDriver,
  input: ImportInput,
): Promise<ImportResult> {
  assertSha256(input.sha256);
  const mime = input.mime ?? null;
  const size = input.size;
  // 同目录重名时自动让位：a.txt → a (2).txt，而不是让整个导入失败
  const finalName = await uniqueName(pool, input.userId, input.parentId, input.name);

  const client = await pool.connect();
  let renamedTo: string | null = null;
  try {
    await client.query('begin');

    let parentId = input.parentId;
    let parentPath = '/';
    if (parentId) {
      const parent = await client.query<{ path: string; is_dir: boolean }>(
        'select path, is_dir from nodes where id = $1 and user_id = $2 and trashed_at is null',
        [parentId, input.userId],
      );
      const row = parent.rows[0];
      if (!row) throw new ImportError('parent_not_found', '目标目录不存在');
      if (!row.is_dir) throw new ImportError('parent_not_dir', '目标不是目录');
      parentPath = row.path;
    } else {
      // 顶层文件挂到根目录节点下，而不是和根目录一样 parent_id = null
      const root = await client.query<{ id: string }>(
        `select id from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
        [input.userId],
      );
      if (!root.rows[0]) throw new ImportError('parent_not_found', '根目录不存在');
      parentId = root.rows[0].id;
    }
    const nodePath = parentPath === '/' ? `/${finalName}` : `${parentPath}/${finalName}`;

    const existing = await client.query('select 1 from blobs where sha256 = $1', [input.sha256]);
    let deduped = false;

    if (existing.rowCount && existing.rowCount > 0) {
      await client.query('update blobs set ref_count = ref_count + 1 where sha256 = $1', [input.sha256]);
      deduped = true;
    } else {
      const dest = driver.blobPath(input.sha256);
      await mkdir(path.dirname(dest), { recursive: true });
      await fsyncFile(input.stagingPath);
      await rename(input.stagingPath, dest);
      renamedTo = dest;
      await fsyncDir(path.dirname(dest));
      await client.query('insert into blobs (sha256, size, ref_count) values ($1, $2, 1)', [
        input.sha256,
        size,
      ]);
    }

    const node = await client.query<{ id: string }>(
      `insert into nodes (user_id, parent_id, name, path, is_dir, size, content_hash, mime)
       values ($1, $2, $3, $4, false, $5, $6, $7)
       returning id`,
      [input.userId, parentId, finalName, nodePath, size, input.sha256, mime],
    );

    await client.query('update users set used_bytes = used_bytes + $2 where id = $1', [
      input.userId,
      size,
    ]);

    await client.query('commit');
    return { nodeId: node.rows[0]!.id, sha256: input.sha256, deduped };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    // 同事务里已 rename 的 blob：放回去没意义（staging 可能已删），留给孤儿回收
    if (renamedTo) {
      await rm(renamedTo, { force: true }).catch(() => {});
    }
    const code = (err as { code?: string }).code;
    if (code === '23505') {
      throw new ImportError('name_taken', `同名文件已存在：${finalName}`, { cause: err });
    }
    throw err;
  } finally {
    client.release();
  }
}
