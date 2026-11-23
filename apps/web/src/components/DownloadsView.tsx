import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type DownloadTask } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import { DownloadIcon } from './icons.js';

const STATUS_TEXT: Record<DownloadTask['status'], string> = {
  queued: '排队中',
  running: '下载中',
  paused: '已暂停',
  importing: '导入中',
  done: '已完成',
  failed: '失败',
  canceled: '已取消',
};

const STATUS_CLASS: Record<DownloadTask['status'], string> = {
  queued: 'text-slate-400',
  running: 'text-sky-300',
  paused: 'text-amber-300',
  importing: 'text-violet-300',
  done: 'text-emerald-300',
  failed: 'text-rose-300',
  canceled: 'text-slate-500',
};

function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond <= 0) return '—';
  return `${formatBytes(bytesPerSecond)}/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分`;
  return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
}

export default function DownloadsView() {
  const [tasks, setTasks] = useState<DownloadTask[] | null>(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sourceRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api.listDownloads();
      setTasks(data.items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }, []);

  useEffect(() => {
    void refresh();

    // SSE：任务进度由服务端推送，不用轮询
    const events = new EventSource('/api/v1/tasks/stream');
    const onTasks = (event: MessageEvent<string>) => {
      try {
        setTasks(JSON.parse(event.data) as DownloadTask[]);
      } catch {
        // 忽略坏消息
      }
    };
    events.addEventListener('tasks', onTasks as EventListener);
    return () => {
      events.removeEventListener('tasks', onTasks as EventListener);
      events.close();
    };
  }, [refresh]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = source.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      await api.createDownload(value);
      setSource('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <form onSubmit={submit} className="border-b border-white/10 px-6 py-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            ref={sourceRef}
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder="磁力链接 / http(s) 直链"
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-ink-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-500/60"
          />
          <button
            type="submit"
            disabled={busy || !source.trim()}
            className="shrink-0 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            {busy ? '提交中…' : '开始下载'}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          支持磁力 / BT / http(s) 直链；YouTube / B站 等视频站会自动走 yt-dlp（ffmpeg 合流）。
          下完自动导入到「全部文件」，不做种；内网地址会被拒绝。
        </p>
        {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}
      </form>

      <div className="flex-1 overflow-auto px-6 py-3">
        {tasks === null && <p className="py-8 text-center text-sm text-slate-500">加载中…</p>}

        {tasks?.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-20 text-center">
            <DownloadIcon width={34} height={34} className="text-slate-700" />
            <p className="text-sm text-slate-500">还没有下载任务。粘一个磁力链接试试。</p>
          </div>
        )}

        {tasks?.map((task) => {
          const percent = Math.min(100, Math.round(task.progress * 100));
          return (
            <div key={task.id} className="mb-2 rounded-xl border border-white/10 bg-ink-900/50 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-slate-200">
                    {task.source.startsWith('magnet:') ? '磁力任务' : task.source}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    <span className={STATUS_CLASS[task.status]}>{STATUS_TEXT[task.status]}</span>
                    {task.status === 'running' && (
                      <>
                        {' · '}
                        {formatBytes(task.doneBytes)}
                        {task.totalBytes ? ` / ${formatBytes(task.totalBytes)}` : ''}
                        {' · '}
                        {formatSpeed(task.speedBps)}
                        {' · ETA '}
                        {formatEta(task.etaSeconds)}
                      </>
                    )}
                    {task.status === 'done' && ` · ${formatBytes(task.doneBytes)}`}
                    {task.error && ` · ${task.error}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {task.status === 'running' && task.engine === 'aria2' && (
                    <button
                      type="button"
                      onClick={() => void act(() => api.pauseDownload(task.id))}
                      className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      暂停
                    </button>
                  )}
                  {task.status === 'paused' && task.engine === 'aria2' && (
                    <button
                      type="button"
                      onClick={() => void act(() => api.resumeDownload(task.id))}
                      className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      继续
                    </button>
                  )}
                  {(task.status === 'running' || task.status === 'paused' || task.status === 'queued') && (
                    <button
                      type="button"
                      onClick={() => void act(() => api.cancelDownload(task.id))}
                      className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/10"
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full ${
                    task.status === 'failed'
                      ? 'bg-rose-400'
                      : task.status === 'done'
                        ? 'bg-emerald-400'
                        : task.status === 'paused'
                          ? 'bg-amber-400'
                          : 'bg-sky-500'
                  }`}
                  style={{ width: `${task.status === 'done' ? 100 : percent}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
