import { tr } from "../i18n/index.js";
import { useEffect, useState } from 'react';
import { api, ApiError, type InviteInfo } from '../lib/api.js';
import { PASSWORD_STRENGTH_LABELS, passwordProblem, passwordStrength } from '../lib/password.js';
import { formatBytes, formatDate } from '../lib/upload.js';
import LanguageSwitcher from './LanguageSwitcher.js';
import Logo from './Logo.js';

export default function Register({ token }: {token: string;}) {
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.
    inviteInfo(token).
    then((result) => {
      if (alive) setInfo(result);
    }).
    catch((err: Error) => {
      if (alive) setLoadError(err instanceof ApiError ? err.message : tr("邀请链接无效或已过期"));
    }).
    finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [token]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      await api.registerWithInvite(token, { email: email.trim(), password });
      // 注册接口已经种下会话，直接进主界面
      window.location.assign('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("注册失败，请稍后再试"));
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">{tr("正在读取邀请…")}</div>);

  }

  if (!info || loadError) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 dark:bg-ink-950">
      <div className="absolute right-4 top-4 z-10"><LanguageSwitcher /></div>
        <div className="relative w-full max-w-sm text-center">
          <Logo size={44} className="mx-auto mb-5" />
          <div className="rounded-2xl border border-slate-200 bg-white/90 p-6 dark:border-white/10 dark:bg-ink-900/80">
            <h1 className="text-lg font-semibold text-slate-900 dark:text-white">{tr("邀请不可用")}</h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {loadError ?? tr("邀请链接无效、已过期或已被使用。")}
            </p>
            <a
              href="/"
              className="mt-5 inline-flex rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400">
              {tr("返回登录")}
            
            </a>
          </div>
        </div>
      </div>);

  }

  const score = passwordStrength(password);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 dark:bg-ink-950">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-sky-500/10 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl" />

      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <Logo size={48} className="drop-shadow-[0_10px_24px_rgba(14,165,233,0.35)]" />
          <div className="text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{tr("加入石渠")}</h1>
            <p className="mt-1 text-xs text-slate-500">{tr("接受邀请，创建你的账号")}</p>
          </div>
        </div>

        <div className="mb-4 rounded-xl border border-sky-500/20 bg-sky-500/5 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
          <p>
            {tr("注册后获得")} {formatBytes(info.quotaBytes)} {tr("配额")}
            {info.remainingUses > 1 ? tr` · 这个链接还可以注册 ${info.remainingUses} 人` : ''}
          </p>
          <p className="mt-0.5 text-slate-500">{tr("链接有效期至")} {formatDate(info.expiresAt)}</p>
        </div>

        <form
          onSubmit={submit}
          autoComplete="off"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white/90 p-6 backdrop-blur dark:border-white/10 dark:bg-ink-900/80">
          
          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("邮箱")}</span>
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
          </label>

          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-400">{tr("密码")}</span>
            <div className="relative mt-1.5">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 pr-14 text-sm text-slate-900 outline-none transition focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
              
              <button
                type="button"
                onClick={() => setShowPassword((current) => !current)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5">
                
                {showPassword ? tr("隐藏") : tr("显示")}
              </button>
            </div>
            {password &&
            <div className="mt-1.5">
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4].map((step) =>
                <span
                  key={step}
                  className={`h-1 flex-1 rounded-full ${
                  score >= step ?
                  ['bg-rose-400', 'bg-amber-400', 'bg-sky-400', 'bg-emerald-400'][score - 1] :
                  'bg-slate-300 dark:bg-white/10'}`
                  } />

                )}
                </div>
                <p className="mt-1 text-[10px] text-slate-500">{PASSWORD_STRENGTH_LABELS[score]}</p>
              </div>
            }
            <p className="mt-1 text-[10px] text-slate-500">{tr("8 位以上，包含字母和数字，不能有连续字符。")}</p>
          </label>

          {error &&
          <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-600 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300">
              {error}
            </p>
          }

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-sky-500 px-3 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60">
            
            {busy ? tr("注册中…") : tr("注册并登录")}
          </button>

          <p className="text-center text-[11px] text-slate-500">
            {tr("已有账号？")}
            <a href="/" className="ml-1 text-sky-600 hover:underline dark:text-sky-300">
              {tr("去登录")}
            </a>
          </p>
        </form>
      </div>
    </div>);

}