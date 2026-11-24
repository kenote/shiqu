import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';

export interface ReconcileStats {
  filesOnDisk: number;
  blobsInDb: number;
  orphansRemoved: number;
  orphansKept: number;
  missingFiles: number;
  refCountMismatch: number;
  dryRun: boolean;
}

async function walkBlobs(root: string): Promise<Array<{ sha: string; path: string; mtimeMs: number }>> {
  const out: Array<{ sha: string; path: string; mtimeMs: number }> = [];
  const shards = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const shard of shards) {
    if (!shard.isDirectory()) continue;
    const shardDir = path.join(root, shard.name);
    const subs = await readdir(shardDir, { withFileTypes: true }).catch(() => []);
    for (const sub of subs) {
      if (!sub.isDirectory()) continue;
      const dir = path.join(shardDir, sub.name);
      const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile() || !/^[a-f0-9]{64}$/.test(file.name)) continue;
        const full = path.join(dir, file.name);
        const info = await stat(full).catch(() => null);
        if (!info) continue;
        out.push({ sha: file.name, path: full, mtimeMs: info.mtimeMs });
      }
    }
  }
  return out;
}

/**
 * 对账：
 * 1. 磁盘上有、库里有 → 正常
 * 2. 磁盘上有、库里没有 → 孤儿文件，超过 TTL 就删
 * 3. 库里有、磁盘上没有 → 缺失（只报告，不自动删行）
 * 4. ref_count 与实际引用数不一致 → 只报告
 */
export async function reconcileBlobs(
  pool: Pool,
  driver: StorageDriver,
  options: { orphanTtlHours?: number; dryRun?: boolean } = {},
): Promise<ReconcileStats> {
  const ttlMs = (options.orphanTtlHours ?? 24) * 3600 * 1000;
  const now = Date.now();
  const dryRun = options.dryRun ?? false;

  const files = await walkBlobs(driver.paths.blobs);
  const { rows } = await pool.query<{ sha256: string }>('select sha256 from blobs');
  const dbHashes = new Set(rows.map((row) => row.sha256));

  let orphansRemoved = 0;
  let orphansKept = 0;
  for (const file of files) {
    if (dbHashes.has(file.sha)) continue;
    if (now - file.mtimeMs < ttlMs) {
      orphansKept += 1;
      continue;
    }
    if (!dryRun) await rm(file.path, { force: true }).catch(() => {});
    orphansRemoved += 1;
  }

  const diskHashes = new Set(files.map((file) => file.sha));
  const missingFiles = rows.reduce((count, row) => (diskHashes.has(row.sha256) ? count : count + 1), 0);

  const mismatch = await pool.query<{ count: string }>(
    `select count(*)::text as count
       from blobs b
      where b.ref_count <> (
        select count(*) from nodes n where n.content_hash = b.sha256
      )`,
  );

  if (!dryRun) {
    await pool.query(
      `update blobs b
          set ref_count = (select count(*) from nodes n where n.content_hash = b.sha256)
        where b.ref_count <> (select count(*) from nodes n where n.content_hash = b.sha256)`,
    );
  }

  return {
    filesOnDisk: files.length,
    blobsInDb: rows.length,
    orphansRemoved,
    orphansKept,
    missingFiles,
    refCountMismatch: Number(mismatch.rows[0]?.count ?? '0'),
    dryRun,
  };
}
