import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type ListResponse,
  type Me,
  type NodeDto,
  type TrashItem,
} from '../lib/api.js';
import { formatBytes, formatDate, uploadFile } from '../lib/upload.js';
import FolderPicker from './FolderPicker.js';
import Modal from './Modal.js';
import Preview from './Preview.js';
import PromptModal from './PromptModal.js';

type TaskStatus = 'waiting' | 'uploading' | 'done' | 'error';
type View = 'files' | 'trash';

interface Task {
  key: string;
  name: string;
  size: number;
  sent: number;
  status: TaskStatus;
  message?: string;
  resumed?: number;
  deduped?: boolean;
}

interface QueueItem {
  file: File;
  taskKey: string;
}

type ModalState =
  | { kind: 'newFolder' }
  | { kind: 'rename'; node: NodeDto }
  | { kind: 'move'; node: NodeDto }
  | { kind: 'delete'; node: NodeDto }
  | { kind: 'restore'; item: TrashItem }
  | { kind: 'purge'; item: TrashItem };

export default function Files({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [view, setView] = useState<View>('files');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [data, setData] = useState<ListResponse | null>(null);
  const [trash, setTrash] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [preview, setPreview] = useState<NodeDto | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [dragging, setDragging] = useState(false);

  const queueRef = useRef<QueueItem[]>([]);
  const runningRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      if (view === 'files') {
        setData(await api.listNodes(folderId));
      } else {
        setTrash((await api.listTrash()).items);
      }
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onLogout();
        return;
      }
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }, [folderId, onLogout, view]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const updateTask = useCallback((key: string, patch: Partial<Task>) => {
    setTasks((prev) => prev.map((task) => (task.key === key ? { ...task, ...patch } : task)));
  }, []);

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      for (;;) {
        const item = queueRef.current.shift();
        if (!item) break;
        updateTask(item.taskKey, { status: 'uploading' });
        try {
          const result = await uploadFile(item.file, folderId, {
            onProgress: (sent) => updateTask(item.taskKey, { sent }),
          });
          updateTask(item.taskKey, {
            status: 'done',
            sent: item.file.size,
            resumed: result.resumed,
            deduped: result.deduped,
          });
          await refresh();
          window.setTimeout(() => {
            setTasks((prev) => prev.filter((task) => task.key !== item.taskKey));
          }, 6000);
        } catch (err) {
          updateTask(item.taskKey, {
            status: 'error',
            message: err instanceof Error ? err.message : '上传失败',
          });
        }
      }
    } finally {
      runningRef.current = false;
    }
  }, [folderId, refresh, updateTask]);

  const enqueue = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const created: Task[] = files.map((file) => ({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        size: file.size,
        sent: 0,
        status: 'waiting' as TaskStatus,
      }));
      setTasks((prev) => [...created, ...prev]);
      files.forEach((file, index) => {
        const task = created[index];
        if (task) queueRef.current.push({ file, taskKey: task.key });
      });
      void pump();
    },
    [pump],
  );

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refresh();
      setModal(null);
    } catch (err) {
      throw err instanceof Error ? err : new Error('操作失败');
    }
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    onLogout();
  };

  const usedPercent = data
    ? Math.min(100, ((data.quota.usedBytes + data.quota.reservedBytes) / data.quota.quotaBytes) * 100)
    : 0;

  const ancestors = data?.ancestors ?? [];

  return (
    <div
      className="mx-auto flex min-h-full w-full max-w-4xl flex-col gap-5 px-5 py-8"
      onDragOver={(event) => {
        if (view !== 'files') return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (view !== 'files') return;
        event.preventDefault();
        setDragging(false);
        enqueue(Array.from(event.dataTransfer.files));
      }}
    >
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-slate-500">shiqu</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-white">石渠</h1>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>{me.email}</span>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-md border border-white/10 px-3 py-1 hover:bg-white/5"
          >
            退出
          </button>
        </div>
      </header>

      {data && (
        <section className="rounded-xl border border-white/10 bg-ink-900/70 p-4">
          <div className="mb-2 flex items-baseline justify-between text-xs text-slate-400">
            <span>
              已用 {formatBytes(data.quota.usedBytes)}
              {data.quota.reservedBytes > 0 && `（上传中预留 ${formatBytes(data.quota.reservedBytes)}）`}
            </span>
            <span>{formatBytes(data.quota.quotaBytes)}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className={`h-full rounded-full ${usedPercent > 90 ? 'bg-rose-400' : 'bg-sky-500'}`}
              style={{ width: `${usedPercent}%` }}
            />
          </div>
        </section>
      )}

      <nav className="flex items-center gap-1 text-sm">
        <button
          type="button"
          onClick={() => {
            setView('files');
            setFolderId(null);
          }}
          className={`rounded px-2 py-1 hover:bg-white/5 ${view === 'files' && folderId === null ? 'text-white' : 'text-slate-400'}`}
        >
          全部文件
        </button>
        <span className="text-slate-700">/</span>
        <button
          type="button"
          onClick={() => setView('trash')}
          className={`rounded px-2 py-1 hover:bg-white/5 ${view === 'trash' ? 'text-white' : 'text-slate-400'}`}
        >
          回收站
        </button>
        {view === 'files' && ancestors.slice(1).length > 0 && (
          <>
            <span className="text-slate-700">·</span>
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {ancestors.slice(1).map((node, index) => {
                const isLast = index === ancestors.slice(1).length - 1;
                return (
                  <span key={node.id} className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setFolderId(node.id)}
                      className={isLast ? 'text-slate-200' : 'text-slate-400 hover:text-slate-200'}
                    >
                      {node.name}
                    </button>
                    {!isLast && <span className="text-slate-700">/</span>}
                  </span>
                );
              })}
            </div>
          </>
        )}
      </nav>

      {view === 'files' && (
        <>
          <section
            className={`rounded-xl border border-dashed px-4 py-6 text-center transition ${
              dragging ? 'border-sky-400/70 bg-sky-500/5' : 'border-white/15 bg-ink-900/40'
            }`}
          >
            <p className="text-sm text-slate-300">把文件拖到这里，或</p>
            <div className="mt-2 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-lg bg-sky-500 px-4 py-1.5 text-sm font-medium text-slate-950 hover:bg-sky-400"
              >
                选择文件
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: 'newFolder' })}
                className="rounded-lg border border-white/15 px-4 py-1.5 text-sm text-slate-200 hover:bg-white/5"
              >
                新建文件夹
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                enqueue(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />
            <p className="mt-3 text-xs text-slate-500">
              8MB 分片、并发 3；刷新后重新选同一个文件会续传
            </p>
          </section>

          {tasks.length > 0 && (
            <section className="space-y-2">
              {tasks.map((task) => {
                const percent = task.size > 0 ? Math.min(100, (task.sent / task.size) * 100) : 0;
                return (
                  <div key={task.key} className="rounded-lg border border-white/10 bg-ink-900/60 px-4 py-3">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="truncate text-slate-200">{task.name}</span>
                      <span
                        className={
                          task.status === 'error'
                            ? 'text-rose-300'
                            : task.status === 'done'
                              ? 'text-emerald-300'
                              : 'text-slate-400'
                        }
                      >
                        {task.status === 'error'
                          ? task.message
                          : task.status === 'done'
                            ? `完成${task.resumed ? ` · 续传 ${task.resumed} 片` : ''}${task.deduped ? ' · 秒传' : ''}`
                            : `${percent.toFixed(0)}% · ${formatBytes(task.sent)} / ${formatBytes(task.size)}`}
                      </span>
                    </div>
                    <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full ${
                          task.status === 'error'
                            ? 'bg-rose-400'
                            : task.status === 'done'
                              ? 'bg-emerald-400'
                              : 'bg-sky-500'
                        }`}
                        style={{ width: `${task.status === 'error' ? 100 : percent}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </section>
          )}
        </>
      )}

      <section className="flex-1">
        {error && <p className="mb-2 text-xs text-rose-300">{error}</p>}

        {view === 'files' && data && data.items.length === 0 && (
          <p className="rounded-xl border border-white/5 bg-ink-900/40 px-4 py-10 text-center text-sm text-slate-500">
            这个目录还是空的。
          </p>
        )}

        {view === 'files' && data && data.items.length > 0 && (
          <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 bg-ink-900/40">
            {data.items.map((node) => (
              <li key={node.id} className="group flex items-center gap-2 px-4 py-2.5 hover:bg-white/[0.03]">
                <button
                  type="button"
                  onClick={() => (node.isDir ? setFolderId(node.id) : setPreview(node))}
                  className="min-w-0 flex-1 truncate text-left text-sm text-slate-200 hover:text-sky-300"
                >
                  {node.isDir ? '📁 ' : '📄 '}
                  {node.name}
                </button>
                <span className="w-20 shrink-0 text-right font-mono text-xs text-slate-500">
                  {node.isDir ? '—' : formatBytes(node.size)}
                </span>
                <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                  {!node.isDir && (
                    <a
                      href={api.contentUrl(node, true)}
                      className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      下载
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setModal({ kind: 'rename', node })}
                    className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                  >
                    改名
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal({ kind: 'move', node })}
                    className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                  >
                    移动
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal({ kind: 'delete', node })}
                    className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/10"
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {view === 'trash' && trash && (
          <>
            {trash.length === 0 ? (
              <p className="rounded-xl border border-white/5 bg-ink-900/40 px-4 py-10 text-center text-sm text-slate-500">
                回收站是空的。
              </p>
            ) : (
              <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 bg-ink-900/40">
                {trash.map((item) => (
                  <li key={item.id} className="flex items-center gap-2 px-4 py-2.5 hover:bg-white/[0.03]">
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-300">
                      {item.isDir ? '📁 ' : '📄 '}
                      {item.name}
                    </span>
                    <span className="hidden w-40 shrink-0 text-right text-[11px] text-slate-500 sm:block">
                      {formatDate(item.trashedAt)}
                    </span>
                    <span className="w-20 shrink-0 text-right font-mono text-xs text-slate-500">
                      {formatBytes(item.totalSize)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setModal({ kind: 'restore', item })}
                      className="rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      还原
                    </button>
                    <button
                      type="button"
                      onClick={() => setModal({ kind: 'purge', item })}
                      className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/10"
                    >
                      彻底删除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <footer className="text-xs text-slate-500">
        阶段 A：内网直连，无 TLS。删除进回收站，彻底删除才回收空间。
      </footer>

      {preview && <Preview node={preview} onClose={() => setPreview(null)} />}

      {modal?.kind === 'newFolder' && (
        <PromptModal
          title="新建文件夹"
          label="名称"
          placeholder="例如 照片/2026"
          submitText="创建"
          onSubmit={(name) => act(() => api.createFolder(name, folderId))}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'rename' && (
        <PromptModal
          title="重命名"
          label="新名称"
          initial={modal.node.name}
          submitText="保存"
          onSubmit={(name) => act(() => api.renameNode(modal.node.id, name))}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'move' && (
        <FolderPicker
          startAt={null}
          excludeId={modal.node.id}
          onPick={(target) => void act(() => api.moveNode(modal.node.id, target)).catch(() => {})}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'delete' && (
        <Modal title="移到回收站" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-300">
            「{modal.node.name}」{modal.node.isDir ? '及其全部内容' : ''}将移到回收站，之后可以还原。
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void act(() => api.removeNode(modal.node.id)).catch(() => {})}
              className="rounded-md bg-rose-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-rose-400"
            >
              移到回收站
            </button>
          </div>
        </Modal>
      )}

      {modal?.kind === 'restore' && (
        <Modal title="还原" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-300">把「{modal.item.name}」还原到原来的位置？</p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() =>
                void act(() => api.restoreNode(modal.item.id)).catch((err: Error) => setError(err.message))
              }
              className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400"
            >
              还原
            </button>
          </div>
          {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}
        </Modal>
      )}

      {modal?.kind === 'purge' && (
        <Modal title="彻底删除" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-300">
            「{modal.item.name}」将被永久删除，{formatBytes(modal.item.totalSize)} 空间会被释放，无法恢复。
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void act(() => api.purgeNode(modal.item.id)).catch(() => {})}
              className="rounded-md bg-rose-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-rose-400"
            >
              永久删除
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
