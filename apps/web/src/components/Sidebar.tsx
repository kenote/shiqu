import { tr } from "../i18n/index.js";
import type { Me, Quota } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import { ActivityIcon, DownloadIcon, FolderIcon, LockIcon, LogoutIcon, SettingsIcon, ShareIcon, TrashIcon } from './icons.js';
import LanguageSwitcher from './LanguageSwitcher.js';
import Logo from './Logo.js';
import ThemeSwitcher from './ThemeSwitcher.js';

export type SidebarView = 'files' | 'private' | 'trash' | 'shares' | 'downloads' | 'settings' | 'audit';

export default function Sidebar({
  me,
  quota,
  view,
  onView,
  onLogout






}: {me: Me;quota: Quota | null;view: SidebarView;onView: (view: SidebarView) => void;onLogout: () => void;}) {
  const percent = quota ?
  Math.min(100, (quota.usedBytes + quota.reservedBytes) / quota.quotaBytes * 100) :
  0;

  const item = (active: boolean) =>
  `flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
  active ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-900/5 dark:hover:bg-white/5 hover:text-slate-800 dark:text-slate-200'}`;


  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 dark:border-white/10 bg-white/80 dark:bg-ink-900/60 md:flex">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <Logo size={32} />
        <div>
          <p className="text-sm font-semibold tracking-wide text-slate-900 dark:text-white">{tr("石渠")}</p>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-500">shiqu</p>
        </div>
      </div>

      <nav className="flex flex-col gap-1 px-3">
        <button type="button" onClick={() => onView('files')} className={item(view === 'files')}>
          <FolderIcon />
          {tr("全部文件")}
        </button>
        <button type="button" onClick={() => onView('private')} className={item(view === 'private')}>
          <LockIcon />
          {tr("私密文件")}
        </button>
        <button type="button" onClick={() => onView('trash')} className={item(view === 'trash')}>
          <TrashIcon />
          {tr("回收站")}
        </button>
        <button type="button" onClick={() => onView('shares')} className={item(view === 'shares')}>
          <ShareIcon />
          {tr("分享")}
        </button>
        <button type="button" onClick={() => onView('downloads')} className={item(view === 'downloads')}>
          <DownloadIcon />
          {tr("离线下载")}
        </button>
        {me.isOwner &&
        <button type="button" onClick={() => onView('audit')} className={item(view === 'audit')}>
            <ActivityIcon />
            {tr("活动日志")}
          </button>
        }
        <button type="button" onClick={() => onView('settings')} className={item(view === 'settings')}>
          <SettingsIcon />
          {tr("设置")}
        </button>
      </nav>

      <div className="mt-auto border-t border-slate-200 p-3 dark:border-white/10">
        <div className="mb-2 flex flex-wrap items-center justify-center gap-1.5">
          <ThemeSwitcher compact />
          <LanguageSwitcher compact />
        </div>
        {quota &&
        <div className="mb-3 px-2">
            <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-slate-500">
              <span>{tr("已用")} {formatBytes(quota.usedBytes + quota.reservedBytes)}</span>
              <span>{formatBytes(quota.quotaBytes)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-900/10 dark:bg-white/10">
              <div
              className={`h-full rounded-full ${percent > 90 ? 'bg-rose-400' : 'bg-sky-500'}`}
              style={{ width: `${percent}%` }} />
            
            </div>
          </div>
        }
        <div className="flex items-center gap-2 rounded-lg px-2 py-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-900/10 dark:bg-white/10 text-xs text-slate-700 dark:text-slate-300">
            {me.email.slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-slate-600 dark:text-slate-400">{me.email}</span>
          <button
            type="button"
            onClick={onLogout}
            title={tr("退出登录")}
            className="rounded p-1 text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5 hover:text-slate-700 dark:text-slate-300">
            
            <LogoutIcon width={16} height={16} />
          </button>
        </div>
      </div>
    </aside>);

}