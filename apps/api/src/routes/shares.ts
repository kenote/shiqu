import {
  consumeDownload,
  createShare,
  listShares,
  resolveShare,
  revokeShare,
  streamArchive,
  writeAudit,
  type ShareBundle,
} from '@shiqu/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sendContent } from '../lib/content.js';
import { ApiError, assertUuid } from '../lib/http.js';
import { bucketFor, throttle } from '../lib/throttle.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const WINDOW_MS = 10 * 60 * 1000;
const MAX_BAD_CODES = 5;

interface Attempts {
  count: number;
  resetAt: number;
}

const badCodes = new Map<string, Attempts>();

function attemptKey(request: FastifyRequest, token: string): string {
  return `${request.ip}|${token}`;
}

function assertNotLocked(key: string): void {
  const record = badCodes.get(key);
  if (!record) return;
  if (record.resetAt < Date.now()) {
    badCodes.delete(key);
    return;
  }
  if (record.count >= MAX_BAD_CODES) {
    const seconds = Math.ceil((record.resetAt - Date.now()) / 1000);
    throw new ApiError(429, 'too_many_attempts', `提取码错误次数过多，请 ${seconds} 秒后再试`);
  }
}

function recordBadCode(key: string): void {
  const now = Date.now();
  const record = badCodes.get(key);
  if (!record || record.resetAt < now) {
    badCodes.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  record.count += 1;
}

function readCode(request: FastifyRequest): string | undefined {
  const header = request.headers['x-share-code'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const query = request.query as { code?: string } | undefined;
  if (typeof query?.code === 'string' && query.code.trim()) return query.code.trim();
  return undefined;
}

/** 把 resolveShare 的失败原因翻译成状态码；都不泄露文件名 */
function fail(reply: FastifyReply, reason: string): unknown {
  switch (reason) {
    case 'not_found':
      return reply.code(404).send({ error: 'not_found', message: '分享不存在' });
    case 'revoked':
      return reply.code(410).send({ error: 'revoked', message: '分享已被撤销' });
    case 'expired':
      return reply.code(410).send({ error: 'expired', message: '分享已过期' });
    case 'limit_reached':
      return reply.code(410).send({ error: 'limit_reached', message: '下载次数已用完' });
    case 'node_missing':
      return reply.code(410).send({ error: 'gone', message: '文件已不存在' });
    case 'code_required':
      return reply.code(401).send({ error: 'code_required', message: '需要提取码', needsCode: true });
    default:
      return reply.code(401).send({ error: 'bad_code', message: '提取码错误', needsCode: true });
  }
}

export async function registerShareRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------------- 需要登录：管理自己的分享 ----------------
  app.post('/api/v1/shares', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as
      | { nodeId?: unknown; code?: unknown; expiresInHours?: unknown; maxDownloads?: unknown }
      | undefined;

    const nodeId = assertUuid(body?.nodeId, 'nodeId');
    const code = typeof body?.code === 'string' && body.code.trim() ? body.code.trim() : null;
    const expiresInHours =
      typeof body?.expiresInHours === 'number' && body.expiresInHours > 0 ? body.expiresInHours : null;
    const maxDownloads =
      typeof body?.maxDownloads === 'number' && body.maxDownloads > 0
        ? Math.floor(body.maxDownloads)
        : null;

    if (code && (code.length < 4 || code.length > 16)) {
      throw new ApiError(400, 'bad_code', '提取码长度应为 4–16 位');
    }

    const share = await createShare(ctx.pool, {
      userId: user.id,
      nodeId,
      pepper: ctx.config.appSecret,
      code,
      expiresInHours,
      maxDownloads,
    });

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'share_create',
      target: share.token,
      scope: 'share',
      ip: request.ip,
    });

    reply.code(201);
    return { ...share, url: `/s/${share.token}` };
  });

  app.get('/api/v1/shares', async (request) => {
    const user = requireUser(request);
    const items = await listShares(ctx.pool, user.id);
    return { items: items.map((share) => ({ ...share, url: `/s/${share.token}` })) };
  });

  app.delete('/api/v1/shares/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const shareId = assertUuid(id, 'id');
    await revokeShare(ctx.pool, user.id, shareId);
    void writeAudit(ctx.pool, { userId: user.id, action: 'share_revoke', target: shareId, scope: 'share', ip: request.ip });
    reply.code(204);
    return null;
  });

  // ---------------- 公开：凭 token + 提取码访问 ----------------
  const resolveOrFail = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ ok: true; bundle: ShareBundle } | { ok: false; response: unknown }> => {
    const { token } = request.params as { token: string };
    const key = attemptKey(request, token);
    assertNotLocked(key);

    const result = await resolveShare(ctx.pool, token, readCode(request), ctx.config.appSecret);
    if (!result.ok) {
      if (result.reason === 'bad_code') recordBadCode(key);
      return { ok: false, response: fail(reply, result.reason) };
    }
    return { ok: true, bundle: result.bundle };
  };

  app.get('/api/v1/s/:token', async (request, reply) => {
    const resolved = await resolveOrFail(request, reply);
    if (!resolved.ok) return resolved.response;

    const { share, node } = resolved.bundle;
    return {
      name: node.name,
      size: node.size,
      mime: node.mime,
      isDir: node.is_dir,
      hasCode: share.code_hash !== null,
      expiresAt: share.expires_at ? share.expires_at.toISOString() : null,
      maxDownloads: share.max_downloads,
      downloadCount: share.download_count,
      remainingDownloads:
        share.max_downloads === null ? null : Math.max(0, share.max_downloads - share.download_count),
    };
  });

  // 分享文件夹：列目录（?id= 子目录 id，缺省为分享根）
  app.get('/api/v1/s/:token/list', async (request, reply) => {
    const resolved = await resolveOrFail(request, reply);
    if (!resolved.ok) return resolved.response;
    const { share, node: root } = resolved.bundle;

    const query = request.query as { id?: string } | undefined;
    const targetId = typeof query?.id === 'string' && query.id.trim() ? assertUuid(query.id, 'id') : null;
    const folder = await sharedNodeOf(ctx.pool, share.user_id, root, targetId);
    if (!folder) throw new ApiError(404, 'not_found', '目录不存在');
    if (!folder.is_dir) throw new ApiError(400, 'not_a_directory', '不是目录');

    const { rows } = await ctx.pool.query<{
      id: string;
      name: string;
      is_dir: boolean;
      size: string;
      mime: string | null;
      updated_at: Date;
    }>(
      `select id, name, is_dir, size, mime, updated_at from nodes
        where user_id = $1 and parent_id = $2 and trashed_at is null
        order by is_dir desc, lower(name)`,
      [share.user_id, folder.id],
    );

    return {
      root: { id: root.id, name: root.name },
      folder: { id: folder.id, name: folder.name },
      ancestors: await sharedAncestors(ctx.pool, share.user_id, root.path, folder.path),
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDir: row.is_dir,
        size: Number(row.size),
        mime: row.mime,
        updatedAt: row.updated_at.toISOString(),
      })),
    };
  });

  const contentHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<unknown> => {
    const resolved = await resolveOrFail(request, reply);
    if (!resolved.ok) return resolved.response;
    const { share, node: root } = resolved.bundle;

    const query = request.query as { id?: string } | undefined;
    const targetId = typeof query?.id === 'string' && query.id.trim() ? assertUuid(query.id, 'id') : null;
    const node = await sharedNodeOf(ctx.pool, share.user_id, root, targetId);
    if (!node) return reply.code(404).send({ error: 'not_found', message: '文件不存在' });
    if (node.is_dir) return reply.code(400).send({ error: 'not_a_file', message: '这是文件夹，请直接下载整个目录' });
    if (!node.content_hash) return reply.code(410).send({ error: 'gone', message: '文件内容不存在' });

    // 计次只在完整下载时发生；Range 请求（视频拖动、断点续传）不计次，
    // 否则一个视频拖动几次就把额度烧光了。
    const isPartial = typeof request.headers.range === 'string';
    if (request.method === 'GET' && !isPartial) {
      const count = await consumeDownload(ctx.pool, share.id);
      if (count === null) return fail(reply, 'limit_reached');
    }

    const limit = ctx.config.downloadLimitBps;
    const throttleFn =
      limit > 0
        ? (stream: NodeJS.ReadableStream) => throttle(stream as never, bucketFor(`share:${share.id}`, limit))
        : undefined;

    return sendContent(
      ctx.storage,
      request,
      reply,
      {
        name: node.name,
        mime: node.mime,
        contentHash: node.content_hash,
        updatedAt: share.created_at.toISOString(),
      },
      { throttle: throttleFn },
    );
  };

  app.get('/api/v1/s/:token/content', contentHandler);
  app.head('/api/v1/s/:token/content', contentHandler);

  // 分享文件夹：把整个目录打 zip 下载
  app.get('/api/v1/s/:token/archive', async (request, reply) => {
    const resolved = await resolveOrFail(request, reply);
    if (!resolved.ok) return resolved.response;
    const { share, node: root } = resolved.bundle;

    const query = request.query as { id?: string } | undefined;
    const targetId = typeof query?.id === 'string' && query.id.trim() ? assertUuid(query.id, 'id') : null;
    const target = await sharedNodeOf(ctx.pool, share.user_id, root, targetId);
    if (!target) throw new ApiError(404, 'not_found', '目录不存在');
    if (!target.is_dir) throw new ApiError(400, 'not_a_directory', '不是目录');

    const count = await consumeDownload(ctx.pool, share.id);
    if (count === null) return fail(reply, 'limit_reached');

    const result = await streamArchive(ctx.pool, ctx.storage, {
      userId: share.user_id,
      ids: [target.id],
    });
    const fallback = result.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    reply.header('content-type', 'application/zip');
    reply.header(
      'content-disposition',
      `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
    );
    reply.header('cache-control', 'private, no-store');
    return reply.send(result.stream);
  });
}

interface SharedNodeRow {
  id: string;
  name: string;
  path: string;
  is_dir: boolean;
  size: string;
  mime: string | null;
  content_hash: string | null;
}

const SHARED_NODE_COLUMNS = 'id, name, path, is_dir, size, mime, content_hash';

/** 分享根内部的节点；不在子树里就当成不存在 */
async function sharedNodeOf(
  pool: AppContext['pool'],
  userId: string,
  root: { id: string; path: string },
  id: string | null,
): Promise<SharedNodeRow | null> {
  const targetId = id ?? root.id;
  const { rows } = await pool.query<SharedNodeRow>(
    `select ${SHARED_NODE_COLUMNS} from nodes
      where id = $1 and user_id = $2 and trashed_at is null`,
    [targetId, userId],
  );
  const node = rows[0];
  if (!node) return null;
  if (node.id === root.id) return node;
  if (root.path === '/') return node;
  return node.path.startsWith(`${root.path}/`) ? node : null;
}

/** 从分享根到当前目录的路径（不含根自己、不含当前目录），给面包屑用 */
async function sharedAncestors(
  pool: AppContext['pool'],
  userId: string,
  rootPath: string,
  folderPath: string,
): Promise<Array<{ id: string; name: string }>> {
  if (folderPath === rootPath) return [];
  const relative = rootPath === '/' ? folderPath.slice(1) : folderPath.slice(rootPath.length + 1);
  const segments = relative.split('/').filter(Boolean);
  const paths: string[] = [];
  let prefix = rootPath === '/' ? '' : rootPath;
  for (const segment of segments.slice(0, -1)) {
    prefix = `${prefix}/${segment}`;
    paths.push(prefix);
  }
  if (paths.length === 0) return [];

  const { rows } = await pool.query<{ id: string; name: string; path: string }>(
    `select id, name, path from nodes
      where user_id = $1 and path = any($2::text[]) and trashed_at is null`,
    [userId, paths],
  );
  const byPath = new Map(rows.map((row) => [row.path, row]));
  return paths
    .map((path) => byPath.get(path))
    .filter((row): row is { id: string; name: string; path: string } => Boolean(row))
    .map((row) => ({ id: row.id, name: row.name }));
}
