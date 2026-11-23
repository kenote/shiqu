import { getNode, INLINE_SAFE } from '@shiqu/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { ifRangeMatches, parseRange } from '../lib/range.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

function contentDisposition(name: string, inline: boolean): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name);
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function registerContentRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const handler = async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));

    if (!node) throw new ApiError(404, 'not_found', '文件不存在');
    if (node.isDir) throw new ApiError(400, 'is_directory', '目录没有内容');
    if (!node.contentHash) throw new ApiError(500, 'missing_hash', '节点缺少内容哈希');

    const blob = await ctx.storage.statBlob(node.contentHash);
    if (!blob) throw new ApiError(410, 'content_missing', '文件内容已不在存储里');

    const etag = `"${node.contentHash}"`;
    const lastModified = new Date(node.updatedAt).toUTCString();
    const size = blob.size;

    reply.header('etag', etag);
    reply.header('last-modified', lastModified);
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'private, max-age=0, must-revalidate');
    // 用户内容一律 sandbox：即使传了 html/svg 也不会跑脚本
    reply.header('content-security-policy', 'sandbox');
    reply.header('x-content-type-options', 'nosniff');

    const mime = node.mime ?? 'application/octet-stream';
    reply.header('content-type', mime);

    const query = request.query as { download?: string } | undefined;
    const forceDownload = query?.download === '1' || query?.download === 'true';
    const inline = !forceDownload && INLINE_SAFE.has(mime);
    reply.header('content-disposition', contentDisposition(node.name, inline));

    // 条件请求：命中直接 304，省一次流
    const rawIfNoneMatch = request.headers['if-none-match'];
    const ifNoneMatch = typeof rawIfNoneMatch === 'string' ? rawIfNoneMatch : undefined;
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag || tag.trim() === '*')) {
      reply.code(304);
      return null;
    }

    const rawRange = request.headers.range;
    const rawIfRange = request.headers['if-range'];
    const rangeHeader = typeof rawRange === 'string' ? rawRange : undefined;
    const ifRange = typeof rawIfRange === 'string' ? rawIfRange : undefined;
    const allowRange = ifRangeMatches(ifRange, etag, lastModified);

    const parsed = allowRange ? parseRange(rangeHeader, size) : { kind: 'none' as const };

    if (parsed.kind === 'unsatisfiable') {
      reply.code(416);
      reply.header('content-range', `bytes */${size}`);
      reply.header('content-length', '0');
      return null;
    }

    if (parsed.kind === 'range') {
      const length = parsed.end - parsed.start + 1;
      reply.code(206);
      reply.header('content-range', `bytes ${parsed.start}-${parsed.end}/${size}`);
      reply.header('content-length', String(length));
      if (request.method === 'HEAD') return null;
      return reply.send(ctx.storage.readBlob(node.contentHash, { start: parsed.start, end: parsed.end }));
    }

    reply.code(200);
    reply.header('content-length', String(size));
    if (request.method === 'HEAD') return reply.send();
    return reply.send(ctx.storage.readBlob(node.contentHash));
  };

  app.get('/api/v1/nodes/:id/content', handler);
  app.head('/api/v1/nodes/:id/content', handler);
}
