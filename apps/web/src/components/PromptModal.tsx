import { tr } from "../i18n/index.js";
import { useState } from 'react';
import Modal from './Modal.js';

export default function PromptModal({
  title,
  label,
  initial = '',
  submitText = tr("确定"),
  placeholder,
  onSubmit,
  onClose








}: {title: string;label: string;initial?: string;submitText?: string;placeholder?: string;onSubmit: (value: string) => Promise<void> | void;onClose: () => void;}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("操作失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className="text-xs text-slate-600 dark:text-slate-400">{label}</span>
          <input
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(event) => setValue(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-sky-500/60" />
          
        </label>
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
            
            {busy ? tr("处理中…") : submitText}
          </button>
        </div>
      </form>
    </Modal>);

}