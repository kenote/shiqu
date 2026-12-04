import {
  createFolder,
  ensurePrivateRoot,
  getAncestors,
  getNode,
  listTrash,
  moveNode,
  purgeNode,
  restoreNode,
  trashNode,
  writeAudit,
} from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { requirePrivateNode, requirePrivatePath } from '../lib/private-access.js';
import { privateAccessAllowed, requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

export async function registerTreeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/v1/folders', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as { name?: unknown; parentId?: unknown } | undefined;
    const name = typeof body?.name === 'string' ? body.name : '';
    const parentId = typeof body?.parentId === 'string' && body.parentId ? assertUuid(body.parentId, 'parentId') : null;

    if (!name.trim()) throw new ApiError(400, 'bad_request', '目录名不能为空');
    if (parentId) {
      const parent = await getNode(ctx.pool, user.id, parentId);
      await requirePrivateNode(request, ctx.pool, parent);
    }

    const folder = await createFolder(ctx.pool, { userId: user.id, parentId, name });
    void writeAudit(ctx.pool, { userId: user.id, action: 'folder_create', target: folder.name, scope: 'web', ip: request.ip });
    reply.code(201);
    return folder;
  });

  app.patch('/api/v1/nodes/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = request.body as { name?: unknown; parentId?: unknown } | undefined;

    const patch: { userId: string; nodeId: string; name?: string; parentId?: string | null } = {
      userId: user.id,
      nodeId: assertUuid(id, 'id'),
    };
    if (typeof body?.name === 'string') patch.name = body.name;
    if (body?.parentId === null) patch.parentId = null;
    else if (typeof body?.parentId === 'string') patch.parentId = assertUuid(body.parentId, 'parentId');

    if (patch.name === undefined && patch.parentId === undefined) {
      throw new ApiError(400, 'bad_request', '没有要修改的字段');
    }
    const source = await getNode(ctx.pool, user.id, patch.nodeId);
    await requirePrivateNode(request, ctx.pool, source);
    // 移入私密目录不需要先解锁：只把内容藏进去，不读取私密内容；
    // 移出私密目录仍由上面的 source 检查要求已解锁。
    const moved = await moveNode(ctx.pool, patch);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: patch.parentId !== undefined ? 'move' : 'rename',
      target: patch.name ?? source?.name ?? patch.nodeId,
      scope: 'web',
      ip: request.ip,
    });
    return moved;
  });

  app.delete('/api/v1/nodes/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const nodeId = assertUuid(id, 'id');
    const node = await getNode(ctx.pool, user.id, nodeId);
    await requirePrivateNode(request, ctx.pool, node);
    await trashNode(ctx.pool, { userId: user.id, nodeId });
    void writeAudit(ctx.pool, { userId: user.id, action: 'trash', target: nodeId, scope: 'web', ip: request.ip });
    reply.code(204);
    return null;
  });

  app.get('/api/v1/nodes/:id/ancestors', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const node = await getNode(ctx.pool, user.id, assertUuid(id, 'id'));
    await requirePrivateNode(request, ctx.pool, node);
    return { ancestors: await getAncestors(ctx.pool, user.id, assertUuid(id, 'id')) };
  });

  app.get('/api/v1/private/root', async (request) => {
    const user = requireUser(request);
    // 只返回根目录 id，用于「移入私密文件」；私密内容列表仍由 requirePrivateNode 拦截
    return ensurePrivateRoot(ctx.pool, user.id);
  });

  app.get('/api/v1/trash', async (request) => {
    const user = requireUser(request);
    const items = await listTrash(ctx.pool, user.id);
    if (privateAccessAllowed(request)) return { items };
    // 锁定状态下不展示私密文件树里的回收站条目
    const root = await ctx.pool.query<{ path: string }>(
      'select path from nodes where user_id = $1 and is_private limit 1',
      [user.id],
    );
    const rootPath = root.rows[0]?.path;
    if (!rootPath) return { items };
    return {
      items: items.filter(
        (item) => !(item.path === rootPath || item.path.startsWith(`${rootPath}/`)),
      ),
    };
  });

  app.post('/api/v1/trash/:id/restore', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const nodeId = assertUuid(id, 'id');
    const row = await ctx.pool.query<{ path: string }>(
      'select path from nodes where id = $1 and user_id = $2',
      [nodeId, user.id],
    );
    await requirePrivatePath(request, ctx.pool, row.rows[0]?.path);
    const restored = await restoreNode(ctx.pool, { userId: user.id, nodeId });
    void writeAudit(ctx.pool, { userId: user.id, action: 'restore', target: restored.name, scope: 'web', ip: request.ip });
    return restored;
  });

  // 清空回收站：逐个彻底删除，统计成功/失败（仍有分享链接的会失败）
  app.delete('/api/v1/trash', async (request) => {
    const user = requireUser(request);
    const allItems = await listTrash(ctx.pool, user.id);
    let items = allItems;
    if (!privateAccessAllowed(request)) {
      const root = await ctx.pool.query<{ path: string }>(
        'select path from nodes where user_id = $1 and is_private limit 1',
        [user.id],
      );
      const rootPath = root.rows[0]?.path;
      if (rootPath) {
        items = items.filter(
          (item) => !(item.path === rootPath || item.path.startsWith(`${rootPath}/`)),
        );
      }
    }

    let removed = 0;
    let freedBytes = 0;
    const failed: Array<{ id: string; name: string; code: string; message: string }> = [];

    for (const item of items) {
      try {
        const result = await purgeNode(ctx.pool, ctx.storage, { userId: user.id, nodeId: item.id });
        removed += 1;
        freedBytes += result.freedBytes;
      } catch (err) {
        const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'failed';
        failed.push({ id: item.id, name: item.name, code, message: (err as Error).message });
      }
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'trash_purge_all',
      target: `${removed}/${items.length} 项`,
      scope: 'web',
      ip: request.ip,
    });

    return { removed, freedBytes, failed };
  });

  app.delete('/api/v1/trash/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return purgeNode(ctx.pool, ctx.storage, { userId: user.id, nodeId: assertUuid(id, 'id') });
  });
}
