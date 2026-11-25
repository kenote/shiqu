import {
  consumeInvite,
  createSession,
  createUser,
  findInviteByToken,
  findUserByEmail,
  inviteIsUsable,
  refundInvite,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../lib/http.js';
import { passwordProblem } from '../lib/password-policy.js';
import { SESSION_COOKIE } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 60 * 1000;
const attempts = new Map<string, { count: number; resetAt: number }>();

function guard(ip: string): void {
  const now = Date.now();
  const record = attempts.get(ip);
  if (!record || record.resetAt < now) {
    attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  if (record.count >= MAX_ATTEMPTS) {
    throw new ApiError(429, 'too_many_attempts', '尝试次数过多，请稍后再试');
  }
  record.count += 1;
}

function readToken(request: FastifyRequest): string {
  const { token } = request.params as { token?: string };
  if (!token || token.length < 8 || token.length > 200) {
    throw new ApiError(404, 'invite_invalid', '邀请链接无效、已过期或已被使用');
  }
  return token;
}

export async function registerInviteRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/v1/invites/:token', async (request) => {
    const invite = await findInviteByToken(ctx.pool, readToken(request));
    if (!invite || !inviteIsUsable(invite)) {
      throw new ApiError(404, 'invite_invalid', '邀请链接无效、已过期或已被使用');
    }
    return {
      valid: true,
      expiresAt: invite.expiresAt.toISOString(),
      maxUses: invite.maxUses,
      usedCount: invite.usedCount,
      remainingUses: invite.maxUses - invite.usedCount,
      quotaBytes: invite.quotaBytes ?? ctx.config.defaultQuotaBytes,
    };
  });

  app.post('/api/v1/invites/:token/register', async (request, reply) => {
    guard(request.ip);
    const token = readToken(request);
    const body = request.body as { email?: unknown; password?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    const problem = passwordProblem(password);
    if (problem) throw new ApiError(400, 'weak_password', problem);
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经注册过了，直接登录即可');
    }

    const invite = await consumeInvite(ctx.pool, token);
    if (!invite) {
      throw new ApiError(410, 'invite_invalid', '邀请链接无效、已过期或已被使用');
    }

    let created: { id: string; rootId: string };
    try {
      created = await createUser(ctx.pool, {
        email,
        password,
        quotaBytes: invite.quotaBytes ?? ctx.config.defaultQuotaBytes,
      });
    } catch (err) {
      await refundInvite(ctx.pool, invite.id);
      if ((err as { code?: string }).code === '23505') {
        throw new ApiError(409, 'email_taken', '这个邮箱已经注册过了，直接登录即可');
      }
      throw err;
    }

    attempts.delete(request.ip);
    const session = await createSession(ctx.pool, created.id, ctx.config.sessionTtlDays, {
      ua: request.headers['user-agent'] ?? null,
      ip: request.ip,
    });
    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: ctx.config.cookieSecure,
      maxAge: ctx.config.sessionTtlDays * 24 * 60 * 60,
    });

    void writeAudit(ctx.pool, {
      userId: created.id,
      action: 'register',
      target: email,
      scope: 'invite',
      ip: request.ip,
      ua: request.headers['user-agent'] ?? null,
    });

    return { ok: true, user: { id: created.id, email } };
  });
}
