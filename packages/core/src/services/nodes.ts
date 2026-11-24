import type { Pool } from '../db.js';

export interface NodeDto {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  contentHash: string | null;
  mime: string | null;
  updatedAt: string;
  createdAt: string;
}

interface NodeRow {
  id: string;
  parent_id: string | null;
  name: string;
  path: string;
  is_dir: boolean;
  size: string;
  content_hash: string | null;
  mime: string | null;
  is_private?: boolean;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, parent_id, name, path, is_dir, size, content_hash, mime, is_private, created_at, updated_at`;

export function toNodeDto(row: NodeRow): NodeDto {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    path: row.path,
    isDir: row.is_dir,
    size: Number(row.size),
    contentHash: row.content_hash,
    mime: row.mime,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function getNode(pool: Pool, userId: string, id: string): Promise<NodeDto | null> {
  const { rows } = await pool.query<NodeRow>(
    `select ${COLUMNS} from nodes where id = $1 and user_id = $2 and trashed_at is null`,
    [id, userId],
  );
  return rows[0] ? toNodeDto(rows[0]) : null;
}

/** 列一层：parentId 为空表示根目录。一条 SQL，不做 N+1。 */
export async function listChildren(pool: Pool, userId: string, parentId: string | null): Promise<NodeDto[]> {
  const { rows } = await pool.query<NodeRow>(
    `select ${COLUMNS}
       from nodes
      where user_id = $1
        and trashed_at is null
        and not is_private
        and (($2::uuid is null and parent_id is null) or parent_id = $2::uuid)
      order by is_dir desc, lower(name) asc`,
    [userId, parentId],
  );
  return rows.map(toNodeDto);
}

export async function getNodeByPath(pool: Pool, userId: string, path: string): Promise<NodeDto | null> {
  const { rows } = await pool.query<NodeRow>(
    `select ${COLUMNS} from nodes where user_id = $1 and path = $2 and trashed_at is null`,
    [userId, path],
  );
  return rows[0] ? toNodeDto(rows[0]) : null;
}

export async function getRootNode(pool: Pool, userId: string): Promise<NodeDto | null> {
  const { rows } = await pool.query<NodeRow>(
    `select ${COLUMNS} from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
    [userId],
  );
  return rows[0] ? toNodeDto(rows[0]) : null;
}

/** 统计某目录下直接子项（用于前端提示，不做深递归） */
export async function countChildren(pool: Pool, userId: string, parentId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    'select count(*)::text as count from nodes where user_id = $1 and parent_id = $2 and trashed_at is null',
    [userId, parentId],
  );
  return Number(rows[0]?.count ?? '0');
}

/** 当前预留：活跃上传会话的 size 之和 */
export async function reservedUploadBytes(pool: Pool, userId: string): Promise<number> {
  const { rows } = await pool.query<{ total: string | null }>(
    `select coalesce(sum(size), 0)::text as total
       from uploads
      where user_id = $1 and status in ('active', 'assembling') and expires_at > now()`,
    [userId],
  );
  return Number(rows[0]?.total ?? '0');
}
