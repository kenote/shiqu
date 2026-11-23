import { useEffect, useState } from 'react';
import type { HealthReport } from '@shiqu/shared';

type Loadable =
  | { state: 'loading' }
  | { state: 'ok'; data: HealthReport }
  | { state: 'error'; message: string };

const STATUS_TEXT: Record<HealthReport['status'], string> = {
  ok: '正常',
  degraded: '警告',
  down: '异常',
};

const STATUS_CLASS: Record<HealthReport['status'], string> = {
  ok: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  degraded: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  down: 'bg-rose-500/15 text-rose-300 ring-rose-500/30',
};

const MILESTONES = [
  { id: 'M0', label: '骨架 · 迁移 · 自检', done: true },
  { id: 'M1', label: '上传下载 · Range/206', done: false },
  { id: 'M2', label: '目录树 · 回收站 · 配额', done: false },
  { id: 'M3', label: 'WebDAV', done: false },
  { id: 'M4', label: '离线下载（aria2）', done: false },
  { id: 'M5', label: '视频站 · 缩略图', done: false },
  { id: 'M6', label: '限速 · 审计 · 备份', done: false },
] as const;

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function Row({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-white/5 py-2.5 last:border-0">
      <span className="text-sm text-slate-400">{label}</span>
      <span className="flex items-center gap-2">
        {ok !== undefined && (
          <span
            className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-rose-400'}`}
            aria-hidden
          />
        )}
        <span className="font-mono text-sm text-slate-200">{value}</span>
      </span>
    </div>
  );
}

export default function App() {
  const [health, setHealth] = useState<Loadable>({ state: 'loading' });

  useEffect(() => {
    let alive = true;

    const load = async () => {
      try {
        const response = await fetch('/healthz', { headers: { accept: 'application/json' } });
        const data = (await response.json()) as HealthReport;
        if (alive) setHealth({ state: 'ok', data });
      } catch (error) {
        if (alive) setHealth({ state: 'error', message: (error as Error).message });
      }
    };

    void load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const report = health.state === 'ok' ? health.data : null;
  const status = report?.status;

  return (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-8 px-6 py-12">
      <header className="flex items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-slate-500">shiqu</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-tight text-white">石渠</h1>
          <p className="mt-2 text-sm text-slate-400">
            个人云盘 · 内容寻址存储 · WebDAV · 离线下载
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${
            status ? STATUS_CLASS[status] : 'bg-slate-500/15 text-slate-300 ring-slate-500/30'
          }`}
        >
          {status ? STATUS_TEXT[status] : health.state === 'error' ? '离线' : '连接中'}
        </span>
      </header>

      <section className="rounded-xl border border-white/10 bg-ink-900/80 p-5">
        <h2 className="mb-1 text-sm font-medium text-slate-300">系统自检</h2>
        <p className="mb-3 text-xs text-slate-500">
          {health.state === 'error'
            ? `无法连接后端：${health.message}`
            : report
              ? `版本 ${report.version} · 已运行 ${report.uptimeSeconds}s`
              : '正在读取 /healthz …'}
        </p>

        <Row
          label="Postgres"
          value={report ? (report.checks.db.ok ? `OK ${report.checks.db.latencyMs ?? 0}ms` : (report.checks.db.detail ?? '失败')) : '—'}
          ok={report?.checks.db.ok}
        />
        <Row
          label="存储卷"
          value={report ? (report.checks.storage.ok ? '可写' : (report.checks.storage.detail ?? '不可写')) : '—'}
          ok={report?.checks.storage.ok}
        />
        <Row
          label="可用空间"
          value={report?.checks.storage.freeBytes !== undefined ? formatBytes(report.checks.storage.freeBytes) : '—'}
        />
        <Row
          label="磁盘水位"
          value={report?.checks.storage.usedPercent !== undefined ? `${report.checks.storage.usedPercent}%` : '—'}
        />
      </section>

      <section>
        <h2 className="mb-3 text-sm font-medium text-slate-300">里程碑</h2>
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {MILESTONES.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-3 rounded-lg border border-white/5 bg-ink-900/50 px-4 py-3"
            >
              <span
                className={`h-2 w-2 rounded-full ${item.done ? 'bg-emerald-400' : 'bg-slate-600'}`}
                aria-hidden
              />
              <span className="font-mono text-xs text-slate-500">{item.id}</span>
              <span className={`text-sm ${item.done ? 'text-slate-200' : 'text-slate-400'}`}>
                {item.label}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <footer className="mt-auto border-t border-white/5 pt-4 text-xs text-slate-500">
        阶段 A：内网直连，未启用 TLS 与反向代理。文件本体不入库，只存内容寻址的 blob。
      </footer>
    </div>
  );
}
