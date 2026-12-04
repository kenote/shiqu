import { getNode, writeAudit } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { sendContent } from '../lib/content.js';
import { ApiError, assertUuid } from '../lib/http.js';
import { bucketFor, throttle } from '../lib/throttle.js';
import { requirePrivateNode } from '../lib/private-access.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerContentRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const handler = async (request: Parameters<typeof sendContent>[1], reply: Parameters<typeof sendContent>[2]) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));

    await requirePrivateNode(request, ctx.pool, node);
    if (!node) throw new ApiError(404, 'not_found', '文件不存在');
    if (node.isDir) throw new ApiError(400, 'is_directory', '目录没有内容');
    if (!node.contentHash) throw new ApiError(500, 'missing_hash', '节点缺少内容哈希');
    if ((request.query as { download?: string } | undefined)?.download === '1') {
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'download',
        target: node.name,
        scope: `${node.size} B`,
        ip: request.ip,
      });
    }

    const limit = ctx.config.downloadLimitBps;
    const throttleFn =
      limit > 0
        ? (stream: NodeJS.ReadableStream) => throttle(stream as never, bucketFor(`user:${user.id}`, limit))
        : undefined;

    return sendContent(
      ctx.storage,
      request,
      reply,
      {
        name: node.name,
        mime: node.mime,
        contentHash: node.contentHash,
        updatedAt: node.updatedAt,
      },
      { throttle: throttleFn },
    );
  };

  app.get('/api/v1/nodes/:id/content', handler);
  app.head('/api/v1/nodes/:id/content', handler);
}
