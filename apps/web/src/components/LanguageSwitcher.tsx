import { getLanguage, setLanguage } from '../i18n/index.js';

export default function LanguageSwitcher({
  className = '',
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const language = getLanguage();
  const button = (active: boolean) =>
    `rounded-md ${compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]'} transition ${
      active
        ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
        : 'text-slate-500 hover:bg-slate-900/5 dark:hover:bg-white/5'
    }`;

  return (
    <div className={`inline-flex items-center gap-1 rounded-lg border border-slate-200 p-0.5 dark:border-white/10 ${className}`}>
      <button type="button" className={button(language === 'zh')} onClick={() => setLanguage('zh')}>
        {compact ? '中' : '中文'}
      </button>
      <button type="button" className={button(language === 'en')} onClick={() => setLanguage('en')}>
        {compact ? 'EN' : 'English'}
      </button>
    </div>
  );
}
