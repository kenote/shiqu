import { escapeXml } from './xml.js';
import type { DavLock } from '@shiqu/core';

function decodeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function stripTags(value: string): string {
  return decodeXml(value.replace(/<[^>]*>/g, ''));
}

const PROP_ELEMENT = /<(?:\w+:)?([A-Za-z0-9_.-]+)([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\1>)/g;

function propBlock(xml: string): string {
  return /<(?:\w+:)?prop\b[^>]*>([\s\S]*?)<\/(?:\w+:)?prop>/i.exec(xml)?.[1] ?? '';
}

export function parsePropPatch(xml: string): { set: Record<string, string>; remove: string[] } {
  const set: Record<string, string> = {};
  const remove: string[] = [];
  const block = propBlock(xml);
  for (const match of block.matchAll(PROP_ELEMENT)) {
    const name = match[1];
    if (!name) continue;
    const inner = match[3];
    if (inner === undefined) remove.push(name);
    else set[name] = stripTags(inner).trim();
  }
  return { set, remove };
}

export function parseLockBody(xml: string): { owner: string | null } {
  const owner = /<(?:\w+:)?owner\b[^>]*>([\s\S]*?)<\/(?:\w+:)?owner>/i.exec(xml)?.[1];
  if (!owner) return { owner: null };
  const text = stripTags(owner).trim();
  return { owner: text ? text.slice(0, 512) : null };
}

export function parseTimeout(header: string | undefined, fallbackSeconds: number): number {
  if (!header) return fallbackSeconds;
  const match = /Second-(\d+)/i.exec(header);
  if (!match) return fallbackSeconds;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackSeconds;
  return Math.min(seconds, 3600);
}

export function lockResponse(lock: DavLock, href: string): string {
  const depth = lock.depth === -1 ? 'infinity' : '0';
  const remaining = Math.max(1, Math.round((lock.expiresAt.getTime() - Date.now()) / 1000));
  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock>' +
    '<D:locktype><D:write/></D:locktype>' +
    '<D:lockscope><D:exclusive/></D:lockscope>' +
    `<D:depth>${depth}</D:depth>` +
    (lock.owner ? `<D:owner>${escapeXml(lock.owner)}</D:owner>` : '<D:owner/>') +
    `<D:timeout>Second-${remaining}</D:timeout>` +
    `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>` +
    `<D:lockroot><D:href>${escapeXml(href)}</D:href></D:lockroot>` +
    '</D:activelock></D:lockdiscovery></D:prop>'
  );
}

export function propPatchResponse(href: string, ok: string[], forbidden: string[]): string {
  const statusFor = (names: string[], code: string) =>
    names.length === 0
      ? ''
      : `<D:propstat><D:prop>${names.map((name) => `<X:${name}/>`).join('')}</D:prop>` +
        `<D:status>HTTP/1.1 ${code}</D:status></D:propstat>`;

  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    `<D:multistatus xmlns:D="DAV:" xmlns:X="urn:shiqu"><D:response><D:href>${escapeXml(href)}</D:href>` +
    statusFor(ok, '200 OK') +
    statusFor(forbidden, '403 Forbidden') +
    '</D:response></D:multistatus>'
  );
}
