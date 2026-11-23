import { useEffect, useRef } from 'react';

export interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export default function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // 别让菜单跑出视口
  const left = Math.min(x, window.innerWidth - 180);
  const top = Math.min(y, window.innerHeight - (items.length * 34 + 16));

  return (
    <div
      ref={ref}
      style={{ left, top }}
      className="fixed z-50 w-44 overflow-hidden rounded-lg border border-white/10 bg-ink-800 py-1 shadow-2xl"
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          disabled={item.disabled}
          onClick={() => {
            item.onSelect();
            onClose();
          }}
          className={`flex w-full items-center px-3 py-1.5 text-left text-xs transition ${
            item.disabled
              ? 'cursor-not-allowed text-slate-600'
              : item.danger
                ? 'text-rose-300 hover:bg-rose-500/10'
                : 'text-slate-300 hover:bg-white/5'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
