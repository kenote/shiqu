import { tr } from "../i18n/index.js";
import { useCallback, useEffect, useState } from 'react';
import { api, type NodeDto } from '../lib/api.js';
import Modal from './Modal.js';

/**
 * 移动目标选择器：从一个起点逐级浏览目录，只能选目录。
 */
export default function FolderPicker({
  startAt,
  excludeId,
  onPick,
  onClose,
  rootLabel = tr("根目录")






}: {startAt: string | null;excludeId: string;onPick: (parentId: string | null) => void;onClose: () => void;rootLabel?: string;}) {
  const [stack, setStack] = useState<NodeDto[]>([]);
  const [folders, setFolders] = useState<NodeDto[]>([]);
  const [loading, setLoading] = useState(false);
  const here = stack.length > 0 ? stack[stack.length - 1]?.id ?? null : startAt;

  const load = useCallback(async (parentId: string | null) => {
    setLoading(true);
    try {
      const data = await api.listNodes(parentId);
      setFolders(data.items.filter((item) => item.isDir && item.id !== excludeId));
    } finally {
      setLoading(false);
    }
  }, [excludeId]);

  useEffect(() => {
    void load(here);
  }, [here, load]);

  const goBack = () => setStack((prev) => prev.slice(0, -1));
  const goRoot = () => setStack([]);

  return (
    <Modal title={tr("移动到…")} onClose={onClose}>
      <div className="mb-3 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
        <button
          type="button"
          onClick={goRoot}
          className="rounded-md border border-slate-200 dark:border-white/10 px-2 py-1 hover:bg-slate-900/5 dark:hover:bg-white/5">
          
          {rootLabel}
        </button>
        {stack.length > 0 &&
        <>
            <button
            type="button"
            onClick={goBack}
            className="rounded-md border border-slate-200 dark:border-white/10 px-2 py-1 hover:bg-slate-900/5 dark:hover:bg-white/5">
              {tr("返回上层")}
            
          </button>
            <span className="truncate text-slate-500">
              / {stack.map((node) => node.name).join(' / ')}
            </span>
          </>
        }
      </div>

      <div className="max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-white/10">
        {loading && <p className="px-3 py-4 text-xs text-slate-500">{tr("加载中…")}</p>}
        {!loading && folders.length === 0 &&
        <p className="px-3 py-4 text-xs text-slate-500">{tr("这个目录下没有子目录")}</p>
        }
        {folders.map((folder) =>
        <button
          key={folder.id}
          type="button"
          onClick={() => setStack((prev) => [...prev, folder])}
          className="flex w-full items-center justify-between border-b border-slate-200/70 dark:border-white/5 px-3 py-2 text-left text-sm text-slate-800 dark:text-slate-200 last:border-0 hover:bg-slate-900/5 dark:hover:bg-white/5">
          
            <span className="truncate">{folder.name}</span>
            <span className="text-xs text-slate-500">{tr("进入 ›")}</span>
          </button>
        )}
      </div>

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
          {tr("取消")}
        
        </button>
        <button
          type="button"
          onClick={() => onPick(here)}
          className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400">
          {tr("移到这里")}
        
        </button>
      </div>
    </Modal>);

}