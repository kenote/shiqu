import { randomUUID } from 'node:crypto';
import type { Pool } from '../db.js';

export interface DavLock {
  token: string;
  nodeId: string;
  nodePath: string;
  /** 0 或 -1（infinity） */
  depth: number;
  owner: string | null;
  expiresAt: Date;
}

interface LockRow {
  token: string;
  node_id: string;
  node_path: string;
  depth: number;
  owner: string | null;
  expires_at: Date;
}

function toLock(row: LockRow): DavLock {
  return {
    token: row.token,
    nodeId: row.node_id,
    nodePath: row.node_path,
    depth: row.depth,
    owner: row.owner,
    expiresAt: row.expires_at,
  };
}

const COLUMNS = 'l.token, l.node_id, l.node_path, l.depth, l.owner, l.expires_at';

/** 一条路径上「会挡住写入」的锁：自身 + 深度无限的祖先 */
export async function locksAffecting(pool: Pool, userId: string, nodePath: string): Promise<DavLock[]> {
  const { rows } = await pool.query<LockRow>(
    `select ${COLUMNS}
       from webdav_locks l join nodes n on n.id = l.node_id
      where n.user_id = $1
        and l.expires_at > now()
        and (l.node_path = $2 or ($2 like l.node_path || '/%' and l.depth = -1))`,
    [userId, nodePath],
  );
  return rows.map(toLock);
}

/** 自身及子孙上的所有锁（新建锁时用于冲突检测） */
export async function locksInSubtree(pool: Pool, userId: string, nodePath: string): Promise<DavLock[]> {
  const { rows } = await pool.query<LockRow>(
    `select ${COLUMNS}
       from webdav_locks l join nodes n on n.id = l.node_id
      where n.user_id = $1
        and l.expires_at > now()
        and (l.node_path = $2 or l.node_path like $2 || '/%')`,
    [userId, nodePath],
  );
  return rows.map(toLock);
}

export async function listActiveLocks(pool: Pool, userId: string): Promise<DavLock[]> {
  const { rows } = await pool.query<LockRow>(
    `select ${COLUMNS}
       from webdav_locks l join nodes n on n.id = l.node_id
      where n.user_id = $1 and l.expires_at > now()`,
    [userId],
  );
  return rows.map(toLock);
}

export function lockAppliesTo(lock: DavLock, nodePath: string): boolean {
  if (lock.nodePath === nodePath) return true;
  return lock.depth === -1 && nodePath.startsWith(`${lock.nodePath}/`);
}

export async function createLock(
  pool: Pool,
  input: { nodeId: string; nodePath: string; depth: number; owner: string | null; ttlSeconds: number },
): Promise<DavLock> {
  const token = `opaquelocktoken:${randomUUID()}`;
  const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);
  const { rows } = await pool.query<LockRow>(
    `insert into webdav_locks (token, node_id, node_path, depth, owner, expires_at)
     values ($1, $2, $3, $4, $5, $6)
     returning token, node_id, node_path, depth, owner, expires_at`,
    [token, input.nodeId, input.nodePath, input.depth, input.owner, expiresAt],
  );
  return toLock(rows[0]!);
}

export async function refreshLock(
  pool: Pool,
  userId: string,
  token: string,
  ttlSeconds: number,
): Promise<DavLock | null> {
  const { rows } = await pool.query<LockRow>(
    `update webdav_locks l
        set expires_at = now() + ($3 || ' seconds')::interval
       from nodes n
      where l.node_id = n.id and n.user_id = $1 and l.token = $2
      returning l.token, l.node_id, l.node_path, l.depth, l.owner, l.expires_at`,
    [userId, token, String(ttlSeconds)],
  );
  return rows[0] ? toLock(rows[0]) : null;
}

export async function releaseLock(pool: Pool, userId: string, token: string): Promise<boolean> {
  const result = await pool.query(
    `delete from webdav_locks l
       using nodes n
      where l.node_id = n.id and n.user_id = $1 and l.token = $2`,
    [userId, token],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function purgeExpiredLocks(pool: Pool): Promise<number> {
  const result = await pool.query('delete from webdav_locks where expires_at < now()');
  return result.rowCount ?? 0;
}
