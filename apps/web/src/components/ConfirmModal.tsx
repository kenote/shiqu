import { tr } from "../i18n/index.js";
import { useState } from 'react';
import Modal from './Modal.js';

/**
 * 自定义确认框，替代浏览器原生的 window.confirm。
 * onConfirm 抛错时留在弹窗里显示错误，不关闭。
 */
export default function ConfirmModal({
  title,
  message,
  confirmText = tr("确定"),
  cancelText = tr("取消"),
  tone = 'danger',
  onConfirm,
  onClose








}: {title: string;message: React.ReactNode;confirmText?: string;cancelText?: string;tone?: 'danger' | 'warning';onConfirm: () => Promise<void> | void;onClose: () => void;}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("操作失败"));
    } finally {
      setBusy(false);
    }
  };

  const confirmClass =
  tone === 'warning' ?
  'bg-amber-500 text-slate-950 hover:bg-amber-400' :
  'bg-rose-500 text-white hover:bg-rose-400';

  return (
    <Modal title={title} onClose={busy ? () => {} : onClose}>
      <div className="space-y-4">
        <div className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{message}</div>
        {error && <p className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
            
            {cancelText}
          </button>
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className={`rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-60 ${confirmClass}`}>
            
            {busy ? tr("处理中…") : confirmText}
          </button>
        </div>
      </div>
    </Modal>);

}