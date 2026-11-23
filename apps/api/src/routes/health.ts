import { access, constants } from 'node:fs/promises';
import { pingDb } from '@shiqu/core';
import type { HealthReport, StorageCheck } from '@shiqu/shared';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../server.js';

async function checkStorage(ctx: AppContext): Promise<StorageCheck> {
  const root = ctx.storage.paths.root;
  try {
    await access(root, constants.W_OK);
    const usage = await ctx.storage.diskUsage();
    const check: StorageCheck = {
      ok: usage.usedPercent < ctx.config.storageCriticalPercent,
      root,
      ...usage,
    };
    if (!check.ok) {
      check.detail = `磁盘水位 ${usage.usedPercent}%，超过 ${ctx.config.storageCriticalPercent}%，应拒绝新写入`;
    } else if (usage.usedPercent >= ctx.config.storageWarnPercent) {
      check.detail = `磁盘水位 ${usage.usedPercent}%，超过 ${ctx.config.storageWarnPercent}%，需要关注`;
    }
    return check;
  } catch (err) {
    return { ok: false, root, detail: (err as Error).message };
  }
}

export async function registerHealth(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/healthz', async (_request, reply) => {
    const [db, storage] = await Promise.all([pingDb(ctx.pool), checkStorage(ctx)]);

    const down = !db.ok || !storage.ok;
    const degraded = !down && (storage.usedPercent ?? 0) >= ctx.config.storageWarnPercent;

    const report: HealthReport = {
      app: 'shiqu',
      title: '石渠',
      version: ctx.config.version,
      status: down ? 'down' : degraded ? 'degraded' : 'ok',
      uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      checks: { db, storage },
      now: new Date().toISOString(),
    };

    reply.code(down ? 503 : 200).header('cache-control', 'no-store');
    return report;
  });
}
