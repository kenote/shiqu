import { sha256Bytes } from '../auth/password.js';
import { newToken } from '../auth/password.js';
import type { Pool } from '../db.js';

export interface SessionUser {
  id: string;
  email: string;
  quotaBytes: number;
  usedBytes: number;
  privatePasswordSet: boolean;
  privateUnlockedUntil: Date | null;
}

export interface CreatedSession {
  token: string;
  expiresAt: Date;
}

export async function createSession(
  pool: Pool,
  userId: string,
  ttlDays: number,
  meta: { ua?: string | null; ip?: string | null },
): Promise<CreatedSession> {
  const token = newToken(32);
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await pool.query(
    `insert into sessions (token_sha256, user_id, ua, ip, expires_at)
     values ($1, $2, $3, $4, $5)`,
    [sha256Bytes(token), userId, meta.ua ?? null, meta.ip ?? null, expiresAt],
  );
  return { token, expiresAt };
}

export async function findSessionUser(pool: Pool, token: string): Promise<SessionUser | null> {
  const { rows } = await pool.query<{
    id: string;
    email: string;
    quota_bytes: string;
    used_bytes: string;
    private_password_set: boolean;
    private_unlocked_until: Date | null;
  }>(
    `update sessions s
        set last_seen_at = now()
      where s.token_sha256 = $1 and s.expires_at > now()
        and exists (select 1 from users u where u.id = s.user_id and u.disabled_at is null)
      returning s.user_id as id,
                (select email from users u where u.id = s.user_id) as email,
                (select quota_bytes from users u where u.id = s.user_id) as quota_bytes,
                (select used_bytes from users u where u.id = s.user_id) as used_bytes,
                (select private_password_hash is not null from users u where u.id = s.user_id) as private_password_set,
                s.private_unlocked_until`,
    [sha256Bytes(token)],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    quotaBytes: Number(row.quota_bytes),
    usedBytes: Number(row.used_bytes),
    privatePasswordSet: row.private_password_set,
    privateUnlockedUntil: row.private_unlocked_until,
  };
}

export async function destroySession(pool: Pool, token: string): Promise<void> {
  await pool.query('delete from sessions where token_sha256 = $1', [sha256Bytes(token)]);
}

export async function purgeExpiredSessions(pool: Pool): Promise<number> {
  const result = await pool.query('delete from sessions where expires_at < now()');
  return result.rowCount ?? 0;
}
