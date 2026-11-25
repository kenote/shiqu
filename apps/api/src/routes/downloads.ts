import {
  cleanupTaskStaging,
  countRunningTasks,
  decryptCookies,
  createDownloadTask,
  ensureStagingDir,
  getDownloadTask,
  getNode,
  listDownloadTasks,
  deleteDownloadTask,
  updateTask,
} from '@shiqu/core';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Aria2Client } from '../downloader/aria2.js';
import { assertSafeSource } from '../downloader/ssrf.js';
import { YtdlpClient } from '../downloader/ytdlp.js';
import { ApiError, assertUuid } from '../lib/http.js';
import { requirePrivateNode } from '../lib/private-access.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const DAILY_LIMIT = 50;

/** 这些站点走 yt-dlp；其余直链走 aria2 */
const VIDEO_SITES =
  /(^|\.)(youtube\.com|youtu\.be|bilibili\.com|b23\.tv|vimeo\.com|twitter\.com|x\.com|tiktok\.com|twitch\.tv|dailymotion\.com|nicovideo\.jp)$/i;

export async function registerDownloadRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const aria2 = new Aria2Client(ctx.config.aria2RpcUrl, ctx.config.aria2RpcSecret);
  const ytdlp = new YtdlpClient(ctx.config.ytdlpControlUrl, ctx.config.internalToken);

  app.post('/api/v1/downloads', async (request, reply) => {
    const user = requireUser(request);
    const body = request.body as
      | { source?: unknown; targetParentId?: unknown; kind?: unknown; quality?: unknown }
      | undefined;
    const source = typeof body?.source === 'string' ? body.source.trim() : '';

    const detected = await assertSafeSource(source);
    const host = source.startsWith('magnet:') ? '' : new URL(source).hostname;
    const isVideo = body?.kind === 'video' || (detected === 'http' && VIDEO_SITES.test(host));
    const kind = isVideo ? ('video' as const) : detected;
    const engine = isVideo ? ('ytdlp' as const) : ('aria2' as const);

    const requestedQuality = typeof body?.quality === 'string' ? body.quality.trim() : '';
    const quality = ['1080', '720', '480', 'best'].includes(requestedQuality)
      ? requestedQuality
      : ctx.config.videoQuality;

    const duplicate = await ctx.pool.query(
      `select 1 from download_tasks
        where user_id = $1 and source = $2 and status in ('queued', 'running', 'paused', 'importing')
        limit 1`,
      [user.id, source],
    );
    if (duplicate.rowCount) throw new ApiError(409, 'duplicate_task', '这个链接已经在下载队列里');

    const userActive = await countRunningTasks(ctx.pool, user.id);
    if (userActive >= ctx.config.downloadUserLimit) {
      throw new ApiError(429, 'too_many_tasks', `每个用户同时最多 ${ctx.config.downloadUserLimit} 个下载任务`);
    }
    const globalActive = await countRunningTasks(ctx.pool);
    if (globalActive >= ctx.config.downloadGlobalLimit) {
      throw new ApiError(429, 'too_many_tasks', '服务器下载任务已满，稍后再试');
    }

    const daily = await ctx.pool.query<{ count: string }>(
      `select count(*)::text as count from download_tasks
        where user_id = $1 and created_at > now() - interval '1 day'`,
      [user.id],
    );
    if (Number(daily.rows[0]?.count ?? '0') >= DAILY_LIMIT) {
      throw new ApiError(429, 'daily_limit', '今天的下载任务数已达上限');
    }

    let targetParentId: string | null = null;
    if (typeof body?.targetParentId === 'string' && body.targetParentId !== '') {
      targetParentId = assertUuid(body.targetParentId, 'targetParentId');
      const parent = await getNode(ctx.pool, user.id, targetParentId);
      if (!parent || !parent.isDir) throw new ApiError(404, 'not_found', '目标目录不存在');
      await requirePrivateNode(request, ctx.pool, parent);
    }

    const id = randomUUID();
    const stagingDir = path.join(ctx.storage.paths.downloads, id);

    const task = await createDownloadTask(ctx.pool, {
      id,
      userId: user.id,
      kind,
      source,
      engine,
      targetParent: targetParentId,
      stagingDir,
      quality: engine === 'ytdlp' ? quality : null,
    });

    await ensureStagingDir(stagingDir);

    try {
      if (engine === 'ytdlp') {
        // cookies 只用于这个任务：解密到 staging/cookies/<id>.txt，任务结束即删
        let cookiesPath: string | null = null;
        const jar = await decryptCookies(ctx.pool, user.id, ctx.config.cookieSecret);
        if (jar) {
          const dir = path.join(ctx.storage.paths.staging, 'cookies');
          await mkdir(dir, { recursive: true });
          cookiesPath = path.join(dir, `${id}.txt`);
          await writeFile(cookiesPath, jar, { mode: 0o600 });
        }
        try {
          await ytdlp.start(id, source, stagingDir, { cookiesPath, quality });
        } catch (err) {
          if (cookiesPath) await rm(cookiesPath, { force: true }).catch(() => {});
          throw err;
        }
        await updateTask(ctx.pool, id, { status: 'running' });
      } else {
        const gid = await aria2.addUri([source], {
          dir: stagingDir,
          'seed-time': '0',
          'bt-save-metadata': 'false',
          continue: 'true',
        });
        await updateTask(ctx.pool, id, { aria2Gid: gid, status: 'running' });
      }
    } catch (err) {
      await updateTask(ctx.pool, id, {
        status: 'failed',
        error: `提交给 aria2 失败：${(err as Error).message}`,
        finishedAt: new Date(),
      });
      await cleanupTaskStaging(stagingDir);
      throw new ApiError(502, 'aria2_error', `下载器拒绝了任务：${(err as Error).message}`);
    }

    reply.code(201);
    const created = await getDownloadTask(ctx.pool, user.id, id);
    return created ?? task;
  });

  app.get('/api/v1/downloads', async (request) => {
    const user = requireUser(request);
    return { items: await listDownloadTasks(ctx.pool, user.id) };
  });

  app.get('/api/v1/downloads/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const task = await getDownloadTask(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!task) throw new ApiError(404, 'not_found', '任务不存在');
    return task;
  });

  app.post('/api/v1/downloads/:id/pause', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const task = await getDownloadTask(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!task) throw new ApiError(404, 'not_found', '任务不存在');
    if (task.engine === 'ytdlp') {
      throw new ApiError(400, 'not_supported', 'yt-dlp 不支持暂停，只能取消后重新下载');
    }
    if (!task.aria2Gid) throw new ApiError(409, 'no_gid', '任务还没有开始');
    await aria2.pause(task.aria2Gid);
    await updateTask(ctx.pool, task.id, { status: 'paused', speedBps: 0 });
    return getDownloadTask(ctx.pool, user.id, task.id);
  });

  app.post('/api/v1/downloads/:id/resume', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const task = await getDownloadTask(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!task) throw new ApiError(404, 'not_found', '任务不存在');
    if (task.engine === 'ytdlp') {
      throw new ApiError(400, 'not_supported', 'yt-dlp 不支持暂停/继续');
    }
    if (!task.aria2Gid) throw new ApiError(409, 'no_gid', '任务还没有开始');
    await aria2.unpause(task.aria2Gid);
    await updateTask(ctx.pool, task.id, { status: 'running' });
    return getDownloadTask(ctx.pool, user.id, task.id);
  });

  async function stopEngine(task: { id: string; engine: string; aria2Gid: string | null }): Promise<void> {
    if (task.engine === 'ytdlp') {
      await ytdlp.cancel(task.id).catch(() => {});
    } else if (task.aria2Gid) {
      await aria2.remove(task.aria2Gid).catch(() => {});
      await aria2.removeResult(task.aria2Gid).catch(() => {});
    }
  }

  // 取消：任务留在列表里，状态变 canceled
  app.post('/api/v1/downloads/:id/cancel', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const task = await getDownloadTask(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!task) throw new ApiError(404, 'not_found', '任务不存在');

    await stopEngine(task);
    await updateTask(ctx.pool, task.id, {
      status: 'canceled',
      reservedBytes: 0,
      speedBps: 0,
      finishedAt: new Date(),
    });
    await cleanupTaskStaging(path.join(ctx.storage.paths.downloads, task.id));
    await rm(path.join(ctx.storage.paths.staging, 'cookies', `${task.id}.txt`), { force: true }).catch(() => {});

    reply.code(204);
    return null;
  });

  // 删除：把记录从列表里抹掉（还在跑就先停掉）
  app.delete('/api/v1/downloads/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const task = await getDownloadTask(ctx.pool, user.id, assertUuid(id, 'id'));
    if (!task) throw new ApiError(404, 'not_found', '任务不存在');

    if (['queued', 'running', 'paused', 'importing'].includes(task.status)) {
      await stopEngine(task);
    }
    await cleanupTaskStaging(path.join(ctx.storage.paths.downloads, task.id));
    await rm(path.join(ctx.storage.paths.staging, 'cookies', `${task.id}.txt`), { force: true }).catch(() => {});
    await deleteDownloadTask(ctx.pool, user.id, task.id);

    reply.code(204);
    return null;
  });

  // ---------------- SSE 进度流 ----------------
  app.get('/api/v1/tasks/stream', async (request, reply) => {
    const user = requireUser(request);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    let closed = false;
    let lastBody = '';

    const push = async () => {
      if (closed) return;
      try {
        const items = await listDownloadTasks(ctx.pool, user.id);
        const body = JSON.stringify(items);
        if (body !== lastBody) {
          lastBody = body;
          reply.raw.write(`event: tasks\ndata: ${body}\n\n`);
        }
      } catch {
        // 数据库抖动时忽略这一轮
      }
    };

    await push();
    const timer = setInterval(() => void push(), 1000);
    const ping = setInterval(() => {
      if (!closed) reply.raw.write(': ping\n\n');
    }, 15000);

    request.raw.on('close', () => {
      closed = true;
      clearInterval(timer);
      clearInterval(ping);
      reply.raw.end();
    });
  });
}
