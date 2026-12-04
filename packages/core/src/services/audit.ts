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

export interface AdminAuditRow extends AuditRow {
  userId: string | null;
  email: string | null;
}

export interface AdminAuditQuery {
  userId?: string | null;
  action?: string | null;
  q?: string | null;
  limit?: number;
  offset?: number;
}

export async function listAuditAll(
  pool: Pool,
  query: AdminAuditQuery = {},
): Promise<{ items: AdminAuditRow[]; total: number }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const offset = Math.max(query.offset ?? 0, 0);
  const values: unknown[] = [];
  const where: string[] = [];
  if (query.userId) {
    values.push(query.userId);
    where.push(`a.user_id = $${values.length}::uuid`);
  }
  if (query.action) {
    values.push(query.action);
    where.push(`a.action = $${values.length}`);
  }
  if (query.q) {
    values.push(`%${query.q}%`);
    where.push(`(u.email ilike $${values.length} or a.target ilike $${values.length})`);
  }
  const clause = where.length > 0 ? `where ${where.join(' and ')}` : '';
  const count = await pool.query<{ count: string }>(
    `select count(*)::text as count from audit_log a left join users u on u.id = a.user_id ${clause}`,
    values,
  );
  const { rows } = await pool.query<{
    id: string;
    user_id: string | null;
    email: string | null;
    action: string;
    target: string | null;
    scope: string | null;
    ip: string | null;
    ua: string | null;
    at: Date;
  }>(
    `select a.id::text, a.user_id, u.email, a.action, a.target, a.scope,
            host(a.ip) as ip, a.ua, a.at
       from audit_log a left join users u on u.id = a.user_id
       ${clause}
      order by a.at desc, a.id desc
      limit $${values.length + 1} offset $${values.length + 2}`,
    [...values, limit, offset],
  );
  return {
    total: Number(count.rows[0]?.count ?? '0'),
    items: rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      email: row.email,
      action: row.action,
      target: row.target,
      scope: row.scope,
      ip: row.ip,
      ua: row.ua,
      at: row.at.toISOString(),
    })),
  };
}


export interface AdminAuditDeleteQuery {
  userId?: string | null;
  action?: string | null;
  before?: Date | null;
}

/** 删除匹配的审计日志，返回删除条数；无条件时清空全部。 */
export async function deleteAuditLogs(pool: Pool, query: AdminAuditDeleteQuery = {}): Promise<number> {
  const values: unknown[] = [];
  const where: string[] = [];
  if (query.userId) {
    values.push(query.userId);
    where.push(`user_id = $${values.length}::uuid`);
  }
  if (query.action) {
    values.push(query.action);
    where.push(`action = $${values.length}`);
  }
  if (query.before) {
    values.push(query.before);
    where.push(`at < $${values.length}`);
  }
  const clause = where.length > 0 ? `where ${where.join(' and ')}` : '';
  const { rowCount } = await pool.query(`delete from audit_log ${clause}`, values);
  return rowCount ?? 0;
}
