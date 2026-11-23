import type { FastifyInstance } from 'fastify';
import { ApiError } from '../lib/http.js';
import type { AppContext } from '../server.js';

/**
 * Prometheus 文本格式。指标不多但够用：容量、节点、任务、磁盘。
 */
export async function registerMetricsRoute(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/metrics', async (request, reply) => {
    if (ctx.config.metricsToken) {
      const header = request.headers['x-metrics-token'];
      const query = (request.query as { token?: string } | undefined)?.token;
      const provided = typeof header === 'string' ? header : query;
      if (provided !== ctx.config.metricsToken) {
        throw new ApiError(401, 'unauthorized', 'metrics token 无效');
      }
    }

    const [users, nodes, blobs, tasks, used, usage] = await Promise.all([
      ctx.pool.query<{ count: string }>('select count(*)::text as count from users'),
      ctx.pool.query<{ is_dir: boolean; count: string }>(
        'select is_dir, count(*)::text as count from nodes where trashed_at is null group by is_dir',
      ),
      ctx.pool.query<{ count: string; bytes: string }>(
        'select count(*)::text as count, coalesce(sum(size), 0)::text as bytes from blobs',
      ),
      ctx.pool.query<{ status: string; count: string }>(
        'select status, count(*)::text as count from download_tasks group by status',
      ),
      ctx.pool.query<{ total: string }>('select coalesce(sum(used_bytes), 0)::text as total from users'),
      ctx.storage.diskUsage(),
    ]);

    const files = Number(nodes.rows.find((row) => !row.is_dir)?.count ?? '0');
    const dirs = Number(nodes.rows.find((row) => row.is_dir)?.count ?? '0');

    const lines: string[] = [
      '# HELP shiqu_users_total 用户数',
      '# TYPE shiqu_users_total gauge',
      `shiqu_users_total ${Number(users.rows[0]?.count ?? '0')}`,
      '# HELP shiqu_nodes_total 未删除的节点数',
      '# TYPE shiqu_nodes_total gauge',
      `shiqu_nodes_total{kind="file"} ${files}`,
      `shiqu_nodes_total{kind="dir"} ${dirs}`,
      '# HELP shiqu_blobs_total 去重后的 blob 数',
      '# TYPE shiqu_blobs_total gauge',
      `shiqu_blobs_total ${Number(blobs.rows[0]?.count ?? '0')}`,
      '# HELP shiqu_blob_bytes 物理占用字节',
      '# TYPE shiqu_blob_bytes gauge',
      `shiqu_blob_bytes ${Number(blobs.rows[0]?.bytes ?? '0')}`,
      '# HELP shiqu_used_bytes 用户逻辑用量合计',
      '# TYPE shiqu_used_bytes gauge',
      `shiqu_used_bytes ${Number(used.rows[0]?.total ?? '0')}`,
      '# HELP shiqu_download_tasks 下载任务数',
      '# TYPE shiqu_download_tasks gauge',
      ...tasks.rows.map((row) => `shiqu_download_tasks{status="${row.status}"} ${Number(row.count)}`),
      '# HELP shiqu_storage_free_bytes 存储卷可用字节',
      '# TYPE shiqu_storage_free_bytes gauge',
      `shiqu_storage_free_bytes ${usage.freeBytes}`,
      '# HELP shiqu_storage_used_percent 存储卷水位',
      '# TYPE shiqu_storage_used_percent gauge',
      `shiqu_storage_used_percent ${usage.usedPercent}`,
      '# HELP shiqu_uptime_seconds 进程运行秒数',
      '# TYPE shiqu_uptime_seconds gauge',
      `shiqu_uptime_seconds ${Math.floor((Date.now() - ctx.startedAt) / 1000)}`,
    ];

    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(`${lines.join('\n')}\n`);
  });
}
