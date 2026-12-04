import { getLanguage, tr } from "../i18n/index.js";import { api, ApiError, type UploadSession } from './api.js';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(getLanguage() === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

const DB_NAME = 'shiqu-uploads';
const STORE = 'sessions';
const DB_VERSION = 1;

export interface ResumeRecord {
  key: string;
  uploadId: string;
  chunkSize: number;
  chunkCount: number;
  name: string;
  size: number;
  /** 已确认的分片数（用于刷新后的横幅展示，实际以服务端为准） */
  received: number;
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

export function uploadFingerprint(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

async function readRecord(key: string): Promise<ResumeRecord | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(key);
    request.onsuccess = () => resolve(request.result as ResumeRecord | undefined ?? null);
    request.onerror = () => resolve(null);
  });
}

async function writeRecord(record: ResumeRecord): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function listPendingUploads(): Promise<ResumeRecord[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as ResumeRecord[] | undefined ?? []);
    request.onerror = () => resolve([]);
  });
}

export async function forgetPendingUpload(key: string): Promise<void> {
  await deleteRecord(key);
}

async function deleteRecord(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export class UploadPausedError extends Error {
  override name = 'UploadPausedError';
  constructor() {
    super(tr("上传已暂停"));
  }
}

export interface UploadHandlers {
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  onSession?: (session: UploadSession) => void;
}

export interface UploadOutcome {
  nodeId: string;
  deduped: boolean;
  resumed: number;
}

/**
 * 分片上传：8MB/片、并发 3、断点续传。
 * 会话 id 与已完成分片存在 IndexedDB，刷新后重新选中同一文件即可继续。
 */
export async function uploadFile(
file: File,
parentId: string | null,
handlers: UploadHandlers = {},
concurrency = 3,
signal?: AbortSignal)
: Promise<UploadOutcome> {
  if (signal?.aborted) throw new UploadPausedError();
  const key = uploadFingerprint(file);

  let session: UploadSession | null = null;
  const resume = await readRecord(key);

  if (resume) {
    try {
      const existing = await api.getUpload(resume.uploadId);
      const canResume =
      existing.size === file.size &&
      existing.name === file.name && (
      existing.status === 'active' ||
      existing.status === 'assembling' && existing.received.length === existing.chunkCount);
      if (canResume) {
        session = existing;
      } else {
        await deleteRecord(key);
      }
    } catch {
      // 会话过期或已失效，重新建
      await deleteRecord(key);
    }
  }

  if (!session) {
    session = await api.createUpload({ name: file.name, size: file.size, parentId });
  }

  handlers.onSession?.(session);
  const current = session;

  const done = new Set<number>(current.received);
  const chunkSize = current.chunkSize;
  const totalBytes = file.size;
  const chunkBytes = (idx: number) => Math.min(chunkSize, file.size - idx * chunkSize);
  let uploadedBytes = [...done].reduce((sum, idx) => sum + chunkBytes(idx), 0);
  const resumedBytes = uploadedBytes;

  const persist = async (): Promise<void> => {
    await writeRecord({
      key,
      uploadId: current.id,
      chunkSize: current.chunkSize,
      chunkCount: current.chunkCount,
      name: file.name,
      size: file.size,
      received: done.size,
      updatedAt: Date.now()
    });
  };

  await persist();

  const missing: number[] = [];
  for (let idx = 0; idx < current.chunkCount; idx += 1) {
    if (!done.has(idx)) missing.push(idx);
  }

  handlers.onProgress?.(Math.min(uploadedBytes, totalBytes), totalBytes);

  const inFlight = new Map<number, number>();
  const reportProgress = () => {
    let bytes = uploadedBytes;
    for (const loaded of inFlight.values()) bytes += loaded;
    handlers.onProgress?.(Math.min(bytes, totalBytes), totalBytes);
  };

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const next = cursor;
      cursor += 1;
      const idx = missing[next];
      if (idx === undefined) return;
      if (signal?.aborted) throw new UploadPausedError();

      const start = idx * chunkSize;
      const end = Math.min(start + chunkSize, file.size);
      const blob = file.slice(start, end);
      try {
        await uploadChunkWithRetry(
          current.id,
          idx,
          blob,
          (loaded) => {
            inFlight.set(idx, Math.min(loaded, blob.size));
            reportProgress();
          },
          signal
        );
      } finally {
        inFlight.delete(idx);
      }

      done.add(idx);
      uploadedBytes += end - start;
      reportProgress();
      await persist();
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, missing.length || 1) }, () => worker()));

  // 网络抖动重试：简单的指数退避，避免一个分片失败就让整个文件从头传
  let result: Awaited<ReturnType<typeof api.completeUpload>>;
  try {
    result = await api.completeUpload(current.id, signal);
  } catch (err) {
    if (signal?.aborted) throw new UploadPausedError();
    throw err;
  }
  await deleteRecord(key);
  handlers.onProgress?.(totalBytes, totalBytes);

  return { nodeId: result.nodeId, deduped: result.deduped, resumed: resumedBytes };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function uploadChunkWithRetry(
uploadId: string,
idx: number,
blob: Blob,
onProgress?: (loaded: number) => void,
signal?: AbortSignal)
: Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal?.aborted) throw new UploadPausedError();
    try {
      await api.uploadChunk(uploadId, idx, blob, onProgress, signal);
      return;
    } catch (err) {
      if (signal?.aborted) throw new UploadPausedError();
      lastError = err;
      const status = err instanceof ApiError ? err.status : 0;
      const retryable =
      !(err instanceof ApiError) || status === 0 || status === 408 || status === 429 || status >= 500;
      if (!retryable || attempt === 2) throw err;
      await sleep(600 * (attempt + 1));
    }
  }
  throw lastError;
}