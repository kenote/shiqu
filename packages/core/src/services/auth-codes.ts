import { randomInt } from 'node:crypto';
import { sha256Hex } from '../auth/password.js';
import type { Pool } from '../db.js';

export type CodePurpose = 'password' | 'email';

export class CodeError extends Error {
  override name = 'CodeError';
  constructor(
    readonly code: 'too_many' | 'bad_code' | 'expired',
    message: string,
  ) {
    super(message);
  }
}

/** 10 分钟有效、10 分钟内最多发 3 次 */
export async function issueCode(
  pool: Pool,
  userId: string,
  purpose: CodePurpose,
  ttlMinutes = 10,
): Promise<string> {
  const recent = await pool.query<{ count: string }>(
    `select count(*)::text as count from auth_codes
      where user_id = $1 and purpose = $2 and created_at > now() - interval '10 minutes'`,
    [userId, purpose],
  );
  if (Number(recent.rows[0]?.count ?? '0') >= 3) {
    throw new CodeError('too_many', '验证码发送过于频繁，请 10 分钟后再试');
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query(
    `insert into auth_codes (user_id, purpose, code_hash, expires_at)
     values ($1, $2, $3, now() + ($4 || ' minutes')::interval)`,
    [userId, purpose, sha256Hex(code), String(ttlMinutes)],
  );
  return code;
}

export async function consumeCode(
  pool: Pool,
  userId: string,
  purpose: CodePurpose,
  code: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ id: string; code_hash: string; attempts: number; expires_at: Date }>(
    `select id, code_hash, attempts, expires_at from auth_codes
      where user_id = $1 and purpose = $2 and consumed_at is null
      order by created_at desc limit 1`,
    [userId, purpose],
  );
  const row = rows[0];
  if (!row) throw new CodeError('expired', '没有可用的验证码，请重新获取');
  if (row.expires_at.getTime() < Date.now()) throw new CodeError('expired', '验证码已过期，请重新获取');
  if (row.attempts >= 5) throw new CodeError('too_many', '错误次数过多，请重新获取验证码');

  const ok = row.code_hash === sha256Hex(code.trim());
  await pool.query('update auth_codes set attempts = attempts + 1 where id = $1', [row.id]);
  if (!ok) return false;

  await pool.query('update auth_codes set consumed_at = now() where id = $1', [row.id]);
  return true;
}

export async function isOwner(pool: Pool, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ is_owner: boolean }>('select is_owner from users where id = $1', [userId]);
  return rows[0]?.is_owner ?? false;
}
