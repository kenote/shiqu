import {
  CodeError,
  consumeCodes,
  getPrivatePasswordHash,
  issueCode,
  hashPassword,
  lockPrivateSession,
  setPrivatePassword,
  unlockPrivateSession,
  verifyPassword,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../lib/http.js';
import { createMailer } from '../lib/mailer.js';
import { codeMail, requestLanguage } from '../lib/mail-templates.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const PIN_RE = /^\d{4,8}$/;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
const failures = new Map<string, { count: number; resetAt: number }>();

function assertNotLocked(userId: string): void {
  const record = failures.get(userId);
  if (!record) return;
  if (record.resetAt < Date.now()) {
    failures.delete(userId);
    return;
  }
  if (record.count >= MAX_FAILURES) {
    throw new ApiError(429, 'too_many_attempts', '短密码错误次数过多，请 5 分钟后再试');
  }
}

function recordFailure(userId: string): void {
  const record = failures.get(userId);
  if (!record || record.resetAt < Date.now()) {
    failures.set(userId, { count: 1, resetAt: Date.now() + WINDOW_MS });
    return;
  }
  record.count += 1;
}

export async function registerPrivateRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const mailer = createMailer({
    host: ctx.config.smtpHost,
    port: ctx.config.smtpPort,
    secure: ctx.config.smtpSecure,
    user: ctx.config.smtpUser,
    pass: ctx.config.smtpPass,
    from: ctx.config.smtpFrom,
  });
  app.get('/api/v1/private/status', async (request) => {
    const user = requireUser(request);
    const hash = await getPrivatePasswordHash(ctx.pool, user.id);
    const until = user.privateUnlockedUntil;
    const unlocked = !hash || (until !== null && until.getTime() > Date.now());
    return {
      hasPassword: hash !== null,
      unlocked,
      expiresAt: unlocked && until ? until.toISOString() : null,
    };
  });

  app.post('/api/v1/private/email-code', async (request) => {
    const user = requireUser(request);
    if (!mailer.configured) {
      throw new ApiError(503, 'smtp_not_configured', '邮件服务未配置，暂时不能设置私密文件夹密码');
    }
    try {
      const code = await issueCode(ctx.pool, user.id, 'private_password', user.email);
      const mail = codeMail(requestLanguage(request), 'private', code);
      await mailer.send(user.email, mail.subject, mail.text);
    } catch (err) {
      if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
      request.log.error({ err }, '发送私密文件夹密码验证码失败');
      throw new ApiError(502, 'mail_failed', '验证码发送失败，请稍后再试');
    }
    return { ok: true, message: `验证码已发送到 ${user.email}` };
  });

  app.post('/api/v1/private/password', async (request) => {
    const user = requireUser(request);
    const body = request.body as { code?: unknown; newPassword?: unknown } | undefined;
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (body?.newPassword === undefined) {
      throw new ApiError(400, 'bad_request', 'newPassword 必填；传 null 表示移除短密码');
    }
    if (!code) throw new ApiError(400, 'bad_code', '请先获取邮箱验证码');
    const newPassword = body.newPassword;

    if (newPassword !== null && newPassword !== '') {
      if (typeof newPassword !== 'string' || !PIN_RE.test(newPassword)) {
        throw new ApiError(400, 'bad_private_password', '短密码必须是 4–8 位数字');
      }
    }

    try {
      const failed = await consumeCodes(ctx.pool, user.id, [
        { purpose: 'private_password', code, target: user.email },
      ]);
      if (failed !== null) throw new ApiError(400, 'bad_code', '验证码不正确或已过期');
    } catch (err) {
      if (err instanceof CodeError) {
        const status = err.code === 'too_many' ? 429 : 400;
        throw new ApiError(status, err.code, err.message);
      }
      throw err;
    }

    if (newPassword === null || newPassword === '') {
      await setPrivatePassword(ctx.pool, user.id, null);
      failures.delete(user.id);
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'private_password_clear',
        scope: 'web',
        ip: request.ip,
      });
      return { hasPassword: false };
    }

    await setPrivatePassword(ctx.pool, user.id, await hashPassword(newPassword as string));
    failures.delete(user.id);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'private_password_set',
      scope: 'web',
      ip: request.ip,
    });
    return { hasPassword: true };
  });

  app.post('/api/v1/private/unlock', async (request) => {
    const user = requireUser(request);
    const hash = await getPrivatePasswordHash(ctx.pool, user.id);
    if (!hash) return { unlocked: true, hasPassword: false, expiresAt: null };

    assertNotLocked(user.id);
    const body = request.body as { password?: unknown } | undefined;
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!(await verifyPassword(password, hash))) {
      recordFailure(user.id);
      throw new ApiError(401, 'bad_private_password', '短密码不正确');
    }

    const token = request.sessionToken;
    if (!token) throw new ApiError(401, 'unauthenticated', '会话已失效');
    const expiresAt = await unlockPrivateSession(ctx.pool, token, 30);
    failures.delete(user.id);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'private_unlock',
      scope: 'web',
      ip: request.ip,
    });
    return { unlocked: true, hasPassword: true, expiresAt: expiresAt.toISOString() };
  });

  app.post('/api/v1/private/lock', async (request) => {
    const user = requireUser(request);
    const token = request.sessionToken;
    if (token) await lockPrivateSession(ctx.pool, token);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'private_lock',
      scope: 'web',
      ip: request.ip,
    });
    return { ok: true };
  });
}
