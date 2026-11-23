import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Me, type NodeDto, type Quota } from '../lib/api.js';
import { formatBytes, formatDate, uploadFile } from '../lib/upload.js';
import Preview from './Preview.js';

type TaskStatus = 'waiting' | 'uploading' | 'done' | 'error';

interface Task {
  key: string;
  name: string;
  size: number;
  sent: number;
  status: TaskStatus;
  message?: string;
  resumed?: number;
  deduped?: boolean;
}

interface QueueItem {
  file: File;
  taskKey: string;
}

export default function Files({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [items, setItems] = useState<NodeDto[] | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [preview, setPreview] = useState<NodeDto | null>(null);
  const [dragging, setDragging] = useState(false);

  const queueRef = useRef<QueueItem[]>([]);
  const runningRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api.listNodes(null);
      setItems(data.items);
      setQuota(data.quota);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onLogout();
        return;
      }
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }, [onLogout]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const updateTask = useCallback((key: string, patch: Partial<Task>) => {
    setTasks((prev) => prev.map((task) => (task.key === key ? { ...task, ...patch } : task)));
  }, []);

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;

    try {
      for (;;) {
        const item = queueRef.current.shift();
        if (!item) break;

        updateTask(item.taskKey, { status: 'uploading' });
        try {
          const result = await uploadFile(item.file, null, {
            onProgress: (sent) => updateTask(item.taskKey, { sent }),
          });
          updateTask(item.taskKey, {
            status: 'done',
            sent: item.file.size,
            resumed: result.resumed,
            deduped: result.deduped,
          });
          await refresh();
          window.setTimeout(() => {
            setTasks((prev) => prev.filter((task) => task.key !== item.taskKey));
          }, 6000);
        } catch (err) {
          updateTask(item.taskKey, {
            status: 'error',
            message: err instanceof Error ? err.message : '上传失败',
          });
        }
      }
    } finally {
      runningRef.current = false;
    }
  }, [refresh, updateTask]);

  const enqueue = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const created: Task[] = files.map((file) => ({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        size: file.size,
        sent: 0,
        status: 'waiting' as TaskStatus,
      }));
      setTasks((prev) => [...created, ...prev]);
      files.forEach((file, index) => {
        const task = created[index];
        if (task) queueRef.current.push({ file, taskKey: task.key });
      });
      void pump();
    },
    [pump],
  );

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    enqueue(Array.from(event.dataTransfer.files));
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    onLogout();
  };

  const usedPercent = quota ? Math.min(100, ((quota.usedBytes + quota.reservedBytes) / quota.quotaBytes) * 100) : 0;

  return (
    <div
      className="mx-auto flex min-h-full w-full max-w-4xl flex-col gap-6 px-5 py-8"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-slate-500">shiqu</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-white">石渠</h1>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>{me.email}</span>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-md border border-white/10 px-3 py-1 hover:bg-white/5"
          >
            退出
          </button>
        </div>
      </header>

      {quota && (
        <section className="rounded-xl border border-white/10 bg-ink-900/70 p-4">
          <div className="mb-2 flex items-baseline justify-between text-xs text-slate-400">
            <span>
              已用 {formatBytes(quota.usedBytes)}
              {quota.reservedBytes > 0 && `（上传中预留 ${formatBytes(quota.reservedBytes)}）`}
            </span>
            <span>{formatBytes(quota.quotaBytes)}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className={`h-full rounded-full ${usedPercent > 90 ? 'bg-rose-400' : 'bg-sky-500'}`}
              style={{ width: `${usedPercent}%` }}
            />
          </div>
        </section>
      )}

      <section
        className={`rounded-xl border border-dashed px-4 py-8 text-center transition ${
          dragging ? 'border-sky-400/70 bg-sky-500/5' : 'border-white/15 bg-ink-900/40'
        }`}
      >
        <p className="text-sm text-slate-300">把文件拖到这里，或</p>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="mt-2 rounded-lg bg-sky-500 px-4 py-1.5 text-sm font-medium text-slate-950 hover:bg-sky-400"
        >
          选择文件
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            enqueue(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
        <p className="mt-3 text-xs text-slate-500">8MB 分片、并发 3；刷新后重新选同一个文件会续传</p>
      </section>

      {tasks.length > 0 && (
        <section className="space-y-2">
          {tasks.map((task) => {
            const percent = task.size > 0 ? Math.min(100, (task.sent / task.size) * 100) : 0;
            return (
              <div key={task.key} className="rounded-lg border border-white/10 bg-ink-900/60 px-4 py-3">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="truncate text-slate-200">{task.name}</span>
                  <span
                    className={
                      task.status === 'error'
                        ? 'text-rose-300'
                        : task.status === 'done'
                          ? 'text-emerald-300'
                          : 'text-slate-400'
                    }
                  >
                    {task.status === 'error'
                      ? task.message
                      : task.status === 'done'
                        ? `完成${task.resumed ? ` · 续传 ${task.resumed} 片` : ''}${task.deduped ? ' · 秒传' : ''}`
                        : `${percent.toFixed(0)}% · ${formatBytes(task.sent)} / ${formatBytes(task.size)}`}
                  </span>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full ${task.status === 'error' ? 'bg-rose-400' : task.status === 'done' ? 'bg-emerald-400' : 'bg-sky-500'}`}
                    style={{ width: `${task.status === 'error' ? 100 : percent}%` }}
                  />
                </div>
              </div>
            );
          })}
        </section>
      )}

      <section className="flex-1">
        <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
          <span>{items ? `${items.length} 个文件` : '加载中…'}</span>
          {error && <span className="text-rose-300">{error}</span>}
        </div>

        {items && items.length === 0 && (
          <p className="rounded-xl border border-white/5 bg-ink-900/40 px-4 py-10 text-center text-sm text-slate-500">
            还没有文件。上传一个，然后试着拖动视频进度条。
          </p>
        )}

        {items && items.length > 0 && (
          <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 bg-ink-900/40">
            {items.map((node) => (
              <li key={node.id} className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.03]">
                <button
                  type="button"
                  onClick={() => setPreview(node)}
                  className="min-w-0 flex-1 truncate text-left text-sm text-slate-200 hover:text-sky-300"
                >
                  {node.name}
                </button>
                <span className="w-20 shrink-0 text-right font-mono text-xs text-slate-500">
                  {formatBytes(node.size)}
                </span>
                <span className="hidden w-36 shrink-0 text-right text-xs text-slate-500 sm:block">
                  {formatDate(node.updatedAt)}
                </span>
                <a
                  href={api.contentUrl(node, true)}
                  className="shrink-0 rounded-md border border-white/10 px-2 py-1 text-xs text-slate-300 hover:bg-white/5"
                >
                  下载
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="text-xs text-slate-500">
        阶段 A：内网直连，无 TLS。文件按 sha256 去重存放，同内容只占一份空间。
      </footer>

      {preview && <Preview node={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
