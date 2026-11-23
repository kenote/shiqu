import { mkdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * 存储布局。**只挂一个根目录**：staging 与 blobs 必须是同一个文件系统，
 * 否则 import() 的 rename 会 EXDEV。这里所有路径都由 root 派生。
 */
export interface StoragePaths {
  root: string;
  blobs: string;
  staging: string;
  uploads: string;
  downloads: string;
  thumb: string;
  ariaSession: string;
}

const SHA256_RE = /^[a-f0-9]{64}$/;

export function assertSha256(sha256: string): string {
  if (!SHA256_RE.test(sha256)) {
    throw new Error(`非法 sha256：${JSON.stringify(sha256)}（必须是 64 位小写十六进制）`);
  }
  return sha256;
}

export function createPaths(root: string): StoragePaths {
  const resolved = path.resolve(root);
  const staging = path.join(resolved, 'staging');
  return {
    root: resolved,
    blobs: path.join(resolved, 'blobs'),
    staging,
    uploads: path.join(staging, 'upload'),
    downloads: path.join(staging, 'download'),
    thumb: path.join(resolved, 'thumb'),
    ariaSession: path.join(staging, 'aria2.session'),
  };
}

/** 内容寻址：ab/cd/<sha256> */
export function shardOf(sha256: string): string {
  assertSha256(sha256);
  return `${sha256.slice(0, 2)}/${sha256.slice(2, 4)}`;
}

export function blobPathFor(paths: StoragePaths, sha256: string): string {
  return path.join(paths.blobs, shardOf(sha256), assertSha256(sha256));
}

export async function ensureLayout(paths: StoragePaths): Promise<void> {
  await Promise.all([
    mkdir(paths.root, { recursive: true }),
    mkdir(paths.blobs, { recursive: true }),
    mkdir(paths.uploads, { recursive: true }),
    mkdir(paths.downloads, { recursive: true }),
    mkdir(paths.thumb, { recursive: true }),
  ]);
}
