import { tr } from "../i18n/index.js";
import { startRegistration } from '@simplewebauthn/browser';
import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type AdminInvite,
  type AdminUser,
  type AdminAuditItem,
  type AppPassword,
  type AuditItem,
  type CookieStatus,
  type Me,
  type PasskeyItem,
  type PrivateStatus,
  type StorageOverview } from
'../lib/api.js';
import { browserSupportsWebAuthn, passkeyErrorMessage } from '../lib/passkey.js';
import { PASSWORD_STRENGTH_LABELS, passwordProblem, passwordStrength } from '../lib/password.js';
import { formatBytes, formatDate } from '../lib/upload.js';
import ConfirmModal from './ConfirmModal.js';
import Modal from './Modal.js';
import PromptModal from './PromptModal.js';
import LanguageSwitcher from './LanguageSwitcher.js';
import ThemeSwitcher from './ThemeSwitcher.js';

const GB = 1024 ** 3;

const ACTION_LABELS: Record<string, string> = {
  register: tr("注册"),
  invite_create: tr("生成邀请"),
  invite_revoke: tr("撤销邀请"),
  user_create: tr("创建用户"),
  user_disable: tr("禁用用户"),
  user_enable: tr("启用用户"),
  user_delete: tr("删除用户"),
  user_quota_change: tr("调整用户配额"),
  user_password_reset: tr("重置用户密码"),
  login: tr("登录"),
  login_failed: tr("登录失败"),
  passkey_login: tr("通行密钥登录"),
  downloader_restart: tr("重启下载器"),
  extract: tr("解压压缩包"),
  archive_download: tr("打包下载"),
  trash_purge_all: tr("清空回收站"),
  passkey_create: tr("添加通行密钥"),
  passkey_delete: tr("删除通行密钥"),
  share_create: tr("创建分享"),
  share_revoke: tr("撤销分享"),
  app_password_create: tr("创建应用密码"),
  app_password_revoke: tr("吊销应用密码"),
  password_change: tr("修改密码"),
  password_reset: tr("重置密码"),
  private_password_set: tr("设置私密短密码"),
  private_password_clear: tr("移除私密短密码"),
  private_unlock: tr("解锁私密文件夹"),
  private_lock: tr("锁定私密文件夹"),
  dav_put: tr("WebDAV 上传"),
  dav_mkcol: tr("WebDAV 新建目录"),
  dav_delete: tr("WebDAV 删除"),
  dav_move: tr("WebDAV 移动"),
  dav_copy: tr("WebDAV 复制"),
  trash: tr("移到回收站"),
  batch_trash: tr("批量删除"),
  batch_move: tr("批量移动"),
  upload: tr("上传文件"),
  download: tr("下载文件"),
  move: tr("移动文件"),
  rename: tr("重命名"),
  folder_create: tr("新建文件夹"),
  restore: tr("恢复文件")
};

function Section({ title, hint, children }: {title: string;hint?: string;children: React.ReactNode;}) {
  return (
    <section className="rounded-xl border border-slate-200 dark:border-white/10 bg-white/80 dark:bg-ink-900/50 p-5">
      <h2 className="text-sm font-medium text-slate-800 dark:text-slate-200">{title}</h2>
      {hint && <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>);

}

function CopyRow({ label, value }: {label: string;value: string;}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2">
      <span className="w-16 shrink-0 text-[11px] text-slate-500">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-slate-800 dark:text-slate-200">{value}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="shrink-0 rounded border border-slate-200 dark:border-white/10 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5">
        
        {copied ? tr("已复制") : tr("复制")}
      </button>
    </div>);

}

function PasswordStrength({ password }: {password: string;}) {
  const score = passwordStrength(password);
  const colors = ['bg-slate-300', 'bg-rose-400', 'bg-amber-400', 'bg-sky-400', 'bg-emerald-400'];
  return (
    <div className="mt-1 flex items-center gap-1">
      {[1, 2, 3, 4].map((step) =>
      <span
        key={step}
        className={`h-1 flex-1 rounded-full ${
        step <= score ? colors[score] : 'bg-slate-200 dark:bg-white/10'}`
        } />

      )}
      <span className="ml-1 w-9 text-right text-[10px] text-slate-500">
        {PASSWORD_STRENGTH_LABELS[score]}
      </span>
    </div>);

}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  strength = false






}: {label: string;value: string;onChange: (value: string) => void;autoComplete?: string;strength?: boolean;}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="block">
      <span className="text-[11px] text-slate-500">{label}</span>
      <div className="relative mt-1">
        <input
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 pr-12 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
        
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1 text-[11px] text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200">
          
          {visible ? tr("隐藏") : tr("显示")}
        </button>
      </div>
      {strength && value && <PasswordStrength password={value} />}
    </label>);

}

export default function SettingsView({ me, onMeChange }: {me: Me;onMeChange: (me: Me) => void;}) {
  const [passwords, setPasswords] = useState<AppPassword[] | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [invites, setInvites] = useState<AdminInvite[] | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [inviteToRevoke, setInviteToRevoke] = useState<AdminInvite | null>(null);
  const [userMsg, setUserMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [newUser, setNewUser] = useState({ email: '', password: '', quotaGb: '' });
  const [userBusy, setUserBusy] = useState(false);
  const [userAction, setUserAction] = useState<
    {kind: 'quota' | 'password' | 'toggle' | 'delete';user: AdminUser;} | null>(
    null);
  const [passkeys, setPasskeys] = useState<PasskeyItem[] | null>(null);
  const [passkeyName, setPasskeyName] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [audit, setAudit] = useState<AuditItem[] | null>(null);
  const [adminAudit, setAdminAudit] = useState<AdminAuditItem[] | null>(null);
  const [adminAuditTotal, setAdminAuditTotal] = useState(0);
  const [adminAuditBusy, setAdminAuditBusy] = useState(false);
  const [adminAuditMsg, setAdminAuditMsg] = useState<string | null>(null);
  const [adminAuditUser, setAdminAuditUser] = useState('');
  const [adminAuditAction, setAdminAuditAction] = useState('');
  const [adminAuditQuery, setAdminAuditQuery] = useState('');
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [cookies, setCookies] = useState<CookieStatus | null>(null);
  const [tools, setTools] = useState<{aria2: string;ffmpeg: string;ytdlp: string;} | null>(null);
  const [privateStatus, setPrivateStatus] = useState<PrivateStatus | null>(null);
  const [privateCode, setPrivateCode] = useState('');
  const [privateCodeBusy, setPrivateCodeBusy] = useState(false);
  const [privatePin, setPrivatePin] = useState('');
  const [privateBusy, setPrivateBusy] = useState(false);
  const [privateMsg, setPrivateMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [maskPrivatePin] = useState(
    () =>
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('-webkit-text-security', 'disc')
  );
  const [storage, setStorage] = useState<StorageOverview | null>(null);
  const [quotaGb, setQuotaGb] = useState('');
  const [quotaBusy, setQuotaBusy] = useState(false);
  const [quotaMsg, setQuotaMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [upgrading, setUpgrading] = useState<string | null>(null);
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const [restartMsg, setRestartMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [upgradeNote, setUpgradeNote] = useState<string | null>(null);
  const [emailValue, setEmailValue] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailOldCode, setEmailOldCode] = useState('');
  const [emailNewCode, setEmailNewCode] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [pwdCode, setPwdCode] = useState('');
  const [codeBusy, setCodeBusy] = useState<'email' | 'password' | null>(null);
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const [emailMsg, setEmailMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [pwdCurrent, setPwdCurrent] = useState('');
  const [pwdNext, setPwdNext] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ok: boolean;text: string;} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [pwd, logs, keys] = await Promise.all([
    api.listAppPasswords().catch(() => ({ items: [] })),
    api.listAudit(50).catch(() => ({ items: [] })),
    api.listPasskeys().catch(() => ({ items: [] }))]
    );
    setPasswords(pwd.items);
    setAudit(logs.items);
    setPasskeys(keys.items);
    setCookies(await api.cookieStatus().catch(() => null));
    setTools(await api.toolVersions().catch(() => null));
    const overview = await api.storageOverview().catch(() => null);
    setStorage(overview);
    if (overview) setQuotaGb(String(Math.round(overview.quotaBytes / 1024 ** 3 * 10) / 10));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadAdminAudit = async (offset: number, append: boolean) => {
    setAdminAuditBusy(true);
    setAdminAuditMsg(null);
    try {
      const result = await api.adminAudit({
        limit: 50,
        offset,
        userId: adminAuditUser || undefined,
        action: adminAuditAction || undefined,
        q: adminAuditQuery.trim() || undefined,
      });
      setAdminAudit((current) => (append ? [...(current ?? []), ...result.items] : result.items));
      setAdminAuditTotal(result.total);
    } catch (err) {
      setAdminAuditMsg(err instanceof Error ? err.message : tr("读取活动日志失败"));
    } finally {
      setAdminAuditBusy(false);
    }
  };

  useEffect(() => {
    if (me.isOwner) void loadAdminAudit(0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.isOwner]);

  const loadUsers = useCallback(async () => {
    if (!me.isOwner) return;
    try {
      setUsers((await api.adminListUsers()).items);
    } catch (err) {
      setUserMsg({ ok: false, text: err instanceof Error ? err.message : tr("读取用户列表失败") });
    }
  }, [me.isOwner]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const loadInvites = useCallback(async () => {
    if (!me.isOwner) return;
    try {
      setInvites((await api.adminListInvites()).items);
    } catch (err) {
      setInviteMsg({ ok: false, text: err instanceof Error ? err.message : tr("读取邀请列表失败") });
    }
  }, [me.isOwner]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  useEffect(() => {
    let alive = true;
    api.
    privateStatus().
    then((status) => {
      if (alive) setPrivateStatus(status);
    }).
    catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const sendPrivateCode = async () => {
    setPrivateCodeBusy(true);
    setPrivateMsg(null);
    try {
      await api.sendPrivateEmailCode();
      setPrivateMsg({ ok: true, text: tr`验证码已发送到 ${me.email}` });
    } catch (err) {
      setPrivateMsg({ ok: false, text: err instanceof Error ? err.message : tr("发送失败") });
    } finally {
      setPrivateCodeBusy(false);
    }
  };

  const savePrivatePassword = async () => {
    setPrivateMsg(null);
    if (!privateCode) {
      setPrivateMsg({ ok: false, text: tr("请先获取邮箱验证码") });
      return;
    }
    if (!/^\d{4,8}$/.test(privatePin)) {
      setPrivateMsg({ ok: false, text: tr("短密码必须是 4–8 位数字") });
      return;
    }
    setPrivateBusy(true);
    try {
      const result = await api.setPrivatePassword(privateCode, privatePin);
      setPrivateStatus({ hasPassword: result.hasPassword, unlocked: false, expiresAt: null });
      setPrivateCode('');
      setPrivatePin('');
      setPrivateMsg({ ok: true, text: tr("短密码已保存，进入私密文件时需要输入") });
    } catch (err) {
      setPrivateMsg({ ok: false, text: err instanceof Error ? err.message : tr("保存失败") });
    } finally {
      setPrivateBusy(false);
    }
  };

  const removePrivatePassword = async () => {
    setPrivateMsg(null);
    if (!privateCode) {
      setPrivateMsg({ ok: false, text: tr("请先获取邮箱验证码") });
      return;
    }
    setPrivateBusy(true);
    try {
      await api.setPrivatePassword(privateCode, null);
      setPrivateStatus({ hasPassword: false, unlocked: true, expiresAt: null });
      setPrivateCode('');
      setPrivatePin('');
      setPrivateMsg({ ok: true, text: tr("短密码已移除，进入私密文件不再需要输入") });
    } catch (err) {
      setPrivateMsg({ ok: false, text: err instanceof Error ? err.message : tr("移除失败") });
    } finally {
      setPrivateBusy(false);
    }
  };

  const createInvite = async () => {
    setInviteBusy(true);
    setInviteMsg(null);
    try {
      const result = await api.adminCreateInvite({});
      setInviteLink(`${window.location.origin}/join/${result.token}`);
      setInviteCopied(false);
      setInviteMsg({ ok: true, text: tr("邀请链接已生成") });
      await loadInvites();
    } catch (err) {
      setInviteMsg({ ok: false, text: err instanceof Error ? err.message : tr("生成失败") });
    } finally {
      setInviteBusy(false);
    }
  };

  const createUser = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newUser.email.trim() || !newUser.password) return;
    setUserBusy(true);
    setUserMsg(null);
    try {
      const quota = newUser.quotaGb.trim() ? Math.round(Number(newUser.quotaGb) * GB) : undefined;
      await api.adminCreateUser({
        email: newUser.email.trim(),
        password: newUser.password,
        quotaBytes: quota
      });
      setNewUser({ email: '', password: '', quotaGb: '' });
      setUserMsg({ ok: true, text: tr("用户已创建") });
      await loadUsers();
    } catch (err) {
      setUserMsg({ ok: false, text: err instanceof Error ? err.message : tr("创建失败") });
    } finally {
      setUserBusy(false);
    }
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createAppPassword(label.trim());
      setSecret(created.secret);
      setLabel('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("创建失败"));
    } finally {
      setBusy(false);
    }
  };

  const webdavUrl = `${window.location.origin}/dav`;

  const restartDownloader = async () => {
    setRestartMsg(null);
    await api.restartDownloader();
    setRestartMsg({ ok: true, text: tr("已发送重启指令，约 5–10 秒后恢复") });
    window.setTimeout(() => {
      void api.toolVersions().then(setTools).catch(() => {});
    }, 9000);
  };

  const addPasskey = async () => {
    setPasskeyBusy(true);
    setPasskeyMsg(null);
    try {
      if (!browserSupportsWebAuthn()) throw new Error(tr("当前浏览器不支持通行密钥"));
      const { challengeId, options } = await api.passkeyRegisterOptions();
      const response = await startRegistration({ optionsJSON: options });
      const created = await api.passkeyRegister({
        challengeId,
        response,
        name: passkeyName.trim() || undefined
      });
      setPasskeyName('');
      setPasskeys((current) => [created.passkey, ...(current ?? [])]);
      setPasskeyMsg({ ok: true, text: tr("已添加，下次登录可以直接用指纹 / 安全密钥") });
    } catch (err) {
      setPasskeyMsg({ ok: false, text: passkeyErrorMessage(err, tr("添加失败")) });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const removePasskey = async (id: string) => {
    setPasskeyBusy(true);
    setPasskeyMsg(null);
    try {
      await api.deletePasskey(id);
      setPasskeys((current) => (current ?? []).filter((item) => item.id !== id));
      setPasskeyMsg({ ok: true, text: tr("已删除") });
    } catch (err) {
      setPasskeyMsg({ ok: false, text: passkeyErrorMessage(err, tr("删除失败")) });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const sendCode = async (purpose: 'password') => {
    setCodeBusy(purpose);
    setCodeMsg(null);
    try {
      const result = await api.sendCode(purpose);
      setCodeMsg(
        result.delivery === 'log'
          ? tr("未配置 SMTP，验证码已写入服务端日志")
          : tr("验证码已发送到当前邮箱，10 分钟内有效"),
      );
    } catch (err) {
      setCodeMsg(err instanceof Error ? err.message : tr("发送失败"));
    } finally {
      setCodeBusy(null);
    }
  };

  const sendEmailCodes = async () => {
    const target = emailValue.trim();
    if (!target) return;
    setCodeBusy('email');
    setCodeMsg(null);
    setEmailMsg(null);
    try {
      await api.sendEmailCodes(target);
      setCodeMsg(tr`验证码已分别发到 ${me.email} 和 ${target}，各 10 分钟有效`);
    } catch (err) {
      setCodeMsg(err instanceof Error ? err.message : tr("发送失败"));
    } finally {
      setCodeBusy(null);
    }
  };

  const submitEmail = async (event: React.FormEvent) => {
    event.preventDefault();
    setEmailMsg(null);
    setEmailBusy(true);
    try {
      const result = await api.changeEmail(
        emailValue.trim(),
        me.smtpConfigured ?
        { oldCode: emailOldCode, newCode: emailNewCode } :
        { currentPassword: emailPassword }
      );
      onMeChange({ ...me, email: result.email });
      setEmailMsg({ ok: true, text: tr("邮箱已更新，WebDAV 客户端需要用新邮箱作为用户名") });
      setEmailValue('');
      setEmailPassword('');
      setEmailOldCode('');
      setEmailNewCode('');
    } catch (err) {
      setEmailMsg({ ok: false, text: err instanceof Error ? err.message : tr("修改失败") });
    } finally {
      setEmailBusy(false);
    }
  };

  const submitPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPwdMsg(null);
    const problem = passwordProblem(pwdNext);
    if (problem) {
      setPwdMsg({ ok: false, text: problem });
      return;
    }
    setPwdBusy(true);
    try {
      await api.changePassword(
        pwdNext,
        me.smtpConfigured ? { code: pwdCode } : { currentPassword: pwdCurrent }
      );
      setPwdMsg({ ok: true, text: tr("密码已更新，其他设备已强制退出登录") });
      setPwdCurrent('');
      setPwdNext('');
      setPwdCode('');
    } catch (err) {
      setPwdMsg({ ok: false, text: err instanceof Error ? err.message : tr("修改失败") });
    } finally {
      setPwdBusy(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-6">
      <Section
        title={tr("账号与密码")}
        hint={tr`当前登录：${me.email}。改邮箱${
        me.smtpConfigured ? tr('用原邮箱和新邮箱两个验证码') : tr('用当前密码')}；改密码${
        me.smtpConfigured ? tr('用发送到当前邮箱的验证码') : tr('用当前密码')}。`}>
        
        <form onSubmit={submitEmail} className="mb-5 space-y-3 border-b border-slate-200 pb-5 dark:border-white/10">
          <div className={me.smtpConfigured ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("新登录邮箱")}</span>
              <input
                type="email"
                value={emailValue}
                placeholder={me.email}
                onChange={(event) => setEmailValue(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
              
            </label>

            {me.smtpConfigured ?
            <>
                <label className="block">
                  <span className="text-[11px] text-slate-500">{tr("原邮箱验证码")}</span>
                  <input
                  value={emailOldCode}
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => setEmailOldCode(event.target.value.replace(/\D/g, ''))}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
                
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-500">{tr("新邮箱验证码")}</span>
                  <input
                  value={emailNewCode}
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => setEmailNewCode(event.target.value.replace(/\D/g, ''))}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
                
                </label>
              </> :

            <PasswordField
              label={tr("当前密码")}
              value={emailPassword}
              onChange={setEmailPassword}
              autoComplete="current-password" />

            }
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {me.smtpConfigured &&
            <button
              type="button"
              onClick={() => void sendEmailCodes()}
              disabled={
              codeBusy !== null ||
              !emailValue.trim() ||
              emailValue.trim().toLowerCase() === me.email.toLowerCase()
              }
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5">
              
                {codeBusy === 'email' ? tr("发送中…") : tr("发送验证码到两个邮箱")}
              </button>
            }
            <button
              type="submit"
              disabled={
              emailBusy ||
              !emailValue.trim() || (
              me.smtpConfigured ? emailOldCode.length !== 6 || emailNewCode.length !== 6 : !emailPassword)
              }
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5">
              
              {emailBusy ? tr("保存中…") : tr("保存邮箱")}
            </button>
          </div>

          {emailMsg &&
          <p
            className={`text-[11px] ${
            emailMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
            }>
            
              {emailMsg.text}
            </p>
          }
        </form>

        <form onSubmit={submitPassword} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <PasswordField
              label={tr("新密码")}
              value={pwdNext}
              onChange={setPwdNext}
              autoComplete="new-password"
              strength />
            

            {me.smtpConfigured ?
            <label className="block">
                <span className="text-[11px] text-slate-500">{tr("密码验证码")}</span>
                <div className="mt-1 flex gap-1">
                  <input
                  value={pwdCode}
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => setPwdCode(event.target.value.replace(/\D/g, ''))}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
                
                  <button
                  type="button"
                  onClick={() => void sendCode('password')}
                  disabled={codeBusy !== null}
                  className="shrink-0 rounded-lg border border-slate-200 px-3 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5">
                  
                    {codeBusy === 'password' ? tr("发送中…") : tr("发送")}
                  </button>
                </div>
              </label> :

            <PasswordField
              label={tr("当前密码")}
              value={pwdCurrent}
              onChange={setPwdCurrent}
              autoComplete="current-password" />

            }
          </div>

          <p className="text-[11px] text-slate-500">
            {tr("8 位以上，同时包含字母和数字，不能有连续字符（如 123、abc）。")}
          </p>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={pwdBusy || !pwdNext || (me.smtpConfigured ? pwdCode.length !== 6 : !pwdCurrent)}
              className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
              
              {pwdBusy ? tr("保存中…") : tr("修改密码")}
            </button>
            {pwdMsg &&
            <span
              className={`text-[11px] ${
              pwdMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
              }>
              
                {pwdMsg.text}
              </span>
            }
          </div>
        </form>

        {codeMsg && <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-500">{codeMsg}</p>}
      </Section>


      <Section
        title={tr("私密文件夹密码")}
        hint={tr("短密码 4–8 位数字，进入私密文件时使用，解锁 30 分钟后自动重新锁定；设置、修改、移除都需要邮箱验证码。")}>
        
        <p className="mb-3 text-[11px] text-slate-500">
          {privateStatus === null ? tr("读取中…") :

          privateStatus.hasPassword ? tr("已设置短密码：进入私密文件需要输入。") : tr("未设置短密码：进入私密文件不需要额外输入。")

          }
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-[11px] text-slate-500">{tr("短密码（4–8 位数字）")}</span>
            <input
              type={maskPrivatePin ? 'text' : 'password'}
              inputMode="numeric"
              maxLength={8}
              autoComplete={maskPrivatePin ? 'off' : 'new-password'}
              name="shiqu-private-pin-settings"
              data-lpignore="true"
              data-1p-ignore="true"
              data-form-type="other"
              value={privatePin}
              onChange={(event) => setPrivatePin(event.target.value.replace(/\D/g, ''))}
              placeholder={privateStatus?.hasPassword ? tr("输入新的短密码") : tr("例如 4–8 位数字")}
              style={maskPrivatePin ? { WebkitTextSecurity: 'disc' } as React.CSSProperties : undefined}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
          </label>
          <label className="block">
            <span className="text-[11px] text-slate-500">{tr("邮箱验证码（发送到")} {me.email}）</span>
            <div className="mt-1 flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={privateCode}
                onChange={(event) => setPrivateCode(event.target.value.replace(/\D/g, ''))}
                placeholder={tr("6 位验证码")}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
              
              <button
                type="button"
                disabled={privateCodeBusy}
                onClick={() => void sendPrivateCode()}
                className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
                
                {privateCodeBusy ? tr("发送中…") : tr("发送验证码")}
              </button>
            </div>
          </label>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={privateBusy || !privateCode || !privatePin}
            onClick={() => void savePrivatePassword()}
            className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
            
            {privateBusy ? tr("保存中…") : privateStatus?.hasPassword ? tr("修改短密码") : tr("设置短密码")}
          </button>
          {privateStatus?.hasPassword &&
          <button
            type="button"
            disabled={privateBusy || !privateCode}
            onClick={() => void removePrivatePassword()}
            className="rounded-lg border border-rose-500/30 px-4 py-1.5 text-xs text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300">
              {tr("移除短密码")}
            
          </button>
          }
        </div>

        {privateMsg &&
        <p
          className={`mt-2 text-[11px] ${
          privateMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
          }>
          
            {privateMsg.text}
          </p>
        }
      </Section>

      <Section
        title={tr("通行密钥（Passkey）")}
        hint={tr("用指纹 / Touch ID / 安全密钥登录，不用输密码。私钥只存在你的设备上，服务器只保存公钥；换设备需要重新添加。")}>
        
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-0 flex-1">
            <span className="text-[11px] text-slate-500">{tr("名称（可选）")}</span>
            <input
              value={passkeyName}
              onChange={(event) => setPasskeyName(event.target.value)}
              placeholder={tr("比如 MacBook / iPhone")}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
          </label>
          <button
            type="button"
            onClick={() => void addPasskey()}
            disabled={passkeyBusy}
            className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
            
            {passkeyBusy ? tr("处理中…") : tr("添加通行密钥")}
          </button>
        </div>

        {passkeyMsg &&
        <p
          className={`mt-2 text-[11px] ${
          passkeyMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
          }>
          
            {passkeyMsg.text}
          </p>
        }

        <ul className="mt-4 divide-y divide-slate-200 dark:divide-white/10">
          {(passkeys ?? []).map((item) =>
          <li key={item.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-xs text-slate-800 dark:text-slate-200">{item.name}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {tr("添加于")} {formatDate(item.createdAt)}
                  {item.lastUsedAt ? tr` · 上次使用 ${formatDate(item.lastUsedAt)}` : tr(" · 尚未使用")}
                </p>
              </div>
              <button
              type="button"
              onClick={() => void removePasskey(item.id)}
              disabled={passkeyBusy}
              className="shrink-0 rounded border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300">
                {tr("删除")}
              
            </button>
            </li>
          )}
          {passkeys && passkeys.length === 0 &&
          <li className="py-3 text-[11px] text-slate-500">{tr("还没有添加通行密钥。")}</li>
          }
        </ul>
      </Section>

      {me.isOwner &&
      <Section
        title={tr("用户管理")}
        hint={tr("仅系统所有者可见。禁用会踢下线并撤销该用户的分享；删除会彻底清理文件、分享、密钥与临时文件。")}>
        
          <form onSubmit={createUser} className="grid gap-2 sm:grid-cols-[1.4fr_1.2fr_0.7fr_auto]">
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("邮箱")}</span>
              <input
              type="email"
              required
              value={newUser.email}
              onChange={(event) => setNewUser((current) => ({ ...current, email: event.target.value }))}
              placeholder="user@example.com"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("初始密码")}</span>
              <input
              type="password"
              required
              value={newUser.password}
              onChange={(event) => setNewUser((current) => ({ ...current, password: event.target.value }))}
              placeholder={tr("≥8 位，字母+数字")}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("配额 GB（可选）")}</span>
              <input
              type="number"
              min={1}
              step="1"
              value={newUser.quotaGb}
              onChange={(event) => setNewUser((current) => ({ ...current, quotaGb: event.target.value }))}
              placeholder={tr("默认 50")}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
            
            </label>
            <button
            type="submit"
            disabled={userBusy}
            className="self-end rounded-lg bg-sky-500 px-4 py-2 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
            
              {userBusy ? tr("创建中…") : tr("创建用户")}
            </button>
          </form>

          {userMsg &&
        <p
          className={`mt-2 text-[11px] ${
          userMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
          }>
          
              {userMsg.text}
            </p>
        }

          <div className="mt-4 divide-y divide-slate-200 dark:divide-white/10">
            {users === null && <p className="py-3 text-[11px] text-slate-500">{tr("读取中…")}</p>}
            {users?.map((user) =>
          <div key={user.id} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm text-slate-800 dark:text-slate-200">
                    <span className="truncate">{user.email}</span>
                    {user.isOwner &&
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-300">
                        {tr("所有者")}
                      </span>
                }
                    {user.disabled &&
                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-300">
                        {tr("已禁用")}
                      </span>
                }
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {formatBytes(user.usedBytes)} / {formatBytes(user.quotaBytes)}
                    {user.lastLoginAt ? tr` · 最近登录 ${formatDate(user.lastLoginAt)}` : tr(" · 从未登录")}
                    {user.shareCount > 0 ? tr` · 分享 ${user.shareCount}` : ''}
                  </p>
                </div>

                {!user.isOwner &&
            <div className="flex flex-wrap gap-1">
                    <button
                type="button"
                onClick={() => setUserAction({ kind: 'quota', user })}
                className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
                      {tr("配额")}
                    
              </button>
                    <button
                type="button"
                onClick={() => setUserAction({ kind: 'password', user })}
                className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
                      {tr("重置密码")}
                    
              </button>
                    <button
                type="button"
                onClick={() => setUserAction({ kind: 'toggle', user })}
                className="rounded border border-amber-500/30 px-2 py-0.5 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300">
                
                      {user.disabled ? tr("启用") : tr("禁用")}
                    </button>
                    <button
                type="button"
                onClick={() => setUserAction({ kind: 'delete', user })}
                className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-300">
                      {tr("删除")}
                    
              </button>
                  </div>
            }
              </div>
          )}
            {users && users.length === 0 &&
          <p className="py-3 text-[11px] text-slate-500">{tr("还没有用户。")}</p>
          }
          </div>

          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-white/10">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm text-slate-800 dark:text-slate-200">{tr("邀请注册")}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {tr("生成链接发给对方，对方打开后填邮箱和密码即可注册。默认 50GB、7 天有效、1 人使用。")}
                </p>
              </div>
              <button
              type="button"
              disabled={inviteBusy}
              onClick={() => void createInvite()}
              className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
              
                {inviteBusy ? tr("生成中…") : tr("生成邀请链接")}
              </button>
            </div>

            {inviteMsg &&
          <p
            className={`mt-2 text-[11px] ${
            inviteMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
            }>
            
                {inviteMsg.text}
              </p>
          }

            <div className="mt-2 divide-y divide-slate-200 dark:divide-white/10">
              {invites === null && <p className="py-2 text-[11px] text-slate-500">{tr("读取中…")}</p>}
              {invites?.map((invite) => {
              const statusLabel = {
                active: tr("有效"),
                expired: tr("已过期"),
                used: tr("已用完"),
                revoked: tr("已撤销")
              }[invite.status];
              return (
                <div key={invite.id} className="flex flex-wrap items-center gap-2 py-2 text-[11px]">
                    <span className="text-slate-600 dark:text-slate-400">
                      {formatDate(invite.createdAt)} {tr("创建 ·")} {invite.usedCount}/{invite.maxUses} {tr("人 · 至")}{' '}
                      {formatDate(invite.expiresAt)} · {formatBytes(invite.quotaBytes)}
                    </span>
                    <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                    invite.status === 'active' ?
                    'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' :
                    'bg-slate-500/15 text-slate-500'}`
                    }>
                    
                      {statusLabel}
                    </span>
                    <span className="flex-1" />
                    {invite.status === 'active' &&
                  <button
                    type="button"
                    onClick={() => setInviteToRevoke(invite)}
                    className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-300">
                        {tr("撤销")}
                      
                  </button>
                  }
                  </div>);

            })}
              {invites && invites.length === 0 &&
            <p className="py-2 text-[11px] text-slate-500">{tr("还没有生成邀请链接。")}</p>
            }
            </div>
          </div>
        </Section>
      }

      {me.isOwner && (
        <Section
          title={tr("用户活动日志")}
          hint={tr("仅系统所有者可见。按时间倒序记录登录、上传、下载、文件操作、分享和管理操作。")}
        >
          <div className="flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("用户")}</span>
              <select
                value={adminAuditUser}
                onChange={(event) => setAdminAuditUser(event.target.value)}
                className="mt-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
              >
                <option value="">{tr("全部用户")}</option>
                {users?.map((user) => (
                  <option key={user.id} value={user.id}>{user.email}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] text-slate-500">{tr("操作")}</span>
              <select
                value={adminAuditAction}
                onChange={(event) => setAdminAuditAction(event.target.value)}
                className="mt-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
              >
                <option value="">{tr("全部操作")}</option>
                {Object.entries(ACTION_LABELS).map(([action, label]) => (
                  <option key={action} value={action}>{label}</option>
                ))}
              </select>
            </label>
            <label className="block min-w-[10rem] flex-1">
              <span className="text-[11px] text-slate-500">{tr("搜索")}</span>
              <input
                value={adminAuditQuery}
                onChange={(event) => setAdminAuditQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void loadAdminAudit(0, false);
                }}
                placeholder={tr("邮箱或文件名")}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100"
              />
            </label>
            <button
              type="button"
              disabled={adminAuditBusy}
              onClick={() => void loadAdminAudit(0, false)}
              className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {tr("筛选")}
            </button>
            <button
              type="button"
              disabled={adminAuditBusy}
              onClick={() => void loadAdminAudit(0, false)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
            >
              {adminAuditBusy ? tr("刷新中…") : tr("刷新")}
            </button>
          </div>

          {adminAuditMsg && <p className="mt-2 text-[11px] text-rose-600 dark:text-rose-300">{adminAuditMsg}</p>}

          <div className="mt-3 overflow-x-auto">
            {adminAudit === null ? (
              <p className="py-3 text-[11px] text-slate-500">{tr("加载中…")}</p>
            ) : adminAudit.length === 0 ? (
              <p className="py-3 text-[11px] text-slate-500">{tr("没有活动记录")}</p>
            ) : (
              <table className="w-full min-w-[720px] text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-white/10">
                    <th className="py-1.5 pr-3 font-normal">{tr("时间")}</th>
                    <th className="py-1.5 pr-3 font-normal">{tr("用户")}</th>
                    <th className="py-1.5 pr-3 font-normal">{tr("操作")}</th>
                    <th className="py-1.5 pr-3 font-normal">{tr("目标")}</th>
                    <th className="py-1.5 pr-3 font-normal">{tr("来源")}</th>
                    <th className="py-1.5 font-normal">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {adminAudit.map((item) => (
                    <tr key={item.id} className="border-b border-slate-200/70 last:border-0 dark:border-white/5">
                      <td className="whitespace-nowrap py-1.5 pr-3 font-mono text-slate-500">{formatDate(item.at)}</td>
                      <td className="max-w-[12rem] truncate py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                        {item.email ?? tr("（已删除用户）")}
                      </td>
                      <td className="whitespace-nowrap py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                        {ACTION_LABELS[item.action] ?? item.action}
                      </td>
                      <td className="max-w-[16rem] truncate py-1.5 pr-3 text-slate-500">{item.target ?? ''}</td>
                      <td className="py-1.5 pr-3 text-slate-500">{item.scope ?? ''}</td>
                      <td className="py-1.5 font-mono text-slate-500">{item.ip ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>{tr`共 ${adminAuditTotal} 条`}</span>
            {adminAudit !== null && adminAudit.length < adminAuditTotal && (
              <button
                type="button"
                disabled={adminAuditBusy}
                onClick={() => void loadAdminAudit(adminAudit.length, true)}
                className="rounded-lg border border-slate-200 px-3 py-1 text-xs text-slate-700 hover:bg-slate-900/5 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
              >
                {tr("加载更多")}
              </button>
            )}
          </div>
        </Section>
      )}

      <Section
        title={tr("存储配额")}
        hint={
        me.isOwner ? tr("逻辑用量按文件大小累计（同一内容存多份也各算一次）；物理占用是去重后 blob 的真实体积。") : tr("逻辑用量按文件大小累计；物理占用、去重和磁盘水位由系统所有者查看。")


        }>
        
        {storage === null && <p className="text-xs text-slate-500">{tr("读取中…")}</p>}
        {storage &&
        <div className="space-y-4">
            <div>
              <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-slate-500">
                <span>
                  {tr("已用")} {formatBytes(storage.usedBytes)}
                  {storage.reservedBytes > 0 && tr`（另有 ${formatBytes(storage.reservedBytes)} 上传/下载中预留）`}
                </span>
                <span>{tr("配额")} {formatBytes(storage.quotaBytes)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                <div
                className="h-full rounded-full bg-sky-500"
                style={{
                  width: `${Math.min(100, (storage.usedBytes + storage.reservedBytes) / Math.max(1, storage.quotaBytes) * 100)}%`
                }} />
              
              </div>
            </div>

            {me.isOwner && storage.blobBytes !== null && storage.blobCount !== null && storage.disk !== null &&
          <>
                <div className="grid gap-2 text-[11px] sm:grid-cols-2">
                  <div className="flex justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10">
                    <span className="text-slate-500">{tr("物理占用（去重后）")}</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytes(storage.blobBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10">
                    <span className="text-slate-500">{tr("文件块数量")}</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">{storage.blobCount}</span>
                  </div>
                  <div className="flex justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10">
                    <span className="text-slate-500">{tr("去重节省")}</span>
                    <span className="font-mono text-emerald-600 dark:text-emerald-300">
                      {formatBytes(Math.max(0, storage.usedBytes - storage.blobBytes))}
                    </span>
                  </div>
                  <div className="flex justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10">
                    <span className="text-slate-500">{tr("磁盘可用")}</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytes(storage.disk.freeBytes)} / {formatBytes(storage.disk.totalBytes)}
                    </span>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-slate-500">
                    <span>{tr("存储卷水位")}</span>
                    <span>{storage.disk.usedPercent}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div
                  className={`h-full rounded-full ${
                  storage.disk.usedPercent >= 95 ?
                  'bg-rose-500' :
                  storage.disk.usedPercent >= 85 ?
                  'bg-amber-500' :
                  'bg-emerald-500'}`
                  }
                  style={{ width: `${Math.min(100, storage.disk.usedPercent)}%` }} />
                
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-500">{tr("85% 告警、95% 拒绝新写入。")}</p>
                </div>
              </>
          }

            {me.isOwner &&
          <div className="border-t border-slate-200 pt-3 dark:border-white/10">
              <div className="flex flex-wrap items-end gap-2">
                <label className="block">
                  <span className="text-[11px] text-slate-500">{tr("调整配额（GB）")}</span>
                  <input
                  type="number"
                  min={1}
                  step="1"
                  value={quotaGb}
                  onChange={(event) => setQuotaGb(event.target.value)}
                  className="mt-1 w-28 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-800 outline-none focus:border-sky-500/60 dark:border-white/10 dark:bg-ink-950 dark:text-slate-100" />
                
                </label>
                <button
                type="button"
                disabled={quotaBusy || !quotaGb}
                onClick={() => {
                  const value = Number(quotaGb);
                  if (!Number.isFinite(value) || value < 1) {
                    setQuotaMsg({ ok: false, text: tr("至少 1GB") });
                    return;
                  }
                  setQuotaBusy(true);
                  setQuotaMsg(null);
                  void api.
                  setQuota(Math.round(value * 1024 ** 3)).
                  then(async () => {
                    setQuotaMsg({ ok: true, text: tr("配额已更新") });
                    const overview = await api.storageOverview().catch(() => null);
                    setStorage(overview);
                  }).
                  catch((err: Error) => setQuotaMsg({ ok: false, text: err.message })).
                  finally(() => setQuotaBusy(false));
                }}
                className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
                
                  {quotaBusy ? tr("保存中…") : tr("保存")}
                </button>
                <div className="flex gap-1">
                  {[50, 100, 200, 500, 1000].map((gb) =>
                <button
                  key={gb}
                  type="button"
                  onClick={() => setQuotaGb(String(gb))}
                  className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
                  
                      {gb}G
                    </button>
                )}
                </div>
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500">
                {tr("不能低于当前已用（")}{formatBytes(storage.usedBytes)}{tr("），也不能超过磁盘总量。")}
              </p>
              {quotaMsg &&
            <p
              className={`mt-1 text-[11px] ${
              quotaMsg.ok ?
              'text-emerald-600 dark:text-emerald-300' :
              'text-rose-600 dark:text-rose-300'}`
              }>
              
                  {quotaMsg.text}
                </p>
            }
            </div>
          }

            {!me.isOwner &&
          <p className="border-t border-slate-200 pt-3 text-[11px] text-slate-500 dark:border-white/10">
                {tr("配额由系统所有者统一管理，需要调整请联系管理员。")}
              </p>
          }
          </div>
        }
      </Section>

      <Section title={tr("外观")} hint={tr("跟随系统会随操作系统的深浅色设置自动切换。")}>
        <div className="flex flex-wrap items-center gap-3">
          <ThemeSwitcher />
          <LanguageSwitcher />
        </div>
      </Section>

      <Section
        title={tr("WebDAV 连接")}
        hint={tr("用「应用专用密码」连接，不要用登录密码 —— WebDAV 客户端会把密码明文存在本地。")}>
        
        <div className="space-y-2">
          <CopyRow label={tr("地址")} value={webdavUrl} />
          <CopyRow label={tr("用户名")} value={me.email} />
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
          {tr("rclone 示例：rclone lsd :webdav: --webdav-url")} {webdavUrl} --webdav-vendor other
          --webdav-user {me.email} {tr("--webdav-pass \"$(rclone obscure 密码)\"。 Windows 资源管理器可以直接用上面的 https 地址连接；若遇到证书或权限问题，rclone / RaiDrive 更稳。")}
        
        </p>
      </Section>

      <Section
        title={tr("站点 Cookies（yt-dlp）")}
        hint={tr("需要登录的视频站（B站会员、YouTube 私有视频等）可以用 cookies.txt。文件用 AES-256-GCM 加密存库，任务结束即删除临时明文。")}>
        
        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-lg border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/5">
            {tr("选择 cookies.txt")}
            <input
              type="file"
              accept=".txt,text/plain"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                void file.text().then(async (text) => {
                  try {
                    const status = await api.saveCookies(text);
                    setCookies(status);
                    setError(null);
                    await refresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : tr("保存失败"));
                  }
                });
              }} />
            
          </label>
          {cookies?.configured &&
          <button
            type="button"
            onClick={() =>
            void api.
            deleteCookies().
            then(async () => {
              setCookies({ configured: false, domains: 0, updatedAt: null });
              await refresh();
            }).
            catch((err: Error) => setError(err.message))
            }
            className="rounded border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10">
              {tr("删除 cookies")}
            
          </button>
          }
          <span className="text-[11px] text-slate-500">
            {cookies?.configured ? tr`已配置 ${cookies.domains} 个域名${cookies.updatedAt ? tr` · 更新于 ${formatDate(cookies.updatedAt)}` : ''}` : tr("尚未配置")
            }
          </span>
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
          {tr("只支持 Netscape 格式（浏览器扩展导出的 cookies.txt）。别用主账号；被风控的风险自负。")}
        </p>
      </Section>

      <Section title={tr("应用专用密码")} hint={tr("每个客户端一个，泄露了单独吊销即可。密码只显示一次。")}>
        {secret &&
        <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
            <p className="text-[11px] text-emerald-700 dark:text-emerald-200">{tr("新密码（只显示这一次）：")}</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="flex-1 break-all font-mono text-sm text-emerald-800 dark:text-emerald-100">{secret}</code>
              <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(secret)}
              className="shrink-0 rounded border border-emerald-500/40 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-200 hover:bg-emerald-500/10">
                {tr("复制")}
              
            </button>
            </div>
            <button
            type="button"
            onClick={() => setSecret(null)}
            className="mt-2 text-[11px] text-emerald-600 dark:text-emerald-300/70 hover:text-emerald-700 dark:text-emerald-200">
              {tr("我已保存，隐藏")}
            
          </button>
          </div>
        }

        <form onSubmit={create} className="flex gap-2">
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={tr("用途，比如 rclone / MacBook")}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-ink-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 outline-none placeholder:text-slate-400 dark:text-slate-600 focus:border-sky-500/60" />
          
          <button
            type="submit"
            disabled={busy || !label.trim()}
            className="shrink-0 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50">
            
            {busy ? tr("生成中…") : tr("生成")}
          </button>
        </form>
        {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>}

        <div className="mt-3 divide-y divide-slate-200/70 dark:divide-white/5">
          {passwords === null && <p className="py-3 text-xs text-slate-500">{tr("加载中…")}</p>}
          {passwords?.length === 0 && <p className="py-3 text-xs text-slate-500">{tr("还没有应用密码")}</p>}
          {passwords?.map((item) =>
          <div key={item.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-slate-800 dark:text-slate-200">{item.label}</p>
                <p className="text-[11px] text-slate-500">
                  {tr("创建")} {formatDate(item.createdAt)}
                  {item.lastUsedAt ? tr` · 最近使用 ${formatDate(item.lastUsedAt)}` : tr(" · 从未使用")}
                </p>
              </div>
              <button
              type="button"
              onClick={() =>
              void api.revokeAppPassword(item.id).then(refresh).catch((err: Error) => setError(err.message))
              }
              className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10">
                {tr("吊销")}
              
            </button>
            </div>
          )}
        </div>
      </Section>

      <Section
        title={tr("下载器工具")}
        hint={tr("yt-dlp 升级后立即生效，且会装在持久卷里，容器重建也不会丢；aria2 / ffmpeg 升级后需要重启 downloader 容器。")}>
        
        {tools === null && <p className="text-xs text-slate-500">{tr("读取中…")}</p>}
        {tools &&
        <div className="divide-y divide-slate-200/70 dark:divide-white/5">
            {(
          [
          ['ytdlp', 'yt-dlp', tools.ytdlp],
          ['aria2', 'aria2', tools.aria2],
          ['ffmpeg', 'ffmpeg', tools.ffmpeg]] as
          const).
          map(([key, name, version]) =>
          <div key={key} className="flex items-center gap-3 py-2">
                <span className="w-20 shrink-0 text-sm text-slate-800 dark:text-slate-200">{name}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-500">{version}</span>
                {me.isOwner &&
            <button
              type="button"
              disabled={upgrading !== null}
              onClick={() => {
                setUpgrading(key);
                setUpgradeNote(null);
                void api.
                upgradeTool(key).
                then(async (result) => {
                  setUpgradeNote(
                    `${result.tool}：${result.before} → ${result.after}` + (
                    result.restartRequired ? tr("（重启 downloader 容器后生效）") : tr("（已生效）"))
                  );
                  setTools(await api.toolVersions().catch(() => tools));
                }).
                catch((err: Error) => setUpgradeNote(tr`升级失败：${err.message}`)).
                finally(() => setUpgrading(null));
              }}
              className="shrink-0 rounded border border-slate-200 dark:border-white/10 px-2.5 py-1 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5 disabled:opacity-50">
              
                    {upgrading === key ? tr("升级中…") : tr("升级")}
                  </button>
            }
              </div>
          )}
          </div>
        }
        {!me.isOwner &&
        <p className="mt-2 text-[11px] text-slate-500">{tr("工具升级仅系统所有者可操作。")}</p>
        }
        {upgrading && <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-300">{tr("升级可能要几分钟，别关页面。")}</p>}
        {upgradeNote && <p className="mt-2 text-[11px] text-emerald-600 dark:text-emerald-300">{upgradeNote}</p>}

        {me.isOwner &&
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-white/10">
            <button
            type="button"
            onClick={() => setRestartConfirmOpen(true)}
            className="rounded-lg border border-amber-500/40 px-3 py-1.5 text-xs text-amber-700 hover:bg-amber-500/10 disabled:opacity-50 dark:text-amber-300">
              {tr("重启下载器")}
            
          </button>
            <span className="text-[11px] text-slate-500">{tr("会中断进行中的下载；重启后约 5–10 秒恢复。")}</span>
          </div>
        }
        {restartMsg &&
        <p
          className={`mt-2 text-[11px] ${
          restartMsg.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`
          }>
          
            {restartMsg.text}
          </p>
        }
      </Section>

      {userAction && (userAction.kind === 'quota' || userAction.kind === 'password') &&
      <PromptModal
        title={userAction.kind === 'quota' ? tr("调整用户配额") : tr("重置用户密码")}
        label={
        userAction.kind === 'quota' ? tr
        `新配额（GB）— ${userAction.user.email}` : tr
        `新密码 — ${userAction.user.email}`
        }
        initial={userAction.kind === 'quota' ? String(Math.round(userAction.user.quotaBytes / GB)) : ''}
        submitText={userAction.kind === 'quota' ? tr("保存") : tr("重置")}
        onSubmit={async (value) => {
          if (userAction.kind === 'quota') {
            const gb = Number(value);
            if (!Number.isFinite(gb) || gb < 1) throw new Error(tr("至少 1GB"));
            await api.adminUpdateUser(userAction.user.id, { quotaBytes: Math.round(gb * GB) });
            setUserMsg({ ok: true, text: tr`${userAction.user.email} 的配额已更新` });
          } else {
            await api.adminUpdateUser(userAction.user.id, { password: value });
            setUserMsg({ ok: true, text: tr`${userAction.user.email} 的密码已重置，其他会话已失效` });
          }
          await loadUsers();
        }}
        onClose={() => setUserAction(null)} />

      }

      {userAction && (userAction.kind === 'toggle' || userAction.kind === 'delete') &&
      <ConfirmModal
        title={userAction.kind === 'delete' ? tr("删除用户") : userAction.user.disabled ? tr("启用用户") : tr("禁用用户")}
        confirmText={userAction.kind === 'delete' ? tr("删除") : userAction.user.disabled ? tr("启用") : tr("禁用")}
        tone={userAction.kind === 'delete' ? 'danger' : 'warning'}
        message={
        userAction.kind === 'delete' ?
        <>
                「{userAction.user.email}{tr("」及其全部文件（")}{formatBytes(userAction.user.usedBytes)}{tr("）、分享、通行密钥、 应用密码会被永久删除，无法恢复。该用户有进行中的下载任务时会被拒绝。")}
              
        </> :
        userAction.user.disabled ?
        <>{tr("启用后该账号可以重新登录；禁用时撤销的分享不会自动恢复。")}</> :

        <>
                {tr("禁用后「")}{userAction.user.email}{tr("」无法登录 / WebDAV，现有会话会被踢下线， 进行中的分享会被撤销。文件会保留。")}
              
        </>

        }
        onConfirm={async () => {
          if (userAction.kind === 'delete') {
            const result = await api.adminDeleteUser(userAction.user.id);
            setUserMsg({
              ok: true,
              text: tr`已删除 ${userAction.user.email}（${result.removedNodes} 个节点，释放 ${formatBytes(result.freedBytes)}）`
            });
          } else {
            await api.adminUpdateUser(userAction.user.id, { disabled: !userAction.user.disabled });
            setUserMsg({
              ok: true,
              text: tr`${userAction.user.email} 状态已更新：${userAction.user.disabled ? tr('已启用') : tr('已禁用')}`
            });
          }
          await loadUsers();
          const overview = await api.storageOverview().catch(() => null);
          setStorage(overview);
        }}
        onClose={() => setUserAction(null)} />

      }

      {inviteLink &&
      <Modal title={tr("邀请链接")} onClose={() => setInviteLink(null)}>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {tr("链接只显示这一次，关闭后如需再发请重新生成。对方注册后会自动登录。")}
          </p>
          <div className="mt-3 flex items-center gap-2">
            <input
            readOnly
            value={inviteLink}
            onFocus={(event) => event.currentTarget.select()}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 outline-none dark:border-white/10 dark:bg-ink-950 dark:text-slate-200" />
          
            <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(inviteLink).then(() => {
                setInviteCopied(true);
                window.setTimeout(() => setInviteCopied(false), 1500);
              });
            }}
            className="shrink-0 rounded-lg bg-sky-500 px-3 py-2 text-xs font-medium text-slate-950 hover:bg-sky-400">
            
              {inviteCopied ? tr("已复制") : tr("复制")}
            </button>
          </div>
          <p className="mt-3 text-[11px] text-slate-500">
            {tr("默认配额")} {formatBytes(invites?.[0]?.quotaBytes ?? 50 * GB)}{tr("，7 天内有效，1 人使用。")}
          </p>
        </Modal>
      }

      {inviteToRevoke &&
      <ConfirmModal
        title={tr("撤销邀请")}
        confirmText={tr("撤销")}
        tone="warning"
        message={<>{tr("撤销后这个邀请链接立即失效，已经注册的用户不受影响。")}</>}
        onConfirm={async () => {
          await api.adminRevokeInvite(inviteToRevoke.id);
          setInviteToRevoke(null);
          setInviteMsg({ ok: true, text: tr("邀请已撤销") });
          await loadInvites();
        }}
        onClose={() => setInviteToRevoke(null)} />

      }

      {restartConfirmOpen &&
      <ConfirmModal
        title={tr("重启下载器")}
        message={
        <>
              {tr("重启会中断")}<strong className="text-slate-900 dark:text-white">{tr("正在进行的下载任务")}</strong>{tr("， 已暂停/排队的任务需要重新开始。确定继续？")}
            
        </>
        }
        confirmText={tr("重启")}
        tone="warning"
        onConfirm={restartDownloader}
        onClose={() => setRestartConfirmOpen(false)} />

      }

      <Section title={tr("审计日志")} hint={tr("最近 50 条：登录、分享、WebDAV 写操作、批量操作。")}>
        {audit === null && <p className="text-xs text-slate-500">{tr("加载中…")}</p>}
        {audit?.length === 0 && <p className="text-xs text-slate-500">{tr("还没有记录")}</p>}
        <div className="max-h-80 overflow-auto">
          {audit?.map((item) =>
          <div key={item.id} className="flex items-center gap-3 border-b border-slate-200/70 dark:border-white/5 py-1.5 text-[11px] last:border-0">
              <span className="w-32 shrink-0 font-mono text-slate-500">{formatDate(item.at)}</span>
              <span className="w-24 shrink-0 text-slate-700 dark:text-slate-300">{ACTION_LABELS[item.action] ?? item.action}</span>
              <span className="min-w-0 flex-1 truncate text-slate-500">{item.target ?? ''}</span>
              <span className="w-16 shrink-0 text-right text-slate-400 dark:text-slate-600">{item.scope ?? ''}</span>
            </div>
          )}
        </div>
      </Section>
    </div>);

}