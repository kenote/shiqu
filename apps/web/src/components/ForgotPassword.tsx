import { tr } from "../i18n/index.js";
import { useState } from 'react';
import { api, ApiError } from '../lib/api.js';
import { PASSWORD_STRENGTH_LABELS, passwordProblem, passwordStrength } from '../lib/password.js';
import LanguageSwitcher from './LanguageSwitcher.js';
import Logo from './Logo.js';

type Step = 'email' | 'reset' | 'done';

export default function ForgotPassword() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const requestCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const result = await api.forgotPassword(email.trim());
      setStep('reset');
      setNotice(tr("如果这个邮箱已注册，验证码会在几分钟内送达"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("发送失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const result = await api.forgotPassword(email.trim());
      setNotice(tr("如果这个邮箱已注册，验证码会在几分钟内送达"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("发送失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  const reset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }
    if (password !== confirm) {
      setError(tr("两次输入的密码不一致"));
      return;
    }
    setBusy(true);
    try {
      await api.resetPassword(email.trim(), code.trim(), password);
      setStep('done');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("重置失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  const score = passwordStrength(password);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 dark:bg-ink-950">
      <div className="absolute right-4 top-4 z-10"><LanguageSwitcher /></div>
      <div className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-sky-500/10 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl" />

      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <Logo size={48} className="drop-shadow-[0_10px_24px_rgba(14,165,233,0.35)]" />
          <div className="text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {step === 'done' ? tr("密码已重置") : tr("重置密码")}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              {step === 'email' ? tr("输入注册邮箱，我们会发送验证码") :

              step === 'reset' ? tr("输入邮件里的验证码和新密码") : tr("所有设备都需要用新密码重新登录")

              }
            </p>
          </div>
        </div>

        {step === 'email' &&
        <form
          onSubmit={requestCode}
          autoComplete="off"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white/90 p-6 backdrop-blur dark:border-white/10 dark:bg-ink-900/80">
          
            <label className="block">
              <span className="text-xs text-slate-600 dark:text-slate-400">{tr("注册邮箱")}</span>
              <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>

            {error && <ErrorBox text={error} />}

            <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-sky-500 px-3 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60">
            
              {busy ? tr("发送中…") : tr("发送验证码")}
            </button>

            <p className="text-center text-[11px]">
              <a href="/" className="text-slate-500 hover:text-sky-600 hover:underline dark:hover:text-sky-300">
                {tr("返回登录")}
              </a>
            </p>
          </form>
        }

        {step === 'reset' &&
        <form
          onSubmit={reset}
          autoComplete="off"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white/90 p-6 backdrop-blur dark:border-white/10 dark:bg-ink-900/80">
          
            <div className="rounded-lg bg-slate-900/5 px-3 py-2 text-[11px] text-slate-600 dark:bg-white/5 dark:text-slate-300">
              <span className="truncate">{email}</span>
              <button
              type="button"
              onClick={() => {
                setStep('email');
                setCode('');
                setPassword('');
                setConfirm('');
                setNotice(null);
                setError(null);
              }}
              className="ml-2 text-sky-600 hover:underline dark:text-sky-300">
                {tr("换邮箱")}
              
            </button>
            </div>

            {notice &&
          <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 ring-1 ring-inset ring-emerald-500/30 dark:text-emerald-300">
                {notice}
              </p>
          }

            <label className="block">
              <span className="text-xs text-slate-600 dark:text-slate-400">{tr("验证码")}</span>
              <input
              type="text"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              placeholder={tr("6 位数字")}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-sm tracking-[0.3em] text-slate-900 outline-none transition focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>

            <label className="block">
              <span className="text-xs text-slate-600 dark:text-slate-400">{tr("新密码")}</span>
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

            <label className="block">
              <span className="text-xs text-slate-600 dark:text-slate-400">{tr("确认新密码")}</span>
              <input
              type="password"
              required
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>

            {error && <ErrorBox text={error} />}

            <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-sky-500 px-3 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60">
            
              {busy ? tr("重置中…") : tr("重置密码")}
            </button>

            <div className="flex items-center justify-between text-[11px]">
              <button
              type="button"
              onClick={() => void resend()}
              disabled={busy}
              className="text-slate-500 hover:text-sky-600 hover:underline disabled:opacity-50 dark:hover:text-sky-300">
                {tr("重新发送验证码")}
              
            </button>
              <a href="/" className="text-slate-500 hover:text-sky-600 hover:underline dark:hover:text-sky-300">
                {tr("返回登录")}
              </a>
            </div>
          </form>
        }

        {step === 'done' &&
        <div className="rounded-2xl border border-slate-200 bg-white/90 p-6 text-center backdrop-blur dark:border-white/10 dark:bg-ink-900/80">
            <p className="text-sm text-slate-700 dark:text-slate-200">{tr("密码已更新，所有设备已退出登录。")}</p>
            <a
            href="/"
            className="mt-5 inline-flex rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400">
              {tr("用新密码登录")}
            
          </a>
          </div>
        }
      </div>
    </div>);

}

function ErrorBox({ text }: {text: string;}) {
  return (
    <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-600 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300">
      {text}
    </p>);

}