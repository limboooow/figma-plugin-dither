import type { CSSProperties, InputHTMLAttributes } from 'react';

interface RangeInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'min' | 'max' | 'onChange'> {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

/**
 * 统一的滑杆控件：自带左侧已填充进度（--range-progress），
 * 通过 WebKit / Firefox 伪元素保持 Figma 面板观感一致。
 */
export function RangeInput({
  value,
  min,
  max,
  step = 1,
  onChange,
  className,
  style,
  ...rest
}: RangeInputProps) {
  const safeValue = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
  const percent = max > min ? ((safeValue - min) / (max - min)) * 100 : 0;
  const mergedStyle = {
    ...style,
    '--range-progress': `${percent}%`,
  } as CSSProperties;

  return (
    <input
      {...rest}
      type="range"
      className={className ? `range ${className}` : 'range'}
      min={min}
      max={max}
      step={step}
      value={safeValue}
      style={mergedStyle}
      onChange={event => onChange(Number(event.target.value))}
    />
  );
}
