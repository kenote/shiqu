import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from '../db.js';

export interface InviteRow {
  id: string;
  createdBy: string;
  creatorEmail?: string;
  quotaBytes: number | null;
  maxUses: number;
  usedCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}

interface DbRow {
  id: string;
  created_by: string;
  creator_email?: string;
  quota_bytes: string | null;
  max_uses: number;
  used_count: number;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
  last_used_at: Date | null;
}

function mapRow(row: DbRow): InviteRow {
  return {
    id: row.id,
    createdBy: row.created_by,
    creatorEmail: row.creator_email,
    quotaBytes: row.quota_bytes === null ? null : Number(row.quota_bytes),
    maxUses: row.max_uses,
    usedCount: row.used_count,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

export function inviteTokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function inviteIsUsable(invite: InviteRow): boolean {
  return invite.revokedAt === null && invite.expiresAt.getTime() > Date.now() && invite.usedCount < invite.maxUses;
}

export interface CreateInviteInput {
  createdBy: string;
  quotaBytes?: number | null;
  maxUses?: number;
  expiresInDays?: number;
}

export async function createInvite(
  pool: Pool,
  input: CreateInviteInput,
): Promise<{ token: string; invite: InviteRow }> {
  const token = randomBytes(24).toString('base64url');
  const maxUses = input.maxUses ?? 1;
  const expiresInDays = input.expiresInDays ?? 7;
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
  const { rows } = await pool.query<DbRow>(
    `insert into invites (token_sha256, created_by, quota_bytes, max_uses, expires_at)
     values ($1, $2, $3, $4, $5)
     returning id, created_by, quota_bytes, max_uses, used_count, expires_at, revoked_at, created_at, last_used_at`,
    [inviteTokenHash(token), input.createdBy, input.quotaBytes ?? null, maxUses, expiresAt],
  );
  return { token, invite: mapRow(rows[0]!) };
}

export async function listInvites(pool: Pool, limit = 100): Promise<InviteRow[]> {
  const { rows } = await pool.query<DbRow>(
    `select i.id, i.created_by, u.email as creator_email, i.quota_bytes, i.max_uses, i.used_count,
            i.expires_at, i.revoked_at, i.created_at, i.last_used_at
       from invites i join users u on u.id = i.created_by
      order by i.created_at desc
      limit $1`,
    [limit],
  );
  return rows.map(mapRow);
}

export async function findInviteByToken(pool: Pool, token: string): Promise<InviteRow | null> {
  const { rows } = await pool.query<DbRow>(
    `select id, created_by, quota_bytes, max_uses, used_count, expires_at, revoked_at, created_at, last_used_at
       from invites where token_sha256 = $1`,
    [inviteTokenHash(token)],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** 原子占用一次名额；返回 null 表示链接无效/过期/已用完/已撤销 */
export async function consumeInvite(pool: Pool, token: string): Promise<InviteRow | null> {
  const { rows } = await pool.query<DbRow>(
    `update invites
        set used_count = used_count + 1, last_used_at = now()
      where token_sha256 = $1
        and revoked_at is null
        and expires_at > now()
        and used_count < max_uses
      returning id, created_by, quota_bytes, max_uses, used_count, expires_at, revoked_at, created_at, last_used_at`,
    [inviteTokenHash(token)],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** 建号失败时把名额还回去（例如邮箱已占用） */
export async function refundInvite(pool: Pool, inviteId: string): Promise<void> {
  await pool
    .query('update invites set used_count = greatest(0, used_count - 1) where id = $1', [inviteId])
    .catch(() => {});
}

export async function revokeInvite(pool: Pool, inviteId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    'update invites set revoked_at = now() where id = $1 and revoked_at is null',
    [inviteId],
  );
  return (rowCount ?? 0) > 0;
}
