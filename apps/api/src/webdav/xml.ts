import type { DavLock, NodeDto } from '@shiqu/core';

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** 节点物化路径 → WebDAV href（每段单独编码） */
export function davHref(nodePath: string, isDir: boolean): string {
  const encoded = nodePath
    .split('/')
    .map((segment) => (segment ? encodeURIComponent(segment) : ''))
    .join('/');
  const base = `/dav${encoded}`;
  if (isDir && !base.endsWith('/')) return `${base}/`;
  return base;
}

function httpDate(iso: string): string {
  return new Date(iso).toUTCString();
}

export interface DavQuota {
  available: number;
  used: number;
}

function activeLockXml(lock: DavLock, href: string): string {
  const depth = lock.depth === -1 ? 'infinity' : '0';
  const remaining = Math.max(1, Math.round((lock.expiresAt.getTime() - Date.now()) / 1000));
  return (
    '<D:activelock>' +
    '<D:locktype><D:write/></D:locktype>' +
    '<D:lockscope><D:exclusive/></D:lockscope>' +
    `<D:depth>${depth}</D:depth>` +
    (lock.owner ? `<D:owner>${escapeXml(lock.owner)}</D:owner>` : '<D:owner/>') +
    `<D:timeout>Second-${remaining}</D:timeout>` +
    `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>` +
    `<D:lockroot><D:href>${escapeXml(href)}</D:href></D:lockroot>` +
    '</D:activelock>'
  );
}

function propXml(node: NodeDto, quota?: DavQuota, locks: DavLock[] = []): string {
  const parts: string[] = [];
  parts.push(`<D:displayname>${escapeXml(node.name)}</D:displayname>`);
  parts.push(
    `<D:resourcetype>${node.isDir ? '<D:collection/>' : ''}</D:resourcetype>`,
  );
  parts.push(`<D:getlastmodified>${httpDate(node.updatedAt)}</D:getlastmodified>`);
  parts.push(`<D:creationdate>${new Date(node.createdAt).toISOString()}</D:creationdate>`);
  parts.push(
    '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope>' +
      '<D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>',
  );
  const href = davHref(node.path, node.isDir);
  parts.push(
    `<D:lockdiscovery>${locks.map((lock) => activeLockXml(lock, href)).join('')}</D:lockdiscovery>`,
  );

  if (!node.isDir) {
    parts.push(`<D:getcontentlength>${node.size}</D:getcontentlength>`);
    parts.push(`<D:getcontenttype>${escapeXml(node.mime ?? 'application/octet-stream')}</D:getcontenttype>`);
    if (node.contentHash) parts.push(`<D:getetag>"${node.contentHash}"</D:getetag>`);
  }

  if (quota) {
    parts.push(`<D:quota-available-bytes>${Math.max(0, quota.available)}</D:quota-available-bytes>`);
    parts.push(`<D:quota-used-bytes>${quota.used}</D:quota-used-bytes>`);
  }

  return parts.join('');
}

export interface DavEntry {
  node: NodeDto;
  /** 只在集合上带配额 */
  quota?: DavQuota;
  /** 影响该节点的锁 */
  locks?: DavLock[];
}

export function multistatus(entries: DavEntry[]): string {
  const responses = entries
    .map(({ node, quota, locks }) => {
      const href = davHref(node.path, node.isDir);
      return (
        '<D:response>' +
        `<D:href>${escapeXml(href)}</D:href>` +
        '<D:propstat>' +
        `<D:prop>${propXml(node, node.isDir ? quota : undefined, locks)}</D:prop>` +
        '<D:status>HTTP/1.1 200 OK</D:status>' +
        '</D:propstat>' +
        '</D:response>'
      );
    })
    .join('');

  return `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">${responses}</D:multistatus>`;
}

export function davError(condition: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<D:error xmlns:D="DAV:"><D:${condition}/></D:error>`;
}
