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

interface JsonCookie {
  domain?: string;
  name?: string;
  value?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  expiration?: number;
}

function cookieLine(cookie: JsonCookie): string | null {
  if (!cookie.domain || !cookie.name) return null;
  const domain = String(cookie.domain);
  const expires = Math.floor(Number(cookie.expirationDate ?? cookie.expiration ?? 0)) || 0;
  const fields = [
    domain,
    domain.startsWith('.') ? 'TRUE' : 'FALSE',
    cookie.path ?? '/',
    cookie.secure ? 'TRUE' : 'FALSE',
    String(expires),
    String(cookie.name),
    String(cookie.value ?? ''),
  ];
  const line = fields.join('\t');
  return cookie.httpOnly ? `${HTTP_ONLY_PREFIX}${line}` : line;
}

/** 出错时只回显域名（第一列）这类不敏感的前缀，别把 cookie 的值写进日志 */
function linePreviewOf(content: string): string {
  const head = content.split(/[\t ]+/)[0] ?? '';
  const clean = head.replace(/[\u0000-\u001f]/g, '').trim();
  if (!clean) return '';
  return JSON.stringify(clean.length > 60 ? `${clean.slice(0, 60)}…` : clean);
}

/**
 * 支持两种导出：
 * 1. Netscape cookies.txt（制表符 7 列，`#HttpOnly_` 行不是注释）
 * 2. JSON 数组（Cookie-Editor / EditThisCookie 的导出），自动转成 Netscape
 *
 * 第 7 列（值）允许为空串 —— 比如 `.qq.com ... _qimei_q36<TAB>`。
 * 所以这里绝不能 trimEnd，否则空值行会少一列（yt-dlp 也会报同一个错）。
 */
export function parseCookieFile(text: string): { domains: number; normalized: string } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmedText = cleaned.trim();

  if (trimmedText.startsWith('[') || trimmedText.startsWith('{')) {
    return parseJsonCookies(trimmedText);
  }

  const lines = cleaned.split('\n');
  const domains = new Set<string>();
  const kept: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trimStart();
    if (!trimmed.trim()) continue; // 空行

    const isHttpOnly = trimmed.startsWith(HTTP_ONLY_PREFIX);
    if (trimmed.startsWith('#') && !isHttpOnly) continue; // 真注释

    const content = isHttpOnly ? trimmed.slice(HTTP_ONLY_PREFIX.length) : trimmed;
    const parts = content.split('\t');
    // yt-dlp 的 Netscape 解析要求正好 7 列（值里带制表符也会被它拒绝），这里提前拦住
    if (parts.length !== 7) {
      const guess = content.split(/\s+/).filter(Boolean).length >= 7 ? '（看起来是空格分隔的）' : '';
      const preview = linePreviewOf(content);
      throw new CookieError(
        'bad_format',
        `第 ${index + 1} 行不是 7 列（实际 ${parts.length} 列）${guess}${preview ? `：${preview}` : ''}。` +
          '请用浏览器扩展导出 Netscape 格式（制表符分隔），或直接导出 JSON。',
      );
    }
    domains.add(parts[0]!.replace(/^\./, '').toLowerCase());
    kept.push(isHttpOnly ? `${HTTP_ONLY_PREFIX}${content}` : content);
  }

  if (kept.length === 0) throw new CookieError('bad_format', '文件里没有有效的 cookie 行');

  const normalized = ['# Netscape HTTP Cookie File', ...kept, ''].join('\n');
  return { domains: domains.size, normalized };
}

function parseJsonCookies(text: string): { domains: number; normalized: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CookieError('bad_format', '看起来是 JSON，但解析失败');
  }

  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { cookies?: unknown }).cookies)
      ? (data as { cookies: unknown[] }).cookies
      : null;
  if (!list) throw new CookieError('bad_format', 'JSON 里没有 cookies 数组');

  const domains = new Set<string>();
  const kept: string[] = [];
  for (const item of list as JsonCookie[]) {
    const line = cookieLine(item);
    if (!line) continue;
    const domain = String(item.domain).replace(/^\./, '').toLowerCase();
    domains.add(domain);
    kept.push(line);
  }

  if (kept.length === 0) throw new CookieError('bad_format', 'JSON 里没有可用的 cookie');
  return {
    domains: domains.size,
    normalized: ['# Netscape HTTP Cookie File', ...kept, ''].join('\n'),
  };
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
