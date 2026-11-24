import { writeAudit } from '@shiqu/core';
import type { FastifyInstance } from 'fastify';
import { YtdlpClient } from '../downloader/ytdlp.js';
import { ApiError } from '../lib/http.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const TOOLS = new Set(['ytdlp', 'aria2', 'ffmpeg']);

export async function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const control = new YtdlpClient(ctx.config.ytdlpControlUrl, ctx.config.internalToken);

  app.get('/api/v1/system/tools', async (request) => {
    requireUser(request);
    try {
      return await control.versions();
    } catch (err) {
      throw new ApiError(502, 'control_unreachable', `下载器控制面不可达：${(err as Error).message}`);
    }
  });

  app.post('/api/v1/system/tools/upgrade', async (request) => {
    const user = requireUser(request);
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
