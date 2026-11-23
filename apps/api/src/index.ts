import { createPaths, createPool, LocalStorageDriver, migrate, sweepStaging } from '@shiqu/core';
import { loadApiConfig, paths } from './config.js';
import { buildApp } from './server.js';

async function main(): Promise<void> {
  const config = loadApiConfig();
  const startedAt = Date.now();

  const pool = createPool(config.databaseUrl);
  const storage = new LocalStorageDriver(createPaths(config.storageRoot));

  // 1) 存储自检：可写 + 同文件系统。失败即拒绝启动，别等到 M4 才发现 rename 是 EXDEV。
  await storage.init();
  await storage.selfCheck();
  console.log(`[shiqu] 存储就绪：${storage.paths.root}`);

  // 2) 迁移
  if (config.autoMigrate) {
    const result = await migrate(pool, paths.migrations);
    if (result.applied.length > 0) {
      console.log(`[shiqu] 已应用迁移：${result.applied.join(', ')}`);
    } else {
      console.log(`[shiqu] 迁移已是最新（${result.total} 个）`);
    }
  }

  // 3) HTTP
  const app = await buildApp({ config, pool, storage, startedAt });
  await app.listen({ host: config.host, port: config.port });

  // 4) staging 孤儿清理
  const activeTaskIds = async (): Promise<ReadonlySet<string>> => {
    const { rows } = await pool.query<{ id: string }>(
      `select id::text as id from download_tasks
        where status in ('queued', 'running', 'paused', 'importing')`,
    );
    return new Set(rows.map((row) => row.id));
  };

  const activeUploadIds = async (): Promise<ReadonlySet<string>> => {
    const { rows } = await pool.query<{ id: string }>(
      `select id::text as id from uploads where status in ('active', 'assembling')`,
    );
    return new Set(rows.map((row) => row.id));
  };

  const gcTimer = setInterval(() => {
    sweepStaging({
      paths: storage.paths,
      ttlMs: config.stagingTtlHours * 60 * 60 * 1000,
      activeTaskIds,
      activeUploadIds,
    })
      .then((result) => {
        if (result.removed.length > 0) {
          app.log.info({ removed: result.removed }, 'staging 孤儿已清理');
        }
      })
      .catch((err: unknown) => app.log.error({ err }, 'staging 清理失败'));
  }, config.gcIntervalMs);
  gcTimer.unref();

  // 5) 优雅退出
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.log.info({ signal }, '正在退出');
      clearInterval(gcTimer);
      void app
        .close()
        .then(() => pool.end())
        .finally(() => process.exit(0));
    });
  }
}

await main().catch((err: unknown) => {
  // 启动期失败给一行可读的原因，别甩一整屏 stack（细节仍可用 SHIQ_DEBUG=1 打开）
  console.error(`[shiqu] 启动失败：${(err as Error).message}`);
  if (process.env.SHIQ_DEBUG) console.error(err);
  process.exit(1);
});
