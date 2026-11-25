import type { Pool } from '../db.js';
import { sha256Bytes } from '../auth/password.js';
import { uniqueName } from './naming.js';

export const PRIVATE_ROOT_NAME = '私密文件';

export interface PrivateRoot {
  id: string;
  name: string;
  path: string;
}

/**
 * 私密文件树的根节点：每个用户一个，懒创建，挂在根目录下。
 * 只有根节点带 is_private 标记，子节点靠路径前缀继承，移出即恢复普通文件。
 */
export async function ensurePrivateRoot(pool: Pool, userId: string): Promise<PrivateRoot> {
  const existing = await pool.query<PrivateRoot & { trashed_at: Date | null }>(
    'select id, name, path, trashed_at from nodes where user_id = $1 and is_private limit 1',
    [userId],
  );
  const found = existing.rows[0];
  if (found && !found.trashed_at) return { id: found.id, name: found.name, path: found.path };

  const root = await pool.query<{ id: string; path: string }>(
    `select id, path from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
    [userId],
  );
  const rootRow = root.rows[0];
  if (!rootRow) throw new Error('根目录不存在');

  const name = await uniqueName(pool, userId, rootRow.id, PRIVATE_ROOT_NAME);
  const nodePath = rootRow.path === '/' ? `/${name}` : `${rootRow.path}/${name}`;

  try {
    const inserted = await pool.query<PrivateRoot>(
      `insert into nodes (user_id, parent_id, name, path, is_dir, is_private)
       values ($1, $2, $3, $4, true, true)
       returning id, name, path`,
      [userId, rootRow.id, name, nodePath],
    );
    return inserted.rows[0]!;
  } catch (err) {
    // 并发创建时后到的那个会撞唯一索引，直接复用已有的
    if ((err as { code?: string }).code === '23505') {
      const retry = await pool.query<PrivateRoot>(
        'select id, name, path from nodes where user_id = $1 and is_private limit 1',
        [userId],
      );
      if (retry.rows[0]) return retry.rows[0];
    }
    throw err;
  }
}

/** 节点是否在私密文件树里（自身带标记，或路径落在某个私密根下面） */
export async function isInPrivateTree(
  pool: Pool,
  userId: string,
  node: { path: string; is_private?: boolean },
): Promise<boolean> {
  if (node.is_private) return true;
  if (node.path === '/') return false;
  const { rows } = await pool.query(
    `select 1 from nodes
      where user_id = $1 and is_private and trashed_at is null
        and ($2 = path or $2 like path || '/%')
      limit 1`,
    [userId, node.path],
  );
  return rows.length > 0;
}


export async function getPrivatePasswordHash(pool: Pool, userId: string): Promise<string | null> {
  const { rows } = await pool.query<{ private_password_hash: string | null }>(
    'select private_password_hash from users where id = $1',
    [userId],
  );
  return rows[0]?.private_password_hash ?? null;
}

export async function setPrivatePassword(
  pool: Pool,
  userId: string,
  passwordHash: string | null,
): Promise<void> {
  await pool.query(
    'update users set private_password_hash = $2, private_password_set_at = $3 where id = $1',
    [userId, passwordHash, passwordHash ? new Date() : null],
  );
  // 改/删短密码后，所有会话重新锁定
  await pool.query('update sessions set private_unlocked_until = null where user_id = $1', [userId]);
}

export async function unlockPrivateSession(
  pool: Pool,
  token: string,
  minutes = 30,
): Promise<Date> {
  const expiresAt = new Date(Date.now() + minutes * 60 * 1000);
  await pool.query('update sessions set private_unlocked_until = $2 where token_sha256 = $1', [
    sha256Bytes(token),
    expiresAt,
  ]);
  return expiresAt;
}

export async function lockPrivateSession(pool: Pool, token: string): Promise<void> {
  await pool.query('update sessions set private_unlocked_until = null where token_sha256 = $1', [
    sha256Bytes(token),
  ]);
}
