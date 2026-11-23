import { useState } from 'react';
import { api, ApiError, type Me } from '../lib/api.js';

export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.login(email.trim(), password);
      onLogin(result.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-center px-6 py-16">
      <div className="mb-8">
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-slate-500">shiqu</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white">石渠</h1>
        <p className="mt-1 text-sm text-slate-400">登录后才能读写你的文件</p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="text-xs text-slate-400">邮箱</span>
          <input
            type="email"
            required
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 w-full rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500/60"
          />
        </label>

        <label className="block">
          <span className="text-xs text-slate-400">密码</span>
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500/60"
          />
        </label>

        {error && (
          <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-inset ring-rose-500/30">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? '登录中…' : '登录'}
        </button>
      </form>

      <p className="mt-8 text-xs leading-relaxed text-slate-500">
        阶段 A 没有 TLS，密码是明文过内网。只在可信网络里使用。
      </p>
    </div>
  );
}
