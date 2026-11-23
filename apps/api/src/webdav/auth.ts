import { verifyAppPassword, type BasicVerifiedUser } from '@shiqu/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../lib/http.js';
import type { AppContext } from '../server.js';

declare module 'fastify' {
  interface FastifyRequest {
    davUser?: BasicVerifiedUser;
  }
}

interface Attempts {
  count: number;
  resetAt: number;
}

const MAX_FAILURES = 10;
const WINDOW_MS = 60 * 1000;
const failures = new Map<string, Attempts>();

function assertNotLocked(ip: string): void {
  const record = failures.get(ip);
  if (!record) return;
  if (record.resetAt < Date.now()) {
    failures.delete(ip);
    return;
  }
  if (record.count >= MAX_FAILURES) {
    throw new ApiError(429, 'too_many_attempts', '认证失败次数过多，请稍后再试');
  }
}

function recordFailure(ip: string): void {
  const now = Date.now();
  const record = failures.get(ip);
  if (!record || record.resetAt < now) {
    failures.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  record.count += 1;
}

function parseBasic(header: string): { username: string; password: string } | null {
  const decoded = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf8');
  const index = decoded.indexOf(':');
  if (index < 0) return null;
  return { username: decoded.slice(0, index), password: decoded.slice(index + 1) };
}

export function requireDavUser(request: FastifyRequest): BasicVerifiedUser {
  if (!request.davUser) throw new ApiError(401, 'unauthorized', '需要 WebDAV 认证');
  return request.davUser;
}

/**
 * /dav/* 的 Basic 认证：邮箱 + 应用专用密码。
 * 主密码不参与 —— WebDAV 客户端会把它明文存在本地。
 */
export async function registerDavAuth(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const url = request.raw.url ?? '';
    if (!url.startsWith('/dav')) return;

    const ip = request.ip;
    assertNotLocked(ip);

    const header = request.headers.authorization;
    if (!header || !header.startsWith('Basic ')) {
      reply.header('www-authenticate', 'Basic realm="shiqu", charset="UTF-8"');
      throw new ApiError(401, 'unauthorized', '需要 WebDAV 认证');
    }

    const parsed = parseBasic(header);
    if (!parsed) {
      reply.header('www-authenticate', 'Basic realm="shiqu", charset="UTF-8"');
      recordFailure(ip);
      throw new ApiError(401, 'unauthorized', '认证格式错误');
    }

    const user = await verifyAppPassword(ctx.pool, parsed.username, parsed.password);
    if (!user) {
      recordFailure(ip);
      reply.header('www-authenticate', 'Basic realm="shiqu", charset="UTF-8"');
      throw new ApiError(401, 'unauthorized', '应用密码无效');
    }

    failures.delete(ip);
    request.davUser = user;
  });
}
