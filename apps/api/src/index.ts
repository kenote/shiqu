import {
  countUsers,
  createPaths,
  createPool,
  createUser,
  ensureRootNode,
  LocalStorageDriver,
  migrate,
  pruneExpiredUploads,
  purgeExpiredTrash,
  reconcileBlobs,
  sweepStaging,
} from '@shiqu/core';
import { loadApiConfig, paths } from './config.js';
import { startDownloadManager } from './downloader/manager.js';
import { buildApp } from './server.js';

async function bootstrapUsers(pool: ReturnType<typeof createPool>, config: ReturnType<typeof loadApiConfig>): Promise<void> {
  const total = await countUsers(pool);
  if (total === 0) {
    if (!config.adminEmail || !config.adminPassword) {
      throw new Error(
        '库里还没有任何用户。请在 .env 设置 SHIQ_ADMIN_EMAIL / SHIQ_ADMIN_PASSWORD 后重启，' +
          '或运行 `pnpm --filter @shiqu/api user create --email ... --password ...`。',
      );
    }
    const created = await createUser(pool, {
      email: config.adminEmail,
      password: config.adminPassword,
      quotaBytes: config.defaultQuotaBytes,
    });
    console.log(`[shiqu] 已创建管理员 ${config.adminEmail}（根目录 ${created.rootId}）`);
    return;
  }

  // 老库补根节点
  const { rows } = await pool.query<{ id: string }>('select id from users');
  for (const row of rows) await ensureRootNode(pool, row.id);
}

async function main(): Promise<void> {
  const config = loadApiConfig();
  const startedAt = Date.now();

  const pool = createPool(config.databaseUrl);
  const storage = new LocalStorageDriver(createPaths(config.storageRoot));

  // 1) 存储自检：可写 + 同文件系统。失败即拒绝启动，别等到 M4 才发现 rename 是 EXDEV。
  await storage.init();
  await storage.selfCheck();
  console.log(`[shiqu] 存储就绪：${storage.paths.root}`);

  // 2) 迁移 + 初始用户
  if (config.autoMigrate) {
    const result = await migrate(pool, paths.migrations);
    console.log(
      result.applied.length > 0
        ? `[shiqu] 已应用迁移：${result.applied.join(', ')}`
        : `[shiqu] 迁移已是最新（${result.total} 个）`,
    );
  }
  await bootstrapUsers(pool, config);

  // 3) HTTP
  const app = await buildApp({ config, pool, storage, startedAt });
  await app.listen({ host: config.host, port: config.port });

  // 4) 下载管理器
  const manager = startDownloadManager({ config, pool, storage, startedAt });

  // 5) staging 孤儿清理
  const activeTaskIds = async (): Promise<ReadonlySet<string>> => {
    const { rows } = await pool.query<{ id: string }>(
      `select id::text as id from download_tasks
        where status in ('queued', 'running', 'paused', 'importing')`,
    );
    return new Set(rows.map((row) => row.id));
  };

  const activeUploadIds = async (): Promise<ReadonlySet<string>> => {
    const { rows } = await pool.query<{ id: string }>(
      `select id::text as id from uploads
        where status in ('active', 'assembling') and expires_at > now()`,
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

  // 过期上传会话：每小时清一次。不清的话 staging 会一直被 active 挡住，
  // 配额展示里也会凭空多出一块预留。
  const pruneUploads = () => {
    pruneExpiredUploads(pool, storage)
      .then((count) => {
        if (count > 0) app.log.info({ count }, '已清理过期上传会话');
      })
      .catch((err: unknown) => app.log.error({ err }, '清理过期上传会话失败'));
  };
  pruneUploads();
  const uploadTimer = setInterval(pruneUploads, 60 * 60 * 1000);
  uploadTimer.unref();

  // 5) 回收站过期清理（每 6 小时扫一次）
  const trashTimer = setInterval(() => {
    purgeExpiredTrash(pool, storage, config.trashRetentionDays)
      .then((result) => {
        if (result.purged > 0) {
          app.log.info(
            { purged: result.purged, freedBytes: result.freedBytes },
            `回收站清理：${result.purged} 项超过 ${config.trashRetentionDays} 天`,
          );
        }
      })
      .catch((err: unknown) => app.log.error({ err }, '回收站清理失败'));
  }, 6 * 60 * 60 * 1000);
  trashTimer.unref();

  // 6) blob 对账：每天一次，清孤儿文件、修正 ref_count
  const reconcileTimer = setInterval(() => {
    reconcileBlobs(pool, storage, { orphanTtlHours: 24 })
      .then((stats) => {
        if (stats.orphansRemoved > 0 || stats.refCountMismatch > 0 || stats.missingFiles > 0) {
          app.log.warn(stats, 'blob 对账有异常，已处理');
        }
      })
      .catch((err: unknown) => app.log.error({ err }, 'blob 对账失败'));
  }, 24 * 60 * 60 * 1000);
  reconcileTimer.unref();

  // 6) 优雅退出
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.log.info({ signal }, '正在退出');
      clearInterval(gcTimer);
      clearInterval(trashTimer);
      clearInterval(uploadTimer);
      clearInterval(reconcileTimer);
      manager.stop();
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
