import { isOwner, setQuota, writeAudit } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { YtdlpClient } from '../downloader/ytdlp.js';
import { ApiError } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const TOOLS = new Set(['ytdlp', 'aria2', 'ffmpeg']);

export async function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const control = new YtdlpClient(ctx.config.ytdlpControlUrl, ctx.config.internalToken);

  app.patch('/api/v1/system/quota', async (request) => {
    const user = requireUser(request);
    if (!(await isOwner(ctx.pool, user.id))) {
      throw new ApiError(403, 'forbidden', '只有系统所有者可以调整配额');
    }
    const body = request.body as { quotaBytes?: unknown } | undefined;
    const quotaBytes = Number(body?.quotaBytes);

    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) {
      throw new ApiError(400, 'bad_request', 'quotaBytes 必须是正整数');
    }
    if (quotaBytes < 1024 ** 3) throw new ApiError(400, 'bad_request', '配额不能小于 1GB');

    const used = await ctx.pool.query<{ used_bytes: string }>(
      'select used_bytes from users where id = $1',
      [user.id],
    );
    const usedBytes = Number(used.rows[0]?.used_bytes ?? '0');
    if (quotaBytes < usedBytes) {
      throw new ApiError(409, 'below_usage', `当前已用 ${usedBytes} 字节，配额不能设得更小`);
    }

    const usage = await ctx.storage.diskUsage();
    if (quotaBytes > usage.totalBytes) {
      throw new ApiError(400, 'too_large', '配额不能超过磁盘总容量');
    }

    await setQuota(ctx.pool, user.id, quotaBytes);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'quota_change',
      target: String(quotaBytes),
      scope: 'web',
      ip: request.ip,
    });

    return { quotaBytes, usedBytes };
  });

  app.get('/api/v1/system/storage', async (request) => {
    const user = requireUser(request);
    const owner = await isOwner(ctx.pool, user.id);

    const [userRow, reservedRow] = await Promise.all([
      ctx.pool.query<{ quota_bytes: string; used_bytes: string }>(
        'select quota_bytes, used_bytes from users where id = $1',
        [user.id],
      ),
      ctx.pool.query<{ reserved: string }>(
        `select (
           coalesce((select sum(reserved_bytes) from download_tasks
                      where user_id = $1 and status in ('queued','running','paused','importing')), 0)
         + coalesce((select sum(size) from uploads
                      where user_id = $1 and status in ('active','assembling')
                        and expires_at > now()), 0)
         )::text as reserved`,
        [user.id],
      ),
    ]);

    // 物理占用、去重、磁盘水位是全局信息，只给所有者
    let global: {
      blobCount: number;
      blobBytes: number;
      disk: { freeBytes: number; totalBytes: number; usedPercent: number };
    } | null = null;
    if (owner) {
      const [usage, blobRow] = await Promise.all([
        ctx.storage.diskUsage(),
        ctx.pool.query<{ count: string; bytes: string }>(
          'select count(*)::text as count, coalesce(sum(size), 0)::text as bytes from blobs',
        ),
      ]);
      global = {
        blobCount: Number(blobRow.rows[0]?.count ?? '0'),
        blobBytes: Number(blobRow.rows[0]?.bytes ?? '0'),
        disk: {
          freeBytes: usage.freeBytes,
          totalBytes: usage.totalBytes,
          usedPercent: usage.usedPercent,
        },
      };
    }

    return {
      quotaBytes: Number(userRow.rows[0]?.quota_bytes ?? '0'),
      usedBytes: Number(userRow.rows[0]?.used_bytes ?? '0'),
      reservedBytes: Number(reservedRow.rows[0]?.reserved ?? '0'),
      blobCount: global?.blobCount ?? null,
      blobBytes: global?.blobBytes ?? null,
      disk: global?.disk ?? null,
    };
  });

  app.get('/api/v1/system/tools', async (request) => {
    requireUser(request);
    try {
      return await control.versions();
    } catch (err) {
      throw new ApiError(502, 'control_unreachable', `下载器控制面不可达：${(err as Error).message}`);
    }
  });

  app.post('/api/v1/system/downloader/restart', async (request) => {
    const user = requireUser(request);
    if (!(await isOwner(ctx.pool, user.id))) {
      throw new ApiError(403, 'forbidden', '只有系统所有者可以重启下载器');
    }

    try {
      await control.restart();
    } catch (err) {
      throw new ApiError(502, 'restart_failed', `重启失败：${(err as Error).message}`);
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'downloader_restart',
      scope: 'downloader',
      ip: request.ip,
    });
    return { ok: true };
  });

  app.post('/api/v1/system/tools/upgrade', async (request) => {
    const user = requireUser(request);
    if (!(await isOwner(ctx.pool, user.id))) {
      throw new ApiError(403, 'forbidden', '只有系统所有者可以升级下载器工具');
    }
    const body = request.body as { tool?: unknown } | undefined;
    const tool = typeof body?.tool === 'string' ? body.tool : '';
    if (!TOOLS.has(tool)) throw new ApiError(400, 'bad_request', 'tool 只能是 ytdlp / aria2 / ffmpeg');

    try {
      const result = await control.upgrade(tool as 'ytdlp' | 'aria2' | 'ffmpeg');
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'tool_upgrade',
        target: `${tool}: ${result.before} → ${result.after}`,
        scope: 'downloader',
        ip: request.ip,
      });
      return result;
    } catch (err) {
      throw new ApiError(502, 'upgrade_failed', `升级失败：${(err as Error).message}`);
    }
  });
}
