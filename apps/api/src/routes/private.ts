import {
  findUserById,
  getPrivatePasswordHash,
  hashPassword,
  lockPrivateSession,
  setPrivatePassword,
  unlockPrivateSession,
  verifyPassword,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../lib/http.js';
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

  app.post('/api/v1/private/password', async (request) => {
    const user = requireUser(request);
    const body = request.body as { currentPassword?: unknown; newPassword?: unknown } | undefined;
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    if (body?.newPassword === undefined) {
      throw new ApiError(400, 'bad_request', 'newPassword 必填；传 null 表示移除短密码');
    }
    const newPassword = body.newPassword;

    const account = await findUserById(ctx.pool, user.id);
    if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
      throw new ApiError(401, 'bad_current_password', '登录密码不正确');
    }

    if (newPassword !== null && newPassword !== undefined && newPassword !== '') {
      if (typeof newPassword !== 'string' || !PIN_RE.test(newPassword)) {
        throw new ApiError(400, 'bad_private_password', '短密码必须是 4–8 位数字');
      }
    } else {
      // 空值 = 关闭私密文件夹密码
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
