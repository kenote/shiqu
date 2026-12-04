import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { importStagedFile } from './import.js';
import { uniqueName } from './naming.js';
import { createFolder } from './tree.js';

export type DownloadKind = 'http' | 'magnet' | 'torrent' | 'video';
export type DownloadEngine = 'aria2' | 'ytdlp';
export type DownloadStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'importing'
  | 'done'
  | 'failed'
  | 'canceled';

export interface DownloadTaskDto {
  id: string;
  kind: DownloadKind;
  source: string;
  engine: DownloadEngine;
  status: DownloadStatus;
  progress: number;
  totalBytes: number | null;
  doneBytes: number;
  speedBps: number;
  connections: number;
  seeders: number;
  etaSeconds: number | null;
  reservedBytes: number;
  aria2Gid: string | null;
  quality: string | null;
  targetParent: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

interface TaskRow {
  id: string;
  kind: DownloadKind;
  source: string;
  engine: DownloadEngine;
  status: DownloadStatus;
  progress: number;
  total_bytes: string | null;
  done_bytes: string;
  speed_bps: string;
  connections: number;
  seeders: number;
  eta_seconds: number | null;
  reserved_bytes: string;
  aria2_gid: string | null;
  quality: string | null;
  target_parent: string | null;
  staging_dir: string | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

const COLUMNS = `id, kind, source, engine, status, progress, total_bytes, done_bytes, speed_bps,
  connections, seeders, eta_seconds, reserved_bytes, aria2_gid, quality, target_parent, staging_dir, error, created_at, finished_at`;

function toDto(row: TaskRow): DownloadTaskDto {
  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    engine: row.engine,
    status: row.status,
    progress: Number(row.progress),
    totalBytes: row.total_bytes === null ? null : Number(row.total_bytes),
    doneBytes: Number(row.done_bytes),
    speedBps: Number(row.speed_bps),
    connections: Number(row.connections),
    seeders: Number(row.seeders),
    etaSeconds: row.eta_seconds,
    reservedBytes: Number(row.reserved_bytes),
    aria2Gid: row.aria2_gid,
    quality: row.quality,
    targetParent: row.target_parent,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

export async function createDownloadTask(
  pool: Pool,
  input: {
    id: string;
    userId: string;
    kind: DownloadKind;
    source: string;
    engine: DownloadEngine;
    targetParent: string | null;
    stagingDir: string;
    quality?: string | null;
  },
): Promise<DownloadTaskDto> {
  const { rows } = await pool.query<TaskRow>(
    `insert into download_tasks (id, user_id, kind, source, engine, status, target_parent, staging_dir, quality)
     values ($1, $2, $3, $4, $5, 'queued', $6, $7, $8)
     returning ${COLUMNS}`,
    [
      input.id,
      input.userId,
      input.kind,
      input.source,
      input.engine,
      input.targetParent,
      input.stagingDir,
      input.quality ?? null,
    ],
  );
  return toDto(rows[0]!);
}

export async function listDownloadTasks(pool: Pool, userId: string): Promise<DownloadTaskDto[]> {
  const { rows } = await pool.query<TaskRow>(
    `select ${COLUMNS} from download_tasks where user_id = $1 order by created_at desc limit 100`,
    [userId],
  );
  return rows.map(toDto);
}

export async function getDownloadTask(pool: Pool, userId: string, id: string): Promise<DownloadTaskDto | null> {
  const { rows } = await pool.query<TaskRow>(
    `select ${COLUMNS} from download_tasks where id = $1 and user_id = $2`,
    [id, userId],
  );
  return rows[0] ? toDto(rows[0]) : null;
}

/** 管理器用：所有未结束的任务（不分用户） */
export async function listActiveTasks(pool: Pool): Promise<Array<TaskRow & { user_id: string }>> {
  const { rows } = await pool.query<TaskRow & { user_id: string }>(
    `select ${COLUMNS}, user_id from download_tasks
      where status in ('queued', 'running', 'paused', 'importing')
      order by created_at`,
  );
  return rows;
}

export async function countRunningTasks(pool: Pool, userId?: string): Promise<number> {
  const { rows } = userId
    ? await pool.query<{ count: string }>(
        `select count(*)::text as count from download_tasks
          where user_id = $1 and status in ('queued', 'running', 'importing')`,
        [userId],
      )
    : await pool.query<{ count: string }>(
        `select count(*)::text as count from download_tasks
          where status in ('queued', 'running', 'importing')`,
      );
  return Number(rows[0]?.count ?? '0');
}

export async function updateTask(
  pool: Pool,
  id: string,
  patch: Partial<{
    status: DownloadStatus;
    progress: number;
    totalBytes: number | null;
    doneBytes: number;
    speedBps: number;
    connections: number;
    seeders: number;
    etaSeconds: number | null;
    reservedBytes: number;
    aria2Gid: string | null;
    error: string | null;
    finishedAt: Date | null;
  }>,
): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  const map: Record<string, string> = {
    status: 'status',
    progress: 'progress',
    totalBytes: 'total_bytes',
    doneBytes: 'done_bytes',
    speedBps: 'speed_bps',
    connections: 'connections',
    seeders: 'seeders',
    etaSeconds: 'eta_seconds',
    reservedBytes: 'reserved_bytes',
    aria2Gid: 'aria2_gid',
    error: 'error',
    finishedAt: 'finished_at',
  };

  for (const [key, column] of Object.entries(map)) {
    if (key in patch) {
      values.push((patch as Record<string, unknown>)[key]);
      sets.push(`${column} = $${values.length}`);
    }
  }
  if (sets.length === 0) return;
  await pool.query(`update download_tasks set ${sets.join(', ')} where id = $1`, values);
}

export async function replaceTaskFiles(
  pool: Pool,
  taskId: string,
  files: Array<{ idx: number; path: string; size: number; doneBytes: number }>,
): Promise<void> {
  if (files.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from download_files where task_id = $1', [taskId]);
    for (const file of files) {
      await client.query(
        `insert into download_files (task_id, idx, path, size, done_bytes)
         values ($1, $2, $3, $4, $5)
         on conflict (task_id, idx) do update set size = excluded.size, done_bytes = excluded.done_bytes`,
        [taskId, file.idx, file.path, file.size, file.doneBytes],
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function walkFiles(root: string, base = ''): Promise<Array<{ rel: string; abs: string; size: number }>> {
  const out: Array<{ rel: string; abs: string; size: number }> = [];
  const entries = await readdir(path.join(root, base), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const abs = path.join(root, rel);
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(root, rel)));
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.aria2') || entry.name.endsWith('.torrent')) continue;
      const info = await stat(abs);
      out.push({ rel, abs, size: info.size });
    }
  }
  return out;
}

/**
 * 把 aria2 的 staging 目录导入成节点：
 * - 单文件 → 直接建文件节点
 * - 多文件 / 有子目录 → 先建一个目录节点，再按相对路径铺开
 *
 * importStagedFile 会自己处理 blob 去重与 used_bytes，这里只负责目录结构。
 */
export async function importStagedTree(
  pool: Pool,
  driver: StorageDriver,
  input: {
    userId: string;
    stagingRoot: string;
    targetParentId: string | null;
    /** 没有顶层目录时用的名字 */
    fallbackName: string;
    mimeOf?: (name: string) => string;
  },
): Promise<{ rootNodeId: string; fileCount: number; totalBytes: number }> {
  const files = await walkFiles(input.stagingRoot);
  if (files.length === 0) throw new Error('staging 里没有可导入的文件');

  const topLevel = await readdir(input.stagingRoot, { withFileTypes: true }).catch(() => []);
  const topDirs = topLevel.filter((entry) => entry.isDirectory());

  // 顶层文件实际挂在根节点下（parent_id = root.id），所以 uniqueName 必须先拿到根节点 id，
  // 否则重名检测会漏掉同级的其他文件/目录。
  let targetParentId = input.targetParentId;
  if (!targetParentId) {
    const root = await pool.query<{ id: string }>(
      `select id from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
      [input.userId],
    );
    targetParentId = root.rows[0]?.id ?? null;
  }

  let rootParentId = targetParentId;
  let wrapperNodeId: string | null = null;
  let basePrefix = '';

  const needFolder = files.length > 1 || topDirs.length > 0;
  if (needFolder) {
    const folderName = topDirs.length === 1 ? topDirs[0]!.name : input.fallbackName;
    const folder = await createFolder(pool, {
      userId: input.userId,
      parentId: targetParentId,
      // 解压 / 下载重名时自动让位，而不是整个失败
      name: await uniqueName(pool, input.userId, targetParentId, folderName),
    });
    wrapperNodeId = folder.id;
    rootParentId = folder.id;
    if (topDirs.length === 1) basePrefix = `${folderName}/`;
  }

  const dirCache = new Map<string, string>();
  let totalBytes = 0;
  let fileNodeId: string | null = null;

  for (const file of files) {
    const relative = basePrefix && file.rel.startsWith(basePrefix) ? file.rel.slice(basePrefix.length) : file.rel;
    const segments = relative.split('/');
    const fileName = segments.pop()!;

    let parentId = rootParentId;
    let walked = '';
    for (const segment of segments) {
      walked = walked ? `${walked}/${segment}` : segment;
      const cached = dirCache.get(walked);
      if (cached) {
        parentId = cached;
        continue;
      }
      const dir = await createFolder(pool, {
        userId: input.userId,
        parentId,
        name: await uniqueName(pool, input.userId, parentId, segment),
      });
      dirCache.set(walked, dir.id);
      parentId = dir.id;
    }

    const imported = await importStagedFile(pool, driver, {
      userId: input.userId,
      parentId,
      name: fileName,
      size: file.size,
      sha256: await sha256OfFile(file.abs),
      stagingPath: file.abs,
      mime: input.mimeOf ? input.mimeOf(fileName) : null,
    });
    fileNodeId = imported.nodeId;
    totalBytes += file.size;
  }

  const rootNodeId = needFolder ? wrapperNodeId : fileNodeId;
  if (!rootNodeId) throw new Error('导入失败：缺少目标目录');
  return { rootNodeId, fileCount: files.length, totalBytes };
}

async function sha256OfFile(file: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  const { createReadStream } = await import('node:fs');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function deleteDownloadTask(pool: Pool, userId: string, id: string): Promise<boolean> {
  const result = await pool.query('delete from download_tasks where id = $1 and user_id = $2', [id, userId]);
  return (result.rowCount ?? 0) > 0;
}

export async function cleanupTaskStaging(stagingDir: string): Promise<void> {
  await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
}

export async function ensureStagingDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}
