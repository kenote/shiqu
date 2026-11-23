import type { Me, Quota } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import { CloudIcon, LogoutIcon, ShareIcon, TrashIcon, FolderIcon, DownloadIcon } from './icons.js';

export type SidebarView = 'files' | 'trash';

export default function Sidebar({
  me,
  quota,
  view,
  onView,
  onLogout,
}: {
  me: Me;
  quota: Quota | null;
  view: SidebarView;
  onView: (view: SidebarView) => void;
  onLogout: () => void;
}) {
  const percent = quota
    ? Math.min(100, ((quota.usedBytes + quota.reservedBytes) / quota.quotaBytes) * 100)
    : 0;

  const item = (active: boolean) =>
    `flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
      active ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
    }`;

  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-white/10 bg-ink-900/60 md:flex">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500 text-slate-950">
          <CloudIcon width={18} height={18} />
        </span>
        <div>
          <p className="text-sm font-semibold tracking-wide text-white">石渠</p>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-500">shiqu</p>
        </div>
      </div>

      <nav className="flex flex-col gap-1 px-3">
        <button type="button" onClick={() => onView('files')} className={item(view === 'files')}>
          <FolderIcon />
          全部文件
        </button>
        <button type="button" onClick={() => onView('trash')} className={item(view === 'trash')}>
          <TrashIcon />
          回收站
        </button>
        <button
          type="button"
          disabled
          title="M2b：分享链接"
          className="flex w-full cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-600"
        >
          <ShareIcon />
          分享
          <span className="ml-auto rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-500">待做</span>
        </button>
        <button
          type="button"
          disabled
          title="M4：离线下载"
          className="flex w-full cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-600"
        >
          <DownloadIcon />
          离线下载
          <span className="ml-auto rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-500">待做</span>
        </button>
      </nav>

      <div className="mt-auto border-t border-white/10 p-3">
        {quota && (
          <div className="mb-3 px-2">
            <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-slate-500">
              <span>已用 {formatBytes(quota.usedBytes + quota.reservedBytes)}</span>
              <span>{formatBytes(quota.quotaBytes)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full ${percent > 90 ? 'bg-rose-400' : 'bg-sky-500'}`}
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        )}
        <div className="flex items-center gap-2 rounded-lg px-2 py-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs text-slate-300">
            {me.email.slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-slate-400">{me.email}</span>
          <button
            type="button"
            onClick={onLogout}
            title="退出登录"
            className="rounded p-1 text-slate-500 hover:bg-white/5 hover:text-slate-300"
          >
            <LogoutIcon width={16} height={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
