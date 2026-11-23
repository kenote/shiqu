import { getAncestors, getNode, getRootNode, listChildren, reservedUploadBytes } from '@shiqu/core';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { YtdlpClient } from '../downloader/ytdlp.js';
import { ApiError, assertUuid } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerNodeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const thumbs = new YtdlpClient(ctx.config.ytdlpControlUrl, ctx.config.internalToken);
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

  app.get('/api/v1/nodes/:id/thumb', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!node || !node.contentHash) throw new ApiError(404, 'not_found', '没有缩略图');
    if (!(node.mime ?? '').startsWith('video/')) throw new ApiError(404, 'not_found', '只有视频有缩略图');

    const dest = path.join(ctx.storage.paths.thumb, `${node.contentHash}.jpg`);
    if (!existsSync(dest)) {
      const ok = await thumbs.thumb(ctx.storage.blobPath(node.contentHash), dest);
      if (!ok) throw new ApiError(404, 'not_found', '缩略图生成失败');
    }

    reply.header('cache-control', 'private, max-age=86400');
    return reply.type('image/jpeg').send(createReadStream(dest));
  });

  app.get('/api/v1/nodes/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!node) throw new ApiError(404, 'not_found', '节点不存在');
    return node;
  });
}
