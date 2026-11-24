/**
 * 登录密码规则：≥8 位、必须同时有字母和数字、不能出现连续 3 个以上的数字/字母（123、987、abc、cba）。
 * 前端 apps/web/src/lib/password.ts 有一份等价实现用于即时提示，改规则时两边一起改。
 */
export function passwordProblem(password: string): string | null {
  if (!password) return '新密码必填';
  if (password.length < 8) return '新密码至少 8 位';
  if (password.length > 128) return '新密码太长了';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return '密码必须同时包含字母和数字';
  }
  if (hasSequentialRun(password)) {
    return '密码不能包含连续的数字或字母（如 123、abc）';
  }
  return null;
}

/** 连续 3 个及以上：123 / 987 / abc / cba（忽略大小写） */
export function hasSequentialRun(password: string): boolean {
  const value = password.toLowerCase();
  for (let index = 0; index + 2 < value.length; index += 1) {
    const a = value.charCodeAt(index);
    const b = value.charCodeAt(index + 1);
    const c = value.charCodeAt(index + 2);
    if (!isDigitOrLowerLetter(a) || !isDigitOrLowerLetter(b) || !isDigitOrLowerLetter(c)) continue;
    if (b - a === 1 && c - b === 1) return true;
    if (a - b === 1 && b - c === 1) return true;
  }
  return false;
}

function isDigitOrLowerLetter(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}
