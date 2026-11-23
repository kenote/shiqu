import pg from 'pg';
import type { Pool as PgPool } from 'pg';
import type { CheckResult } from '@shiqu/shared';

export type Pool = PgPool;

export function createPool(databaseUrl: string): PgPool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

/**
 * 带超时的连通性探测。healthz 用它，不抛异常，返回结构化结果。
 */
export async function pingDb(pool: PgPool, timeoutMs = 2_000): Promise<CheckResult> {
  const startedAt = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query('select 1'),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`db ping 超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, detail: (err as Error).message, latencyMs: Date.now() - startedAt };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
