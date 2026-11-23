/** 从 If 头里抠出锁 token。只关心 opaquelocktoken。 */
export function parseIfTokens(header: string | undefined): string[] {
  if (!header) return [];
  const matches = header.match(/opaquelocktoken:[A-Za-z0-9-]+/g);
  return matches ? [...new Set(matches)] : [];
}

export function stripAngle(token: string): string {
  return token.trim().replace(/^</, '').replace(/>$/, '');
}
