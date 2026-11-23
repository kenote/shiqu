import { lookup } from 'node:dns/promises';
import { ApiError } from '../lib/http.js';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'ftp:']);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
  if (lower.startsWith('fe80')) return true; // link-local
  // ::ffff:127.0.0.1 这类映射地址
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPrivateIpv4(mapped[1]!);
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  return ip.includes(':') ? isPrivateIpv6(ip) : isPrivateIpv4(ip);
}

/**
 * 应用层的第一道筛子：scheme 白名单 + 解析后地址检查。
 * 真正的防线是 downloader 容器的出网策略（挡 DNS rebinding、302、BT peer）。
 */
export async function assertSafeSource(raw: string): Promise<'magnet' | 'http'> {
  const source = raw.trim();
  if (!source) throw new ApiError(400, 'bad_source', '链接不能为空');

  if (source.startsWith('magnet:?')) {
    if (!source.includes('xt=urn:btih:')) throw new ApiError(400, 'bad_magnet', '磁力链接缺少 btih');
    return 'magnet';
  }

  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new ApiError(400, 'bad_source', '链接格式不正确');
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new ApiError(400, 'bad_scheme', `只支持 http / https / ftp / magnet，收到 ${url.protocol}`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) {
    if (isPrivateAddress(host)) throw new ApiError(400, 'ssrf_blocked', '不能下载内网地址');
    return 'http';
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new ApiError(400, 'dns_failed', `域名解析失败：${host}`);
  }
  if (addresses.length === 0) throw new ApiError(400, 'dns_failed', `域名解析失败：${host}`);
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      throw new ApiError(400, 'ssrf_blocked', '链接解析到了内网地址');
    }
  }

  return 'http';
}
