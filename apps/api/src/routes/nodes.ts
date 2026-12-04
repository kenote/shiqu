import {
  ArchiveError,
  ExtractError,
  extractZipArchive,
  streamArchive,
  getAncestors,
  getNode,
  getRootNode,
  listChildren,
  moveNode,
  reservedUploadBytes,
  trashNode,
  writeAudit,
} from '@shiqu/core';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { YtdlpClient } from '../downloader/ytdlp.js';
import { ApiError, assertUuid } from '../lib/http.js';
import { requirePrivateNode } from '../lib/private-access.js';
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

    await requirePrivateNode(request, ctx.pool, parent);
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

  app.post('/api/v1/nodes/batch', async (request) => {
    const user = requireUser(request);
    const body = request.body as { action?: unknown; ids?: unknown; parentId?: unknown } | undefined;

    const action = body?.action;
    const ids = Array.isArray(body?.ids)
      ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string'))]
      : [];

    if (ids.length === 0) throw new ApiError(400, 'bad_request', '没有选中任何条目');
    if (ids.length > 200) throw new ApiError(400, 'too_many', '一次最多处理 200 个条目');
    if (action !== 'trash' && action !== 'move') {
      throw new ApiError(400, 'bad_request', 'action 只能是 trash 或 move');
    }

    let targetParentId: string | null = null;
    if (action === 'move') {
      if (typeof body?.parentId !== 'string') throw new ApiError(400, 'bad_request', '移动需要 parentId');
      targetParentId = assertUuid(body.parentId, 'parentId');
      const parent = await getNode(ctx.pool, user.id, targetParentId);
      if (!parent || !parent.isDir) throw new ApiError(404, 'not_found', '目标目录不存在');
      // 移入私密目录不要求先解锁；批量接口后面仍会校验每个源节点，
      // 所以从私密目录移出/移动私密内容依然需要已解锁。
    }

    // 先整体校验：锁定状态下不能通过批量接口绕过
    for (const id of ids) {
      const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
      await requirePrivateNode(request, ctx.pool, node);
    }

    const failed: Array<{ id: string; code: string; message: string }> = [];
    let ok = 0;

    for (const id of ids) {
      try {
        const nodeId = assertUuid(id, 'id');
        if (action === 'trash') {
          await trashNode(ctx.pool, { userId: user.id, nodeId });
        } else {
          await moveNode(ctx.pool, { userId: user.id, nodeId, parentId: targetParentId });
        }
        ok += 1;
      } catch (err) {
        const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'failed';
        failed.push({ id, code, message: (err as Error).message });
      }
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: action === 'trash' ? 'batch_trash' : 'batch_move',
      target: `${ok}/${ids.length}`,
      scope: 'web',
      ip: request.ip,
    });

    return { ok, failed };
  });

  app.get('/api/v1/nodes/archive', async (request, reply) => {
    const user = requireUser(request);
    const query = request.query as { ids?: string } | undefined;
    const rawIds = (query?.ids ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (rawIds.length === 0) throw new ApiError(400, 'bad_request', 'ids 不能为空');
    if (rawIds.length > 200) throw new ApiError(400, 'too_many', '一次最多打包 200 个条目');

    const ids = [...new Set(rawIds.map((id) => assertUuid(id, 'ids')))];
    for (const id of ids) {
      const node = await getNode(ctx.pool, user.id, id);
      if (!node) throw new ApiError(404, 'not_found', '文件不存在');
      await requirePrivateNode(request, ctx.pool, node);
    }
    try {
      const result = await streamArchive(ctx.pool, ctx.storage, { userId: user.id, ids });
      const fallback = result.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      reply.header('content-type', 'application/zip');
      reply.header(
        'content-disposition',
        `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      );
      reply.header('cache-control', 'private, no-store');
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'archive_download',
        target: `${result.fileCount} 个文件`,
        scope: 'web',
        ip: request.ip,
      });
      return reply.send(result.stream);
    } catch (err) {
      if (err instanceof ArchiveError) {
        const status = err.code === 'not_found' ? 404 : err.code === 'too_many' ? 413 : 400;
        throw new ApiError(status, err.code, err.message);
      }
      throw err;
    }
  });

  app.post('/api/v1/nodes/:id/extract', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = request.body as { targetParentId?: unknown } | undefined;

    const sourceId = assertUuid(id, 'id');
    const source = await getNode(ctx.pool, user.id, sourceId);
    if (!source) throw new ApiError(404, 'not_found', '文件不存在');
    await requirePrivateNode(request, ctx.pool, source);

    let targetParentId: string | null = null;
    if (body?.targetParentId !== undefined && body.targetParentId !== null) {
      targetParentId = assertUuid(body.targetParentId, 'targetParentId');
      const parent = await getNode(ctx.pool, user.id, targetParentId);
      if (!parent || !parent.isDir) throw new ApiError(404, 'not_found', '目标目录不存在');
      await requirePrivateNode(request, ctx.pool, parent);
    }

    try {
      const result = await extractZipArchive(ctx.pool, ctx.storage, {
        userId: user.id,
        nodeId: sourceId,
        targetParentId,
      });
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'extract',
        target: `${result.fileCount} 个文件`,
        scope: 'web',
        ip: request.ip,
      });
      return result;
    } catch (err) {
      if (err instanceof ExtractError) {
        throw new ApiError(err.code === 'quota_exceeded' ? 507 : 400, err.code, err.message, {
          cause: err,
        });
      }
      throw err;
    }
  });

  app.get('/api/v1/nodes/:id/thumb', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
    await requirePrivateNode(request, ctx.pool, node);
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
    await requirePrivateNode(request, ctx.pool, node);
    if (!node) throw new ApiError(404, 'not_found', '节点不存在');
    return node;
  });
}
