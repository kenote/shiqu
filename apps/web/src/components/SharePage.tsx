import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PublicShareMeta } from '../lib/api.js';
import { formatBytes } from '../lib/upload.js';
import { DownloadIcon } from './icons.js';
import Logo from './Logo.js';
import Markdown from './Markdown.js';
import OfficePreview from './OfficePreview.js';
import VideoPlayer from './VideoPlayer.js';

type PageState = 'loading' | 'ready' | 'need-code' | 'error';

export default function SharePage({ token }: { token: string }) {
  const [meta, setMeta] = useState<PublicShareMeta | null>(null);
  const [state, setState] = useState<PageState>('loading');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string | null>(null);

  const load = useCallback(
    async (candidate?: string) => {
      setBusy(true);
      try {
        const data = await api.shareMeta(token, candidate ?? null);
        setMeta(data);
        setState('ready');
        setError(null);
        if (candidate) sessionStorage.setItem(`shiq:share:${token}`, candidate);
      } catch (err) {
        const apiError = err instanceof ApiError ? err : null;
        if (apiError && apiError.status === 401) {
          setState('need-code');
          setError(apiError.code === 'bad_code' ? '提取码不正确' : null);
        } else {
          setState('error');
          setError(apiError?.message ?? '无法打开这个分享');
        }
      } finally {
        setBusy(false);
      }
    },
    [token],
  );

  useEffect(() => {
    const saved = sessionStorage.getItem(`shiq:share:${token}`) ?? '';
    setCode(saved);
    void load(saved || undefined);
  }, [load, token]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!code.trim()) return;
    await load(code.trim());
  };

  const url = api.shareContentUrl(token, code || null);
  const isImage = meta?.mime?.startsWith('image/');
  const isVideo = meta?.mime?.startsWith('video/');
  const isAudio = meta?.mime?.startsWith('audio/');
  const isPdf = meta?.mime === 'application/pdf';
  const isMarkdown =
    Boolean(meta) && (Boolean(meta?.mime?.startsWith('text/markdown')) || /\.(md|markdown|mdown|mkd|mdx)$/i.test(meta!.name));
  const isText = Boolean(meta) && (isMarkdown || Boolean(meta?.mime?.startsWith('text/')) || meta?.mime === 'application/json');
  const isOffice =
    Boolean(meta) &&
    (/\.(docx|xlsx)$/i.test(meta!.name) ||
      Boolean(meta?.mime?.includes('wordprocessingml')) ||
      Boolean(meta?.mime?.includes('spreadsheetml')));

  useEffect(() => {
    if (!isText || !meta) return;
    let alive = true;
    fetch(url)
      .then((response) => response.text())
      .then((value) => {
        if (alive) setText(value);
      })
      .catch(() => {
        if (alive) setText('读取失败');
      });
    return () => {
      alive = false;
    };
  }, [isText, meta, url]);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 dark:bg-ink-950 px-4 py-10">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-sky-500/10 blur-3xl" />

      <div className="relative w-full max-w-2xl">
        <div className="mb-6 flex items-center justify-center gap-2 text-slate-600 dark:text-slate-400">
          <Logo size={28} />
          <span className="text-sm">石渠分享</span>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-white/10 bg-white/90 dark:bg-ink-900/80 backdrop-blur">
          {state === 'loading' && <p className="px-6 py-16 text-center text-sm text-slate-500">正在打开…</p>}

          {state === 'need-code' && (
            <form onSubmit={submit} className="px-6 py-10">
              <p className="text-center text-sm text-slate-700 dark:text-slate-300">这个分享需要提取码</p>
              <input
                autoFocus
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="请输入提取码"
                className="mx-auto mt-4 block w-56 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-center font-mono text-lg uppercase tracking-[0.3em] text-slate-900 dark:text-slate-100 outline-none placeholder:tracking-normal placeholder:normal-case focus:border-sky-500/60"
              />
              {error && <p className="mt-3 text-center text-xs text-rose-600 dark:text-rose-300">{error}</p>}
              <button
                type="submit"
                disabled={busy}
                className="mx-auto mt-4 block rounded-lg bg-sky-500 px-6 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-60"
              >
                {busy ? '验证中…' : '打开'}
              </button>
            </form>
          )}

          {state === 'error' && (
            <div className="px-6 py-16 text-center">
              <p className="text-sm text-slate-700 dark:text-slate-300">{error}</p>
              <p className="mt-2 text-xs text-slate-500">链接可能已过期、被撤销，或下载次数已用完。</p>
            </div>
          )}

          {state === 'ready' && meta && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 px-6 py-4">
                <div className="min-w-0">
                  <p className="truncate text-sm text-slate-900 dark:text-slate-100">{meta.name}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatBytes(meta.size)}
                    {meta.expiresAt ? ` · 有效期至 ${new Date(meta.expiresAt).toLocaleString('zh-CN')}` : ' · 长期有效'}
                    {meta.remainingDownloads !== null ? ` · 剩余 ${meta.remainingDownloads} 次` : ''}
                  </p>
                </div>
                <a
                  href={`${url}${url.includes('?') ? '&' : '?'}download=1`}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400"
                >
                  <DownloadIcon width={16} height={16} />
                  下载
                </a>
              </div>

              <div className="bg-slate-100 dark:bg-black/30 p-3">
                {isImage && <img src={url} alt={meta.name} className="mx-auto max-h-[60vh] rounded-lg object-contain" />}
                {isVideo && (
                  <div className="mx-auto h-[60vh] w-full">
                    <VideoPlayer src={url} className="h-full w-full" />
                  </div>
                )}
                {isAudio && <audio src={url} controls className="mx-auto w-full max-w-xl" />}
                {isPdf && <iframe src={url} title={meta.name} className="h-[60vh] w-full rounded-lg bg-white" />}
                {isOffice && meta && (
                  <div className="mx-auto w-full max-w-4xl">
                    <OfficePreview url={url} name={meta.name} mime={meta.mime ?? ''} size={meta.size} />
                  </div>
                )}
                {isText && (
                  <div className="mx-auto max-h-[60vh] w-full max-w-3xl overflow-auto rounded-lg bg-white/80 dark:bg-ink-900/70 px-6 py-5">
                    {isMarkdown ? (
                      text === null ? (
                        <p className="text-sm text-slate-500">读取中…</p>
                      ) : (
                        <Markdown text={text} />
                      )
                    ) : (
                      <pre className="whitespace-pre-wrap font-mono text-xs text-slate-700 dark:text-slate-300">{text ?? '读取中…'}</pre>
                    )}
                  </div>
                )}
                {!isImage && !isVideo && !isAudio && !isPdf && !isText && !isOffice && (
                  <p className="py-12 text-center text-sm text-slate-500">这个文件类型不支持在线预览，请直接下载。</p>
                )}
              </div>
            </div>
          )}
        </div>

        <p className="mt-6 text-center text-[11px] text-slate-400 dark:text-slate-600">
          由「石渠」生成
        </p>
      </div>
    </div>
  );
}
