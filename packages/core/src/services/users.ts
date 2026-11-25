import { hashPassword, sha256Bytes, verifyPassword } from '../auth/password.js';
import type { Pool } from '../db.js';

export interface NewUser {
  email: string;
  password: string;
  quotaBytes?: number;
}

export async function countUsers(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ count: string }>('select count(*)::text as count from users');
  return Number(rows[0]?.count ?? '0');
}

export async function findUserByEmail(
  pool: Pool,
  email: string,
): Promise<{
  id: string;
  email: string;
  passwordHash: string;
  quotaBytes: number;
  usedBytes: number;
  disabledAt: Date | null;
} | null> {
  const { rows } = await pool.query<{
    id: string;
    email: string;
    password_hash: string;
    quota_bytes: string;
    used_bytes: string;
    disabled_at: Date | null;
  }>('select id, email, password_hash, quota_bytes, used_bytes, disabled_at from users where lower(email) = lower($1)', [
    email,
  ]);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    quotaBytes: Number(row.quota_bytes),
    usedBytes: Number(row.used_bytes),
    disabledAt: row.disabled_at,
  };
}

/** 登录后从会话拿到 id 时用 */
export async function findUserById(
  pool: Pool,
  id: string,
): Promise<{
  id: string;
  email: string;
  passwordHash: string;
  quotaBytes: number;
  usedBytes: number;
  disabledAt: Date | null;
} | null> {
  const { rows } = await pool.query<{
    id: string;
    email: string;
    password_hash: string;
    quota_bytes: string;
    used_bytes: string;
    disabled_at: Date | null;
  }>('select id, email, password_hash, quota_bytes, used_bytes, disabled_at from users where id = $1', [id]);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    quotaBytes: Number(row.quota_bytes),
    usedBytes: Number(row.used_bytes),
    disabledAt: row.disabled_at,
  };
}

/** 建用户 + 根目录节点，同一事务 */
export async function createUser(pool: Pool, input: NewUser): Promise<{ id: string; rootId: string }> {
  const passwordHash = await hashPassword(input.password);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string }>(
      `insert into users (email, password_hash, quota_bytes)
       values ($1, $2, coalesce($3, 107374182400))
       returning id`,
      [input.email, passwordHash, input.quotaBytes ?? null],
    );
    const userId = rows[0]!.id;
    const root = await client.query<{ id: string }>(
      `insert into nodes (user_id, parent_id, name, path, is_dir)
       values ($1, null, '/', '/', true)
       returning id`,
      [userId],
    );
    await client.query('commit');
    return { id: userId, rootId: root.rows[0]!.id };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** 老实例补根节点（0002 之前的库没有） */
export async function ensureRootNode(pool: Pool, userId: string): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `select id from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
    [userId],
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const created = await pool.query<{ id: string }>(
    `insert into nodes (user_id, parent_id, name, path, is_dir)
     values ($1, null, '/', '/', true)
     on conflict (user_id) where parent_id is null and path = '/' do nothing
     returning id`,
    [userId],
  );
  if (created.rows[0]) return created.rows[0].id;

  const again = await pool.query<{ id: string }>(
    `select id from nodes where user_id = $1 and parent_id is null and path = '/' limit 1`,
    [userId],
  );
  return again.rows[0]!.id;
}

/**
 * 用户自助改密：先验旧密码，再更新；保留当前会话，踢掉其他设备。
 */
export async function changePassword(
  pool: Pool,
  userId: string,
  currentPassword: string,
  newPassword: string,
  keepToken?: string,
): Promise<'ok' | 'bad_current'> {
  const { rows } = await pool.query<{ password_hash: string }>(
    'select password_hash from users where id = $1',
    [userId],
  );
  const row = rows[0];
  if (!row) return 'bad_current';
  if (!(await verifyPassword(currentPassword, row.password_hash))) return 'bad_current';

  const hash = await hashPassword(newPassword);
  await pool.query('update users set password_hash = $2 where id = $1', [userId, hash]);

  if (keepToken) {
    await pool.query('delete from sessions where user_id = $1 and token_sha256 <> $2', [
      userId,
      sha256Bytes(keepToken),
    ]);
  } else {
    await pool.query('delete from sessions where user_id = $1', [userId]);
  }
  return 'ok';
}

export async function setEmail(pool: Pool, userId: string, email: string): Promise<void> {
  await pool.query('update users set email = $2 where id = $1', [userId, email]);
}

export async function setQuota(pool: Pool, userId: string, quotaBytes: number): Promise<void> {
  await pool.query('update users set quota_bytes = $2 where id = $1', [userId, quotaBytes]);
}

export async function setPassword(
  pool: Pool,
  userId: string,
  password: string,
  keepToken?: string,
): Promise<void> {
  const hash = await hashPassword(password);
  await pool.query('update users set password_hash = $2 where id = $1', [userId, hash]);
  if (keepToken) {
    await pool.query('delete from sessions where user_id = $1 and token_sha256 <> $2', [
      userId,
      sha256Bytes(keepToken),
    ]);
  } else {
    await pool.query('delete from sessions where user_id = $1', [userId]);
  }
}
