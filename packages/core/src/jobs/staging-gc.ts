import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { StoragePaths } from '../storage/paths.js';

export interface StagingGcOptions {
  paths: StoragePaths;
  /** 超过这个时长未改动才视为孤儿 */
  ttlMs: number;
  /** 仍在排队/下载/暂停/导入的离线任务 id —— 永不清理 */
  activeTaskIds?: () => Promise<ReadonlySet<string>>;
  /** 仍然活跃的上传会话 id —— 永不清理 */
  activeUploadIds?: () => Promise<ReadonlySet<string>>;
  now?: () => number;
}

export interface StagingGcResult {
  removed: string[];
  kept: number;
  scannedAt: string;
}

async function sweepDir(
  dir: string,
  active: ReadonlySet<string>,
  now: number,
  ttlMs: number,
): Promise<{ removed: string[]; kept: number }> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return { removed: [], kept: 0 };
  }

  const removed: string[] = [];
  let kept = 0;

  for (const name of entries) {
    const full = path.join(dir, name);
    if (active.has(name)) {
      kept += 1;
      continue;
    }
    const info = await stat(full).catch(() => null);
    if (!info || !info.isDirectory()) continue;
    if (now - info.mtimeMs < ttlMs) {
      kept += 1;
      continue;
    }
    await rm(full, { recursive: true, force: true });
    removed.push(path.join(path.basename(dir), name));
  }

  return { removed, kept };
}

/**
 * 清理 staging 下的孤儿目录。
 * 只扫 staging/download/<task_id> 与 staging/upload/<upload_id>，
 * 不碰 aria2.session 这类散落文件。
 *
 * 暂停中的任务必须由 activeTaskIds 排除，否则"暂停一天回来文件没了"。
 */
export async function sweepStaging(options: StagingGcOptions): Promise<StagingGcResult> {
  const now = options.now?.() ?? Date.now();
  const [tasks, uploads] = await Promise.all([
    options.activeTaskIds?.() ?? Promise.resolve(new Set<string>()),
    options.activeUploadIds?.() ?? Promise.resolve(new Set<string>()),
  ]);

  const [download, upload] = await Promise.all([
    sweepDir(options.paths.downloads, tasks, now, options.ttlMs),
    sweepDir(options.paths.uploads, uploads, now, options.ttlMs),
  ]);

  return {
    removed: [...download.removed, ...upload.removed],
    kept: download.kept + upload.kept,
    scannedAt: new Date(now).toISOString(),
  };
}
