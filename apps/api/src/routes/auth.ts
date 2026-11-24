import {
  changePassword,
  createSession,
  destroySession,
  setEmail,
  writeAudit,
  findUserByEmail,
  listAudit,
  reservedUploadBytes,
  verifyPassword,
} from '@shiqu/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../lib/http.js';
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

function sessionPayload(user: { id: string; email: string; quotaBytes: number; usedBytes: number }, reserved: number) {
  return {
    id: user.id,
    email: user.email,
    quotaBytes: user.quotaBytes,
    usedBytes: user.usedBytes,
    reservedBytes: reserved,
  };
}

export async function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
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
    return { user: sessionPayload(user, reserved), expiresAt: session.expiresAt.toISOString() };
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
    const body = request.body as { email?: unknown; currentPassword?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';

    if (!email || !currentPassword) throw new ApiError(400, 'bad_request', '新邮箱和当前密码都必填');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ApiError(400, 'bad_request', '新邮箱和当前邮箱相同');
    }

    const account = await findUserByEmail(ctx.pool, user.email);
    if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
      throw new ApiError(401, 'bad_current_password', '当前密码不正确');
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

  app.post('/api/v1/auth/password', async (request) => {
    const user = requireUser(request);
    const body = request.body as { currentPassword?: unknown; newPassword?: unknown } | undefined;
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !newPassword) {
      throw new ApiError(400, 'bad_request', '当前密码和新密码都必填');
    }
    if (newPassword.length < 8) throw new ApiError(400, 'weak_password', '新密码至少 8 位');
    if (newPassword.length > 128) throw new ApiError(400, 'bad_request', '新密码太长了');
    if (newPassword === currentPassword) throw new ApiError(400, 'bad_request', '新密码不能和当前密码相同');

    const result = await changePassword(
      ctx.pool,
      user.id,
      currentPassword,
      newPassword,
      request.sessionToken,
    );
    if (result !== 'ok') throw new ApiError(401, 'bad_current_password', '当前密码不正确');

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
    return { user: sessionPayload(user, reserved) };
  });
}
