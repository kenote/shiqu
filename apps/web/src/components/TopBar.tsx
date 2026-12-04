import { tr } from "../i18n/index.js";
import type { Ancestor } from '../lib/api.js';
import { GridIcon, ListIcon, SearchIcon, UploadIcon, FolderIcon } from './icons.js';

export default function TopBar({
  ancestors,
  onNavigate,
  search,
  onSearch,
  mode,
  onMode,
  onUpload,
  onNewFolder,
  showActions,
  view,
  privateRootId












}: {ancestors: Ancestor[];onNavigate: (id: string | null) => void;search: string;onSearch: (value: string) => void;mode: 'list' | 'grid';onMode: (mode: 'list' | 'grid') => void;onUpload: () => void;onNewFolder: () => void;showActions: boolean;view: 'files' | 'private' | 'trash' | 'shares' | 'downloads' | 'settings' | 'audit';privateRootId?: string | null;}) {
  const trail =
  view === 'private' && privateRootId ?
  ancestors.filter((node) => node.id !== privateRootId).slice(1) :
  ancestors.slice(1);
  const toggle = (active: boolean) =>
  `rounded-md p-1.5 transition ${active ? 'bg-slate-900/10 dark:bg-white/10 text-slate-900 dark:text-slate-100' : 'text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5 hover:text-slate-700 dark:text-slate-300'}`;

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 dark:border-white/10 px-4">
      <div className="flex min-w-0 flex-1 items-center gap-1 text-sm">
        {view === 'private' ?
        <button
          type="button"
          onClick={() => onNavigate(privateRootId ?? null)}
          className="shrink-0 rounded px-1.5 py-1 text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
            {tr("私密文件")}
          
        </button> :
        view === 'trash' ?
        <span className="px-1.5 py-1 text-slate-800 dark:text-slate-200">{tr("回收站")}</span> :
        view === 'shares' ?
        <span className="px-1.5 py-1 text-slate-800 dark:text-slate-200">{tr("分享")}</span> :
        view === 'downloads' ?
        <span className="px-1.5 py-1 text-slate-800 dark:text-slate-200">{tr("离线下载")}</span> :
        view === 'settings' ?
        <span className="px-1.5 py-1 text-slate-800 dark:text-slate-200">{tr("设置")}</span> :
        view === 'audit' ?
        <span className="px-1.5 py-1 text-slate-800 dark:text-slate-200">{tr("用户活动日志")}</span> :

        <button
          type="button"
          onClick={() => onNavigate(null)}
          className="shrink-0 rounded px-1.5 py-1 text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
            {tr("全部文件")}
          
        </button>
        }
        {(view === 'files' || view === 'private') &&
        trail.map((node, index) => {
          const isLast = index === trail.length - 1;
          return (
            <span key={node.id} className="flex min-w-0 items-center gap-1">
              <span className="shrink-0 text-slate-700">/</span>
              <button
                type="button"
                onClick={() => onNavigate(node.id)}
                className={`max-w-[10rem] truncate rounded px-1.5 py-1 ${
                isLast ? 'text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-900/5 dark:hover:bg-white/5 hover:text-slate-800 dark:text-slate-200'}`
                }>
                
                {node.name}
              </button>
            </span>);

        })}
      </div>

      {showActions &&
      <>
          <label className="relative hidden items-center lg:flex">
            <span className="pointer-events-none absolute left-2.5 text-slate-500">
              <SearchIcon width={15} height={15} />
            </span>
            <input
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={tr("在当前目录搜索")}
            className="w-48 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 py-1.5 pl-8 pr-3 text-xs text-slate-800 dark:text-slate-200 outline-none placeholder:text-slate-400 dark:text-slate-600 focus:border-sky-500/60" />
          
          </label>

          <div className="hidden items-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 p-0.5 sm:flex">
            <button type="button" onClick={() => onMode('list')} className={toggle(mode === 'list')} title={tr("列表")}>
              <ListIcon width={15} height={15} />
            </button>
            <button type="button" onClick={() => onMode('grid')} className={toggle(mode === 'grid')} title={tr("网格")}>
              <GridIcon width={15} height={15} />
            </button>
          </div>

          <button
          type="button"
          onClick={onNewFolder}
          className="hidden items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/5 sm:flex">
          
            <FolderIcon width={15} height={15} />
            {tr("新建文件夹")}
          </button>
          <button
          type="button"
          onClick={onUpload}
          className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400">
          
            <UploadIcon width={15} height={15} />
            {tr("上传")}
          </button>
        </>
      }
    </header>);

}