import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { importStagedTree } from './downloads.js';
import { guessMime } from './mime.js';
import { reservedUploadBytes } from './nodes.js';

const MAX_ENTRIES = 2000;
const MAX_TOTAL_BYTES = 4 * 1024 ** 3;
const MAX_ENTRY_BYTES = 4 * 1024 ** 3;
const MAX_ENTRY_COUNT = 5000;

const ZIP_MIMES = new Set(['application/zip', 'application/x-zip-compressed']);

export type ExtractErrorCode =
  | 'not_archive'
  | 'bad_archive'
  | 'too_many_entries'
  | 'too_large'
  | 'quota_exceeded'
  | 'empty';

export class ExtractError extends Error {
  override name = 'ExtractError';
  constructor(
    readonly code: ExtractErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface ExtractResult {
  folderNodeId: string;
  fileCount: number;
  totalBytes: number;
  skipped: number;
}

const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f/\\:*?"<>|]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** 单段文件/目录名：去非法字符、去尾部点和空格、避开 Windows 保留名、限长 */
function sanitizeSegment(segment: string): string {
  let name = segment.normalize('NFC').replace(FORBIDDEN_CHARS, '_').trim();
  name = name.replace(/[. ]+$/g, '');
  if (!name) name = '_';
  if (Buffer.byteLength(name, 'utf8') > 200) {
    let truncated = name;
    while (Buffer.byteLength(truncated, 'utf8') > 200 && truncated.length > 1) {
      truncated = truncated.slice(0, -1);
    }
    name = truncated;
  }
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  return name;
}

/**
 * 压缩包里的一条路径 → 安全的相对路径。
 * 绝对路径、盘符、`..`、`__MACOSX`、`.DS_Store` 一律跳过（返回 null）。
 */
function sanitizeEntryPath(rawName: string): string | null {
  const unified = rawName.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) return null;

  const segments: string[] = [];
  for (const segment of unified.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return null;
    segments.push(sanitizeSegment(segment));
  }
  if (segments.length === 0) return null;

  const joined = segments.join('/');
  if (joined === '__MACOSX' || joined.startsWith('__MACOSX/')) return null;
  if (joined === '.DS_Store' || joined.endsWith('/.DS_Store')) return null;
  return joined;
}

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        reject(new ExtractError('bad_archive', '无法读取压缩包，可能不是有效的 zip 文件', { cause: err }));
        return;
      }
      resolve(zip);
    });
  });
}

function openEntryStream(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(new ExtractError('bad_archive', '读取压缩包内容失败', { cause: err }));
        return;
      }
      resolve(stream);
    });
  });
}

interface StagedStats {
  files: number;
  bytes: number;
  skipped: number;
}

/**
 * 把 zip 里的文件流式解到 staging（保留目录结构）。
 * 这一步不碰数据库：全部成功后才交给 importStagedTree 入库，
 * 中途失败最多留下一个临时目录，删掉即可。
 */
async function stageEntries(zipPath: string, stagingRoot: string, maxBytes: number): Promise<StagedStats> {
  const zip = await openZip(zipPath);

  return new Promise<StagedStats>((resolve, reject) => {
    let files = 0;
    let bytes = 0;
    let skipped = 0;
    let entryCount = 0;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      try {
        zip.close();
      } catch {
        // ignore
      }
      reject(err);
    };

    zip.on('error', (err) => {
      const message = String((err as Error)?.message ?? '');
      const unsafe = /relative path|absolute path|invalid characters/i.test(message);
      fail(
        new ExtractError(
          'bad_archive',
          unsafe ? '压缩包里有不安全的路径（绝对路径或 ..），已拒绝解压' : '压缩包损坏或格式不支持',
        ),
      );
    });
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ files, bytes, skipped });
    });

    zip.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        entryCount += 1;
        if (entryCount > MAX_ENTRY_COUNT) {
          throw new ExtractError('too_many_entries', `压缩包里条目太多（上限 ${MAX_ENTRY_COUNT} 个）`);
        }

        const safe = sanitizeEntryPath(entry.fileName);
        if (!safe) {
          skipped += 1;
          return;
        }

        const isDir = entry.fileName.endsWith('/') || entry.fileName.endsWith('\\');
        if (isDir) {
          await mkdir(path.join(stagingRoot, safe), { recursive: true });
          return;
        }

        if (files + 1 > MAX_ENTRIES) {
          throw new ExtractError('too_many_entries', `压缩包里文件太多（上限 ${MAX_ENTRIES} 个）`);
        }
        const declared = Number(entry.uncompressedSize);
        if (declared > MAX_ENTRY_BYTES) {
          throw new ExtractError('too_large', '压缩包里有超过 4GB 的单个文件');
        }
        if (bytes + declared > maxBytes) {
          throw new ExtractError('quota_exceeded', '解压后的体积超过剩余配额（或单次上限 4GB）');
        }

        const dest = path.join(stagingRoot, safe);
        await mkdir(path.dirname(dest), { recursive: true });

        let written = 0;
        const source = (await openEntryStream(zip, entry)) as Readable;
        const limiter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            written += chunk.length;
            if (bytes + written > maxBytes) {
              callback(new ExtractError('quota_exceeded', '解压后的体积超过剩余配额（或单次上限 4GB）'));
              return;
            }
            callback(null, chunk);
          },
        });
        await pipeline(source, limiter, createWriteStream(dest));

        bytes += written;
        files += 1;
      })()
        .then(() => {
          if (!settled) zip.readEntry();
        })
        .catch(fail);
    });

    zip.readEntry();
  });
}

/**
 * 在线解压 .zip：流式解到 staging → 复用 importStagedTree 入库（目录、去重、重名让位都走现成逻辑）。
 * 压缩包本身保留，用户自己决定删不删。
 */
export async function extractZipArchive(
  pool: Pool,
  driver: StorageDriver,
  input: { userId: string; nodeId: string; targetParentId: string | null },
): Promise<ExtractResult> {
  const found = await pool.query<{ name: string; content_hash: string | null; mime: string | null }>(
    'select name, content_hash, mime from nodes where id = $1 and user_id = $2 and trashed_at is null',
    [input.nodeId, input.userId],
  );
  const node = found.rows[0];
  if (!node) throw new ExtractError('not_archive', '文件不存在或已在回收站');
  const isZip = (node.mime !== null && ZIP_MIMES.has(node.mime)) || /\.zip$/i.test(node.name);
  if (!isZip) throw new ExtractError('not_archive', '只支持 .zip 压缩包');
  if (!node.content_hash) throw new ExtractError('bad_archive', '文件内容不存在');

  const blob = await driver.statBlob(node.content_hash);
  if (!blob) throw new ExtractError('bad_archive', '文件内容已不在存储里');

  const userRow = await pool.query<{ quota_bytes: string; used_bytes: string }>(
    'select quota_bytes, used_bytes from users where id = $1',
    [input.userId],
  );
  const quota = Number(userRow.rows[0]?.quota_bytes ?? '0');
  const used = Number(userRow.rows[0]?.used_bytes ?? '0');
  const reserved = await reservedUploadBytes(pool, input.userId);
  const remaining = quota - used - reserved;
  if (remaining <= 0) throw new ExtractError('quota_exceeded', '配额不足，无法解压');

  const stagingRoot = path.join(driver.paths.staging, `extract-${randomUUID()}`);
  await mkdir(stagingRoot, { recursive: true });
  try {
    const stats = await stageEntries(blob.path, stagingRoot, Math.min(remaining, MAX_TOTAL_BYTES));
    if (stats.files === 0) throw new ExtractError('empty', '压缩包里没有可解压的文件');

    const fallbackName = sanitizeSegment(node.name.replace(/\.[^.]+$/, '')) || '解压文件';
    const imported = await importStagedTree(pool, driver, {
      userId: input.userId,
      stagingRoot,
      targetParentId: input.targetParentId,
      fallbackName,
      mimeOf: guessMime,
    });

    return {
      folderNodeId: imported.rootNodeId,
      fileCount: imported.fileCount,
      totalBytes: imported.totalBytes,
      skipped: stats.skipped,
    };
  } finally {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  }
}
