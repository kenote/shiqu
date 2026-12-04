import { tr } from "../i18n/index.js";
import { useThemeMode, type ThemeMode } from '../lib/theme.js';
import { MonitorIcon, MoonIcon, SunIcon } from './icons.js';

const OPTIONS: Array<{value: ThemeMode;label: string;Icon: typeof SunIcon;}> = [
{ value: 'light', label: tr("浅色"), Icon: SunIcon },
{ value: 'dark', label: tr("深色"), Icon: MoonIcon },
{ value: 'system', label: tr("跟随系统"), Icon: MonitorIcon }];


export default function ThemeSwitcher({ compact = false }: {compact?: boolean;}) {
  const [mode, setMode] = useThemeMode();

  return (
    <div className="flex items-center gap-0.5 rounded-lg border border-slate-200 p-0.5 dark:border-white/10">
      {OPTIONS.map(({ value, label, Icon }) =>
      <button
        key={value}
        type="button"
        title={label}
        onClick={() => setMode(value)}
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition ${
        mode === value ?
        'bg-slate-900/10 text-slate-900 dark:bg-white/10 dark:text-slate-100' :
        'text-slate-500 hover:bg-slate-900/5 dark:text-slate-400 dark:hover:bg-white/5'}`
        }>
        
          <Icon width={13} height={13} />
          {!compact && <span>{label}</span>}
        </button>
      )}
    </div>);

}