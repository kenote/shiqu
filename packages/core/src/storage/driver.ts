import type { ReadStream } from 'node:fs';
import type { StoragePaths } from './paths.js';

export interface BlobStat {
  sha256: string;
  size: number;
  path: string;
}

export interface DiskUsage {
  freeBytes: number;
  totalBytes: number;
  usedPercent: number;
}

/**
 * 文件本体抽象。MVP 只有本地实现；将来 s3 实现只要满足这个接口，
 * 上层（nodes/blobs service、WebDAV、离线下载导入）都不用动。
 */
export interface StorageDriver {
  readonly kind: 'local' | 's3';
  readonly root: string;
  readonly paths: StoragePaths;

  /** 建好目录结构 */
  init(): Promise<void>;

  /** 启动自检：可写 + 跨设备检测，失败即拒绝启动 */
  selfCheck(): Promise<void>;

  blobPath(sha256: string): string;

  statBlob(sha256: string): Promise<BlobStat | null>;

  /** 只读流。range 闭区间，调用方负责按 HTTP Range 语义换算 */
  readBlob(sha256: string, range?: { start: number; end: number }): ReadStream;

  deleteBlob(sha256: string): Promise<boolean>;

  diskUsage(): Promise<DiskUsage>;
}
