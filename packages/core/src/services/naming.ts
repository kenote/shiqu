import type { Pool } from '../db.js';

/**
 * 同目录重名时自动加序号：a.txt → a (2).txt。
 * 调用方在插入前用返回值，避免撞唯一索引。
 */
export async function uniqueName(
  pool: Pool,
  userId: string,
  parentId: string | null,
  name: string,
): Promise<string> {
  const { rows } = await pool.query<{ name: string }>(
    `select lower(name) as name from nodes
      where user_id = $1 and trashed_at is null
        and (($2::uuid is null and parent_id is null) or parent_id = $2::uuid)`,
    [userId, parentId],
  );
  const taken = new Set(rows.map((row) => row.name));
  if (!taken.has(name.toLowerCase())) return name;

  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';

  for (let i = 2; i <= 200; i += 1) {
    const candidate = `${base} (${i})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}
