import { timingSafeEqual } from 'node:crypto';
import { newToken, sha256Bytes } from '../auth/password.js';
import type { Pool } from '../db.js';

export interface AppPasswordDto {
  id: string;
  label: string;
  scope: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

/** 24 位随机串：18 字节 base64url */
export const APP_PASSWORD_LENGTH = 24;

export async function createAppPassword(
  pool: Pool,
  input: { userId: string; label: string; scope?: 'webdav' | 'api' },
): Promise<{ dto: AppPasswordDto; secret: string }> {
  const secret = newToken(18);
  const { rows } = await pool.query<{
    id: string;
    label: string;
    scope: string;
    last_used_at: Date | null;
    created_at: Date;
    revoked_at: Date | null;
  }>(
    `insert into app_passwords (user_id, label, secret_sha256, scope)
     values ($1, $2, $3, $4)
     returning id, label, scope, last_used_at, created_at, revoked_at`,
    [input.userId, input.label, sha256Bytes(secret), input.scope ?? 'webdav'],
  );
  return { dto: toDto(rows[0]!), secret };
}

function toDto(row: {
  id: string;
  label: string;
  scope: string;
  last_used_at: Date | null;
  created_at: Date;
  revoked_at: Date | null;
}): AppPasswordDto {
  return {
    id: row.id,
    label: row.label,
    scope: row.scope,
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  };
}

export async function listAppPasswords(pool: Pool, userId: string): Promise<AppPasswordDto[]> {
  const { rows } = await pool.query<{
    id: string;
    label: string;
    scope: string;
    last_used_at: Date | null;
    created_at: Date;
    revoked_at: Date | null;
  }>(
    `select id, label, scope, last_used_at, created_at, revoked_at
       from app_passwords
      where user_id = $1 and revoked_at is null
      order by created_at desc`,
    [userId],
  );
  return rows.map(toDto);
}

export async function revokeAppPassword(pool: Pool, userId: string, id: string): Promise<void> {
  await pool.query('update app_passwords set revoked_at = now() where id = $1 and user_id = $2', [id, userId]);
}

export interface BasicVerifiedUser {
  id: string;
  email: string;
  quotaBytes: number;
  usedBytes: number;
}

/**
 * WebDAV Basic 认证：邮箱 + 应用专用密码。
 * 主密码永远不能用于 WebDAV —— 客户端会把密码明文存本地。
 */
export async function verifyAppPassword(
  pool: Pool,
  email: string,
  secret: string,
): Promise<BasicVerifiedUser | null> {
  const user = await pool.query<{ id: string; email: string; quota_bytes: string; used_bytes: string }>(
    'select id, email, quota_bytes, used_bytes from users where lower(email) = lower($1) and disabled_at is null',
    [email],
  );
  const row = user.rows[0];
  if (!row) return null;

  const { rows } = await pool.query<{ id: string; secret_sha256: Buffer }>(
    'select id, secret_sha256 from app_passwords where user_id = $1 and revoked_at is null',
    [row.id],
  );

  const presented = sha256Bytes(secret);
  let matchedId: string | null = null;
  for (const candidate of rows) {
    const stored = Buffer.from(candidate.secret_sha256);
    if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
      matchedId = candidate.id;
    }
  }
  if (!matchedId) return null;

  await pool.query('update app_passwords set last_used_at = now() where id = $1', [matchedId]);

  return {
    id: row.id,
    email: row.email,
    quotaBytes: Number(row.quota_bytes),
    usedBytes: Number(row.used_bytes),
  };
}
