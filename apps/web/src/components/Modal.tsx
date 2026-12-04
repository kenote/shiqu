import { tr } from "../i18n/index.js";
import type { ReactNode } from 'react';

export default function Modal({
  title,
  children,
  onClose,
  width = 'max-w-md'





}: {title: string;children: ReactNode;onClose: () => void;width?: string;}) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}>
      
      <div
        className={`w-full ${width} overflow-hidden rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-ink-900 shadow-2xl`}
        onClick={(event) => event.stopPropagation()}>
        
        <header className="flex items-center justify-between border-b border-slate-200 dark:border-white/10 px-4 py-3">
          <h2 className="text-sm font-medium text-slate-800 dark:text-slate-200">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-900/5 dark:hover:bg-white/5">
            {tr("关闭")}
          
          </button>
        </header>
        <div className="px-4 py-4">{children}</div>
      </div>
    </div>);

}