import {
  cleanupTaskStaging,
  getRootNode,
  guessMime,
  importStagedTree,
  listActiveTasks,
  replaceTaskFiles,
  updateTask,
} from '@shiqu/core';
import type { AppContext } from '../server.js';
import { Aria2Client, type Aria2Status } from './aria2.js';

interface ActiveTask {
  id: string;
  user_id: string;
  source: string;
  status: string;
  aria2_gid: string | null;
  target_parent: string | null;
  staging_dir: string | null;
  reserved_bytes: string;
}

function deriveName(source: string): string | null {
  try {
    const url = new URL(source);
    const base = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    return base || null;
  } catch {
    return null;
  }
}

/**
 * 下载管理器：2 秒一轮，把 aria2 的状态同步进库，
 * 完成的任务自动导入成节点，失败的任务清理 staging。
 */
export function startDownloadManager(ctx: AppContext): { stop: () => void; client: Aria2Client } {
  const client = new Aria2Client(ctx.config.aria2RpcUrl, ctx.config.aria2RpcSecret);
  let busy = false;

  const timer = setInterval(() => {
    void tick();
  }, 2000);
  timer.unref();

  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const tasks = (await listActiveTasks(ctx.pool)) as unknown as ActiveTask[];
      for (const task of tasks) {
        if (task.status === 'importing') continue;
        if (!task.aria2_gid) continue;
        await syncTask(task);
      }
    } catch (err) {
      console.error('[shiqu] 下载管理器本轮出错：', (err as Error).message);
    } finally {
      busy = false;
    }
  }

  async function syncTask(task: ActiveTask): Promise<void> {
    let status: Aria2Status;
    try {
      status = await client.tellStatus(task.aria2_gid!);
    } catch (err) {
      await updateTask(ctx.pool, task.id, {
        status: 'failed',
        error: `aria2 状态丢失：${(err as Error).message}`,
        reservedBytes: 0,
        finishedAt: new Date(),
      });
      return;
    }

    const total = Number(status.totalLength) || 0;
    const done = Number(status.completedLength) || 0;
    const speed = Number(status.downloadSpeed) || 0;
    const eta = speed > 0 && total > done ? Math.ceil((total - done) / speed) : null;

    await updateTask(ctx.pool, task.id, {
      totalBytes: total > 0 ? total : null,
      doneBytes: done,
      speedBps: speed,
      etaSeconds: eta,
      progress: total > 0 ? Math.min(1, done / total) : 0,
    });

    if (status.files && status.files.length > 0) {
      await replaceTaskFiles(
        ctx.pool,
        task.id,
        status.files.map((file, index) => ({
          idx: index,
          path: file.path,
          size: Number(file.length) || 0,
          doneBytes: Number(file.completedLength) || 0,
        })),
      );
    }

    if (total > 0 && Number(task.reserved_bytes) === 0) {
      const reserved = await reserve(task, total);
      if (!reserved) {
        await client.remove(task.aria2_gid!).catch(() => {});
        await client.removeResult(task.aria2_gid!).catch(() => {});
        await cleanupTaskStaging(task.staging_dir ?? '');
        await updateTask(ctx.pool, task.id, {
          status: 'failed',
          error: '配额或磁盘空间不足，任务已终止',
          reservedBytes: 0,
          finishedAt: new Date(),
        });
        return;
      }
    }

    switch (status.status) {
      case 'complete':
        await finishImport(task, status);
        break;
      case 'error':
        await updateTask(ctx.pool, task.id, {
          status: 'failed',
          error: status.errorMessage ?? '下载失败',
          reservedBytes: 0,
          finishedAt: new Date(),
        });
        await cleanupTaskStaging(task.staging_dir ?? '');
        break;
      case 'removed':
        await updateTask(ctx.pool, task.id, {
          status: 'canceled',
          reservedBytes: 0,
          finishedAt: new Date(),
        });
        break;
      case 'paused':
        if (task.status !== 'paused') {
          await updateTask(ctx.pool, task.id, { status: 'paused', speedBps: 0 });
        }
        break;
      default:
        if (task.status !== 'running') {
          await updateTask(ctx.pool, task.id, { status: 'running' });
        }
    }
  }

  async function reserve(task: ActiveTask, totalBytes: number): Promise<boolean> {
    const need = Math.ceil(totalBytes * 1.2);
    const user = await ctx.pool.query<{ quota_bytes: string; used_bytes: string }>(
      'select quota_bytes, used_bytes from users where id = $1',
      [task.user_id],
    );
    const quota = user.rows[0];
    if (!quota) return false;

    const others = await ctx.pool.query<{ total: string }>(
      `select coalesce(sum(reserved_bytes), 0)::text as total
         from download_tasks
        where user_id = $1 and id <> $2 and status in ('queued', 'running', 'paused', 'importing')`,
      [task.user_id, task.id],
    );
    const reservedOthers = Number(others.rows[0]?.total ?? '0');
    if (Number(quota.used_bytes) + reservedOthers + need > Number(quota.quota_bytes)) return false;

    const usage = await ctx.storage.diskUsage();
    if (usage.freeBytes < need) return false;

    await updateTask(ctx.pool, task.id, { reservedBytes: need });
    return true;
  }

  async function finishImport(task: ActiveTask, status: Aria2Status): Promise<void> {
    await updateTask(ctx.pool, task.id, { status: 'importing', speedBps: 0 });

    try {
      const root = await getRootNode(ctx.pool, task.user_id);
      const targetParentId = task.target_parent ?? root?.id ?? null;
      const fallback =
        status.bittorrent?.info?.name ?? deriveName(task.source) ?? `download-${task.id.slice(0, 8)}`;

      const result = await importStagedTree(ctx.pool, ctx.storage, {
        userId: task.user_id,
        stagingRoot: task.staging_dir ?? '',
        targetParentId,
        fallbackName: fallback,
        mimeOf: guessMime,
      });

      await updateTask(ctx.pool, task.id, {
        status: 'done',
        progress: 1,
        reservedBytes: 0,
        error: null,
        finishedAt: new Date(),
      });
      await cleanupTaskStaging(task.staging_dir ?? '');
      console.log(`[shiqu] 下载完成：${task.id} → ${result.fileCount} 个文件`);
    } catch (err) {
      await updateTask(ctx.pool, task.id, {
        status: 'failed',
        reservedBytes: 0,
        error: `导入失败：${(err as Error).message}`,
        finishedAt: new Date(),
      });
      await cleanupTaskStaging(task.staging_dir ?? '');
    }
  }

  console.log(`[shiqu] 下载管理器已启动：${ctx.config.aria2RpcUrl}`);
  return { stop: () => clearInterval(timer), client };
}
