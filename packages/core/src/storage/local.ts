import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { access, constants, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BlobStat, DiskUsage, StorageDriver } from './driver.js';
import { blobPathFor, ensureLayout, type StoragePaths } from './paths.js';

export class StorageSelfCheckError extends Error {
  override name = 'StorageSelfCheckError';
}

/**
 * 本地卷实现。前提：staging 与 blobs 在同一文件系统，
 * import() 才能靠 rename 原子落盘。
 */
export class LocalStorageDriver implements StorageDriver {
  readonly kind = 'local' as const;

  constructor(readonly paths: StoragePaths) {}

  get root(): string {
    return this.paths.root;
  }

  async init(): Promise<void> {
    await ensureLayout(this.paths);
    await access(this.paths.root, constants.W_OK).catch(() => {
      throw new StorageSelfCheckError(`存储根目录不可写：${this.paths.root}`);
    });
  }

  async selfCheck(): Promise<void> {
    const name = `probe-${randomUUID()}`;
    const src = path.join(this.paths.staging, `${name}.src`);
    const dst = path.join(this.paths.blobs, `${name}.dst`);

    await writeFile(src, 'shiqu-probe');
    try {
      await rename(src, dst);
    } catch (err) {
      await rm(src, { force: true }).catch(() => {});
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EXDEV') {
        throw new StorageSelfCheckError(
          '存储自检失败：staging 与 blobs 不在同一个文件系统（rename 返回 EXDEV）。' +
            ' 检查 compose 是否把 /data 拆成了两次 bind mount —— 只能挂一个 /data，' +
            ' staging/ 与 blobs/ 都由它派生。',
          { cause: err },
        );
      }
      throw err;
    }

    await rm(dst, { force: true });
  }

  blobPath(sha256: string): string {
    return blobPathFor(this.paths, sha256);
  }

  async statBlob(sha256: string): Promise<BlobStat | null> {
    const file = this.blobPath(sha256);
    try {
      const info = await stat(file);
      return { sha256, size: info.size, path: file };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  readBlob(sha256: string, range?: { start: number; end: number }): ReadStream {
    return range
      ? createReadStream(this.blobPath(sha256), { start: range.start, end: range.end })
      : createReadStream(this.blobPath(sha256));
  }

  async deleteBlob(sha256: string): Promise<boolean> {
    const file = this.blobPath(sha256);
    try {
      await rm(file);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }

  async diskUsage(): Promise<DiskUsage> {
    const info = await statfs(this.paths.root);
    const totalBytes = info.blocks * info.bsize;
    const freeBytes = info.bavail * info.bsize;
    const usedPercent = totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : 0;
    return { freeBytes, totalBytes, usedPercent };
  }
}
