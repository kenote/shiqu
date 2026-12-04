import {
  cleanupTaskStaging,
  getRootNode,
  guessMime,
  importStagedTree,
  listActiveTasks,
  replaceTaskFiles,
  updateTask,
} from '@shiqu/core';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { AppContext } from '../server.js';
import { Aria2Client, type Aria2Status } from './aria2.js';
import { YtdlpClient } from './ytdlp.js';

interface ActiveTask {
  id: string;
  user_id: string;
  kind: string;
  source: string;
  engine: string;
  status: string;
  created_at: Date;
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
 * 下载管理器：2 秒一轮。aria2 的任务查 RPC，yt-dlp 的任务查控制面；
 * 完成的任务自动导入成节点，失败/取消的清理 staging。
 */
/**
 * yt-dlp 的报错对普通用户不友好，这里补一句能执行的建议。
 */
export function explainDownloadError(raw: string): string {
  const text = raw.toLowerCase();
  if (text.includes('confirm you') && text.includes('not a bot')) {
    return `${raw}\n提示：YouTube 要求登录态。去「设置 → 站点 Cookies」导入 youtube.com 的 cookies.txt 后重试。`;
  }
  if (text.includes('sign in to confirm') || text.includes('cookies for the authentication')) {
    return `${raw}\n提示：该站点需要登录。去「设置 → 站点 Cookies」导入对应站点的 cookies.txt 后重试。`;
  }
  if (text.includes('private video') || text.includes('members-only') || text.includes('join this channel')) {
    return `${raw}\n提示：需要账号权限（私有/会员内容），导入有权限账号的 cookies 后再试。`;
  }
  if (text.includes('only images are available') || text.includes('sabr')) {
    return `${raw}\n提示：YouTube 对这个账号启用了 SABR 实验，服务器拿不到视频流（只剩缩略图）。换一个 Google 账号重新导出 cookies 再试，或者过几天等 yt-dlp 适配。`;
  }
  if (text.includes('the page needs to be reloaded')) {
    return `${raw}\n提示：YouTube 风控拦截了这个请求，换账号 cookies 或稍后重试。`;
  }
  if (text.includes('requested format is not available')) {
    return `${raw}\n提示：该视频没有所选画质，下载器已自动回退到最高可用画质；如果仍失败，试试升级 yt-dlp。`;
  }
  if (text.includes('video unavailable') || text.includes('this video is not available')) {
    return `${raw}\n提示：视频已被删除或区域受限。`;
  }
  return raw;
}

export function startDownloadManager(ctx: AppContext): { stop: () => void } {
  const aria2 = new Aria2Client(ctx.config.aria2RpcUrl, ctx.config.aria2RpcSecret);
  const ytdlp = new YtdlpClient(ctx.config.ytdlpControlUrl, ctx.config.internalToken);
  let busy = false;

  const timer = setInterval(() => {
    void tick();
  }, 2000);
  timer.unref();

  const removeCookies = async (taskId: string): Promise<void> => {
    await rm(path.join(ctx.storage.paths.staging, 'cookies', `${taskId}.txt`), { force: true }).catch(() => {});
  };

  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const tasks = (await listActiveTasks(ctx.pool)) as unknown as ActiveTask[];
      for (const task of tasks) {
        if (task.status === 'importing') continue;
        if (task.engine === 'ytdlp') await syncYtdlp(task);
        else await syncAria2(task);
      }
    } catch (err) {
      console.error('[shiqu] 下载管理器本轮出错：', (err as Error).message);
    } finally {
      busy = false;
    }
  }

  async function syncAria2(task: ActiveTask): Promise<void> {
    if (!task.aria2_gid) return;
    let status: Aria2Status;
    try {
      status = await aria2.tellStatus(task.aria2_gid);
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
    const connections = Number(status.connections) || 0;
    const seeders = Number(status.numSeeders) || 0;
    const eta = speed > 0 && total > done ? Math.ceil((total - done) / speed) : null;

    // 磁力链接如果拿不到 metadata，totalLength 会一直是 0，任务会永远“下载中”。
    // 给一个明确上限，避免死链/无节点的种子无限占着任务和配额。
    const waitingMetadata =
      task.kind === 'magnet' &&
      total === 0 &&
      done === 0 &&
      !status.bittorrent?.info?.name &&
      (status.status === 'active' || status.status === 'waiting') &&
      task.status !== 'paused';
    const metadataAgeMs = Date.now() - new Date(task.created_at).getTime();
    if (
      waitingMetadata &&
      metadataAgeMs > ctx.config.downloadMetadataTimeoutSeconds * 1000
    ) {
      const timeoutSeconds = ctx.config.downloadMetadataTimeoutSeconds;
      const timeoutLabel =
        timeoutSeconds >= 120 ? `${Math.round(timeoutSeconds / 60)} 分钟` : `${timeoutSeconds} 秒`;
      await aria2.remove(task.aria2_gid).catch(() => {});
      await aria2.removeResult(task.aria2_gid).catch(() => {});
      await cleanupTaskStaging(task.staging_dir ?? '');
      await updateTask(ctx.pool, task.id, {
        status: 'failed',
        error: `磁力元数据获取超时（${timeoutLabel}）：没有找到可用节点（DHT/Tracker）。请确认磁力链接有效，或换一个带 tracker 的链接后重试。`,
        reservedBytes: 0,
        finishedAt: new Date(),
      });
      return;
    }

    await updateTask(ctx.pool, task.id, {
      totalBytes: total > 0 ? total : null,
      doneBytes: done,
      speedBps: speed,
      connections,
      seeders,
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
        await aria2.remove(task.aria2_gid).catch(() => {});
        await aria2.removeResult(task.aria2_gid).catch(() => {});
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
        await finishImport(task, status.bittorrent?.info?.name ?? deriveName(task.source) ?? fallbackName(task));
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
        await updateTask(ctx.pool, task.id, { status: 'canceled', reservedBytes: 0, finishedAt: new Date() });
        break;
      case 'paused':
        if (task.status !== 'paused') await updateTask(ctx.pool, task.id, { status: 'paused', speedBps: 0 });
        break;
      default:
        if (task.status !== 'running') await updateTask(ctx.pool, task.id, { status: 'running' });
    }
  }

  async function syncYtdlp(task: ActiveTask): Promise<void> {
    let status;
    try {
      status = await ytdlp.status(task.id);
    } catch (err) {
      await updateTask(ctx.pool, task.id, {
        status: 'failed',
        error: `控制面异常：${(err as Error).message}`,
        reservedBytes: 0,
        finishedAt: new Date(),
      });
      return;
    }

    const total = status.total ?? 0;
    const done = status.downloaded;
    const eta = status.speed > 0 && total > done ? Math.ceil((total - done) / status.speed) : null;

    await updateTask(ctx.pool, task.id, {
      totalBytes: total > 0 ? total : null,
      doneBytes: done,
      speedBps: status.speed,
      etaSeconds: eta,
      progress: total > 0 ? Math.min(1, done / total) : 0,
    });

    if (total > 0 && Number(task.reserved_bytes) === 0) {
      // 视频站要合流，留 2.2 倍
      if (!(await reserve(task, total * 2.2))) {
        await ytdlp.cancel(task.id).catch(() => {});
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
        await finishImport(task, deriveName(task.source) ?? fallbackName(task));
        break;
      case 'error':
        await updateTask(ctx.pool, task.id, {
          status: 'failed',
          error: explainDownloadError(status.error ?? 'yt-dlp 下载失败'),
          reservedBytes: 0,
          finishedAt: new Date(),
        });
        await cleanupTaskStaging(task.staging_dir ?? '');
        await removeCookies(task.id);
        break;
      case 'canceled':
        await updateTask(ctx.pool, task.id, { status: 'canceled', reservedBytes: 0, finishedAt: new Date() });
        await removeCookies(task.id);
        break;
      default:
        if (task.status !== 'running') await updateTask(ctx.pool, task.id, { status: 'running' });
    }
  }

  function fallbackName(task: ActiveTask): string {
    return `download-${task.id.slice(0, 8)}`;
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

  async function finishImport(task: ActiveTask, name: string): Promise<void> {
    await updateTask(ctx.pool, task.id, { status: 'importing', speedBps: 0 });

    try {
      const root = await getRootNode(ctx.pool, task.user_id);
      const targetParentId = task.target_parent ?? root?.id ?? null;

      const result = await importStagedTree(ctx.pool, ctx.storage, {
        userId: task.user_id,
        stagingRoot: task.staging_dir ?? '',
        targetParentId,
        fallbackName: name,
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
      await removeCookies(task.id);
      console.log(`[shiqu] 下载完成：${task.id} → ${result.fileCount} 个文件`);
    } catch (err) {
      await updateTask(ctx.pool, task.id, {
        status: 'failed',
        reservedBytes: 0,
        error: `导入失败：${(err as Error).message}`,
        finishedAt: new Date(),
      });
      await cleanupTaskStaging(task.staging_dir ?? '');
      await removeCookies(task.id);
    }
  }

  console.log(`[shiqu] 下载管理器已启动：aria2 ${ctx.config.aria2RpcUrl} · ytdlp ${ctx.config.ytdlpControlUrl}`);
  return { stop: () => clearInterval(timer) };
}
