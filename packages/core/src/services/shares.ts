import { createHash, timingSafeEqual } from 'node:crypto';
import { newToken } from '../auth/password.js';
import type { Pool } from '../db.js';
import { isInPrivateTree } from './privacy.js';

export type ShareResolveReason =
  | 'not_found'
  | 'revoked'
  | 'expired'
  | 'code_required'
  | 'bad_code'
  | 'limit_reached'
  | 'node_missing';

export interface ShareRow {
  id: string;
  user_id: string;
  node_id: string;
  token: string;
  code_hash: string | null;
  expires_at: Date | null;
  max_downloads: number | null;
  download_count: number;
  revoked_at: Date | null;
  created_at: Date;
}

export interface ShareDto {
  id: string;
  token: string;
  nodeId: string;
  nodeName: string;
  nodeSize: number;
  nodeMime: string | null;
  nodeIsDir: boolean;
  hasCode: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  createdAt: string;
  revokedAt: string | null;
}

const SHARE_COLUMNS = `s.id, s.user_id, s.node_id, s.token, s.code_hash, s.expires_at,
  s.max_downloads, s.download_count, s.revoked_at, s.created_at`;

/** INSERT ... RETURNING 里不能用表别名 */
const SHARE_COLUMNS_PLAIN = SHARE_COLUMNS.replaceAll('s.', '');

/**
 * 提取码是短码，熵很低 —— 离线爆破谁都拦不住，真正的防线是在线尝试限速。
 * 这里加个 pepper，至少让库被拖走后不能直接彩虹表。
 */
export function hashCode(code: string, pepper: string): string {
  return createHash('sha256').update(`${pepper}:${code.trim().toUpperCase()}`).digest('hex');
}

export function verifyCode(code: string, stored: string | null, pepper: string): boolean {
  if (!stored) return true;
  const actual = Buffer.from(hashCode(code, pepper));
  const expected = Buffer.from(stored);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function createShare(
  pool: Pool,
  input: {
    userId: string;
    nodeId: string;
    pepper: string;
    code?: string | null;
    expiresInHours?: number | null;
    maxDownloads?: number | null;
  },
): Promise<ShareDto> {
  const node = await pool.query<{
    name: string;
    path: string;
    is_dir: boolean;
    is_private: boolean;
    trashed_at: Date | null;
    size: string;
  }>(
    'select name, path, is_dir, is_private, trashed_at, size from nodes where id = $1 and user_id = $2',
    [input.nodeId, input.userId],
  );
  const row = node.rows[0];
  if (!row) throw new ShareError('not_found', '文件不存在');
  if (row.trashed_at) throw new ShareError('not_found', '文件在回收站里，先还原再分享');
  if (row.path === '/' || (await isInPrivateTree(pool, input.userId, row))) {
    throw new ShareError('private', '私密文件（或根目录）不能分享');
  }

  const token = newToken(16);
  const codeHash = input.code ? hashCode(input.code, input.pepper) : null;
  const expiresAt =
    input.expiresInHours && input.expiresInHours > 0
      ? new Date(Date.now() + input.expiresInHours * 3600 * 1000)
      : null;

  const inserted = await pool.query<ShareRow>(
    `insert into shares (user_id, node_id, token, code_hash, expires_at, max_downloads)
     values ($1, $2, $3, $4, $5, $6)
     returning ${SHARE_COLUMNS_PLAIN}`,
    [input.userId, input.nodeId, token, codeHash, expiresAt, input.maxDownloads ?? null],
  );

  return toShareDto(inserted.rows[0]!, {
    name: row.name,
    size: Number(row.size),
    mime: null,
    isDir: row.is_dir,
  });
}

function toShareDto(
  row: ShareRow,
  node: { name: string; size: number; mime: string | null; isDir: boolean },
): ShareDto {
  return {
    id: row.id,
    token: row.token,
    nodeId: row.node_id,
    nodeName: node.name,
    nodeSize: node.size,
    nodeMime: node.mime,
    nodeIsDir: node.isDir,
    hasCode: row.code_hash !== null,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    maxDownloads: row.max_downloads,
    downloadCount: row.download_count,
    createdAt: row.created_at.toISOString(),
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  };
}

export async function listShares(pool: Pool, userId: string): Promise<ShareDto[]> {
  const { rows } = await pool.query<
    ShareRow & { name: string; size: string; mime: string | null; is_dir: boolean }
  >(
    `select ${SHARE_COLUMNS}, n.name, n.size, n.mime, n.is_dir
       from shares s join nodes n on n.id = s.node_id
      where s.user_id = $1 and s.revoked_at is null and n.trashed_at is null
      order by s.created_at desc`,
    [userId],
  );
  return rows.map((row) =>
    toShareDto(row, { name: row.name, size: Number(row.size), mime: row.mime, isDir: row.is_dir }),
  );
}

export async function revokeShare(pool: Pool, userId: string, shareId: string): Promise<void> {
  await pool.query('update shares set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null', [
    shareId,
    userId,
  ]);
}

export interface ShareBundle {
  share: ShareRow;
  node: {
    id: string;
    name: string;
    path: string;
    size: number;
    mime: string | null;
    content_hash: string | null;
    is_dir: boolean;
  };
}

export async function resolveShare(
  pool: Pool,
  token: string,
  code: string | undefined,
  pepper: string,
): Promise<{ ok: true; bundle: ShareBundle } | { ok: false; reason: ShareResolveReason }> {
  const { rows } = await pool.query<ShareRow>(`select ${SHARE_COLUMNS} from shares s where s.token = $1`, [token]);
  const share = rows[0];
  if (!share) return { ok: false, reason: 'not_found' };
  if (share.revoked_at) return { ok: false, reason: 'revoked' };
  if (share.expires_at && share.expires_at.getTime() <= Date.now()) return { ok: false, reason: 'expired' };

  if (share.code_hash) {
    if (!code) return { ok: false, reason: 'code_required' };
    if (!verifyCode(code, share.code_hash, pepper)) return { ok: false, reason: 'bad_code' };
  }

  if (share.max_downloads !== null && share.download_count >= share.max_downloads) {
    return { ok: false, reason: 'limit_reached' };
  }

  const node = await pool.query<{
    id: string;
    name: string;
    path: string;
    size: string;
    mime: string | null;
    content_hash: string | null;
    is_dir: boolean;
    trashed_at: Date | null;
  }>('select id, name, path, size, mime, content_hash, is_dir, trashed_at from nodes where id = $1', [
    share.node_id,
  ]);

  const row = node.rows[0];
  if (!row || row.trashed_at) return { ok: false, reason: 'node_missing' };

  return {
    ok: true,
    bundle: {
      share,
      node: {
        id: row.id,
        name: row.name,
        path: row.path,
        size: Number(row.size),
        mime: row.mime,
        content_hash: row.content_hash,
        is_dir: row.is_dir,
      },
    },
  };
}

/**
 * 原子地占用一次下载额度。返回 null 表示额度已用完。
 */
export async function consumeDownload(pool: Pool, shareId: string): Promise<number | null> {
  const { rows } = await pool.query<{ download_count: number }>(
    `update shares
        set download_count = download_count + 1
      where id = $1
        and (max_downloads is null or download_count < max_downloads)
      returning download_count`,
    [shareId],
  );
  return rows[0]?.download_count ?? null;
}

/** 子树里有没有仍在生效的分享（删除前的保护） */
export async function hasActiveShareInSubtree(
  pool: Pool,
  userId: string,
  node: { id: string; path: string },
): Promise<boolean> {
  const { rows } = await pool.query(
    `select 1
       from shares s join nodes n on n.id = s.node_id
      where n.user_id = $1
        and (n.id = $2 or n.path like $3)
        and s.revoked_at is null
        and (s.expires_at is null or s.expires_at > now())
      limit 1`,
    [userId, node.id, `${node.path}/%`],
  );
  return (rows.length ?? 0) > 0;
}

export type ShareErrorCode = 'not_found' | 'is_directory' | 'in_share' | 'private';

export class ShareError extends Error {
  override name = 'ShareError';
  constructor(
    readonly code: ShareErrorCode,
    message: string,
  ) {
    super(message);
  }
}
