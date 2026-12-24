import type { ReactNode, SVGProps } from 'react';

interface IconBaseProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
  children: ReactNode;
}

function IconBase({ size = 14, children, ...rest }: IconBaseProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

type IconProps = { size?: number; className?: string };

export function GradientIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M3.5 15.5 15.5 3.5" />
      <path d="M7.5 20.5 20.5 7.5" />
      <path d="M3.5 9.5 9.5 3.5" />
    </IconBase>
  );
}

export function SwatchIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <rect x="3" y="3" width="12" height="12" rx="2.5" />
      <rect x="9" y="9" width="12" height="12" rx="2.5" fill="var(--d-bg)" />
    </IconBase>
  );
}

export function RefreshIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </IconBase>
  );
}

export function DiceIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <rect x="3" y="3" width="18" height="18" rx="3.5" />
      <circle cx="8.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="15.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="15.5" r="1" fill="currentColor" stroke="none" />
    </IconBase>
  );
}

export function AlertIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </IconBase>
  );
}

export function InfoIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </IconBase>
  );
}

export function CheckIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="M20 6 9 17l-5-5" />
    </IconBase>
  );
}

export function CloseIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </IconBase>
  );
}

export function ChevronLeftIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="m15 18-6-6 6-6" />
    </IconBase>
  );
}

export function ChevronRightIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="m9 18 6-6-6-6" />
    </IconBase>
  );
}

export function ChevronDownIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="m6 9 6 6 6-6" />
    </IconBase>
  );
}

export function LayersIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="m12 2 10 5-10 5L2 7l10-5Z" />
      <path d="m2 17 10 5 10-5" />
      <path d="m2 12 10 5 10-5" />
    </IconBase>
  );
}

/** 随机渐变用的交叉洗牌箭头图标（单色描边） */
export function ShuffleIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <path d="M16 3h5v5" />
      <path d="M4 20 21 3" />
      <path d="M21 16v5h-5" />
      <path d="m15 15 6 6" />
      <path d="M4 4l5 5" />
    </IconBase>
  );
}

/** 空状态用的仿色格子图标 */
export function DitherIcon({ size, className }: IconProps) {
  return (
    <IconBase size={size} className={className}>
      <rect x="3" y="3" width="18" height="18" rx="3.5" />
      <rect x="6" y="6" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="14" y="6" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="10" y="10" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="6" y="14" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="15" y="15" width="3" height="3" fill="currentColor" stroke="none" />
    </IconBase>
  );
}
