import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { ImportError, importStagedFile, type ImportResult } from './import.js';
import { guessMime } from './mime.js';
import { validateName } from './names.js';
import { reservedUploadBytes } from './nodes.js';

export type UploadErrorCode =
  | 'not_found'
  | 'expired'
  | 'bad_state'
  | 'chunk_out_of_range'
  | 'chunk_size_mismatch'
  | 'incomplete'
  | 'checksum_mismatch'
  | 'quota_exceeded'
  | 'disk_full';

export class UploadError extends Error {
  override name = 'UploadError';
  constructor(
    readonly code: UploadErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface UploadDto {
  id: string;
  name: string;
  size: number;
  chunkSize: number;
  chunkCount: number;
  received: number[];
  status: string;
  expiresAt: string;
}

interface UploadRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  size: string;
  chunk_size: number;
  chunk_count: number;
  sha256: string | null;
  status: string;
  expires_at: Date;
}

async function loadUpload(pool: Pool, userId: string, uploadId: string): Promise<UploadRow> {
  const { rows } = await pool.query<UploadRow>(
    `select id, user_id, parent_id, name, size, chunk_size, chunk_count, sha256, status, expires_at
       from uploads where id = $1 and user_id = $2`,
    [uploadId, userId],
  );
  const row = rows[0];
  if (!row) throw new UploadError('not_found', '上传会话不存在');
  if (row.expires_at.getTime() < Date.now()) throw new UploadError('expired', '上传会话已过期');
  return row;
}

function stagingDirFor(driver: StorageDriver, uploadId: string): string {
  return path.join(driver.paths.uploads, uploadId);
}

function chunkPath(driver: StorageDriver, uploadId: string, idx: number): string {
  return path.join(stagingDirFor(driver, uploadId), `${idx}.part`);
}

function expectedChunkSize(row: UploadRow, idx: number): number {
  if (idx < 0 || idx >= row.chunk_count) {
    throw new UploadError('chunk_out_of_range', `分片序号越界：${idx}`);
  }
  if (idx === row.chunk_count - 1) {
    return Number(row.size) - row.chunk_size * (row.chunk_count - 1);
  }
  return row.chunk_size;
}

export async function createUpload(
  pool: Pool,
  driver: StorageDriver,
  input: {
    userId: string;
    parentId: string | null;
    name: string;
    size: number;
    sha256?: string | null;
    chunkSize: number;
    ttlHours: number;
  },
): Promise<UploadDto> {
  const name = validateName(input.name);
  if (!Number.isInteger(input.size) || input.size <= 0) {
    throw new UploadError('chunk_size_mismatch', '文件大小必须是正整数');
  }

  let parentId = input.parentId;
  if (parentId) {
    const parent = await pool.query(
      'select 1 from nodes where id = $1 and user_id = $2 and is_dir and trashed_at is null',
      [parentId, input.userId],
    );
    if (!parent.rowCount) throw new UploadError('not_found', '目标目录不存在');
  } else {
    const root = await pool.query<{ id: string }>(
      `select id from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
      [input.userId],
    );
    if (!root.rows[0]) throw new UploadError('not_found', '根目录不存在');
    parentId = root.rows[0].id;
  }

  const user = await pool.query<{ quota_bytes: string; used_bytes: string }>(
    'select quota_bytes, used_bytes from users where id = $1',
    [input.userId],
  );
  const row = user.rows[0];
  if (!row) throw new UploadError('not_found', '用户不存在');

  const used = Number(row.used_bytes);
  const quota = Number(row.quota_bytes);
  const reserved = await reservedUploadBytes(pool, input.userId);
  if (used + reserved + input.size > quota) {
    throw new UploadError('quota_exceeded', '配额不足', {
      used,
      reserved,
      quota,
      need: input.size,
    });
  }

  const usage = await driver.diskUsage();
  if (usage.freeBytes < input.size) {
    throw new UploadError('disk_full', '磁盘可用空间不足', {
      freeBytes: usage.freeBytes,
      need: input.size,
    });
  }

  const chunkSize = input.chunkSize;
  const chunkCount = Math.ceil(input.size / chunkSize);
  const expiresAt = new Date(Date.now() + input.ttlHours * 60 * 60 * 1000);

  const inserted = await pool.query<{ id: string }>(
    `insert into uploads (user_id, parent_id, name, size, chunk_size, chunk_count, sha256, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [input.userId, parentId, name, input.size, chunkSize, chunkCount, input.sha256 ?? null, expiresAt],
  );
  const id = inserted.rows[0]!.id;
  await mkdir(stagingDirFor(driver, id), { recursive: true });

  return {
    id,
    name,
    size: input.size,
    chunkSize,
    chunkCount,
    received: [],
    status: 'active',
    expiresAt: expiresAt.toISOString(),
  };
}

export async function getUpload(pool: Pool, userId: string, uploadId: string): Promise<UploadDto> {
  const row = await loadUpload(pool, userId, uploadId);
  const chunks = await pool.query<{ idx: number }>(
    'select idx from upload_chunks where upload_id = $1 order by idx',
    [uploadId],
  );
  return {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    chunkSize: row.chunk_size,
    chunkCount: row.chunk_count,
    received: chunks.rows.map((r) => r.idx),
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
  };
}

/** 写一个分片。幂等：同 idx 重传直接覆盖，返回已收列表。 */
export async function putChunk(
  pool: Pool,
  driver: StorageDriver,
  input: { userId: string; uploadId: string; idx: number; stream: NodeJS.ReadableStream },
): Promise<{ received: number[] }> {
  const row = await loadUpload(pool, input.userId, input.uploadId);
  if (row.status !== 'active') throw new UploadError('bad_state', `会话状态为 ${row.status}，不能继续写分片`);

  const expected = expectedChunkSize(row, input.idx);
  const dir = stagingDirFor(driver, row.id);
  await mkdir(dir, { recursive: true });

  const tmp = path.join(dir, `.${input.idx}.tmp`);
  const finalPath = chunkPath(driver, row.id, input.idx);

  let written = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, callback) {
      written += chunk.length;
      if (written > expected) {
        callback(new UploadError('chunk_size_mismatch', `分片 ${input.idx} 超出预期大小 ${expected}`));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(input.stream, limiter, createWriteStream(tmp));
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }

  if (written !== expected) {
    await rm(tmp, { force: true }).catch(() => {});
    throw new UploadError('chunk_size_mismatch', `分片 ${input.idx} 大小不符：收到 ${written}，应为 ${expected}`);
  }

  await rename(tmp, finalPath);

  await pool.query(
    `insert into upload_chunks (upload_id, idx, size) values ($1, $2, $3)
     on conflict (upload_id, idx) do update set size = excluded.size`,
    [row.id, input.idx, written],
  );
  await pool.query(
    `update uploads set received = (select count(*) from upload_chunks where upload_id = $1) where id = $1`,
    [row.id],
  );

  const chunks = await pool.query<{ idx: number }>(
    'select idx from upload_chunks where upload_id = $1 order by idx',
    [row.id],
  );
  return { received: chunks.rows.map((r) => r.idx) };
}

async function assembleAndHash(row: UploadRow, driver: StorageDriver, outPath: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  const out = createWriteStream(outPath);
  let size = 0;
  try {
    for (let idx = 0; idx < row.chunk_count; idx += 1) {
      const part = chunkPath(driver, row.id, idx);
      for await (const chunk of createReadStream(part)) {
        const buf = chunk as Buffer;
        size += buf.length;
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise<void>((resolve) => out.once('drain', resolve));
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
  } catch (err) {
    out.destroy();
    throw err;
  }
  const handle = await open(outPath, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { sha256: hash.digest('hex'), size };
}

export async function completeUpload(
  pool: Pool,
  driver: StorageDriver,
  input: { userId: string; uploadId: string },
): Promise<ImportResult> {
  const row = await loadUpload(pool, input.userId, input.uploadId);
  if (row.status !== 'active' && row.status !== 'assembling') {
    throw new UploadError('bad_state', `会话状态为 ${row.status}，不能完成`);
  }
  const received = await pool.query<{ count: string }>(
    'select count(*)::text as count from upload_chunks where upload_id = $1',
    [row.id],
  );
  if (Number(received.rows[0]?.count ?? '0') < row.chunk_count) {
    throw new UploadError('incomplete', '还有分片没传完');
  }

  await pool.query(`update uploads set status = 'assembling' where id = $1`, [row.id]);

  const dir = stagingDirFor(driver, row.id);
  const assembled = path.join(dir, 'part');
  const { sha256, size } = await assembleAndHash(row, driver, assembled);

  if (Number(row.size) !== size) {
    await pool.query(`update uploads set status = 'failed' where id = $1`, [row.id]);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw new UploadError('checksum_mismatch', `总大小不符：收到 ${size}，声明 ${row.size}`);
  }
  if (row.sha256 && row.sha256 !== sha256) {
    await pool.query(`update uploads set status = 'failed' where id = $1`, [row.id]);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw new UploadError('checksum_mismatch', 'sha256 与客户端声明不一致');
  }

  let result: ImportResult;
  try {
    result = await importStagedFile(pool, driver, {
      userId: row.user_id,
      parentId: row.parent_id,
      name: row.name,
      size,
      sha256,
      stagingPath: assembled,
      mime: guessMime(row.name),
    });
  } catch (err) {
    if (err instanceof ImportError && err.code === 'name_taken') {
      await pool.query(`update uploads set status = 'failed' where id = $1`, [row.id]);
      throw err;
    }
    await pool.query(`update uploads set status = 'failed' where id = $1`, [row.id]).catch(() => {});
    throw err;
  }

  await pool.query(`update uploads set status = 'done', sha256 = $2 where id = $1`, [row.id, sha256]);
  await rm(dir, { recursive: true, force: true }).catch(() => {});

  return result;
}

export async function abortUpload(pool: Pool, driver: StorageDriver, userId: string, uploadId: string): Promise<void> {
  const row = await loadUpload(pool, userId, uploadId).catch(() => null);
  if (!row) return;
  await pool.query('delete from uploads where id = $1', [uploadId]);
  await rm(stagingDirFor(driver, row.id), { recursive: true, force: true }).catch(() => {});
}

export async function pruneExpiredUploads(pool: Pool, driver: StorageDriver): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from uploads where expires_at < now() and status in ('active', 'assembling')`,
  );
  for (const row of rows) {
    await pool.query(`update uploads set status = 'expired' where id = $1`, [row.id]);
    await rm(stagingDirFor(driver, row.id), { recursive: true, force: true }).catch(() => {});
  }
  return rows.length;
}
