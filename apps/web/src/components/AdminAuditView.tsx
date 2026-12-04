import { tr } from '../i18n/index.js';
import { useCallback, useEffect, useState } from 'react';
import { api, type AdminAuditItem, type AdminUser, type Me } from '../lib/api.js';
import { ACTION_LABELS } from '../lib/audit-labels.js';
import { formatDate } from '../lib/upload.js';
import Modal from './Modal.js';

export default function AdminAuditView({ me }: { me: Me }) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [audit, setAudit] = useState<AdminAuditItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [query, setQuery] = useState('');
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupUser, setCleanupUser] = useState('');
  const [cleanupAction, setCleanupAction] = useState('');
  const [cleanupBefore, setCleanupBefore] = useState('');
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);

  const load = useCallback(
    async (offset: number, append: boolean) => {
      setBusy(true);
      setMessage(null);
      try {
        const result = await api.adminAudit({
          limit: 50,
          offset,
          userId: userId || undefined,
          action: action || undefined,
          q: query.trim() || undefined,
        });
        setAudit((current) => (append ? [...(current ?? []), ...result.items] : result.items));
        setTotal(result.total);
      } catch (err) {
        setMessage(err instanceof Error ? err.message : tr('读取活动日志失败'));
      } finally {
        setBusy(false);
      }
    },
    [action, query, userId],
  );

  useEffect(() => {
    if (!me.isOwner) return;
    void api
      .adminListUsers()
      .then((result) => setUsers(result.items))
      .catch(() => setUsers([]));
    void load(0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.isOwner]);

  const openCleanup = () => {
    setCleanupUser(userId);
    setCleanupAction(action);
    setCleanupBefore('');
    setCleanupError(null);
    setCleanupOpen(true);
  };

  const cleanupLogs = async () => {
    setCleanupBusy(true);
    setCleanupError(null);
    try {
      let before: string | undefined;
      if (cleanupBefore) {
        const parsed = new Date(cleanupBefore);
        if (Number.isNaN(parsed.getTime())) {
          setCleanupError(tr('截止时间格式不正确'));
          return;
        }
        before = parsed.toISOString();
      }
      const result = await api.adminAuditDelete({
        userId: cleanupUser || undefined,
        action: cleanupAction || undefined,
        before,
      });
      setCleanupOpen(false);
      await load(0, false);
      setMessage(
        result.deleted > 0
          ? tr`已清理 ${result.deleted} 条活动日志`
          : tr('没有匹配的日志'),
      );
    } catch (err) {
      setCleanupError(err instanceof Error ? err.message : tr('清理日志失败'));
    } finally {
      setCleanupBusy(false);
    }
  };

  if (!me.isOwner) {
    return <div className="p-6 text-sm text-slate-500">{tr('仅系统所有者可见')}</div>;
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5">
      <div className="rounded-xl border border-slate-200 bg-white/80 p-5 dark:border-white/10 dark:bg-ink-900/50">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{tr('用户活动日志')}</h2>
        <p className="mt-1 text-[11px] text-slate-500">
          {tr('仅系统所有者可见。按时间倒序记录登录、上传、下载、文件操作、分享和管理操作。')}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">
            <span className="shrink-0 text-[11px] text-slate-500">{tr('用户')}</span>
            <select
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
              className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
            >
              <option value="">{tr('全部用户')}</option>
              {users?.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.email}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="shrink-0 text-[11px] text-slate-500">{tr('操作')}</span>
            <select
              value={action}
              onChange={(event) => setAction(event.target.value)}
              className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
            >
              <option value="">{tr('全部操作')}</option>
              {Object.entries(ACTION_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-[10rem] flex-1 items-center gap-1.5">
            <span className="shrink-0 text-[11px] text-slate-500">{tr('搜索')}</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void load(0, false);
              }}
              placeholder={tr('邮箱或文件名')}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void load(0, false)}
            className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            {tr('筛选')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void load(0, false)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
          >
            {busy ? tr('刷新中…') : tr('刷新')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={openCleanup}
            className="rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
          >
            {tr('清理日志')}
          </button>
        </div>

        {message && <p className="mt-2 text-[11px] text-rose-600 dark:text-rose-300">{message}</p>}

        <div className="mt-3 overflow-x-auto">
          {audit === null ? (
            <p className="py-3 text-[11px] text-slate-500">{tr('加载中…')}</p>
          ) : audit.length === 0 ? (
            <p className="py-3 text-[11px] text-slate-500">{tr('没有活动记录')}</p>
          ) : (
            <table className="w-full min-w-[720px] text-left text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-white/10">
                  <th className="py-1.5 pr-3 font-normal">{tr('时间')}</th>
                  <th className="py-1.5 pr-3 font-normal">{tr('用户')}</th>
                  <th className="py-1.5 pr-3 font-normal">{tr('操作')}</th>
                  <th className="py-1.5 pr-3 font-normal">{tr('目标')}</th>
                  <th className="py-1.5 pr-3 font-normal">{tr('来源')}</th>
                  <th className="py-1.5 font-normal">IP</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((item) => (
                  <tr
                    key={item.id}
                    className="border-b border-slate-200/70 last:border-0 dark:border-white/5"
                  >
                    <td className="whitespace-nowrap py-1.5 pr-3 font-mono text-slate-500">
                      {formatDate(item.at)}
                    </td>
                    <td className="max-w-[12rem] truncate py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                      {item.email ?? tr('（已删除用户）')}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                      {ACTION_LABELS[item.action] ?? item.action}
                    </td>
                    <td className="max-w-[16rem] truncate py-1.5 pr-3 text-slate-500">
                      {item.target ?? ''}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-500">{item.scope ?? ''}</td>
                    <td className="py-1.5 font-mono text-slate-500">{item.ip ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>{tr`共 ${total} 条`}</span>
          {audit !== null && audit.length < total && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void load(audit.length, true)}
              className="rounded-lg border border-slate-200 px-3 py-1 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
            >
              {tr('加载更多')}
            </button>
          )}
        </div>
      </div>

      {cleanupOpen && (
        <Modal
          title={tr('清理活动日志')}
          onClose={() => {
            if (!cleanupBusy) setCleanupOpen(false);
          }}
          width="max-w-lg"
        >
          <div className="space-y-3">
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
              {tr('清理不可恢复。所有条件均可留空；留空时清空全部日志。清理动作本身会保留一条审计记录。')}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] text-slate-500">{tr('用户')}</span>
                <select
                  value={cleanupUser}
                  onChange={(event) => setCleanupUser(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
                >
                  <option value="">{tr('全部用户')}</option>
                  {users?.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.email}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-[11px] text-slate-500">{tr('操作')}</span>
                <select
                  value={cleanupAction}
                  onChange={(event) => setCleanupAction(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
                >
                  <option value="">{tr('全部操作')}</option>
                  {Object.entries(ACTION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr('截止时间（删除此时间之前的日志）')}</span>
              <input
                type="datetime-local"
                value={cleanupBefore}
                onChange={(event) => setCleanupBefore(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
              />
            </label>
            {cleanupError && (
              <p className="text-[11px] text-rose-600 dark:text-rose-300">{cleanupError}</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={cleanupBusy}
                onClick={() => setCleanupOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={cleanupBusy}
                onClick={() => void cleanupLogs()}
                className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-400 disabled:opacity-50"
              >
                {cleanupBusy ? tr('清理中…') : tr('确认清理')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
