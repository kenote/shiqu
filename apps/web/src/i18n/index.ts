import { en } from './en.js';

export type Language = 'zh' | 'en';

const STORAGE_KEY = 'shiqu:language';

function initialLanguage(): Language {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'zh') return stored;
  } catch {
    // localStorage 不可用时保持中文
  }
  return 'zh';
}

let current: Language = initialLanguage();

export function getLanguage(): Language {
  return current;
}

export function setLanguage(language: Language): void {
  current = language;
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // ignore
  }
  window.location.reload();
}

function interpolate(template: string, values: unknown[]): string {
  return template.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)] ?? ''));
}

/**
 * Translate a Chinese source string. With a template literal it also supports
 * placeholders, e.g. tr`已选择 ${n} 项` -> "Selected {0} items".
 */
export function tr(source: string): string;
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string;
export function tr(source: string | TemplateStringsArray, ...values: unknown[]): string {
  if (typeof source === 'string') {
    return current === 'en' ? en[source] ?? source : source;
  }

  const key = source.reduce(
    (acc, part, index) => acc + part + (index < values.length ? `{${index}}` : ''),
    '',
  );
  if (current === 'en') {
    const translated = en[key];
    return translated ? interpolate(translated, values) : interpolate(key, values);
  }
  return interpolate(key, values);
}
