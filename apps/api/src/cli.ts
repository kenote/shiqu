import { createPaths, createPool, LocalStorageDriver, migrate, pingDb, sweepStaging } from '@shiqu/core';
import { loadApiConfig, paths } from './config.js';

const command = process.argv[2] ?? 'serve';

async function withPool<T>(fn: (pool: ReturnType<typeof createPool>) => Promise<T>): Promise<T> {
  const config = loadApiConfig();
  const pool = createPool(config.databaseUrl);
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  switch (command) {
    case 'serve': {
      await import('./index.js');
      return;
    }

    case 'migrate': {
      await withPool(async (pool) => {
        const result = await migrate(pool, paths.migrations);
        if (result.applied.length === 0) {
          console.log(`迁移已是最新（${result.total} 个文件）`);
        } else {
          console.log(`已应用 ${result.applied.length} 个迁移：`);
          for (const name of result.applied) console.log(`  · ${name}`);
        }
      });
      return;
    }

    case 'gc': {
      const config = loadApiConfig();
      const storage = new LocalStorageDriver(createPaths(config.storageRoot));
      await sweepStaging({
        paths: storage.paths,
        ttlMs: config.stagingTtlHours * 60 * 60 * 1000,
      }).then((result) => {
        console.log(`扫描完成：清理 ${result.removed.length} 个，保留 ${result.kept} 个`);
        for (const name of result.removed) console.log(`  · ${name}`);
      });
      return;
    }

    case 'doctor': {
      const config = loadApiConfig();
      const storage = new LocalStorageDriver(createPaths(config.storageRoot));
      console.log(`环境    ${config.env}  版本 ${config.version}`);
      console.log(`监听    ${config.host}:${config.port}`);
      console.log(`存储    ${storage.paths.root}`);

      await storage.init();
      const usage = await storage.diskUsage();
      console.log(
        `磁盘    可用 ${(usage.freeBytes / 1024 ** 3).toFixed(1)}G / 共 ${(usage.totalBytes / 1024 ** 3).toFixed(1)}G（已用 ${usage.usedPercent}%）`,
      );

      try {
        await storage.selfCheck();
        console.log('自检    staging → blobs rename OK（同一文件系统）');
      } catch (err) {
        console.error(`自检失败：${(err as Error).message}`);
        process.exitCode = 1;
      }

      await withPool(async (pool) => {
        const ping = await pingDb(pool);
        console.log(`数据库  ${ping.ok ? `OK ${ping.latencyMs}ms` : `失败：${ping.detail}`}`);
        if (!ping.ok) process.exitCode = 1;

        if (ping.ok) {
          const { rows } = await pool.query<{ count: string }>('select count(*)::text as count from schema_migrations');
          console.log(`迁移    已应用 ${rows[0]?.count ?? '0'} 个`);
        }
      });
      return;
    }

    default: {
      console.error(`未知子命令：${command}\n可用：serve | migrate | gc | doctor`);
      process.exitCode = 2;
    }
  }
}

await main();
