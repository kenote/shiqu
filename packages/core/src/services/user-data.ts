import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from '../db.js';
import type { StorageDriver } from '../storage/driver.js';

export type UserDataErrorCode = 'not_found' | 'owner_protected' | 'active_tasks';

export class UserDataError extends Error {
  override name = 'UserDataError';
  constructor(
    readonly code: UserDataErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface DeleteUserResult {
  removedNodes: number;
  freedBytes: number;
  removedBlobs: number;
}

async function removeInside(dir: string, root: string): Promise<void> {
  const resolved = path.resolve(dir);
  const base = path.resolve(root);
  if (!resolved.startsWith(`${base}${path.sep}`)) return;
  await rm(resolved, { recursive: true, force: true }).catch(() => {});
}

/**
 * 彻底删除一个普通用户：
 * - 先删节点并同步扣减 blob ref_count，归零的 blob 在提交后删文件
 * - 用户的分享/会话/通行密钥/应用密码/cookies/验证码/下载与上传记录一并清掉
 * - 下载中/排队中的任务会拒绝删除，避免下载器还在写盘时把 staging 抽走
 *
 * 审计日志里保留这个用户 id 的历史记录（audit_log 没有外键），便于追溯。
 */
export async function deleteUserData(
  pool: Pool,
  driver: StorageDriver,
  userId: string,
): Promise<DeleteUserResult> {
  const found = await pool.query<{ email: string; is_owner: boolean }>(
    'select email, is_owner from users where id = $1',
    [userId],
  );
  const user = found.rows[0];
  if (!user) throw new UserDataError('not_found', '用户不存在');
  if (user.is_owner) throw new UserDataError('owner_protected', '系统所有者账号不能删除');

  const active = await pool.query<{ count: string }>(
    `select count(*)::text as count from download_tasks
      where user_id = $1 and status in ('queued', 'running', 'paused', 'importing')`,
    [userId],
  );
  if (Number(active.rows[0]?.count ?? '0') > 0) {
    throw new UserDataError('active_tasks', '该用户还有进行中的下载任务，请先取消或等任务结束');
  }

  const tasks = await pool.query<{ id: string; staging_dir: string | null }>(
    'select id, staging_dir from download_tasks where user_id = $1',
    [userId],
  );
  const uploads = await pool.query<{ id: string }>('select id from uploads where user_id = $1', [userId]);

  const client = await pool.connect();
  let stats = { removedNodes: 0, freedBytes: 0 };
  let deadBlobs: Array<{ sha256: string }> = [];

  try {
    await client.query('begin');

    // 先记下引用数：节点删掉之后才能扣 blob，否则会撞 nodes_content_hash_fkey
    const hashes = await client.query<{ content_hash: string; cnt: string }>(
      `select content_hash, count(*)::text as cnt
         from nodes where user_id = $1 and content_hash is not null
        group by content_hash`,
      [userId],
    );

    const nodeStats = await client.query<{ count: string; bytes: string }>(
      `select count(*)::text as count,
              coalesce(sum(case when not is_dir then size else 0 end), 0)::text as bytes
         from nodes where user_id = $1`,
      [userId],
    );
    stats = {
      removedNodes: Number(nodeStats.rows[0]?.count ?? '0'),
      freedBytes: Number(nodeStats.rows[0]?.bytes ?? '0'),
    };

    await client.query('delete from shares where user_id = $1', [userId]);
    await client.query('delete from nodes where user_id = $1', [userId]);

    for (const row of hashes.rows) {
      await client.query('update blobs set ref_count = ref_count - $2 where sha256 = $1', [
        row.content_hash,
        Number(row.cnt),
      ]);
    }
    const dead = await client.query<{ sha256: string }>(
      'delete from blobs where ref_count <= 0 returning sha256',
    );
    deadBlobs = dead.rows;

    await client.query('delete from download_tasks where user_id = $1', [userId]);
    await client.query('delete from uploads where user_id = $1', [userId]);
    await client.query('delete from sessions where user_id = $1', [userId]);
    await client.query('delete from passkeys where user_id = $1', [userId]);
    await client.query('delete from app_passwords where user_id = $1', [userId]);
    await client.query('delete from cookie_jars where user_id = $1', [userId]);
    await client.query('delete from auth_codes where user_id = $1', [userId]);
    await client.query('delete from webauthn_challenges where user_id = $1', [userId]);
    await client.query('delete from users where id = $1', [userId]);

    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // 数据库提交后再动磁盘：中途崩只会留下孤儿文件，由对账任务回收
  for (const blob of deadBlobs) {
    await driver.deleteBlob(blob.sha256).catch(() => {});
  }
  for (const task of tasks.rows) {
    if (task.staging_dir) await removeInside(task.staging_dir, driver.paths.downloads);
    await rm(path.join(driver.paths.staging, 'cookies', `${task.id}.txt`), { force: true }).catch(() => {});
  }
  for (const upload of uploads.rows) {
    await removeInside(path.join(driver.paths.uploads, upload.id), driver.paths.uploads);
  }

  return { ...stats, removedBlobs: deadBlobs.length };
}
