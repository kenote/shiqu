import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import type { Readable } from 'node:stream';
import yazl from 'yazl';

const MAX_ROOTS = 200;
const MAX_FILES = 10000;

export type ArchiveErrorCode = 'not_found' | 'empty' | 'too_many';

export class ArchiveError extends Error {
  override name = 'ArchiveError';
  constructor(
    readonly code: ArchiveErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface ArchiveResult {
  stream: Readable;
  filename: string;
  fileCount: number;
  totalBytes: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** a.txt → a (2).txt */
function withSuffix(name: string, index: number): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name} (${index})`;
  return `${name.slice(0, dot)} (${index})${name.slice(dot)}`;
}

function archiveFilename(roots: Array<{ name: string; isDir: boolean }>): string {
  if (roots.length === 1) {
    const base = roots[0]!.isDir ? roots[0]!.name : roots[0]!.name.replace(/\.[^.]+$/, '') || roots[0]!.name;
    return `${base}.zip`;
  }
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `石渠打包-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;
}

interface RootRow {
  id: string;
  name: string;
  path: string;
  is_dir: boolean;
}

interface FileRow {
  name: string;
  path: string;
  size: string;
  content_hash: string | null;
}

/**
 * 把选中的节点（文件或整个目录）流式打成一个 zip 下载。
 *
 * - 目录按物化路径一次性查出子树，不递归打库
 * - 选中的多个顶层条目若重名，zip 内自动加序号
 * - 空的选中目录会写入一个目录条目（不会凭空消失）
 * - 全程流式：不落盘、不占配额、不写数据库
 */
export async function streamArchive(
  pool: Pool,
  driver: StorageDriver,
  input: { userId: string; ids: string[] },
): Promise<ArchiveResult> {
  if (input.ids.length === 0) throw new ArchiveError('not_found', '没有选中任何条目');
  if (input.ids.length > MAX_ROOTS) {
    throw new ArchiveError('too_many', `一次最多打包 ${MAX_ROOTS} 个条目`);
  }

  const found = await pool.query<RootRow>(
    `select id, name, path, is_dir from nodes
      where user_id = $1 and trashed_at is null and id = any($2::uuid[])`,
    [input.userId, input.ids],
  );
  const byId = new Map(found.rows.map((row) => [row.id, row]));
  const roots = input.ids.map((id) => byId.get(id)).filter((row): row is RootRow => Boolean(row));
  if (roots.length === 0) throw new ArchiveError('not_found', '选中的条目不存在或已在回收站');

  const usedTopNames = new Set<string>();
  const uniqueTopName = (name: string): string => {
    let candidate = name;
    let index = 2;
    while (usedTopNames.has(candidate.toLowerCase())) {
      candidate = withSuffix(name, index);
      index += 1;
    }
    usedTopNames.add(candidate.toLowerCase());
    return candidate;
  };

  const entries: Array<{ entry: string; sha256: string; size: number }> = [];
  const entryNames = new Set<string>();
  const emptyDirs: string[] = [];
  let totalBytes = 0;

  const pushEntry = (entry: string, sha256: string, size: number) => {
    if (entryNames.has(entry)) return; // 同时选中目录和目录里的文件时去重
    entryNames.add(entry);
    entries.push({ entry, sha256, size });
    totalBytes += size;
  };

  for (const root of roots) {
    const topName = uniqueTopName(root.name);

    if (!root.is_dir) {
      const file = await pool.query<FileRow>(
        `select name, path, size, content_hash from nodes
          where user_id = $1 and id = $2 and trashed_at is null and not is_dir`,
        [input.userId, root.id],
      );
      const row = file.rows[0];
      if (row?.content_hash) {
        pushEntry(topName, row.content_hash, Number(row.size));
      }
      continue;
    }

    const subtree = await pool.query<FileRow>(
      `select name, path, size, content_hash from nodes
        where user_id = $1 and trashed_at is null and not is_dir
          and (id = $2 or path like $3 escape '\\')
        order by path`,
      [input.userId, root.id, `${escapeLike(root.path)}/%`],
    );

    const dirs = await pool.query<{ path: string }>(
      `select path from nodes
        where user_id = $1 and trashed_at is null and is_dir
          and (id = $2 or path like $3 escape '\\')
        order by path`,
      [input.userId, root.id, `${escapeLike(root.path)}/%`],
    );

    if (subtree.rows.length === 0) {
      for (const dir of dirs.rows) {
        const relative = dir.path === root.path ? '' : dir.path.slice(root.path.length + 1);
        emptyDirs.push(relative ? `${topName}/${relative}` : topName);
      }
      continue;
    }

    // 记录有文件的目录，剩下的目录就是空目录（要写进 zip，不能悄悄消失）
    const dirsWithFiles = new Set<string>();
    const markParents = (filePath: string) => {
      let dir = filePath.slice(0, Math.max(0, filePath.lastIndexOf('/')));
      while (dir.length > root.path.length) {
        dirsWithFiles.add(dir);
        const cut = dir.lastIndexOf('/');
        if (cut <= 0) break;
        dir = dir.slice(0, cut);
      }
    };

    for (const row of subtree.rows) {
      if (!row.content_hash) continue;
      const relative = row.path === root.path ? row.name : row.path.slice(root.path.length + 1);
      if (!relative) continue;
      pushEntry(`${topName}/${relative}`, row.content_hash, Number(row.size));
      markParents(row.path);
    }

    for (const dir of dirs.rows) {
      if (dir.path === root.path || dirsWithFiles.has(dir.path)) continue;
      emptyDirs.push(`${topName}/${dir.path.slice(root.path.length + 1)}`);
    }
  }

  if (entries.length === 0 && emptyDirs.length === 0) {
    throw new ArchiveError('empty', '选中的内容为空，没有可打包的文件');
  }
  if (entries.length > MAX_FILES) {
    throw new ArchiveError('too_many', `文件太多（上限 ${MAX_FILES} 个），请分批打包`);
  }

  const zip = new yazl.ZipFile();
  for (const item of entries) {
    zip.addReadStream(driver.readBlob(item.sha256), item.entry, { size: item.size });
  }
  for (const dir of emptyDirs) {
    zip.addEmptyDirectory(`${dir}/`);
  }
  zip.end();

  return {
    stream: zip.outputStream as unknown as Readable,
    filename: archiveFilename(roots.map((root) => ({ name: root.name, isDir: root.is_dir }))),
    fileCount: entries.length,
    totalBytes,
  };
}
