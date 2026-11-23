import { getAncestors, getNode, getRootNode, listChildren, reservedUploadBytes } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerNodeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/v1/nodes', async (request) => {
    const user = requireUser(request);
    const query = request.query as { parentId?: string };

    let parent = null as Awaited<ReturnType<typeof getNode>>;

    if (query.parentId !== undefined && query.parentId !== '' && query.parentId !== 'null') {
      const parentId = assertUuid(query.parentId, 'parentId');
      parent = await getNode(ctx.pool, user.id, parentId);
      if (!parent) throw new ApiError(404, 'not_found', '目录不存在');
      if (!parent.isDir) throw new ApiError(400, 'not_a_directory', '该节点不是目录');
    } else {
      // 根目录本身也是 nodes 里的一行，但它的 parent_id 为 null；
      // 列根目录必须用它的 id 作为 parent，否则会把根节点自己也列出来。
      parent = await getRootNode(ctx.pool, user.id);
    }

    const items = await listChildren(ctx.pool, user.id, parent?.id ?? null);
    const ancestors = parent ? await getAncestors(ctx.pool, user.id, parent.id) : [];
    const reserved = await reservedUploadBytes(ctx.pool, user.id);

    return {
      parent,
      ancestors,
      items,
      quota: {
        quotaBytes: user.quotaBytes,
        usedBytes: user.usedBytes,
        reservedBytes: reserved,
      },
    };
  });

  app.get('/api/v1/nodes/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!node) throw new ApiError(404, 'not_found', '节点不存在');
    return node;
  });
}
