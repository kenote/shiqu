import type { Pool } from '../db.js';

export interface PasskeyRecord {
  id: string;
  userId: string;
  name: string;
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
  deviceType: string | null;
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface PasskeyItem {
  id: string;
  name: string;
  credentialId: string;
  transports: string[];
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  name: string;
  credential_id: string;
  public_key: Buffer;
  counter: string;
  transports: string[];
  device_type: string | null;
  backed_up: boolean;
  created_at: Date;
  last_used_at: Date | null;
}

const COLUMNS = `id, user_id, name, credential_id, public_key, counter, transports,
                 device_type, backed_up, created_at, last_used_at`;

function toRecord(row: PasskeyRow): PasskeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    credentialId: row.credential_id,
    publicKey: new Uint8Array(row.public_key),
    counter: Number(row.counter),
    transports: row.transports ?? [],
    deviceType: row.device_type,
    backedUp: row.backed_up,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

/** 设置页展示用，不带公钥 */
export async function listPasskeys(pool: Pool, userId: string): Promise<PasskeyItem[]> {
  const { rows } = await pool.query<PasskeyRow>(
    `select ${COLUMNS} from passkeys where user_id = $1 order by created_at desc`,
    [userId],
  );
  return rows.map((row) => {
    const record = toRecord(row);
    return {
      id: record.id,
      name: record.name,
      credentialId: record.credentialId,
      transports: record.transports,
      deviceType: record.deviceType,
      backedUp: record.backedUp,
      createdAt: record.createdAt.toISOString(),
      lastUsedAt: record.lastUsedAt ? record.lastUsedAt.toISOString() : null,
    };
  });
}

export async function getPasskeyByCredentialId(
  pool: Pool,
  credentialId: string,
): Promise<PasskeyRecord | null> {
  const { rows } = await pool.query<PasskeyRow>(
    `select ${COLUMNS} from passkeys where credential_id = $1 limit 1`,
    [credentialId],
  );
  const row = rows[0];
  return row ? toRecord(row) : null;
}

export interface NewPasskey {
  userId: string;
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
  name: string;
  deviceType: string | null;
  backedUp: boolean;
}

/** 同一个 credential 不能重复注册；返回 null 表示已存在 */
export async function createPasskey(pool: Pool, input: NewPasskey): Promise<PasskeyItem | null> {
  const { rows } = await pool.query<PasskeyRow>(
    `insert into passkeys (user_id, credential_id, public_key, counter, transports, name, device_type, backed_up)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (credential_id) do nothing
     returning ${COLUMNS}`,
    [
      input.userId,
      input.credentialId,
      Buffer.from(input.publicKey),
      input.counter,
      input.transports,
      input.name,
      input.deviceType,
      input.backedUp,
    ],
  );
  const row = rows[0];
  if (!row) return null;
  const record = toRecord(row);
  return {
    id: record.id,
    name: record.name,
    credentialId: record.credentialId,
    transports: record.transports,
    deviceType: record.deviceType,
    backedUp: record.backedUp,
    createdAt: record.createdAt.toISOString(),
    lastUsedAt: record.lastUsedAt ? record.lastUsedAt.toISOString() : null,
  };
}

export async function deletePasskey(pool: Pool, userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query('delete from passkeys where id = $1 and user_id = $2', [id, userId]);
  return (rowCount ?? 0) > 0;
}

export async function markPasskeyUsed(pool: Pool, id: string, counter: number): Promise<void> {
  await pool.query('update passkeys set counter = $2, last_used_at = now() where id = $1', [id, counter]);
}

export type ChallengeKind = 'registration' | 'authentication';

/** 存一次性 challenge，返回给前端当句柄 */
export async function saveChallenge(
  pool: Pool,
  input: { userId: string | null; kind: ChallengeKind; challenge: string; ttlSeconds?: number },
): Promise<string> {
  // 顺手清过期，避免表涨起来
  await pool.query('delete from webauthn_challenges where expires_at < now()');
  const { rows } = await pool.query<{ id: string }>(
    `insert into webauthn_challenges (user_id, kind, challenge, expires_at)
     values ($1, $2, $3, now() + ($4 || ' seconds')::interval)
     returning id`,
    [input.userId, input.kind, input.challenge, String(input.ttlSeconds ?? 300)],
  );
  return rows[0]!.id;
}

/** 取出并删除（一次性）；过期或不存在返回 null */
export async function takeChallenge(
  pool: Pool,
  id: string,
  kind: ChallengeKind,
): Promise<{ challenge: string; userId: string | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await pool.query<{ challenge: string; user_id: string | null; expires_at: Date }>(
    `delete from webauthn_challenges where id = $1 and kind = $2
     returning challenge, user_id, expires_at`,
    [id, kind],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.expires_at.getTime() < Date.now()) return null;
  return { challenge: row.challenge, userId: row.user_id };
}
