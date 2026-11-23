import { useEffect, useState } from 'react';
import { api, type NodeDto } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';

const TEXT_PREVIEW_LIMIT = 512 * 1024;

export default function Preview({ node, onClose }: { node: NodeDto; onClose: () => void }) {
  const mime = node.mime ?? 'application/octet-stream';
  const url = api.contentUrl(node);
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);

  const isText = mime.startsWith('text/plain') || mime === 'application/json' || mime.startsWith('text/');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!isText) return;
    let alive = true;
    fetch(url, { credentials: 'same-origin', headers: { range: `bytes=0-${TEXT_PREVIEW_LIMIT - 1}` } })
      .then((response) => response.text())
      .then((value) => {
        if (alive) setText(value);
      })
      .catch((err: unknown) => {
        if (alive) setTextError((err as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [isText, url]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/80 p-4 backdrop-blur-sm sm:p-8"
      onClick={onClose}
    >
      <div
        className="mx-auto flex h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-white/10 bg-ink-900"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-slate-200">{node.name}</p>
            <p className="text-xs text-slate-500">
              {formatBytes(node.size)} · {mime}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={api.contentUrl(node, true)}
              className="rounded-md border border-white/10 px-3 py-1 text-xs text-slate-300 hover:bg-white/5"
            >
              下载
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/10 px-3 py-1 text-xs text-slate-300 hover:bg-white/5"
            >
              关闭
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/40 p-4">
          {mime.startsWith('image/') && (
            <img src={url} alt={node.name} className="max-h-full max-w-full object-contain" />
          )}
          {mime.startsWith('video/') && (
            <video src={url} controls playsInline className="max-h-full w-full" />
          )}
          {mime.startsWith('audio/') && <audio src={url} controls className="w-full max-w-xl" />}
          {mime === 'application/pdf' && (
            <iframe src={url} title={node.name} className="h-full w-full rounded-md bg-white" />
          )}
          {isText && !mime.startsWith('image/') && (
            <pre className="h-full w-full overflow-auto rounded-md bg-ink-950 p-4 text-xs leading-relaxed text-slate-300">
              {textError ?? text ?? '读取中…'}
            </pre>
          )}
          {!mime.startsWith('image/') &&
            !mime.startsWith('video/') &&
            !mime.startsWith('audio/') &&
            mime !== 'application/pdf' &&
            !isText && (
              <p className="text-sm text-slate-400">
                这个类型不支持在线预览，点右上角「下载」取回。
              </p>
            )}
        </div>
      </div>
    </div>
  );
}
