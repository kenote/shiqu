import { getNodeByPath, listChildren } from '@shiqu/core';
import type { FastifyInstance, FastifyReply, FastifyRequest, HTTPMethods } from 'fastify';
import { sendContent } from '../lib/content.js';
import { ApiError } from '../lib/http.js';
import type { AppContext } from '../server.js';
import { requireDavUser } from './auth.js';
import { davError, multistatus, type DavEntry, type DavQuota } from './xml.js';

const DAV_METHODS = 'OPTIONS, GET, HEAD, PROPFIND';

function resolvePath(url: string): string {
  const raw = (url.split('?')[0] ?? '/dav').replace(/^\/dav/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new ApiError(400, 'bad_path', '路径编码错误');
  }
  if (!decoded.startsWith('/')) decoded = `/${decoded}`;
  if (decoded.length > 1 && decoded.endsWith('/')) decoded = decoded.slice(0, -1);
  return decoded.normalize('NFC');
}

function method(name: string): HTTPMethods {
  return name as unknown as HTTPMethods;
}

export async function registerWebdavRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const quotaOf = (user: { quotaBytes: number; usedBytes: number }): DavQuota => ({
    available: user.quotaBytes - user.usedBytes,
    used: user.usedBytes,
  });

  const optionsHandler = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header('dav', '1');
    reply.header('ms-author-via', 'DAV');
    reply.header('allow', DAV_METHODS);
    reply.header('public', DAV_METHODS);
    reply.code(200).send();
  };

  const propfindHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const path = resolvePath(request.raw.url ?? '/dav');

    const depth = String(request.headers.depth ?? 'infinity').toLowerCase();
    if (depth !== '0' && depth !== '1') {
      // Depth: infinity 直接拒绝是 RFC 4918 允许的，客户端普遍接受
      return reply
        .code(403)
        .type('application/xml; charset=utf-8')
        .send(davError('propfind-finite-depth'));
    }

    const node = await getNodeByPath(ctx.pool, user.id, path);
    if (!node) {
      return reply.code(404).type('application/xml; charset=utf-8').send(davError('not-found'));
    }

    const entries: DavEntry[] = [{ node, quota: quotaOf(user) }];
    if (depth === '1' && node.isDir) {
      // 一条 SQL 查整层，绝不做 N+1
      const children = await listChildren(ctx.pool, user.id, node.id);
      for (const child of children) entries.push({ node: child, quota: quotaOf(user) });
    }

    return reply.code(207).type('application/xml; charset=utf-8').send(multistatus(entries));
  };

  const getHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const path = resolvePath(request.raw.url ?? '/dav');
    const node = await getNodeByPath(ctx.pool, user.id, path);

    if (!node) throw new ApiError(404, 'not_found', '文件不存在');
    if (node.isDir) {
      reply.header('allow', 'OPTIONS, PROPFIND');
      return reply.code(405).send();
    }
    if (!node.contentHash) throw new ApiError(500, 'missing_hash', '节点缺少内容哈希');

    return sendContent(ctx.storage, request, reply, {
      name: node.name,
      mime: node.mime,
      contentHash: node.contentHash,
      updatedAt: node.updatedAt,
    });
  };

  for (const url of ['/dav', '/dav/*']) {
    app.route({ method: method('OPTIONS'), url, handler: optionsHandler });
    app.route({ method: method('PROPFIND'), url, handler: propfindHandler });
    app.route({ method: 'GET', url, handler: getHandler });
    app.route({ method: 'HEAD', url, handler: getHandler });
  }
}
