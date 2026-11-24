import {
  createAppPassword,
  createPaths,
  createPool,
  createUser,
  findUserByEmail,
  LocalStorageDriver,
  listAppPasswords,
  migrate,
  reconcileBlobs,
  pingDb,
  revokeAppPassword,
  setPassword,
  sweepStaging,
} from '@shiqu/core';
import { loadApiConfig, paths } from './config.js';

const command = process.argv[2] ?? 'serve';

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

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

    case 'user': {
      const action = process.argv[3] ?? 'create';
      const email = flag('email');
      const password = flag('password');
      const quota = flag('quota');
      if (!email || !password) {
        console.error('用法：user create --email <邮箱> --password <密码> [--quota <字节>]');
        process.exitCode = 2;
        return;
      }

      if (action === 'create') {
        await withPool(async (pool) => {
          const existing = await findUserByEmail(pool, email);
          if (existing) {
            console.error(`已存在用户 ${email}；改密请用 user passwd --email ... --password ...`);
            process.exitCode = 1;
            return;
          }
          const created = await createUser(pool, {
            email,
            password,
            quotaBytes: quota ? Number(quota) : undefined,
          });
          console.log(`已创建 ${email}（id ${created.id}，根目录 ${created.rootId}）`);
        });
        return;
      }

      if (action === 'passwd') {
        await withPool(async (pool) => {
          const user = await findUserByEmail(pool, email);
          if (!user) {
            console.error(`没有这个用户：${email}`);
            process.exitCode = 1;
            return;
          }
          await setPassword(pool, user.id, password);
          console.log(`已更新 ${email} 的密码，并踢掉所有会话`);
        });
        return;
      }

      console.error(`未知 user 子命令：${action}（可用 create | passwd）`);
      process.exitCode = 2;
      return;
    }

    case 'reconcile': {
      const config = loadApiConfig();
      const storage = new LocalStorageDriver(createPaths(config.storageRoot));
      const dryRun = process.argv.includes('--dry-run');
      await withPool(async (pool) => {
        const stats = await reconcileBlobs(pool, storage, { orphanTtlHours: 24, dryRun });
        console.log(
          `扫描 ${stats.filesOnDisk} 个文件 / ${stats.blobsInDb} 条 blob 记录` +
            `${dryRun ? '（dry-run）' : ''}`,
        );
        console.log(
          `孤儿：删除 ${stats.orphansRemoved}，保留 ${stats.orphansKept}` +
            ` · 缺失文件 ${stats.missingFiles} · ref_count 修正 ${stats.refCountMismatch}`,
        );
      });
      return;
    }

    case 'apppass': {
      const action = process.argv[3] ?? 'create';
      const email = flag('email');
      if (!email) {
        console.error('用法：apppass create|list|revoke --email <邮箱> [--label rclone] [--id <uuid>]');
        process.exitCode = 2;
        return;
      }

      await withPool(async (pool) => {
        const user = await findUserByEmail(pool, email);
        if (!user) {
          console.error(`没有这个用户：${email}`);
          process.exitCode = 1;
          return;
        }

        if (action === 'create') {
          const label = flag('label') ?? 'webdav';
          const created = await createAppPassword(pool, { userId: user.id, label });
          console.log(`已创建应用密码「${label}」`);
          console.log(`  用户名：${user.email}`);
          console.log(`  密码：${created.secret}`);
          console.log('  只显示这一次，请立即保存。');
          // 给脚本用的机器可读行
          console.log(`SECRET=${created.secret}`);
          console.log(`APID=${created.dto.id}`);
          return;
        }

        if (action === 'list') {
          const items = await listAppPasswords(pool, user.id);
          if (items.length === 0) {
            console.log('没有生效中的应用密码');
            return;
          }
          for (const item of items) {
            console.log(
              `${item.id}  ${item.label}  创建 ${item.createdAt.slice(0, 10)}  最近使用 ${item.lastUsedAt?.slice(0, 19) ?? '从未'}`,
            );
          }
          return;
        }

        if (action === 'revoke') {
          const id = flag('id');
          if (!id) {
            console.error('用法：apppass revoke --email <邮箱> --id <uuid>');
            process.exitCode = 2;
            return;
          }
          await revokeAppPassword(pool, user.id, id);
          console.log(`已吊销 ${id}`);
          return;
        }

        console.error(`未知 apppass 子命令：${action}`);
        process.exitCode = 2;
      });
      return;
    }

    default: {
      console.error(`未知子命令：${command}\n可用：serve | migrate | gc | reconcile | doctor | user | apppass`);
      process.exitCode = 2;
    }
  }
}

await main();
