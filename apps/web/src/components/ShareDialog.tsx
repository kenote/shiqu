import { tr } from "../i18n/index.js";
import { useState } from 'react';
import { api, type NodeDto, type ShareItem } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import Modal from './Modal.js';

const EXPIRY_OPTIONS = [
{ label: tr("1 小时"), hours: 1 },
{ label: tr("1 天"), hours: 24 },
{ label: tr("7 天"), hours: 24 * 7 },
{ label: tr("30 天"), hours: 24 * 30 },
{ label: tr("永久"), hours: 0 }];


export function randomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function shareUrl(token: string): string {
  return `${window.location.origin}/s/${token}`;
}

export default function ShareDialog({ node, onClose }: {node: NodeDto;onClose: () => void;}) {
  const [hours, setHours] = useState(24 * 7);
  const [code, setCode] = useState('');
  const [maxDownloads, setMaxDownloads] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ShareItem | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const share = await api.createShare({
        nodeId: node.id,
        code: code.trim() || null,
        expiresInHours: hours > 0 ? hours : null,
        maxDownloads: maxDownloads.trim() ? Number(maxDownloads) : null
      });
      setCreated(share);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("创建失败"));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    const url = shareUrl(created.token);
    return (
      <Modal title={tr("分享已创建")} onClose={onClose}>
        <div className="space-y-3">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {node.name} · {node.isDir ? tr("文件夹") : formatBytes(node.size)}
          </p>

          <div className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 p-3">
            <p className="mb-1 text-[11px] text-slate-500">{tr("链接")}</p>
            <p className="break-all font-mono text-xs text-sky-600 dark:text-sky-300">{url}</p>
          </div>

          {code.trim() &&
          <div className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 p-3">
              <p className="mb-1 text-[11px] text-slate-500">{tr("提取码")}</p>
              <p className="font-mono text-lg tracking-[0.3em] text-slate-900 dark:text-slate-100">{code.trim().toUpperCase()}</p>
            </div>
          }

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void copy(url, 'url')}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
              
              {copied === 'url' ? tr("已复制") : tr("复制链接")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400">
              {tr("完成")}
            
            </button>
          </div>
        </div>
      </Modal>);

  }

  return (
    <Modal title={tr`分享「${node.name}」`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="text-xs text-slate-600 dark:text-slate-400">{tr("有效期")}</span>
          <select
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
            className="mt-1 w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500/60">
            
            {EXPIRY_OPTIONS.map((option) =>
            <option key={option.hours} value={option.hours}>
                {option.label}
              </option>
            )}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("提取码（可空）")}</span>
            <div className="mt-1 flex gap-1">
              <input
                value={code}
                maxLength={16}
                onChange={(event) => setCode(event.target.value)}
                placeholder={tr("留空则不需要")}
                className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500/60" />
              
              <button
                type="button"
                onClick={() => setCode(randomCode())}
                className="shrink-0 rounded-lg border border-slate-200 dark:border-white/10 px-2 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
                {tr("随机")}
              
              </button>
            </div>
          </label>

          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("下载次数（可空）")}</span>
            <input
              value={maxDownloads}
              inputMode="numeric"
              onChange={(event) => setMaxDownloads(event.target.value.replace(/\D/g, ''))}
              placeholder={tr("不限")}
              className="mt-1 w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500/60" />
            
          </label>
        </div>

        <p className="text-[11px] leading-relaxed text-slate-500">
          {tr("次数只统计完整下载；视频拖动、断点续传这类 Range 请求不计次。")}
        </p>

        {error && <p className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
            {tr("取消")}
          
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-60">
            
            {busy ? tr("创建中…") : tr("创建链接")}
          </button>
        </div>
      </form>
    </Modal>);

}