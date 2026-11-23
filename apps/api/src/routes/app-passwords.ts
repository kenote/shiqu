import { createAppPassword, listAppPasswords, revokeAppPassword, writeAudit } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerAppPasswordRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/v1/app-passwords', async (request) => {
    const user = requireUser(request);
    return { items: await listAppPasswords(ctx.pool, user.id) };
  });

  app.post('/api/v1/app-passwords', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as { label?: unknown } | undefined;
    const label = typeof body?.label === 'string' ? body.label.trim() : '';
    if (!label) throw new ApiError(400, 'bad_request', '给这个密码起个名字（比如 rclone）');
    if (label.length > 64) throw new ApiError(400, 'bad_request', '名字太长了');

    const created = await createAppPassword(ctx.pool, { userId: user.id, label });
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'app_password_create',
      target: label,
      scope: 'webdav',
      ip: request.ip,
    });

    reply.code(201);
    // secret 只在这里返回一次
    return { item: created.dto, secret: created.secret };
  });

  app.delete('/api/v1/app-passwords/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const target = assertUuid(id, 'id');
    await revokeAppPassword(ctx.pool, user.id, target);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'app_password_revoke',
      target,
      scope: 'webdav',
      ip: request.ip,
    });
    reply.code(204);
    return null;
  });
}
