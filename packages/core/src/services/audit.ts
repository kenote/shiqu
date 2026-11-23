import type { Pool } from '../db.js';

export interface AuditEntry {
  userId?: string | null;
  action: string;
  target?: string | null;
  scope?: string | null;
  ip?: string | null;
  ua?: string | null;
}

/** 审计写入是尽力而为：失败不影响主流程 */
export async function writeAudit(pool: Pool, entry: AuditEntry): Promise<void> {
  await pool
    .query(
      `insert into audit_log (user_id, action, target, scope, ip, ua)
       values ($1, $2, $3, $4, $5, $6)`,
      [entry.userId ?? null, entry.action, entry.target ?? null, entry.scope ?? null, entry.ip ?? null, entry.ua ?? null],
    )
    .catch(() => {});
}

export interface AuditRow {
  id: string;
  action: string;
  target: string | null;
  scope: string | null;
  ip: string | null;
  ua: string | null;
  at: string;
}

export async function listAudit(pool: Pool, userId: string, limit = 100): Promise<AuditRow[]> {
  const { rows } = await pool.query<{
    id: string;
    action: string;
    target: string | null;
    scope: string | null;
    ip: string | null;
    ua: string | null;
    at: Date;
  }>(
    `select id::text, action, target, scope, host(ip) as ip, ua, at
       from audit_log
      where user_id = $1
      order by at desc
      limit $2`,
    [userId, Math.min(Math.max(limit, 1), 500)],
  );
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    target: row.target,
    scope: row.scope,
    ip: row.ip,
    ua: row.ua,
    at: row.at.toISOString(),
  }));
}
