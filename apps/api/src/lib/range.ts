export type ParsedRange =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'unsatisfiable' }
  | { kind: 'range'; start: number; end: number };

/**
 * 只支持单段 Range。多段直接当没写（RFC 允许忽略 Range），
 * 免得为极少见的场景写 multipart/byteranges。
 */
export function parseRange(header: string | undefined, size: number): ParsedRange {
  if (!header) return { kind: 'none' };
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'invalid' };

  const spec = trimmed.slice('bytes='.length).trim();
  if (spec.includes(',')) return { kind: 'none' };

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { kind: 'invalid' };

  const [, startRaw, endRaw] = match as unknown as [string, string, string];

  if (startRaw === '' && endRaw === '') return { kind: 'invalid' };

  if (startRaw === '') {
    // 后缀形式：bytes=-500
    const suffix = Number(endRaw);
    if (!Number.isInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    if (size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'range', start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) return { kind: 'invalid' };
  if (start >= size) return { kind: 'unsatisfiable' };

  if (endRaw === '') return { kind: 'range', start, end: size - 1 };

  const end = Number(endRaw);
  if (!Number.isInteger(end) || end < start) return { kind: 'unsatisfiable' };
  return { kind: 'range', start, end: Math.min(end, size - 1) };
}

/** If-Range 只接受与当前 ETag 完全一致的强校验值，或与 Last-Modified 相同的日期 */
export function ifRangeMatches(header: string | undefined, etag: string, lastModified: string): boolean {
  if (!header) return true;
  const value = header.trim();
  if (value.startsWith('"') || value.startsWith('W/')) {
    return value === etag;
  }
  const date = Date.parse(value);
  if (Number.isNaN(date)) return false;
  return new Date(date).toUTCString() === lastModified;
}
