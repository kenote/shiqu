import { tr } from "../i18n/index.js"; /**
 * 和 apps/api/src/lib/password-policy.ts 保持等价的规则，用于即时提示；
 * 最终以后端校验为准。
 */
export function passwordProblem(password: string): string | null {
  if (!password) return tr("新密码必填");
  if (password.length < 8) return tr("新密码至少 8 位");
  if (password.length > 128) return tr("新密码太长了");
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return tr("密码必须同时包含字母和数字");
  }
  if (hasSequentialRun(password)) {
    return tr("密码不能包含连续的数字或字母（如 123、abc）");
  }
  return null;
}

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
  return code >= 48 && code <= 57 || code >= 97 && code <= 122;
}

/** 0=太短 1=弱 2=一般 3=较强 4=强 */
export function passwordStrength(password: string): number {
  if (!password) return 0;
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  return score;
}

export const PASSWORD_STRENGTH_LABELS = [tr("太短"), tr("弱"), tr("一般"), tr("较强"), tr("强")] as const;