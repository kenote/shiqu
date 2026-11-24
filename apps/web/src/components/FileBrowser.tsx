import type { NodeDto } from '../lib/api.js';
import { formatBytes, formatDate } from '../lib/upload.js';
import { FileIcon, FolderIcon, ImageIcon, MoreIcon, VideoIcon } from './icons.js';

function NodeIcon({ node, size = 18 }: { node: NodeDto; size?: number }) {
  const props = { width: size, height: size };
  if (node.isDir) return <FolderIcon {...props} className="text-sky-400" />;
  const mime = node.mime ?? '';
  if (mime.startsWith('image/')) return <ImageIcon {...props} className="text-violet-600 dark:text-violet-400" />;
  if (mime.startsWith('video/')) return <VideoIcon {...props} className="text-amber-400" />;
  if (mime.startsWith('audio/')) return <VideoIcon {...props} className="text-emerald-400" />;
  return <FileIcon {...props} className="text-slate-600 dark:text-slate-400" />;
}

function Thumb({ node }: { node: NodeDto }) {
  if (!(node.mime ?? '').startsWith('video/')) {
    return <NodeIcon node={node} size={26} />;
  }
  return (
    <>
      <NodeIcon node={node} size={26} />
      <img
        src={`/api/v1/nodes/${node.id}/thumb`}
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full object-cover"
        onError={(event) => {
          event.currentTarget.style.display = 'none';
        }}
      />
    </>
  );
}

export default function FileBrowser({
  items,
  mode,
  selected,
  onSelect,
  onToggle,
  onToggleAll,
  onOpen,
  onMenu,
}: {
  items: NodeDto[];
  mode: 'list' | 'grid';
  selected: ReadonlySet<string>;
  onSelect: (node: NodeDto, event: React.MouseEvent) => void;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (node: NodeDto) => void;
  onMenu: (node: NodeDto, x: number, y: number) => void;
}) {
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));

  if (mode === 'grid') {
    return (
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {items.map((node) => (
          <div
            key={node.id}
            onClick={(event) => onSelect(node, event)}
            onDoubleClick={() => onOpen(node)}
            onContextMenu={(event) => {
              event.preventDefault();
              onSelect(node, event);
              onMenu(node, event.clientX, event.clientY);
            }}
            className={`group relative flex cursor-default flex-col items-center gap-2 rounded-xl border p-4 text-center transition ${
              selected.has(node.id)
                ? 'border-sky-500/50 bg-sky-500/10'
                : 'border-slate-200/70 dark:border-white/5 bg-white/70 dark:bg-ink-900/40 hover:border-slate-200 dark:border-white/10 hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.04]'
            }`}
          >
            <input
              type="checkbox"
              checked={selected.has(node.id)}
              onChange={() => onToggle(node.id)}
              onClick={(event) => event.stopPropagation()}
              className={`absolute left-2 top-2 h-3.5 w-3.5 accent-sky-500 transition ${
                selected.has(node.id) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            />
            <span className="relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg bg-slate-900/5 dark:bg-white/5">
              <Thumb node={node} />
            </span>
            <span className="line-clamp-2 w-full break-all text-xs text-slate-800 dark:text-slate-200">{node.name}</span>
            <span className="text-[10px] text-slate-500">
              {node.isDir ? '文件夹' : formatBytes(node.size)}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="px-4 py-2">
      <div className="flex items-center gap-3 border-b border-slate-200/70 dark:border-white/5 px-2 py-1.5 text-[11px] text-slate-500">
        <input
          type="checkbox"
          checked={allSelected}
          onChange={(event) => onToggleAll(event.target.checked)}
          className="h-3.5 w-3.5 accent-sky-500"
          title="全选"
        />
        <span className="flex-1">名称</span>
        <span className="w-20 text-right">大小</span>
        <span className="hidden w-36 text-right sm:block">修改时间</span>
        <span className="w-7" />
      </div>
      {items.map((node) => (
        <div
          key={node.id}
          onClick={(event) => onSelect(node, event)}
          onDoubleClick={() => onOpen(node)}
          onContextMenu={(event) => {
            event.preventDefault();
            onSelect(node, event);
            onMenu(node, event.clientX, event.clientY);
          }}
          className={`group flex cursor-default items-center gap-3 rounded-lg px-2 py-2 text-sm transition ${
            selected.has(node.id) ? 'bg-sky-500/10 text-sky-700 dark:text-sky-100' : 'text-slate-700 dark:text-slate-300 hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.04]'
          }`}
        >
          <input
            type="checkbox"
            checked={selected.has(node.id)}
            onChange={() => onToggle(node.id)}
            onClick={(event) => event.stopPropagation()}
            className="h-3.5 w-3.5 shrink-0 accent-sky-500"
          />
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <NodeIcon node={node} />
            <span className="truncate">{node.name}</span>
          </span>
          <span className="w-20 shrink-0 text-right font-mono text-[11px] text-slate-500">
            {node.isDir ? '—' : formatBytes(node.size)}
          </span>
          <span className="hidden w-36 shrink-0 text-right text-[11px] text-slate-500 sm:block">
            {formatDate(node.updatedAt)}
          </span>
          <button
            type="button"
            title="更多操作"
            onClick={(event) => {
              event.stopPropagation();
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              onMenu(node, rect.left, rect.bottom + 4);
            }}
            className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-slate-900/10 dark:hover:bg-white/10 hover:text-slate-800 dark:text-slate-200 group-hover:opacity-100"
          >
            <MoreIcon width={15} height={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
