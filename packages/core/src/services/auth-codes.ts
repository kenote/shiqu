import { randomInt } from 'node:crypto';
import { sha256Hex } from '../auth/password.js';
import type { Pool } from '../db.js';

export type CodePurpose = 'password' | 'email' | 'email_old' | 'email_new' | 'password_reset' | 'private_password';

export class CodeError extends Error {
  override name = 'CodeError';
  constructor(
    readonly code: 'too_many' | 'bad_code' | 'expired',
    message: string,
  ) {
    super(message);
  }
}

/** 10 分钟有效、10 分钟内最多发 3 次；target 是验证码绑定的收件地址（邮件场景） */
export async function issueCode(
  pool: Pool,
  userId: string,
  purpose: CodePurpose,
  target?: string,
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
    `insert into auth_codes (user_id, purpose, target, code_hash, expires_at)
     values ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval)`,
    [userId, purpose, target ?? null, sha256Hex(code), String(ttlMinutes)],
  );
  return code;
}

export interface CodeCheck {
  purpose: CodePurpose;
  code: string;
  /** 传了就必须和发码时的 target 一致（忽略大小写） */
  target?: string;
}

/**
 * 一个事务里校验并消费多个验证码。改邮箱要同时验原邮箱 + 新邮箱：
 * 拆成两次调用会出现「旧码已消费、新码填错」白等一轮的问题。
 *
 * 全部通过返回 null；否则返回第一个不匹配的下标（尝试次数照常累加，防爆破）。
 */
export async function consumeCodes(
  pool: Pool,
  userId: string,
  checks: CodeCheck[],
): Promise<number | null> {
  const client = await pool.connect();
  const consumed: string[] = [];

  try {
    await client.query('begin');

    for (let index = 0; index < checks.length; index += 1) {
      const check = checks[index]!;
      const { rows } = await client.query<{
        id: string;
        code_hash: string;
        attempts: number;
        expires_at: Date;
        target: string | null;
      }>(
        `select id, code_hash, attempts, expires_at, target from auth_codes
          where user_id = $1 and purpose = $2 and consumed_at is null
          order by created_at desc limit 1
          for update`,
        [userId, check.purpose],
      );
      const row = rows[0];
      if (!row) throw new CodeError('expired', '没有可用的验证码，请重新获取');
      if (row.expires_at.getTime() < Date.now()) {
        throw new CodeError('expired', '验证码已过期，请重新获取');
      }
      if (row.attempts >= 5) throw new CodeError('too_many', '错误次数过多，请重新获取验证码');

      await client.query('update auth_codes set attempts = attempts + 1 where id = $1', [row.id]);

      const codeOk = row.code_hash === sha256Hex(check.code.trim());
      const targetOk = !check.target || (row.target ?? '').toLowerCase() === check.target.toLowerCase();
      if (!codeOk || !targetOk) {
        await client.query('commit'); // 保留 attempts，验证码不消费
        return index;
      }

      consumed.push(row.id);
    }

    for (const id of consumed) {
      await client.query('update auth_codes set consumed_at = now() where id = $1', [id]);
    }
    await client.query('commit');
    return null;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function consumeCode(
  pool: Pool,
  userId: string,
  purpose: CodePurpose,
  code: string,
): Promise<boolean> {
  return (await consumeCodes(pool, userId, [{ purpose, code }])) === null;
}

export async function isOwner(pool: Pool, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ is_owner: boolean }>('select is_owner from users where id = $1', [userId]);
  return rows[0]?.is_owner ?? false;
}
