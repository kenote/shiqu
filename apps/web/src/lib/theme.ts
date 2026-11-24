import { useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';

const KEY = 'shiqu:theme';
const EVENT = 'shiqu:theme';

function prefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function apply(mode: ThemeMode): void {
  const dark = mode === 'dark' || (mode === 'system' && prefersDark());
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
}

export function readThemeMode(): ThemeMode {
  const stored = localStorage.getItem(KEY);
  return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
}

export function setThemeMode(mode: ThemeMode): void {
  localStorage.setItem(KEY, mode);
  apply(mode);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: mode }));
}

export function useThemeMode(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(() => readThemeMode());

  useEffect(() => {
    const onTheme = (event: Event) => setMode((event as CustomEvent<ThemeMode>).detail);
    window.addEventListener(EVENT, onTheme);

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystem = () => {
      if (readThemeMode() === 'system') apply('system');
    };
    media.addEventListener('change', onSystem);

    return () => {
      window.removeEventListener(EVENT, onTheme);
      media.removeEventListener('change', onSystem);
    };
  }, []);

  return [mode, setThemeMode];
}
