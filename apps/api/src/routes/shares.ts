import { consumeDownload, createShare, listShares, resolveShare, revokeShare, writeAudit } from '@shiqu/core';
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
  app.get('/api/v1/s/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const key = attemptKey(request, token);
    assertNotLocked(key);

    const result = await resolveShare(ctx.pool, token, readCode(request), ctx.config.appSecret);
    if (!result.ok) {
      if (result.reason === 'bad_code') recordBadCode(key);
      return fail(reply, result.reason);
    }

    const { share, node } = result.bundle;
    return {
      name: node.name,
      size: node.size,
      mime: node.mime,
      hasCode: share.code_hash !== null,
      expiresAt: share.expires_at ? share.expires_at.toISOString() : null,
      maxDownloads: share.max_downloads,
      downloadCount: share.download_count,
      remainingDownloads:
        share.max_downloads === null ? null : Math.max(0, share.max_downloads - share.download_count),
    };
  });

  const contentHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<unknown> => {
    const { token } = request.params as { token: string };
    const key = attemptKey(request, token);
    assertNotLocked(key);

    const result = await resolveShare(ctx.pool, token, readCode(request), ctx.config.appSecret);
    if (!result.ok) {
      if (result.reason === 'bad_code') recordBadCode(key);
      return fail(reply, result.reason);
    }

    const { share, node } = result.bundle;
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
}
