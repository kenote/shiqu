import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type ListResponse,
  type Me,
  type NodeDto,
  type Quota,
  type PrivateStatus,
  type TrashItem,
} from '../lib/api.js';
import {
  formatBytes,
  formatDate,
  forgetPendingUpload,
  listPendingUploads,
  UploadPausedError,
  uploadFile,
  uploadFingerprint,
  type ResumeRecord,
} from '../lib/upload.js';
import ConfirmModal from './ConfirmModal.js';
import ContextMenu, { type MenuItem } from './ContextMenu.js';
import FileBrowser from './FileBrowser.js';
import FolderPicker from './FolderPicker.js';
import Modal from './Modal.js';
import Preview from './Preview.js';
import PromptModal from './PromptModal.js';
import Sidebar, { type SidebarView } from './Sidebar.js';
import DownloadsView from './DownloadsView.js';
import SettingsView from './SettingsView.js';
import ShareDialog from './ShareDialog.js';
import SharesView from './SharesView.js';
import TopBar from './TopBar.js';
import { DownloadIcon, FolderIcon, LockIcon, MenuIcon, TrashIcon } from './icons.js';

type TaskStatus = 'waiting' | 'uploading' | 'paused' | 'done' | 'error';

interface Task {
  key: string;
  name: string;
  size: number;
  sent: number;
  status: TaskStatus;
  message?: string;
  uploadId?: string;
  speedBps?: number;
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
  | { kind: 'purge'; item: TrashItem }
  | { kind: 'share'; node: NodeDto }
  | { kind: 'batchMove' }
  | { kind: 'batchDelete' };

interface MenuState {
  x: number;
  y: number;
  node?: NodeDto;
  trashItem?: TrashItem;
}

const VIEW_MODE_KEY = 'shiqu:view-mode';

export default function Files({
  me,
  onLogout,
  onMeChange,
}: {
  me: Me;
  onLogout: () => void;
  onMeChange: (me: Me) => void;
}) {
  const [view, setView] = useState<SidebarView>('files');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [privateRootId, setPrivateRootId] = useState<string | null>(null);
  const [privateStatus, setPrivateStatus] = useState<PrivateStatus | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  // 用 text + CSS 掩码代替 password 输入框，避免浏览器密码管理器把已保存的密码预填成一个点
  const [maskUnlockPin] = useState(
    () =>
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('-webkit-text-security', 'disc'),
  );
  const privateLocked = Boolean(privateStatus?.hasPassword && !privateStatus.unlocked);
  const [data, setData] = useState<ListResponse | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [trash, setTrash] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [pendingUploads, setPendingUploads] = useState<ResumeRecord[]>([]);
  const [preview, setPreview] = useState<NodeDto | null>(null);
  const [extracting, setExtracting] = useState<{ name: string } | null>(null);
  const [extractMsg, setExtractMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [trashClearOpen, setTrashClearOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [trashMsg, setTrashMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<'list' | 'grid'>(() => {
    const stored = localStorage.getItem(VIEW_MODE_KEY);
    return stored === 'grid' ? 'grid' : 'list';
  });

  const queueRef = useRef<QueueItem[]>([]);
  const runningRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resumeInputRef = useRef<HTMLInputElement>(null);
  const filesByTaskRef = useRef(new Map<string, File>());
  const speedsRef = useRef(
    new Map<
      string,
      { samples: Array<{ t: number; bytes: number }>; speed: number; lastRender: number }
    >(),
  );
  const controllersRef = useRef(new Map<string, AbortController>());
  const deletedTasksRef = useRef(new Set<string>());

  useEffect(() => {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    let alive = true;
    api
      .privateStatus()
      .then((status) => {
        if (!alive) return;
        // 页面重新加载后默认在「全部文件」，把上一次会话遗留的解锁状态清掉
        if (status.hasPassword && status.unlocked) {
          void api.lockPrivate().catch(() => {});
          setPrivateStatus({ ...status, unlocked: false, expiresAt: null });
          return;
        }
        setPrivateStatus(status);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const refreshPendingUploads = useCallback(async () => {
    const records = await listPendingUploads();
    const active: ResumeRecord[] = [];
    for (const record of records) {
      try {
        const upload = await api.getUpload(record.uploadId);
        if (
          (upload.status === 'active' || upload.status === 'assembling') &&
          upload.size === record.size &&
          upload.name === record.name
        ) {
          active.push({ ...record, received: upload.received.length, chunkCount: upload.chunkCount });
        } else {
          await forgetPendingUpload(record.key);
        }
      } catch (err) {
        // 只有明确失效/过期才丢弃；网络抖动/5xx 保留记录，等恢复后还能续传
        if (err instanceof ApiError && [400, 401, 404].includes(err.status)) {
          await forgetPendingUpload(record.key);
        } else {
          active.push(record);
        }
      }
    }
    setPendingUploads(active);
  }, []);

  useEffect(() => {
    void refreshPendingUploads();
  }, [refreshPendingUploads]);

  const refresh = useCallback(async () => {
    try {
      if (view === 'private' && privateLocked) {
        setData(null);
        return;
      }
      if (view === 'files') {
        const result = await api.listNodes(folderId);
        setData(result);
        setQuota(result.quota);
      } else if (view === 'private') {
        if (!folderId) return;
        const result = await api.listNodes(folderId);
        setData(result);
        setQuota(result.quota);
      } else {
        setTrash((await api.listTrash()).items);
        // 回收站清空/彻底删除不看目录列表，单独刷新侧栏配额
        const storage = await api.storageOverview();
        setQuota({
          quotaBytes: storage.quotaBytes,
          usedBytes: storage.usedBytes,
          reservedBytes: storage.reservedBytes,
        });
      }
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onLogout();
        return;
      }
      if (err instanceof ApiError && err.status === 423) {
        setError(null);
        setData(null);
        setPrivateStatus({ hasPassword: true, unlocked: false, expiresAt: null });
        setView('private');
        setFolderId(null);
        return;
      }
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }, [folderId, onLogout, privateLocked, view]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 第一次进「私密文件」时懒创建根目录
  useEffect(() => {
    if (view !== 'private' || privateRootId || !privateStatus?.unlocked) return;
    let alive = true;
    api
      .privateRoot()
      .then((root) => {
        if (!alive) return;
        setPrivateRootId(root.id);
        setFolderId(root.id);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 423) {
          setPrivateStatus({ hasPassword: true, unlocked: false, expiresAt: null });
          setView('private');
          setData(null);
          setFolderId(null);
          return;
        }
        setError(err instanceof Error ? err.message : '读取私密文件失败');
      });
    return () => {
      alive = false;
    };
  }, [view, privateRootId, privateStatus?.unlocked]);

  useEffect(() => {
    setSearch('');
    setSelected(new Set());
  }, [folderId, view]);

  const updateTask = useCallback((key: string, patch: Partial<Task>) => {
    setTasks((prev) => prev.map((task) => (task.key === key ? { ...task, ...patch } : task)));
  }, []);

  const trackProgress = useCallback(
    (key: string, sent: number) => {
      const now = performance.now();
      const entry = speedsRef.current.get(key) ?? { samples: [], speed: 0, lastRender: 0 };
      entry.samples.push({ t: now, bytes: sent });
      entry.samples = entry.samples.filter((sample) => now - sample.t <= 3000);
      const first = entry.samples[0];
      if (first && now - first.t >= 500) {
        const instant = (sent - first.bytes) / ((now - first.t) / 1000);
        entry.speed = entry.speed > 0 ? entry.speed * 0.6 + instant * 0.4 : instant;
      }
      speedsRef.current.set(key, entry);
      // 上传进度事件很密，UI 最多 6-7 次/秒刷新
      if (now - entry.lastRender >= 150) {
        entry.lastRender = now;
        updateTask(key, { sent, speedBps: Math.max(0, entry.speed) });
      }
    },
    [updateTask],
  );

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      for (;;) {
        const item = queueRef.current.shift();
        if (!item) break;
        if (deletedTasksRef.current.has(item.taskKey)) continue;
        const controller = new AbortController();
        controllersRef.current.set(item.taskKey, controller);
        updateTask(item.taskKey, { status: 'uploading', message: undefined });
        try {
          const result = await uploadFile(
            item.file,
            folderId,
            {
              onProgress: (sent) => trackProgress(item.taskKey, sent),
              onSession: (session) => updateTask(item.taskKey, { uploadId: session.id }),
            },
            3,
            controller.signal,
          );
          // 旧任务被暂停/删除后，新的同名任务可能已经启动，别覆盖新状态
          if (controllersRef.current.get(item.taskKey) !== controller) continue;
          controllersRef.current.delete(item.taskKey);
          filesByTaskRef.current.delete(item.taskKey);
          updateTask(item.taskKey, {
            status: 'done',
            sent: item.file.size,
            speedBps: 0,
            resumed: result.resumed,
            deduped: result.deduped,
          });
          await refresh();
          void refreshPendingUploads();
          window.setTimeout(() => {
            setTasks((prev) => prev.filter((task) => task.key !== item.taskKey));
          }, 6000);
        } catch (err) {
          if (controllersRef.current.get(item.taskKey) !== controller) continue;
          controllersRef.current.delete(item.taskKey);
          if (deletedTasksRef.current.has(item.taskKey)) {
            deletedTasksRef.current.delete(item.taskKey);
            continue;
          }
          if (err instanceof UploadPausedError) {
            updateTask(item.taskKey, { status: 'paused', speedBps: 0 });
            continue;
          }
          updateTask(item.taskKey, {
            status: 'error',
            speedBps: 0,
            message: err instanceof Error ? err.message : '上传失败',
          });
          void refreshPendingUploads();
        }
      }
    } finally {
      runningRef.current = false;
    }
  }, [folderId, refresh, refreshPendingUploads, trackProgress, updateTask]);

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
      setPendingUploads((prev) =>
        prev.filter((item) => !files.some((file) => uploadFingerprint(file) === item.key)),
      );
      files.forEach((file, index) => {
        const task = created[index];
        if (task) {
          filesByTaskRef.current.set(task.key, file);
          queueRef.current.push({ file, taskKey: task.key });
        }
      });
      void pump();
    },
    [pump],
  );

  const pauseTask = (task: Task) => {
    controllersRef.current.get(task.key)?.abort();
    controllersRef.current.delete(task.key);
    queueRef.current = queueRef.current.filter((item) => item.taskKey !== task.key);
    speedsRef.current.delete(task.key);
    updateTask(task.key, { status: 'paused', speedBps: 0 });
  };

  const resumeTask = (task: Task) => {
    const file = filesByTaskRef.current.get(task.key);
    if (!file) return;
    setPendingUploads((prev) => prev.filter((item) => item.key !== uploadFingerprint(file)));
    speedsRef.current.delete(task.key);
    updateTask(task.key, { status: 'waiting', message: undefined, sent: 0, speedBps: 0 });
    queueRef.current.push({ file, taskKey: task.key });
    void pump();
  };

  const deleteTask = (task: Task) => {
    deletedTasksRef.current.add(task.key);
    controllersRef.current.get(task.key)?.abort();
    controllersRef.current.delete(task.key);
    queueRef.current = queueRef.current.filter((item) => item.taskKey !== task.key);
    const file = filesByTaskRef.current.get(task.key);
    filesByTaskRef.current.delete(task.key);
    speedsRef.current.delete(task.key);
    if (file) {
      const key = uploadFingerprint(file);
      void forgetPendingUpload(key);
      setPendingUploads((prev) => prev.filter((item) => item.key !== key));
    }
    if (task.uploadId) void api.abortUpload(task.uploadId).catch(() => {});
    setTasks((prev) => prev.filter((item) => item.key !== task.key));
  };

  const resumeFiles = (files: File[]) => {
    const matched = files.filter((file) =>
      pendingUploads.some((item) => item.key === uploadFingerprint(file)),
    );
    if (matched.length === 0) {
      setError('没有找到对应的未完成上传：请选择原文件（文件名、大小、修改时间需一致）');
      return;
    }
    setError(null);
    setPendingUploads((prev) =>
      prev.filter((item) => !matched.some((file) => uploadFingerprint(file) === item.key)),
    );
    enqueue(matched);
  };

  const act = async (fn: () => Promise<unknown>) => {
    await fn();
    await refresh();
    setModal(null);
  };

  const submitUnlock = async (event: React.FormEvent) => {
    event.preventDefault();
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const result = await api.unlockPrivate(unlockPin);
      setPrivateStatus({ hasPassword: result.hasPassword, unlocked: true, expiresAt: result.expiresAt });
      setUnlockOpen(false);
      setUnlockPin('');
      setView('private');
      setFolderId(privateRootId);
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : '解锁失败');
    } finally {
      setUnlockBusy(false);
    }
  };

  const lockPrivate = async () => {
    await api.lockPrivate().catch(() => {});
    setPrivateStatus({ hasPassword: true, unlocked: false, expiresAt: null });
    setView('private');
    setFolderId(null);
    setData(null);
    setSelected(new Set());
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    onLogout();
  };

  const enterPrivate = async () => {
    setMobileMenuOpen(false);
    // 先切到私密标签；锁定时默认展示加密空态和解锁按钮
    setView('private');
    setFolderId(null);
    setData(null);
    setPrivateStatus(null);
    try {
      const status = await api.privateStatus();
      setPrivateStatus(status);
      if (status.hasPassword && !status.unlocked) return;
      setFolderId(privateRootId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取私密文件状态失败');
    }
  };

  const goView = (next: SidebarView) => {
    if (next === 'private') {
      void enterPrivate();
      return;
    }
    // 离开私密目录立即上锁，不等 30 分钟过期
    if (view === 'private' && privateStatus?.hasPassword && privateStatus.unlocked) {
      void api.lockPrivate().catch(() => {});
      setPrivateStatus({ ...privateStatus, unlocked: false, expiresAt: null });
    }
    setView(next);
    if (next === 'files') setFolderId(null);
    if (next === 'trash') setSelected(new Set());
    setMobileMenuOpen(false);
  };

  const viewLabels: Record<SidebarView, string> = {
    files: '全部文件',
    private: '私密文件',
    trash: '回收站',
    shares: '分享',
    downloads: '离线下载',
    settings: '设置',
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openNode = (node: NodeDto) => {
    if (node.isDir) {
      setFolderId(node.id);
      return;
    }
    setPreview(node);
  };

  const filtered = (data?.items ?? []).filter((node) =>
    search ? node.name.toLowerCase().includes(search.toLowerCase()) : true,
  );

  const trashBytes = (trash ?? []).reduce((sum, item) => sum + item.totalSize, 0);

  const extractArchive = async (node: NodeDto) => {
    setExtracting({ name: node.name });
    setExtractMsg(null);
    try {
      const result = await api.extractNode(node.id, folderId ?? null);
      await refresh();
      setExtractMsg({
        ok: true,
        text:
          `已解压 ${result.fileCount} 个文件（${formatBytes(result.totalBytes)}）` +
          (result.skipped ? `，跳过 ${result.skipped} 个不安全条目` : ''),
      });
    } catch (err) {
      setExtractMsg({ ok: false, text: err instanceof Error ? err.message : '解压失败' });
    } finally {
      setExtracting(null);
      window.setTimeout(() => setExtractMsg(null), 8000);
    }
  };

  const moveIntoPrivate = async (node: NodeDto) => {
    try {
      const root = await api.privateRoot();
      setPrivateRootId(root.id);
      await api.moveNode(node.id, root.id);
      await refresh();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移入私密文件失败');
    }
  };

  const moveOutOfPrivate = async (node: NodeDto) => {
    try {
      await api.moveNode(node.id, null);
      await refresh();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移出私密文件失败');
    }
  };

  const fileMenu = (node: NodeDto): MenuItem[] => {
    const items: MenuItem[] = [];
    if (node.isDir) items.push({ label: '打开', onSelect: () => openNode(node) });
    else {
      items.push({ label: '预览', onSelect: () => setPreview(node) });
      items.push({
        label: '下载',
        onSelect: () => {
          window.location.href = api.contentUrl(node, true);
        },
      });
    }
    items.push({
      label: '打包下载（zip）',
      onSelect: () => {
        window.location.href = api.archiveUrl([node.id]);
      },
    });
    if (!node.isDir && (node.mime === 'application/zip' || /\.zip$/i.test(node.name))) {
      items.push({ label: '解压到当前文件夹', onSelect: () => void extractArchive(node) });
    }
    if (view !== 'private') {
      items.push({ label: '分享', onSelect: () => setModal({ kind: 'share', node }) });
      items.push({ label: '移入私密文件', onSelect: () => void moveIntoPrivate(node) });
    } else {
      items.push({ label: '移出私密文件', onSelect: () => void moveOutOfPrivate(node) });
    }
    items.push({ label: '重命名', onSelect: () => setModal({ kind: 'rename', node }) });
    items.push({ label: '移动到…', onSelect: () => setModal({ kind: 'move', node }) });
    items.push({ label: '移到回收站', danger: true, onSelect: () => setModal({ kind: 'delete', node }) });
    return items;
  };

  const trashMenu = (item: TrashItem): MenuItem[] => [
    { label: '还原', onSelect: () => setModal({ kind: 'restore', item }) },
    { label: '彻底删除', danger: true, onSelect: () => setModal({ kind: 'purge', item }) },
  ];

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 dark:bg-ink-950">
      <Sidebar
        me={me}
        quota={quota}
        view={view}
        onView={goView}
        onLogout={() => void logout()}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex h-12 items-center justify-between border-b border-slate-200 dark:border-white/10 px-4 md:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">石渠</span>
            <span className="truncate text-[11px] text-slate-500">{viewLabels[view]}</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            aria-label="菜单"
            className="rounded-md p-1.5 text-slate-600 hover:bg-slate-900/5 dark:text-slate-300 dark:hover:bg-white/10"
          >
            <MenuIcon width={20} height={20} />
          </button>

          {mobileMenuOpen && (
            <>
              <div className="fixed inset-0 z-30 md:hidden" onClick={() => setMobileMenuOpen(false)} />
              <div className="absolute right-3 top-full z-40 mt-1 w-48 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-2xl dark:border-white/10 dark:bg-ink-900">
                {(Object.keys(viewLabels) as SidebarView[]).map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => goView(item)}
                    className={`flex w-full items-center justify-between px-4 py-2 text-left text-sm ${
                      view === item
                        ? 'bg-sky-500/10 text-sky-600 dark:text-sky-300'
                        : 'text-slate-700 hover:bg-slate-900/5 dark:text-slate-300 dark:hover:bg-white/5'
                    }`}
                  >
                    {viewLabels[item]}
                    {view === item && <span className="text-[10px]">当前</span>}
                  </button>
                ))}
                <div className="my-1 border-t border-slate-200 dark:border-white/10" />
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="w-full px-4 py-2 text-left text-sm text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5"
                >
                  退出登录
                </button>
              </div>
            </>
          )}
        </div>

        <TopBar
          ancestors={data?.ancestors ?? []}
          onNavigate={(id) => {
            if (view === 'private') {
              setFolderId(id ?? privateRootId);
              return;
            }
            setView('files');
            setFolderId(id);
          }}
          search={search}
          onSearch={setSearch}
          mode={mode}
          onMode={setMode}
          onUpload={() => fileInputRef.current?.click()}
          onNewFolder={() => setModal({ kind: 'newFolder' })}
          showActions={
            view === 'files' || (view === 'private' && privateStatus !== null && !privateLocked)
          }
          view={view}
          privateRootId={privateRootId}
        />

        <main
          className="relative flex-1 overflow-auto"
          onDragOver={(event) => {
            if (view !== 'files' && view !== 'private') return;
            if (view === 'private' && (privateStatus === null || privateLocked)) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget === event.target) setDragging(false);
          }}
          onDrop={(event) => {
            if (view !== 'files' && view !== 'private') return;
            if (view === 'private' && (privateStatus === null || privateLocked)) return;
            event.preventDefault();
            setDragging(false);
            enqueue(Array.from(event.dataTransfer.files));
          }}
        >

          {pendingUploads.length > 0 &&
            (view === 'files' || (view === 'private' && !privateLocked)) && (
              <div className="mx-4 mt-4 rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      有 {pendingUploads.length} 个未完成的上传
                    </p>
                    {pendingUploads.slice(0, 3).map((item) => (
                      <p key={item.key} className="mt-0.5 text-slate-500">
                        {item.name} · {formatBytes(item.size)} · 已传 {item.received}/{item.chunkCount} 片
                      </p>
                    ))}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      onClick={() => resumeInputRef.current?.click()}
                      className="rounded bg-sky-500 px-3 py-1 text-[11px] font-medium text-slate-950 hover:bg-sky-400"
                    >
                      选择原文件继续
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void Promise.all(
                          pendingUploads.map(async (item) => {
                            await api.abortUpload(item.uploadId).catch(() => {});
                            await forgetPendingUpload(item.key);
                          }),
                        );
                        setPendingUploads([]);
                      }}
                      className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-900/5 dark:border-white/10 dark:hover:bg-white/5"
                    >
                      忽略
                    </button>
                  </div>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  刷新或重开页面后浏览器不会保留文件句柄，请选择同一个文件（名称、大小、修改时间一致）继续。
                </p>
              </div>
            )}

          {error && (
            <p className="mx-4 mt-4 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>
          )}

          {view === 'private' && !privateLocked && (
            <div className="mx-4 mt-4 flex items-start justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
              <p>这里的文件不会被分享（有分享链接的条目要先撤销才能移入）；移出后恢复为普通文件。</p>
              {privateStatus?.hasPassword && (
                <button
                  type="button"
                  onClick={() => void lockPrivate()}
                  className="shrink-0 rounded border border-amber-500/40 px-2 py-0.5 text-[11px] hover:bg-amber-500/10"
                >
                  锁定
                </button>
              )}
            </div>
          )}

          {(view === 'files' || view === 'private') && selected.size > 0 && (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-white/10 bg-white/95 dark:bg-ink-900/95 px-4 py-2 backdrop-blur">
              <span className="text-xs text-slate-700 dark:text-slate-300">已选 {selected.size} 项</span>
              <button
                type="button"
                onClick={() => setModal({ kind: 'batchMove' })}
                className="rounded border border-slate-200 dark:border-white/10 px-2.5 py-1 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
              >
                移动到…
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: 'batchDelete' })}
                className="rounded border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
              >
                移到回收站
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selected.size > 200) {
                    setError('一次最多打包 200 个条目');
                    return;
                  }
                  setError(null);
                  window.location.href = api.archiveUrl([...selected]);
                }}
                className="rounded border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
              >
                打包下载
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="ml-auto rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5 hover:text-slate-700 dark:text-slate-300"
              >
                取消选择
              </button>
            </div>
          )}

          {view === 'private' && privateStatus === null && (
            <p className="py-16 text-center text-sm text-slate-500">读取中…</p>
          )}

          {view === 'private' && privateLocked && (
            <div className="flex h-full flex-col items-center justify-center gap-3 py-20 text-center">
              <LockIcon width={36} height={36} className="text-amber-400" />
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">私密文件夹已锁定</p>
                <p className="mt-1 text-xs text-slate-500">输入短密码后才能查看内容</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setUnlockPin('');
                  setUnlockError(null);
                  setUnlockOpen(true);
                }}
                className="rounded-lg bg-sky-500 px-5 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400"
              >
                解锁
              </button>
            </div>
          )}

          {(view === 'files' || (view === 'private' && !privateLocked && privateStatus !== null)) && (
            <>
              {data && filtered.length === 0 && (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <FolderIcon width={34} height={34} className="text-slate-700" />
                  <p className="text-sm text-slate-500">
                    {search ? '没有匹配的文件' : '这里还空着，拖文件进来吧'}
                  </p>
                </div>
              )}
              {filtered.length > 0 && (
                <FileBrowser
                  items={filtered}
                  mode={mode}
                  selected={selected}
                  onToggle={toggle}
                  onToggleAll={(checked) =>
                    setSelected(checked ? new Set(filtered.map((node) => node.id)) : new Set())
                  }
                  onOpen={openNode}
                  onMenu={(node, x, y) => setMenu({ x, y, node })}
                />
              )}
            </>
          )}

          {view === 'shares' && <SharesView />}

          {view === 'downloads' && <DownloadsView />}

          {view === 'settings' && <SettingsView me={me} onMeChange={onMeChange} />}

          {view === 'trash' && trash && (
            <div className="px-4 py-2">
              {trashMsg && (
                <p
                  className={`mb-2 rounded-lg px-3 py-2 text-[11px] ${
                    trashMsg.ok
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                      : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {trashMsg.text}
                </p>
              )}
              {trash.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 py-20 text-center">
                  <TrashIcon width={34} height={34} className="text-slate-700" />
                  <p className="text-sm text-slate-500">回收站是空的</p>
                </div>
              ) : (
                <>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 px-2">
                    <p className="text-[11px] text-slate-500">
                      共 {trash.length} 项 · {formatBytes(trashBytes)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setTrashClearOpen(true)}
                      className="rounded border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                    >
                      清空回收站
                    </button>
                  </div>
                  <div className="flex items-center gap-3 border-b border-slate-200/70 dark:border-white/5 px-2 py-1.5 text-[11px] text-slate-500">
                    <span className="flex-1">名称</span>
                    <span className="hidden w-36 text-right sm:block">删除时间</span>
                    <span className="w-20 text-right">大小</span>
                    <span className="w-24" />
                  </div>
                  {trash.map((item) => (
                    <div
                      key={item.id}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({ x: event.clientX, y: event.clientY, trashItem: item });
                      }}
                      className="group flex items-center gap-3 rounded-lg px-2 py-2 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.04]"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2.5">
                        <FolderIcon
                          width={18}
                          height={18}
                          className={item.isDir ? 'text-sky-400' : 'text-slate-500'}
                        />
                        <span className="truncate">{item.name}</span>
                      </span>
                      <span className="hidden w-36 shrink-0 text-right text-[11px] text-slate-500 sm:block">
                        {formatDate(item.trashedAt)}
                      </span>
                      <span className="w-20 shrink-0 text-right font-mono text-[11px] text-slate-500">
                        {formatBytes(item.totalSize)}
                      </span>
                      <span className="flex w-24 shrink-0 justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'restore', item })}
                          className="rounded border border-slate-200 dark:border-white/10 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
                        >
                          还原
                        </button>
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'purge', item })}
                          className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
                        >
                          删除
                        </button>
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {dragging && (view === 'files' || view === 'private') && (
            <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-sky-400/70 bg-sky-500/10">
              <p className="flex items-center gap-2 text-sm text-sky-700 dark:text-sky-200">
                <DownloadIcon width={18} height={18} />
                松手即上传到当前目录
              </p>
            </div>
          )}
        </main>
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

      <input
        ref={resumeInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          resumeFiles(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />

      {tasks.length > 0 && (
        <div className="fixed bottom-4 right-4 z-30 w-80 overflow-hidden rounded-xl border border-slate-200 dark:border-white/10 bg-white/95 dark:bg-ink-900/95 shadow-2xl backdrop-blur">
          <div className="border-b border-slate-200 dark:border-white/10 px-3 py-2 text-xs text-slate-700 dark:text-slate-300">
            传输列表 · {tasks.filter((task) => task.status === 'uploading').length} 进行中
            {tasks.some((task) => task.status === 'paused')
              ? ` · ${tasks.filter((task) => task.status === 'paused').length} 已暂停`
              : ''}
          </div>
          <div className="max-h-64 overflow-auto">
            {tasks.map((task) => {
              const percent = task.size > 0 ? Math.min(100, (task.sent / task.size) * 100) : 0;
              return (
                <div key={task.key} className="border-b border-slate-200/70 dark:border-white/5 px-3 py-2 last:border-0">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate text-slate-800 dark:text-slate-200">{task.name}</span>
                    <span
                      className={
                        task.status === 'error'
                          ? 'text-rose-600 dark:text-rose-300'
                          : task.status === 'done'
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-slate-600 dark:text-slate-400'
                      }
                    >
                      {task.status === 'error'
                        ? '失败'
                        : task.status === 'paused'
                          ? '已暂停'
                          : task.status === 'done'
                            ? task.deduped
                              ? '秒传'
                              : '完成'
                            : `${percent.toFixed(0)}%`}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-900/10 dark:bg-white/10">
                    <div
                      className={`h-full ${
                        task.status === 'error'
                          ? 'bg-rose-400'
                          : task.status === 'paused'
                            ? 'bg-amber-400'
                            : task.status === 'done'
                              ? 'bg-emerald-400'
                              : 'bg-sky-500'
                      }`}
                      style={{ width: `${task.status === 'error' ? 100 : percent}%` }}
                    />
                  </div>
                  {(task.status === 'uploading' || task.status === 'paused') && (
                    <p className="mt-1 text-[10px] text-slate-500">
                      {formatBytes(task.sent)} / {formatBytes(task.size)}
                      {task.status === 'uploading' && task.speedBps && task.speedBps > 0
                        ? ` · ${formatBytes(task.speedBps)}/s`
                        : ''}
                    </p>
                  )}
                  {(task.status === 'error' || task.status === 'paused' || task.status === 'waiting' || task.status === 'uploading') && (
                    <div className="mt-1 flex items-start justify-between gap-2">
                      <p
                        className={`min-w-0 flex-1 break-words text-[10px] ${
                          task.status === 'error'
                            ? 'text-rose-600 dark:text-rose-300'
                            : 'text-slate-500'
                        }`}
                      >
                        {task.status === 'error'
                          ? (task.message ?? '上传失败')
                          : task.status === 'paused'
                            ? '已暂停，点继续恢复'
                            : task.status === 'waiting'
                              ? '等待上传'
                              : ''}
                      </p>
                      <div className="flex shrink-0 gap-1">
                        {(task.status === 'uploading' || task.status === 'waiting') && (
                          <button
                            type="button"
                            onClick={() => pauseTask(task)}
                            className="rounded border border-slate-300 px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                          >
                            暂停
                          </button>
                        )}
                        {(task.status === 'paused' || task.status === 'error') && (
                          <button
                            type="button"
                            onClick={() => resumeTask(task)}
                            className="rounded border border-sky-500/30 px-2 py-0.5 text-[10px] text-sky-600 hover:bg-sky-500/10 dark:text-sky-300"
                          >
                            {task.status === 'error' ? '重试' : '继续'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => deleteTask(task)}
                          className="rounded border border-rose-500/30 px-2 py-0.5 text-[10px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  )}
                  {task.status === 'done' && task.resumed !== undefined && task.resumed > 0 && (
                    <p className="mt-1 text-[10px] text-emerald-600 dark:text-emerald-300">
                      已续传 {formatBytes(task.resumed)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {extracting && (
        <div className="fixed bottom-4 left-4 z-30 flex max-w-xs items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 text-xs text-slate-700 shadow-2xl backdrop-blur dark:border-white/10 dark:bg-ink-900/95 dark:text-slate-300">
          <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
          <span className="truncate">正在解压 {extracting.name}…</span>
        </div>
      )}

      {extractMsg && !extracting && (
        <div
          className={`fixed bottom-4 left-4 z-30 max-w-sm rounded-xl border px-3 py-2 text-xs shadow-2xl backdrop-blur ${
            extractMsg.ok
              ? 'border-emerald-500/30 bg-emerald-50/95 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-50/95 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300'
          }`}
        >
          {extractMsg.text}
        </div>
      )}

      {unlockOpen && (
        <Modal
          title="私密文件夹已锁定"
          onClose={() => {
            setUnlockOpen(false);
            setUnlockPin('');
            setUnlockError(null);
          }}
        >
          <form onSubmit={submitUnlock} className="space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              输入私密文件夹短密码（4–8 位数字），解锁后 30 分钟内有效。
            </p>
            <input
              type={maskUnlockPin ? 'text' : 'password'}
              inputMode="numeric"
              autoFocus
              autoComplete={maskUnlockPin ? 'off' : 'new-password'}
              name="shiqu-private-pin"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              data-form-type="other"
              maxLength={8}
              value={unlockPin}
              onChange={(event) => setUnlockPin(event.target.value.replace(/\D/g, ''))}
              placeholder="短密码"
              style={maskUnlockPin ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties) : undefined}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-center font-mono text-lg tracking-[0.35em] outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
            />
            {unlockError && (
              <p className="text-[11px] text-rose-600 dark:text-rose-300">{unlockError}</p>
            )}
            <button
              type="submit"
              disabled={unlockBusy || !unlockPin}
              className="w-full rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {unlockBusy ? '解锁中…' : '解锁'}
            </button>
          </form>
        </Modal>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.trashItem ? trashMenu(menu.trashItem) : menu.node ? fileMenu(menu.node) : []}
          onClose={() => setMenu(null)}
        />
      )}

      {preview && (
        <Preview
          node={preview}
          images={(data?.items ?? []).filter(
            (item) => !item.isDir && (item.mime ?? '').startsWith('image/'),
          )}
          onNavigate={setPreview}
          onClose={() => setPreview(null)}
        />
      )}

      {modal?.kind === 'newFolder' && (
        <PromptModal
          title="新建文件夹"
          label="名称"
          placeholder="例如 照片"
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
          startAt={view === 'private' ? privateRootId : null}
          rootLabel={view === 'private' ? '私密文件' : '根目录'}
          excludeId={modal.node.id}
          onPick={(target) => void act(() => api.moveNode(modal.node.id, target)).catch(() => {})}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'delete' && (
        <Modal title="移到回收站" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            「{modal.node.name}」{modal.node.isDir ? '及其全部内容' : ''}将移到回收站，之后可以还原。
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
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
          <p className="text-sm text-slate-700 dark:text-slate-300">把「{modal.item.name}」还原到原来的位置？</p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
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
          {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>}
        </Modal>
      )}

      {modal?.kind === 'share' && <ShareDialog node={modal.node} onClose={() => setModal(null)} />}

      {modal?.kind === 'batchMove' && (
        <FolderPicker
          startAt={view === 'private' ? privateRootId : null}
          rootLabel={view === 'private' ? '私密文件' : '根目录'}
          excludeId=""
          onPick={(target) => {
            const ids = [...selected];
            void api
              .batchNodes('move', ids, target)
              .then(async (result) => {
                if (result.failed.length > 0) {
                  setError(`${result.failed.length} 项移动失败：${result.failed[0]!.message}`);
                }
                setSelected(new Set());
                await refresh();
              })
              .catch((err: Error) => setError(err.message));
            setModal(null);
          }}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === 'batchDelete' && (
        <Modal title="批量删除" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            选中的 {selected.size} 项将移到回收站，之后可以还原。
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                const ids = [...selected];
                void api
                  .batchNodes('trash', ids)
                  .then(async (result) => {
                    if (result.failed.length > 0) {
                      setError(`${result.failed.length} 项删除失败：${result.failed[0]!.message}`);
                    }
                    setSelected(new Set());
                    await refresh();
                  })
                  .catch((err: Error) => setError(err.message));
                setModal(null);
              }}
              className="rounded-md bg-rose-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-rose-400"
            >
              移到回收站
            </button>
          </div>
        </Modal>
      )}

      {trashClearOpen && (
        <ConfirmModal
          title="清空回收站"
          message={
            <>
              回收站里的{' '}
              <strong className="text-slate-900 dark:text-white">{trash?.length ?? 0} 项</strong>
              （{formatBytes(trashBytes)}）会被永久删除，无法恢复。确定继续？
            </>
          }
          confirmText="清空"
          tone="danger"
          onConfirm={async () => {
            const result = await api.purgeAllTrash();
            setTrashMsg({
              ok: result.failed.length === 0,
              text:
                result.failed.length === 0
                  ? `已清空 ${result.removed} 项，释放 ${formatBytes(result.freedBytes)}`
                  : `已清除 ${result.removed} 项，${result.failed.length} 项失败（可能还有未撤销的分享）`,
            });
            await refresh();
            void api.me().then((info) => onMeChange(info.user)).catch(() => {});
            window.setTimeout(() => setTrashMsg(null), 8000);
          }}
          onClose={() => setTrashClearOpen(false)}
        />
      )}

      {modal?.kind === 'purge' && (
        <Modal title="彻底删除" onClose={() => setModal(null)}>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            「{modal.item.name}」将被永久删除，{formatBytes(modal.item.totalSize)} 空间会被释放，无法恢复。
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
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
