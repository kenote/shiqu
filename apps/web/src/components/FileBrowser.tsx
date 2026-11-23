import type { NodeDto } from '../lib/api.js';
import { formatBytes, formatDate } from '../lib/upload.js';
import { FileIcon, FolderIcon, ImageIcon, MoreIcon, VideoIcon } from './icons.js';

function NodeIcon({ node, size = 18 }: { node: NodeDto; size?: number }) {
  const props = { width: size, height: size };
  if (node.isDir) return <FolderIcon {...props} className="text-sky-400" />;
  const mime = node.mime ?? '';
  if (mime.startsWith('image/')) return <ImageIcon {...props} className="text-violet-400" />;
  if (mime.startsWith('video/')) return <VideoIcon {...props} className="text-amber-400" />;
  if (mime.startsWith('audio/')) return <VideoIcon {...props} className="text-emerald-400" />;
  return <FileIcon {...props} className="text-slate-400" />;
}

export default function FileBrowser({
  items,
  mode,
  selectedId,
  onSelect,
  onOpen,
  onMenu,
}: {
  items: NodeDto[];
  mode: 'list' | 'grid';
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (node: NodeDto) => void;
  onMenu: (node: NodeDto, x: number, y: number) => void;
}) {
  if (mode === 'grid') {
    return (
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {items.map((node) => (
          <button
            key={node.id}
            type="button"
            onClick={() => onSelect(node.id)}
            onDoubleClick={() => onOpen(node)}
            onContextMenu={(event) => {
              event.preventDefault();
              onSelect(node.id);
              onMenu(node, event.clientX, event.clientY);
            }}
            className={`group flex flex-col items-center gap-2 rounded-xl border p-4 text-center transition ${
              selectedId === node.id
                ? 'border-sky-500/50 bg-sky-500/10'
                : 'border-white/5 bg-ink-900/40 hover:border-white/10 hover:bg-white/[0.04]'
            }`}
          >
            <span className="relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg bg-white/5">
              <NodeIcon node={node} size={26} />
              {(node.mime ?? '').startsWith('video/') && (
                <img
                  src={`/api/v1/nodes/${node.id}/thumb`}
                  alt=""
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover"
                  onError={(event) => {
                    event.currentTarget.style.display = 'none';
                  }}
                />
              )}
            </span>
            <span className="line-clamp-2 w-full break-all text-xs text-slate-200">{node.name}</span>
            <span className="text-[10px] text-slate-500">
              {node.isDir ? '文件夹' : formatBytes(node.size)}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="px-4 py-2">
      <div className="flex items-center gap-3 border-b border-white/5 px-2 py-1.5 text-[11px] text-slate-500">
        <span className="flex-1">名称</span>
        <span className="w-20 text-right">大小</span>
        <span className="hidden w-36 text-right sm:block">修改时间</span>
        <span className="w-7" />
      </div>
      {items.map((node) => (
        <div
          key={node.id}
          onClick={() => onSelect(node.id)}
          onDoubleClick={() => onOpen(node)}
          onContextMenu={(event) => {
            event.preventDefault();
            onSelect(node.id);
            onMenu(node, event.clientX, event.clientY);
          }}
          className={`group flex cursor-default items-center gap-3 rounded-lg px-2 py-2 text-sm transition ${
            selectedId === node.id ? 'bg-sky-500/10 text-sky-100' : 'text-slate-300 hover:bg-white/[0.04]'
          }`}
        >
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
              onSelect(node.id);
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              onMenu(node, rect.left, rect.bottom + 4);
            }}
            className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-slate-200 group-hover:opacity-100"
          >
            <MoreIcon width={15} height={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
