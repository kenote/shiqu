import { useCallback, useEffect, useMemo, useState } from 'react';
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
  queued: 'text-slate-600 dark:text-slate-400',
  running: 'text-sky-600 dark:text-sky-300',
  paused: 'text-amber-600 dark:text-amber-300',
  importing: 'text-violet-600 dark:text-violet-300',
  done: 'text-emerald-600 dark:text-emerald-300',
  failed: 'text-rose-600 dark:text-rose-300',
  canceled: 'text-slate-500',
};

const VIDEO_SITES =
  /(^|\.)(youtube\.com|youtu\.be|bilibili\.com|b23\.tv|vimeo\.com|twitter\.com|x\.com|tiktok\.com|twitch\.tv|dailymotion\.com|nicovideo\.jp)$/i;

const QUALITY_OPTIONS = [
  { value: '1080', label: '1080p（推荐）' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
  { value: 'best', label: '最高画质' },
];

function isVideoSite(source: string): boolean {
  try {
    return VIDEO_SITES.test(new URL(source).hostname);
  } catch {
    return false;
  }
}

const ACTIVE_STATUSES: DownloadTask['status'][] = ['queued', 'running', 'paused', 'importing'];

function isActive(task: DownloadTask): boolean {
  return ACTIVE_STATUSES.includes(task.status);
}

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
  const [filter, setFilter] = useState<'active' | 'done'>('active');
  const [source, setSource] = useState('');
  const [quality, setQuality] = useState('1080');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      await api.createDownload(value, null, isVideoSite(value) ? quality : null);
      setSource('');
      setFilter('active');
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

  const activeCount = useMemo(() => (tasks ?? []).filter(isActive).length, [tasks]);
  const doneCount = useMemo(() => (tasks ?? []).filter((task) => !isActive(task)).length, [tasks]);
  const visible = (tasks ?? []).filter((task) => (filter === 'active' ? isActive(task) : !isActive(task)));

  return (
    <div className="flex h-full flex-col">
      <form onSubmit={submit} className="border-b border-slate-200 dark:border-white/10 px-6 py-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          {isVideoSite(source) && (
            <select
              value={quality}
              onChange={(event) => setQuality(event.target.value)}
              className="shrink-0 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500/60"
            >
              {QUALITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          <input
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder="磁力链接 / http(s) 直链 / 视频站链接"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none placeholder:text-slate-400 dark:text-slate-600 focus:border-sky-500/60"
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
          磁力 / BT / 直链走 aria2，视频站走 yt-dlp（ffmpeg 合流）。下完自动导入到「全部文件」，不做种。
        </p>
        {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>}
      </form>

      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-white/10 px-6 py-2 text-xs">
        <button
          type="button"
          onClick={() => setFilter('active')}
          className={`rounded-md px-3 py-1 transition ${
            filter === 'active' ? 'bg-slate-900/10 dark:bg-white/10 text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:text-slate-200'
          }`}
        >
          进行中
          <span className="ml-1.5 text-[10px] text-slate-500">{activeCount}</span>
        </button>
        <button
          type="button"
          onClick={() => setFilter('done')}
          className={`rounded-md px-3 py-1 transition ${
            filter === 'done' ? 'bg-slate-900/10 dark:bg-white/10 text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:text-slate-200'
          }`}
        >
          已完成
          <span className="ml-1.5 text-[10px] text-slate-500">{doneCount}</span>
        </button>
      </div>

      <div className="flex-1 overflow-auto px-6 py-3">
        {tasks === null && <p className="py-8 text-center text-sm text-slate-500">加载中…</p>}

        {tasks !== null && visible.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-20 text-center">
            <DownloadIcon width={34} height={34} className="text-slate-700" />
            <p className="text-sm text-slate-500">
              {filter === 'active' ? '没有进行中的任务。' : '还没有已完成的任务。'}
            </p>
          </div>
        )}

        {visible.map((task) => {
          const percent = Math.min(100, Math.round(task.progress * 100));
          const waitingMetadata =
            task.kind === 'magnet' &&
            task.status === 'running' &&
            task.totalBytes === null &&
            task.doneBytes === 0;
          return (
            <div key={task.id} className="mb-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white/80 dark:bg-ink-900/50 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-slate-800 dark:text-slate-200">
                    {task.source.startsWith('magnet:') ? '磁力任务' : task.source}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    <span className={STATUS_CLASS[task.status]}>
                      {waitingMetadata ? '获取磁力元数据' : STATUS_TEXT[task.status]}
                    </span>
                    {task.status === 'running' && (
                      <>
                        {waitingMetadata ? (
                          <>
                            {' · '}正在从 DHT / Tracker 寻找节点
                            {task.connections > 0 ? `（已连接 ${task.connections}）` : ''}
                            {task.seeders > 0 ? ` · ${task.seeders} 个做种` : ''}
                          </>
                        ) : (
                          <>
                            {' · '}
                            {formatBytes(task.doneBytes)}
                            {task.totalBytes ? ` / ${formatBytes(task.totalBytes)}` : ''}
                            {' · '}
                            {formatSpeed(task.speedBps)}
                            {task.connections > 0 ? ` · ${task.connections} 节点` : ''}
                            {task.seeders > 0 ? ` · ${task.seeders} 做种` : ''}
                            {' · ETA '}
                            {formatEta(task.etaSeconds)}
                          </>
                        )}
                      </>
                    )}
                    {task.status === 'done' && ` · ${formatBytes(task.doneBytes)}`}
                    {task.quality && ` · ${task.quality === 'best' ? '最高画质' : `${task.quality}p`}`}
                    {task.error && ` · ${task.error}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {isActive(task) && (
                    <>
                      {task.status === 'paused' && task.engine === 'aria2' && (
                        <button
                          type="button"
                          onClick={() => void act(() => api.resumeDownload(task.id))}
                          className="rounded border border-slate-200 dark:border-white/10 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
                        >
                          继续
                        </button>
                      )}
                      {task.status === 'running' && task.engine === 'aria2' && (
                        <button
                          type="button"
                          onClick={() => void act(() => api.pauseDownload(task.id))}
                          className="rounded border border-slate-200 dark:border-white/10 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
                        >
                          暂停
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void act(() => api.cancelDownload(task.id))}
                        className="rounded border border-amber-500/30 px-2 py-0.5 text-[11px] text-amber-600 dark:text-amber-300 hover:bg-amber-500/10"
                      >
                        取消
                      </button>
                    </>
                  )}
                  {!isActive(task) && (
                    <button
                      type="button"
                      onClick={() => void act(() => api.deleteDownload(task.id))}
                      className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-900/10 dark:bg-white/10">
                <div
                  className={`h-full ${
                    task.status === 'failed'
                      ? 'bg-rose-400'
                      : task.status === 'done'
                        ? 'bg-emerald-400'
                        : task.status === 'paused' || task.status === 'canceled'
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
