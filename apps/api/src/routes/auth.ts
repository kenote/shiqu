import {
  changePassword,
  CodeError,
  consumeCode,
  consumeCodes,
  createSession,
  destroySession,
  isOwner,
  issueCode,
  setEmail,
  setPassword,
  writeAudit,
  findUserByEmail,
  listAudit,
  reservedUploadBytes,
  verifyPassword,
} from '@shiqu/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../lib/http.js';
import { createMailer } from '../lib/mailer.js';
import { passwordProblem } from '../lib/password-policy.js';
import { requireUser, SESSION_COOKIE } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;

interface FailureRecord {
  count: number;
  resetAt: number;
}

const failures = new Map<string, FailureRecord>();

function clientKey(request: FastifyRequest, email: string): string {
  return `${request.ip}|${email.toLowerCase()}`;
}

function assertNotLocked(key: string): void {
  const record = failures.get(key);
  if (!record) return;
  if (record.resetAt < Date.now()) {
    failures.delete(key);
    return;
  }
  if (record.count >= MAX_FAILURES) {
    const seconds = Math.ceil((record.resetAt - Date.now()) / 1000);
    throw new ApiError(429, 'too_many_attempts', `尝试过于频繁，请 ${seconds} 秒后再试`);
  }
}

function recordFailure(key: string): void {
  const now = Date.now();
  const record = failures.get(key);
  if (!record || record.resetAt < now) {
    failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  record.count += 1;
}

function sessionPayload(
  user: { id: string; email: string; quotaBytes: number; usedBytes: number },
  reserved: number,
  isOwnerAccount: boolean,
  smtpConfigured: boolean,
) {
  return {
    id: user.id,
    email: user.email,
    quotaBytes: user.quotaBytes,
    usedBytes: user.usedBytes,
    reservedBytes: reserved,
    isOwner: isOwnerAccount,
    smtpConfigured,
  };
}

export async function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const mailer = createMailer({
    host: ctx.config.smtpHost,
    port: ctx.config.smtpPort,
    secure: ctx.config.smtpSecure,
    user: ctx.config.smtpUser,
    pass: ctx.config.smtpPass,
    from: ctx.config.smtpFrom,
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const body = request.body as { email?: unknown; password?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!email || !password) {
      throw new ApiError(400, 'bad_request', '邮箱和密码都必填');
    }

    const key = clientKey(request, email);
    assertNotLocked(key);

    const user = await findUserByEmail(ctx.pool, email);
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;

    if (!user || !ok) {
      recordFailure(key);
      void writeAudit(ctx.pool, {
        action: 'login_failed',
        target: email,
        scope: 'web',
        ip: request.ip,
        ua: request.headers['user-agent'] ?? null,
      });
      throw new ApiError(401, 'invalid_credentials', '邮箱或密码错误');
    }

    failures.delete(key);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'login',
      scope: 'web',
      ip: request.ip,
      ua: request.headers['user-agent'] ?? null,
    });

    const session = await createSession(ctx.pool, user.id, ctx.config.sessionTtlDays, {
      ua: request.headers['user-agent'] ?? null,
      ip: request.ip,
    });

    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      // 阶段 A 没有 TLS，Secure 由 COOKIE_SECURE 控制；上 Caddy 后置 true
      secure: ctx.config.cookieSecure,
      maxAge: ctx.config.sessionTtlDays * 24 * 60 * 60,
    });

    const reserved = await reservedUploadBytes(ctx.pool, user.id);
    const owner = await isOwner(ctx.pool, user.id);
    return {
      user: sessionPayload(user, reserved, owner, mailer.configured),
      expiresAt: session.expiresAt.toISOString(),
    };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const token = request.sessionToken;
    if (token) await destroySession(ctx.pool, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.code(204);
    return null;
  });

  app.patch('/api/v1/auth/email', async (request) => {
    const user = requireUser(request);
    const body = request.body as
      | { email?: unknown; currentPassword?: unknown; oldCode?: unknown; newCode?: unknown }
      | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const oldCode = typeof body?.oldCode === 'string' ? body.oldCode.trim() : '';
    const newCode = typeof body?.newCode === 'string' ? body.newCode.trim() : '';

    if (!email) throw new ApiError(400, 'bad_request', '新邮箱必填');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ApiError(400, 'bad_request', '新邮箱和当前邮箱相同');
    }
    // 先查占用，免得验证码验完了才发现邮箱被占
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
    }

    if (mailer.configured) {
      // 配了 SMTP：不用密码，原邮箱 + 新邮箱各一个验证码
      if (!oldCode || !newCode) {
        throw new ApiError(400, 'bad_request', '需要原邮箱和新邮箱的验证码');
      }
      let failed: number | null;
      try {
        failed = await consumeCodes(ctx.pool, user.id, [
          { purpose: 'email_old', code: oldCode, target: user.email },
          { purpose: 'email_new', code: newCode, target: email },
        ]);
      } catch (err) {
        if (err instanceof CodeError) throw new ApiError(400, err.code, err.message);
        throw err;
      }
      if (failed === 0) throw new ApiError(400, 'bad_code', '原邮箱验证码不正确');
      if (failed === 1) throw new ApiError(400, 'bad_code', '新邮箱验证码不正确');
    } else {
      // 没配 SMTP：所有账号都用当前密码
      if (!currentPassword) throw new ApiError(400, 'bad_request', '未配置 SMTP，需要当前密码');
      const account = await findUserByEmail(ctx.pool, user.email);
      if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
        throw new ApiError(401, 'bad_current_password', '当前密码不正确');
      }
    }

    try {
      await setEmail(ctx.pool, user.id, email);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
      }
      throw err;
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'email_change',
      target: email,
      scope: 'web',
      ip: request.ip,
    });

    return { email };
  });

  // 改邮箱的验证码：原邮箱一个、新邮箱一个，两个都通过才能改
  app.post('/api/v1/auth/email/code', async (request) => {
    const user = requireUser(request);
    const body = request.body as { email?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';

    if (!mailer.configured) {
      throw new ApiError(400, 'smtp_not_configured', '未配置 SMTP，改邮箱请用当前密码');
    }
    if (!email) throw new ApiError(400, 'bad_request', '新邮箱必填');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ApiError(400, 'bad_request', '新邮箱和当前邮箱相同');
    }
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
    }

    let oldCode: string;
    let newCode: string;
    try {
      oldCode = await issueCode(ctx.pool, user.id, 'email_old', user.email);
      newCode = await issueCode(ctx.pool, user.id, 'email_new', email);
    } catch (err) {
      if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
      throw err;
    }

    try {
      await mailer.send(
        user.email,
        '石渠：修改登录邮箱（确认原邮箱）',
        `你的验证码是 ${oldCode}，10 分钟内有效。\n用于确认原邮箱 ${user.email} 是你本人。\n如果不是你本人操作，请忽略这封邮件。`,
      );
      await mailer.send(
        email,
        '石渠：修改登录邮箱（确认新邮箱）',
        `你的验证码是 ${newCode}，10 分钟内有效。\n用于确认把登录邮箱改成 ${email}。\n如果不是你本人操作，请忽略这封邮件。`,
      );
    } catch (err) {
      request.log.error({ err, target: email }, 'send email change code failed');
      throw new ApiError(502, 'mail_failed', '验证码邮件发送失败，请检查 SMTP 配置或稍后重试');
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'auth_code_sent',
      target: 'email_change',
      scope: 'smtp',
      ip: request.ip,
    });

    return { ok: true, delivery: 'smtp' as const };
  });

  app.post('/api/v1/auth/password', async (request) => {
    const user = requireUser(request);
    const body = request.body as
      | { currentPassword?: unknown; newPassword?: unknown; code?: unknown }
      | undefined;
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    const code = typeof body?.code === 'string' ? body.code.trim() : '';

    const problem = passwordProblem(newPassword);
    if (problem) throw new ApiError(400, 'weak_password', problem);

    const account = await findUserByEmail(ctx.pool, user.email);
    if (!account) throw new ApiError(401, 'unauthenticated', '账号不存在');
    if (await verifyPassword(newPassword, account.passwordHash)) {
      throw new ApiError(400, 'bad_password', '新密码不能和当前密码相同');
    }

    if (mailer.configured) {
      // 配了 SMTP：邮箱验证码，不用当前密码
      if (!code) throw new ApiError(400, 'bad_request', '需要邮箱验证码');
      try {
        const ok = await consumeCode(ctx.pool, user.id, 'password', code);
        if (!ok) throw new ApiError(400, 'bad_code', '验证码不正确');
      } catch (err) {
        if (err instanceof CodeError) throw new ApiError(400, err.code, err.message);
        throw err;
      }
      await setPassword(ctx.pool, user.id, newPassword, request.sessionToken);
    } else {
      // 没配 SMTP：当前密码
      if (!currentPassword) throw new ApiError(400, 'bad_request', '未配置 SMTP，需要当前密码');
      const result = await changePassword(
        ctx.pool,
        user.id,
        currentPassword,
        newPassword,
        request.sessionToken,
      );
      if (result !== 'ok') throw new ApiError(401, 'bad_current_password', '当前密码不正确');
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'password_change',
      scope: 'web',
      ip: request.ip,
    });

    return { ok: true };
  });

  app.get('/api/v1/audit', async (request) => {
    const user = requireUser(request);
    const query = request.query as { limit?: string } | undefined;
    const limit = Number(query?.limit ?? '50');
    return { items: await listAudit(ctx.pool, user.id, Number.isFinite(limit) ? limit : 50) };
  });

  app.get('/api/v1/auth/me', async (request) => {
    const user = requireUser(request);
    const reserved = await reservedUploadBytes(ctx.pool, user.id);
    const owner = await isOwner(ctx.pool, user.id);
    return { user: sessionPayload(user, reserved, owner, mailer.configured) };
  });

  // 改密码验证码：配置了 SMTP 才能用（未配置时用当前密码）；改邮箱走 /auth/email/code
  app.post('/api/v1/auth/code', async (request) => {
    const user = requireUser(request);
    const body = request.body as { purpose?: unknown } | undefined;
    const purpose = body?.purpose === 'password' ? 'password' : null;
    if (!purpose) throw new ApiError(400, 'bad_request', 'purpose 只能是 password');
    if (!mailer.configured) {
      throw new ApiError(400, 'smtp_not_configured', '未配置 SMTP，改密码请用当前密码');
    }

    try {
      const code = await issueCode(ctx.pool, user.id, purpose);
      const label = '修改登录密码';
      const delivery = await mailer.send(
        user.email,
        `石渠：${label}验证码`,
        `你的验证码是 ${code}，10 分钟内有效。\n如果不是你本人操作，请忽略这封邮件。`,
      );
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'auth_code_sent',
        target: purpose,
        scope: delivery,
        ip: request.ip,
      });
      return { ok: true, delivery, hint: delivery === 'log' ? '未配置 SMTP，验证码已写入服务端日志' : undefined };
    } catch (err) {
      if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
      throw err;
    }
  });
}
