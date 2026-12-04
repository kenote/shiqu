import {
  abortUpload,
  completeUpload,
  createUpload,
  getNode,
  getUpload,
  putChunk,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { requirePrivateNode } from '../lib/private-access.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerUploadRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/v1/uploads', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as
      | { name?: unknown; size?: unknown; parentId?: unknown; sha256?: unknown }
      | undefined;

    const name = typeof body?.name === 'string' ? body.name : '';
    const size = typeof body?.size === 'number' ? body.size : Number.NaN;
    const parentRaw = body?.parentId;
    const parentId = typeof parentRaw === 'string' && parentRaw !== '' ? assertUuid(parentRaw, 'parentId') : null;
    const sha256 = typeof body?.sha256 === 'string' ? body.sha256.trim().toLowerCase() : null;

    if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new ApiError(400, 'bad_request', 'sha256 必须是 64 位小写十六进制');
    }
    if (parentId) {
      const parent = await getNode(ctx.pool, user.id, parentId);
      if (!parent || !parent.isDir) throw new ApiError(404, 'not_found', '目标目录不存在');
      await requirePrivateNode(request, ctx.pool, parent);
    }

    const upload = await createUpload(ctx.pool, ctx.storage, {
      userId: user.id,
      parentId,
      name,
      size,
      sha256,
      chunkSize: ctx.config.uploadChunkSize,
      ttlHours: ctx.config.uploadTtlHours,
    });

    reply.code(201);
    return upload;
  });

  app.get('/api/v1/uploads/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return getUpload(ctx.pool, user.id, assertUuid(id, 'id'));
  });

  app.put('/api/v1/uploads/:id/chunks/:idx', async (request) => {
    const user = requireUser(request);
    const { id, idx } = request.params as { id: string; idx: string };

    const body = request.body as NodeJS.ReadableStream | undefined;
    if (!body || typeof (body as { pipe?: unknown }).pipe !== 'function') {
      throw new ApiError(400, 'missing_body', '分片请求体必须是裸字节流（Content-Type: application/octet-stream）');
    }

    const index = Number(idx);
    if (!Number.isInteger(index) || index < 0) {
      throw new ApiError(400, 'bad_request', '分片序号必须是非负整数');
    }

    const result = await putChunk(ctx.pool, ctx.storage, {
      userId: user.id,
      uploadId: assertUuid(id, 'id'),
      idx: index,
      stream: body,
    });

    return { uploadId: id, received: result.received };
  });

  app.post('/api/v1/uploads/:id/complete', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const uploadId = assertUuid(id, 'id');

    const result = await completeUpload(ctx.pool, ctx.storage, { userId: user.id, uploadId });
    const node = await getNode(ctx.pool, user.id, result.nodeId);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'upload',
      target: node?.name ?? null,
      scope: node ? `${node.size} B` : null,
      ip: request.ip,
    });
    return { ...result, node, uploadId };
  });

  app.delete('/api/v1/uploads/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    await abortUpload(ctx.pool, ctx.storage, user.id, assertUuid(id, 'id'));
    reply.code(204);
    return null;
  });
}
