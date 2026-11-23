import { open, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { assertSha256 } from '../storage/paths.js';

export class PutError extends Error {
  override name = 'PutError';
  constructor(
    readonly code: 'quota' | 'not_found',
    message: string,
  ) {
    super(message);
  }
}

export interface PutResult {
  nodeId: string;
  created: boolean;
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
    // 某些文件系统不支持目录 fsync
  }
}

/**
 * WebDAV PUT 的落点：新建或覆盖。
 *
 * 覆盖语义 = 换内容：新 blob 入账、旧 blob 引用减一，节点原地更新，路径不变。
 * 顺序仍然是「先 rename 后 commit」，崩了只会留孤儿 blob。
 */
export async function putFile(
  pool: Pool,
  driver: StorageDriver,
  input: {
    userId: string;
    parentId: string;
    parentPath: string;
    name: string;
    stagingPath: string;
    size: number;
    sha256: string;
    mime: string;
  },
): Promise<PutResult> {
  assertSha256(input.sha256);

  const client = await pool.connect();
  const removedHashes: string[] = [];
  try {
    await client.query('begin');

    const existing = await client.query<{ id: string; content_hash: string | null; size: string }>(
      `select id, content_hash, size
         from nodes
        where user_id = $1 and parent_id = $2 and trashed_at is null and lower(name) = lower($3)
        for update`,
      [input.userId, input.parentId, input.name],
    );
    const current = existing.rows[0];

    const user = await client.query<{ quota_bytes: string; used_bytes: string }>(
      'select quota_bytes, used_bytes from users where id = $1 for update',
      [input.userId],
    );
    const row = user.rows[0];
    if (!row) throw new PutError('not_found', '用户不存在');

    const delta = input.size - Number(current?.size ?? '0');
    if (Number(row.used_bytes) + delta > Number(row.quota_bytes)) {
      throw new PutError('quota', '配额不足');
    }

    const oldHash = current?.content_hash ?? null;
    let deduped = false;

    if (oldHash !== input.sha256) {
      const existingBlob = await client.query('select 1 from blobs where sha256 = $1', [input.sha256]);
      if (existingBlob.rowCount) {
        await client.query('update blobs set ref_count = ref_count + 1 where sha256 = $1', [input.sha256]);
        deduped = true;
        await rm(input.stagingPath, { force: true });
      } else {
        const dest = driver.blobPath(input.sha256);
        await mkdir(path.dirname(dest), { recursive: true });
        await fsyncFile(input.stagingPath);
        await rename(input.stagingPath, dest);
        await fsyncDir(path.dirname(dest));
        await client.query('insert into blobs (sha256, size, ref_count) values ($1, $2, 1)', [
          input.sha256,
          input.size,
        ]);
      }

    } else {
      // 内容没变，staging 副本直接丢掉
      await rm(input.stagingPath, { force: true });
    }

    let nodeId: string;
    let created: boolean;

    if (current) {
      await client.query('update nodes set size = $2, content_hash = $3, mime = $4 where id = $1', [
        current.id,
        input.size,
        input.sha256,
        input.mime,
      ]);
      nodeId = current.id;
      created = false;
    } else {
      const nodePath = input.parentPath === '/' ? `/${input.name}` : `${input.parentPath}/${input.name}`;
      const inserted = await client.query<{ id: string }>(
        `insert into nodes (user_id, parent_id, name, path, is_dir, size, content_hash, mime)
         values ($1, $2, $3, $4, false, $5, $6, $7)
         returning id`,
        [input.userId, input.parentId, input.name, nodePath, input.size, input.sha256, input.mime],
      );
      nodeId = inserted.rows[0]!.id;
      created = true;
    }

    // 节点已经指向新 blob，这时才能释放旧 blob（否则外键会拦住）
    if (oldHash && oldHash !== input.sha256) {
      await client.query('update blobs set ref_count = greatest(ref_count - 1, 0) where sha256 = $1', [oldHash]);
      const dropped = await client.query<{ sha256: string }>(
        'delete from blobs where sha256 = $1 and ref_count <= 0 returning sha256',
        [oldHash],
      );
      if (dropped.rows[0]) removedHashes.push(oldHash);
    }

    await client.query('update users set used_bytes = used_bytes + $2 where id = $1', [input.userId, delta]);
    await client.query('commit');

    for (const sha of removedHashes) {
      await driver.deleteBlob(sha).catch(() => {});
    }

    return { nodeId, created, deduped };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
