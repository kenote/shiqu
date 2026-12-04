import { tr } from "../i18n/index.js";
import { startAuthentication } from '@simplewebauthn/browser';
import { useState } from 'react';
import { api, ApiError, type Me } from '../lib/api.js';
import { browserSupportsWebAuthn, passkeyErrorMessage } from '../lib/passkey.js';
import LanguageSwitcher from './LanguageSwitcher.js';
import Logo from './Logo.js';

export default function Login({ onLogin }: {onLogin: (me: Me) => void;}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 非 HTTPS / 老浏览器不显示入口，点了也只会报错
  const [canUsePasskey] = useState(() => browserSupportsWebAuthn());

  const submitPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!browserSupportsWebAuthn()) throw new Error(tr("当前浏览器不支持通行密钥"));
      // 填了邮箱就只允许这个账号的密钥；不填则用设备上的可发现密钥
      const { challengeId, options } = await api.passkeyLoginOptions(email.trim() || undefined);
      const response = await startAuthentication({ optionsJSON: options });
      const result = await api.passkeyLogin(challengeId, response);
      onLogin(result.user);
    } catch (err) {
      setError(passkeyErrorMessage(err, tr("通行密钥登录失败")));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.login(email.trim(), password);
      onLogin(result.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("登录失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 dark:bg-ink-950 px-4">
      <div className="absolute right-4 top-4 z-10"><LanguageSwitcher /></div>
      <div className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-sky-500/10 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl" />

      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <Logo size={48} className="drop-shadow-[0_10px_24px_rgba(14,165,233,0.35)]" />
          <div className="text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{tr("石渠")}</h1>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.35em] text-slate-500">
              shiqu
            </p>
          </div>
        </div>

        <form
          onSubmit={submit}
          autoComplete="off"
          className="space-y-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-white/90 dark:bg-ink-900/80 p-6 backdrop-blur">
          
          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("邮箱")}</span>
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 outline-none transition focus:border-sky-500/60" />
            
          </label>

          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("密码")}</span>
            <input
              type="password"
              required
              // 不让浏览器把已保存的密码塞进来，登录页默认保持空白
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 outline-none transition focus:border-sky-500/60" />
            
          </label>

          {error &&
          <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 ring-1 ring-inset ring-rose-500/30">
              {error}
            </p>
          }

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-sky-500 px-3 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60">
            
            {busy ? tr("登录中…") : tr("登录")}
          </button>

          <p className="text-center text-[11px]">
            <a href="/forgot" className="text-slate-500 hover:text-sky-600 hover:underline dark:hover:text-sky-300">
              {tr("忘记密码？")}
            </a>
          </p>
        </form>

        {canUsePasskey &&
        <>
            <div className="mt-4 flex items-center gap-3 text-[11px] text-slate-400 dark:text-slate-600">
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
              {tr("或")}
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
            </div>

            <button
            type="button"
            onClick={() => void submitPasskey()}
            disabled={busy}
            className="mt-3 w-full rounded-lg border border-slate-200 dark:border-white/10 px-3 py-2.5 text-sm text-slate-700 dark:text-slate-200 transition hover:bg-slate-900/5 dark:hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-60">
              {tr("使用通行密钥登录")}
            
          </button>
          </>
        }
      </div>
    </div>);

}