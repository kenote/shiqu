import cookie from '@fastify/cookie';
import { findSessionUser, type SessionUser } from '@shiqu/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../server.js';
import { ApiError } from '../lib/http.js';

export const SESSION_COOKIE = 'shiq_sid';

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
    sessionToken?: string;
  }
}

export function readSessionToken(request: FastifyRequest): string | undefined {
  return request.cookies[SESSION_COOKIE];
}

export function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw new ApiError(401, 'unauthenticated', '未登录');
  return request.user;
}

/** 私密文件夹访问是否放行：没设短密码，或当前会话在解锁有效期内 */
export function privateAccessAllowed(request: FastifyRequest): boolean {
  const user = request.user;
  if (!user) return false;
  if (!user.privatePasswordSet) return true;
  return user.privateUnlockedUntil !== null && user.privateUnlockedUntil.getTime() > Date.now();
}

export function requirePrivateUnlocked(request: FastifyRequest): void {
  if (!privateAccessAllowed(request)) {
    throw new ApiError(423, 'private_locked', '私密文件夹已锁定，请先输入短密码');
  }
}

/** /api/v1/* 默认都要登录，只有登录接口本身例外 */
export async function registerAuth(app: FastifyInstance, ctx: AppContext): Promise<void> {
  await app.register(cookie);

  app.addHook('preHandler', async (request: FastifyRequest, _reply: FastifyReply) => {
    const url = request.raw.url ?? '';
    if (!url.startsWith('/api/v1')) return;
    if (url.startsWith('/api/v1/auth/login')) return;
    // 忘记密码：未登录也能申请验证码 / 重置
    if (url === '/api/v1/auth/password/forgot' || url === '/api/v1/auth/password/reset') return;
    // 公开分享：靠 token + 提取码自证，不要求登录
    if (url.startsWith('/api/v1/s/')) return;
    // 邀请注册：靠邀请 token 自证，不要求登录
    if (url.startsWith('/api/v1/invites/')) return;

    const token = readSessionToken(request);
    if (!token) throw new ApiError(401, 'unauthenticated', '未登录');

    const user = await findSessionUser(ctx.pool, token);
    if (!user) throw new ApiError(401, 'unauthenticated', '会话已失效，请重新登录');

    request.user = user;
    request.sessionToken = token;
  });
}
