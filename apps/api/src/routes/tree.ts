import {
  createFolder,
  getAncestors,
  listTrash,
  moveNode,
  purgeNode,
  restoreNode,
  trashNode,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerTreeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/v1/folders', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as { name?: unknown; parentId?: unknown } | undefined;
    const name = typeof body?.name === 'string' ? body.name : '';
    const parentId = typeof body?.parentId === 'string' && body.parentId ? assertUuid(body.parentId, 'parentId') : null;

    if (!name.trim()) throw new ApiError(400, 'bad_request', '目录名不能为空');

    const folder = await createFolder(ctx.pool, { userId: user.id, parentId, name });
    reply.code(201);
    return folder;
  });

  app.patch('/api/v1/nodes/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = request.body as { name?: unknown; parentId?: unknown } | undefined;

    const patch: { userId: string; nodeId: string; name?: string; parentId?: string | null } = {
      userId: user.id,
      nodeId: assertUuid(id, 'id'),
    };
    if (typeof body?.name === 'string') patch.name = body.name;
    if (body?.parentId === null) patch.parentId = null;
    else if (typeof body?.parentId === 'string') patch.parentId = assertUuid(body.parentId, 'parentId');

    if (patch.name === undefined && patch.parentId === undefined) {
      throw new ApiError(400, 'bad_request', '没有要修改的字段');
    }
    return moveNode(ctx.pool, patch);
  });

  app.delete('/api/v1/nodes/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const nodeId = assertUuid(id, 'id');
    await trashNode(ctx.pool, { userId: user.id, nodeId });
    void writeAudit(ctx.pool, { userId: user.id, action: 'trash', target: nodeId, scope: 'web', ip: request.ip });
    reply.code(204);
    return null;
  });

  app.get('/api/v1/nodes/:id/ancestors', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return { ancestors: await getAncestors(ctx.pool, user.id, assertUuid(id, 'id')) };
  });

  app.get('/api/v1/trash', async (request) => {
    const user = requireUser(request);
    return { items: await listTrash(ctx.pool, user.id) };
  });

  app.post('/api/v1/trash/:id/restore', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return restoreNode(ctx.pool, { userId: user.id, nodeId: assertUuid(id, 'id') });
  });

  app.delete('/api/v1/trash/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return purgeNode(ctx.pool, ctx.storage, { userId: user.id, nodeId: assertUuid(id, 'id') });
  });
}
