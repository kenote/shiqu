import { INLINE_SAFE, type LocalStorageDriver } from '@shiqu/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from './http.js';
import { ifRangeMatches, parseRange } from './range.js';

export interface ContentTarget {
  name: string;
  mime: string | null;
  contentHash: string;
  updatedAt: string;
}

function contentDisposition(name: string, inline: boolean): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name);
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * 统一的文件流出口：ETag / Last-Modified / Range / 416 / If-Range / HEAD。
 * 自己下载和分享下载必须走同一段代码，否则分享链接的 206 迟早会漏。
 */
export async function sendContent(
  storage: LocalStorageDriver,
  request: FastifyRequest,
  reply: FastifyReply,
  target: ContentTarget,
  options: { forceDownload?: boolean; throttle?: (stream: NodeJS.ReadableStream) => NodeJS.ReadableStream } = {},
): Promise<unknown> {
  const blob = await storage.statBlob(target.contentHash);
  if (!blob) throw new ApiError(410, 'content_missing', '文件内容已不在存储里');

  const etag = `"${target.contentHash}"`;
  const lastModified = new Date(target.updatedAt).toUTCString();
  const size = blob.size;

  reply.header('etag', etag);
  reply.header('last-modified', lastModified);
  reply.header('accept-ranges', 'bytes');
  reply.header('cache-control', 'private, max-age=0, must-revalidate');
  // 用户内容一律 sandbox：即使传了 html/svg 也不会跑脚本
  reply.header('content-security-policy', 'sandbox');
  reply.header('x-content-type-options', 'nosniff');

  const mime = target.mime ?? 'application/octet-stream';
  reply.header('content-type', mime);

  const query = request.query as { download?: string } | undefined;
  const forceDownload = options.forceDownload || query?.download === '1' || query?.download === 'true';
  const inline = !forceDownload && INLINE_SAFE.has(mime);
  reply.header('content-disposition', contentDisposition(target.name, inline));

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
    if (request.method === 'HEAD') return reply.send();
    const ranged = storage.readBlob(target.contentHash, { start: parsed.start, end: parsed.end });
    return reply.send(options.throttle ? options.throttle(ranged) : ranged);
  }

  reply.code(200);
  reply.header('content-length', String(size));
  if (request.method === 'HEAD') return reply.send();
  const stream = storage.readBlob(target.contentHash);
  return reply.send(options.throttle ? options.throttle(stream) : stream);
}
