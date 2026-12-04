import { tr } from "../i18n/index.js";
import { useCallback, useEffect, useState } from 'react';
import { api, type ShareItem } from '../lib/api.js';
import { formatBytes, formatDate } from '../lib/upload.js';
import { ShareIcon } from './icons.js';

function expiryText(share: ShareItem): string {
  if (!share.expiresAt) return tr("永久");
  const date = new Date(share.expiresAt);
  if (date.getTime() <= Date.now()) return tr("已过期");
  return formatDate(share.expiresAt);
}

export default function SharesView() {
  const [items, setItems] = useState<ShareItem[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const data = await api.listShares();
    setItems(data.items);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const copy = async (share: ShareItem) => {
    await navigator.clipboard.writeText(`${window.location.origin}/s/${share.token}`);
    setCopied(share.id);
    window.setTimeout(() => setCopied(null), 1500);
  };

  if (items === null) {
    return <p className="px-4 py-10 text-center text-sm text-slate-500">{tr("加载中…")}</p>;
  }

  if (items.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 py-20 text-center">
        <ShareIcon width={34} height={34} className="text-slate-700" />
        <p className="text-sm text-slate-500">{tr("还没有分享。右键文件 → 分享。")}</p>
      </div>);

  }

  return (
    <div className="px-4 py-2">
      <div className="flex items-center gap-3 border-b border-slate-200/70 dark:border-white/5 px-2 py-1.5 text-[11px] text-slate-500">
        <span className="flex-1">{tr("文件")}</span>
        <span className="hidden w-36 text-right sm:block">{tr("有效期至")}</span>
        <span className="w-24 text-right">{tr("下载")}</span>
        <span className="w-28" />
      </div>
      {items.map((share) =>
      <div key={share.id} className="group flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.04]">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-slate-800 dark:text-slate-200">{share.nodeName}</span>
            <span className="block text-[11px] text-slate-500">
              {share.nodeIsDir ? tr("文件夹") : formatBytes(share.nodeSize)}
              {share.hasCode ? tr(" · 有提取码") : ''}
            </span>
          </span>
          <span className="hidden w-36 shrink-0 text-right text-[11px] text-slate-500 sm:block">
            {expiryText(share)}
          </span>
          <span className="w-24 shrink-0 text-right font-mono text-[11px] text-slate-500">
            {share.downloadCount}
            {share.maxDownloads === null ? tr(" / 不限") : ` / ${share.maxDownloads}`}
          </span>
          <span className="flex w-28 shrink-0 justify-end gap-1">
            <button
            type="button"
            onClick={() => void copy(share)}
            className="rounded border border-slate-200 dark:border-white/10 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
            
              {copied === share.id ? tr("已复制") : tr("复制")}
            </button>
            <button
            type="button"
            onClick={() => void api.revokeShare(share.id).then(refresh)}
            className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10">
              {tr("撤销")}
            
          </button>
          </span>
        </div>
      )}
    </div>);

}