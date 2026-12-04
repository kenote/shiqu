import { useEffect, useRef, useState } from 'react';
import { api, type NodeDto } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import Markdown from './Markdown.js';
import OfficePreview from './OfficePreview.js';
import VideoPlayer from './VideoPlayer.js';

const TEXT_PREVIEW_LIMIT = 512 * 1024;
const MARKDOWN_RE = /\.(md|markdown|mdown|mkd|mdx)$/i;

/** 预加载下一张图片，避免动画开始时新图还没解码、出现空白或旧图残影 */
function preloadImage(src: string): Promise<void> {
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    image.onload = finish;
    image.onerror = finish;
    window.setTimeout(finish, 1500);
    image.src = src;
  });
}

export default function Preview({
  node,
  images,
  onNavigate,
  onClose,
}: {
  node: NodeDto;
  images?: NodeDto[];
  onNavigate?: (node: NodeDto) => void;
  onClose: () => void;
}) {
  const mime = node.mime ?? 'application/octet-stream';
  const url = api.contentUrl(node);
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const [maximized, setMaximized] = useState(() => localStorage.getItem('shiq:preview:maximized') === '1');
  const [slide, setSlide] = useState<{ from: NodeDto; direction: 1 | -1 } | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const slideTimer = useRef<number | null>(null);
  const navSeq = useRef(0);

  const gallery = (images ?? []).filter((item) => (item.mime ?? '').startsWith('image/'));
  const currentIndex = gallery.findIndex((item) => item.id === node.id);
  const canNavigate = currentIndex >= 0 && gallery.length > 1;

  const goToNode = (next: NodeDto, direction: 1 | -1) => {
    if (!onNavigate || next.id === node.id) return;
    setSlide({ from: node, direction });
    if (slideTimer.current !== null) window.clearTimeout(slideTimer.current);
    slideTimer.current = window.setTimeout(() => setSlide(null), 260);
    onNavigate(next);
  };

  const navigate = (delta: number) => {
    if (!canNavigate || !onNavigate) return;
    const next = gallery[(currentIndex + delta + gallery.length) % gallery.length];
    if (!next) return;
    const sequence = ++navSeq.current;
    const direction = delta > 0 ? 1 : -1;
    void preloadImage(api.contentUrl(next)).then(() => {
      if (sequence === navSeq.current) goToNode(next, direction);
    });
  };

  useEffect(() => {
    return () => {
      if (slideTimer.current !== null) window.clearTimeout(slideTimer.current);
    };
  }, []);

  const toggleMaximized = () => {
    setMaximized((current) => {
      const next = !current;
      localStorage.setItem('shiq:preview:maximized', next ? '1' : '0');
      return next;
    });
  };

  const isMarkdown = mime.startsWith('text/markdown') || MARKDOWN_RE.test(node.name);
  const isText = isMarkdown || mime.startsWith('text/') || mime === 'application/json';
  const isOffice = /\.(docx|xlsx)$/i.test(node.name) || mime.includes('wordprocessingml') || mime.includes('spreadsheetml');
  const isLegacyOffice = !isOffice && /\.(doc|xls|ppt|pptx)$/i.test(node.name);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (!canNavigate || !onNavigate) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      navigate(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canNavigate, navigate, onClose]);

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
      className={`fixed inset-0 z-50 flex flex-col bg-slate-900/40 backdrop-blur-sm dark:bg-black/80 ${
        maximized ? 'p-0' : 'p-4 sm:p-8'
      }`}
      onClick={onClose}
    >
      <div
        className={`mx-auto flex h-full w-full flex-col overflow-hidden bg-white dark:bg-ink-900 ${
          maximized
            ? 'max-w-none rounded-none'
            : 'max-w-5xl rounded-xl border border-slate-200 dark:border-white/10'
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-white/10 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-slate-800 dark:text-slate-200">{node.name}</p>
            <p className="text-xs text-slate-500">
              {formatBytes(node.size)} · {mime}
              {canNavigate && (
                <span className="ml-1 text-slate-400">
                  {currentIndex + 1} / {gallery.length}
                </span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isMarkdown && (
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => setMode('rendered')}
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    mode === 'rendered' ? 'bg-slate-900/10 dark:bg-white/10 text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:text-slate-200'
                  }`}
                >
                  渲染
                </button>
                <button
                  type="button"
                  onClick={() => setMode('source')}
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    mode === 'source' ? 'bg-slate-900/10 dark:bg-white/10 text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:text-slate-200'
                  }`}
                >
                  源码
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={toggleMaximized}
              className="rounded-md border border-slate-200 px-3 py-1 text-xs text-slate-700 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
            >
              {maximized ? '还原' : '最大化'}
            </button>
            <a
              href={api.contentUrl(node, true)}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              下载
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 dark:border-white/10 px-3 py-1 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              关闭
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-slate-100 dark:bg-black/40 p-4">
          {mime.startsWith('image/') && (
            <div
              className="relative flex h-full w-full items-center justify-center"
              onTouchStart={(event) => {
                if (event.touches.length !== 1) return;
                const touch = event.touches[0];
                if (touch) touchStart.current = { x: touch.clientX, y: touch.clientY };
              }}
              onTouchEnd={(event) => {
                const start = touchStart.current;
                touchStart.current = null;
                if (!start || !canNavigate) return;
                const touch = event.changedTouches[0];
                if (!touch) return;
                const dx = touch.clientX - start.x;
                const dy = touch.clientY - start.y;
                if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
                  navigate(dx < 0 ? 1 : -1);
                }
              }}
            >
              {canNavigate && (
                <button
                  type="button"
                  aria-label="上一张"
                  onClick={() => navigate(-1)}
                  className="absolute left-2 z-10 rounded-full bg-slate-950/55 px-3 py-2 text-xl leading-none text-white backdrop-blur hover:bg-slate-950/75"
                >
                  ‹
                </button>
              )}
              {slide && slide.from.id !== node.id && (
                <img
                  key={slide.from.id}
                  src={api.contentUrl(slide.from)}
                  alt={slide.from.name}
                  draggable={false}
                  className={`pointer-events-none absolute inset-0 z-0 m-auto max-h-full max-w-full select-none object-contain ${
                    slide.direction > 0 ? 'shiq-slide-out-left' : 'shiq-slide-out-right'
                  }`}
                />
              )}
              <img
                key={node.id}
                src={url}
                alt={node.name}
                draggable={false}
                className={`relative z-10 max-h-full max-w-full select-none object-contain ${
                  slide ? (slide.direction > 0 ? 'shiq-slide-in-right' : 'shiq-slide-in-left') : ''
                }`}
              />
              {canNavigate && (
                <button
                  type="button"
                  aria-label="下一张"
                  onClick={() => navigate(1)}
                  className="absolute right-2 z-10 rounded-full bg-slate-950/55 px-3 py-2 text-xl leading-none text-white backdrop-blur hover:bg-slate-950/75"
                >
                  ›
                </button>
              )}
              {canNavigate && (
                <span className="absolute bottom-3 rounded-full bg-slate-950/55 px-2.5 py-1 text-[11px] text-white backdrop-blur">
                  {currentIndex + 1} / {gallery.length}
                </span>
              )}
            </div>
          )}
          {mime.startsWith('video/') && (
            <div className={maximized ? 'h-full w-full' : 'h-[70vh] w-full'}>
              <VideoPlayer src={url} poster={`/api/v1/nodes/${node.id}/thumb`} className="h-full w-full" />
            </div>
          )}
          {mime.startsWith('audio/') && <audio src={url} controls className="w-full max-w-xl" />}
          {mime === 'application/pdf' && (
            <iframe src={url} title={node.name} className="h-full w-full rounded-md bg-white" />
          )}

          {isOffice && <OfficePreview url={url} name={node.name} mime={mime} size={node.size} />}
          {isLegacyOffice && (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              旧版 .doc / .xls 和 PPT 暂不支持在线预览，请点右上角「下载」。
            </p>
          )}

          {isText && isMarkdown && mode === 'rendered' && (
            <div className="w-full rounded-lg bg-white/80 dark:bg-ink-900/60 px-6 py-5">
              {textError ?? (text === null ? <p className="text-sm text-slate-500">读取中…</p> : <Markdown text={text} />)}
            </div>
          )}
          {isText && (!isMarkdown || mode === 'source') && (
            <pre className="h-full w-full overflow-auto rounded-md bg-slate-50 dark:bg-ink-950 p-4 font-mono text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {textError ?? text ?? '读取中…'}
            </pre>
          )}

          {!mime.startsWith('image/') &&
            !mime.startsWith('video/') &&
            !mime.startsWith('audio/') &&
            mime !== 'application/pdf' &&
            !isText &&
            !isOffice &&
            !isLegacyOffice && (
              <p className="text-sm text-slate-600 dark:text-slate-400">这个类型不支持在线预览，点右上角「下载」取回。</p>
            )}
        </div>
      </div>
    </div>
  );
}
