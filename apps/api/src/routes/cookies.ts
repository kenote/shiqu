import { deleteCookies, getCookieStatus, setCookies, writeAudit } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerCookieRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/v1/cookies', async (request) => {
    const user = requireUser(request);
    return getCookieStatus(ctx.pool, user.id);
  });

  // 裸文本（Netscape 格式），不超过 1MB
  app.post('/api/v1/cookies', async (request) => {
    const user = requireUser(request);
    const body = request.body;
    if (typeof body !== 'string' || !body.trim()) {
      throw new ApiError(400, 'bad_request', '请求体必须是 cookies.txt 的文本内容');
    }

    const status = await setCookies(ctx.pool, user.id, body, ctx.config.cookieSecret);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'cookies_set',
      target: `${status.domains} 个域名`,
      scope: 'ytdlp',
      ip: request.ip,
    });
    return status;
  });

  app.delete('/api/v1/cookies', async (request, reply) => {
    const user = requireUser(request);
    await deleteCookies(ctx.pool, user.id);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'cookies_delete',
      scope: 'ytdlp',
      ip: request.ip,
    });
    reply.code(204);
    return null;
  });
}
