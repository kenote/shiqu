import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from '../db.js';

export interface CookieStatus {
  configured: boolean;
  domains: number;
  updatedAt: string | null;
}

export class CookieError extends Error {
  override name = 'CookieError';
  constructor(
    readonly code: 'bad_format' | 'too_large',
    message: string,
  ) {
    super(message);
  }
}

function keyOf(secret: string): Buffer {
  return createHash('sha256').update(`${secret}:cookies`).digest();
}

const HTTP_ONLY_PREFIX = '#HttpOnly_';

/**
 * Netscape cookies.txt：制表符分隔，每行 7 列。
 *
 * 注意 `#HttpOnly_.youtube.com<TAB>...` 这种行：它以 `#` 开头但不是注释，
 * 是 Netscape 格式标记 HttpOnly 的方式。YouTube 的 SID/HSID/SAPISID 都是 HttpOnly，
 * 如果当成注释丢掉，上传的 cookies 看着"成功"但登录态实际是空的。
 */
export function parseCookieFile(text: string): { domains: number; normalized: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const domains = new Set<string>();
  const keptLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (!trimmed.trim()) continue;

    const isHttpOnly = trimmed.startsWith(HTTP_ONLY_PREFIX);
    if (trimmed.startsWith('#') && !isHttpOnly) continue; // 真注释

    const content = isHttpOnly ? trimmed.slice(HTTP_ONLY_PREFIX.length) : trimmed;
    const parts = content.split('\t');
    if (parts.length < 7) {
      throw new CookieError('bad_format', '不是 Netscape cookies 格式（需要制表符分隔的 7 列）');
    }
    domains.add(parts[0]!.replace(/^\./, '').toLowerCase());
    keptLines.push(trimmed);
  }

  if (keptLines.length === 0) throw new CookieError('bad_format', '文件里没有有效的 cookie 行');

  const normalized = ['# Netscape HTTP Cookie File', ...keptLines, ''].join('\n');
  return { domains: domains.size, normalized };
}

export async function setCookies(pool: Pool, userId: string, text: string, secret: string): Promise<CookieStatus> {
  if (Buffer.byteLength(text, 'utf8') > 1024 * 1024) {
    throw new CookieError('too_large', 'cookies 文件不能超过 1MB');
  }
  const { domains, normalized } = parseCookieFile(text);

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  await pool.query(
    `insert into cookie_jars (user_id, iv, tag, ciphertext, domains, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (user_id) do update
       set iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext,
           domains = excluded.domains, updated_at = now()`,
    [userId, iv, tag, ciphertext, domains],
  );

  return { configured: true, domains, updatedAt: new Date().toISOString() };
}

export async function getCookieStatus(pool: Pool, userId: string): Promise<CookieStatus> {
  const { rows } = await pool.query<{ domains: number; updated_at: Date }>(
    'select domains, updated_at from cookie_jars where user_id = $1',
    [userId],
  );
  const row = rows[0];
  if (!row) return { configured: false, domains: 0, updatedAt: null };
  return { configured: true, domains: row.domains, updatedAt: row.updated_at.toISOString() };
}

/** 只在创建下载任务时调用，明文只落在 staging，任务结束就删 */
export async function decryptCookies(pool: Pool, userId: string, secret: string): Promise<string | null> {
  const { rows } = await pool.query<{ iv: Buffer; tag: Buffer; ciphertext: Buffer }>(
    'select iv, tag, ciphertext from cookie_jars where user_id = $1',
    [userId],
  );
  const row = rows[0];
  if (!row) return null;

  const decipher = createDecipheriv('aes-256-gcm', keyOf(secret), Buffer.from(row.iv));
  decipher.setAuthTag(Buffer.from(row.tag));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]).toString('utf8');
}

export async function deleteCookies(pool: Pool, userId: string): Promise<void> {
  await pool.query('delete from cookie_jars where user_id = $1', [userId]);
}
