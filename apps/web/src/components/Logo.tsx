import { tr } from "../i18n/index.js";
import { useId } from 'react';

/**
 * 石渠 logo：渐变圆角徽章 + S 形水渠（取自「渠」的意象，也正好是 shiqu 的首字母）。
 * 纯 SVG，16px 到 120px 都清晰，无外部资源。
 */
export default function Logo({ size = 32, className }: {size?: number;className?: string;}) {
  const rawId = useId();
  const id = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const bg = `shiqu-logo-bg-${id}`;
  const shine = `shiqu-logo-shine-${id}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={className}
      role="img"
      aria-label={tr("石渠")}>
      
      <defs>
        <linearGradient id={bg} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#38bdf8" />
          <stop offset="0.55" stopColor="#0ea5e9" />
          <stop offset="1" stopColor="#4f46e5" />
        </linearGradient>
        <radialGradient id={shine} cx="0.28" cy="0.16" r="0.8">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.3" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="48" height="48" rx="14" fill={`url(#${bg})`} />
      <rect width="48" height="48" rx="14" fill={`url(#${shine})`} />
      <path
        d="M33 13H23a6 6 0 0 0 0 12h2a6 6 0 0 1 0 12H15"
        fill="none"
        stroke="#ffffff"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round" />
      
      <rect
        x="0.6"
        y="0.6"
        width="46.8"
        height="46.8"
        rx="13.4"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.16" />
      
    </svg>);

}