import { useRef, useState } from 'react';
import type { SpacingRange } from '../../core/dither';
import { MAX_SPACING, MIN_SPACING, VECTOR_CELL_LIMIT, normalizeSpacing } from '../../shared/constants';
import { getMessages } from '../../shared/i18n';
import type { DitherConfig, Locale } from '../../shared/types';
import { getUiCopy } from '../copy';
import { AlertIcon } from '../icons';
import { RangeInput } from './RangeInput';

interface SpacingControlProps {
  config: DitherConfig;
  range: SpacingRange;
  locale: Locale;
  disabled?: boolean;
  onChange: (size: number) => void;
  onUseRaster: () => void;
}

const SLIDER_STEPS = 1000;

/** 对数映射：slider 0..1000 → [min, max] 区间内的整数格距 */
function sliderToSize(t: number, min: number, max: number): number {
  if (!(max > min)) return min;
  const raw = min * Math.pow(max / min, t / SLIDER_STEPS);
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function sizeToSlider(size: number, min: number, max: number): number {
  if (!(max > min) || !(size > 0)) return 0;
  const t = (Math.log(size / min) / Math.log(max / min)) * SLIDER_STEPS;
  return Math.min(SLIDER_STEPS, Math.max(0, Math.round(t)));
}

/** 只保留十进制数字字符 */
function digitsOnly(raw: string): string {
  return raw.replace(/\D+/g, '');
}

export function SpacingControl({
  config,
  range,
  locale,
  disabled = false,
  onChange,
  onUseRaster,
}: SpacingControlProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [dragSlider, setDragSlider] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const messages = getMessages(locale);
  const copy = getUiCopy(locale);

  // 纯整数格距：滑块与输入框都严格落在 [min, max] 正整数区间
  const min = Math.min(MAX_SPACING, Math.max(MIN_SPACING, Math.ceil(range.minStep)));
  const max = Math.min(MAX_SPACING, Math.max(min, Math.floor(range.maxStep)));
  const size = normalizeSpacing(config.size);
  const sliderValue = sizeToSlider(size, min, max);
  const sliderDisabled = disabled || !(max > min);
  const shown = draft ?? String(size);
  const limit = range.limit || VECTOR_CELL_LIMIT;
  const cellsLabel = range.cells.toLocaleString('en-US');
  const limitLabel = limit.toLocaleString('en-US');
  const isVector = config.outputFormat === 'vector';

  const commitDraft = () => {
    if (draft !== null && draft !== '') {
      const parsed = Number(draft);
      if (Number.isFinite(parsed) && parsed > 0) {
        const normalized = normalizeSpacing(parsed);
        if (normalized !== config.size) onChange(normalized);
      }
    }
    setDraft(null);
  };

  const handleTextChange = (raw: string) => {
    const digits = digitsOnly(raw);
    setDraft(digits);
    if (!digits) return;
    const parsed = Number(digits);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const normalized = normalizeSpacing(parsed);
    if (normalized === config.size) return;
    onChange(normalized);
  };

  const endSliderDrag = () => {
    draggingRef.current = false;
    setDragSlider(null);
  };

  const handleSliderChange = (value: number) => {
    if (draggingRef.current) {
      // 拖动期间本地值 1:1 跟手，不受整数格距量化影响，避免受控 value 回弹
      setDragSlider(value);
    }
    const nextSize = sliderToSize(value, min, max);
    if (nextSize !== size) {
      setDraft(null);
      onChange(nextSize);
      return;
    }
    if (draggingRef.current) return;
    // 键盘等非拖动输入落入同一个整数区间时，按方向至少步进 1 px
    const delta = value - sliderValue;
    if (delta === 0) return;
    const stepped = Math.min(max, Math.max(min, size + (delta > 0 ? 1 : -1)));
    if (stepped !== size) {
      setDraft(null);
      onChange(stepped);
    }
  };

  return (
    <section className="section spacing-section" aria-label={messages.spacing.label}>
      <div className="spacing-head">
        <label className="field-label" htmlFor="spacing-size">
          {messages.spacing.label}
        </label>
        <div className="spacing-input-wrap">
          <input
            ref={inputRef}
            id="spacing-size"
            className="text-input spacing-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            spellCheck={false}
            value={shown}
            disabled={disabled}
            aria-describedby="spacing-hint"
            onChange={event => handleTextChange(event.target.value)}
            onBlur={commitDraft}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setDraft(null);
                inputRef.current?.blur();
              }
            }}
          />
          <span className="input-suffix" aria-hidden="true">
            px
          </span>
        </div>
      </div>

      <RangeInput
        className="spacing-range"
        min={0}
        max={SLIDER_STEPS}
        step={1}
        value={dragSlider ?? sliderValue}
        disabled={sliderDisabled}
        onPointerDown={() => {
          draggingRef.current = true;
        }}
        onPointerUp={endSliderDrag}
        onPointerCancel={endSliderDrag}
        onLostPointerCapture={endSliderDrag}
        onBlur={endSliderDrag}
        onChange={handleSliderChange}
        aria-label={copy.spacingSliderAria}
        aria-describedby="spacing-hint"
      />

      <p id="spacing-hint" className="hint">
        {messages.spacing.range(min, max, cellsLabel, limitLabel)}
      </p>

      {range.exceedsLimit && (
        <div className="limit-warning" role="alert">
          <AlertIcon size={13} className="limit-icon" />
          <div className="limit-body">
            <span className="limit-text">
              {messages.spacing.exceedsLimit(cellsLabel, limitLabel)}
            </span>
            {isVector ? (
              <button type="button" className="inline-action" onClick={onUseRaster}>
                {messages.spacing.useRaster}
              </button>
            ) : (
              <span className="limit-text">{messages.spacing.increaseSpacing}</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
