import { useRef, useState } from 'react';
import type { SpacingRange } from '../../core/dither';
import { VECTOR_CELL_LIMIT } from '../../shared/constants';
import type { DitherConfig } from '../../shared/types';
import { AlertIcon } from '../icons';
import { RangeInput } from './RangeInput';

interface SpacingControlProps {
  config: DitherConfig;
  range: SpacingRange;
  disabled?: boolean;
  onChange: (size: number) => void;
  onUseRaster: () => void;
}

const SLIDER_STEPS = 1000;
const SIZE_PRECISION = 1000;

function formatStep(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.round(value * SIZE_PRECISION) / SIZE_PRECISION);
}

/** 与 Old Dither 一致：最小格距向上取整到 0.001px，保证滑块最小值不超限 */
function roundedMin(minStep: number): number {
  return Math.ceil(minStep * SIZE_PRECISION) / SIZE_PRECISION;
}

/** 对数映射：slider 0..1000 → min * (max / min)^(t / 1000) */
function sliderToSize(t: number, min: number, max: number): number {
  if (!(max > min)) return min;
  const raw = min * Math.pow(max / min, t / SLIDER_STEPS);
  const rounded = Math.round(raw * SIZE_PRECISION) / SIZE_PRECISION;
  return Math.min(max, Math.max(min, rounded));
}

function sizeToSlider(size: number, min: number, max: number): number {
  if (!(max > min) || !(size > 0)) return 0;
  const t = (Math.log(size / min) / Math.log(max / min)) * SLIDER_STEPS;
  return Math.min(SLIDER_STEPS, Math.max(0, Math.round(t)));
}

export function SpacingControl({
  config,
  range,
  disabled = false,
  onChange,
  onUseRaster,
}: SpacingControlProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const min = roundedMin(range.minStep);
  const max = Math.max(min, range.maxStep);
  const sliderValue = sizeToSlider(config.size, min, max);
  const sliderDisabled = disabled || !(max > min);
  const shown = draft ?? formatStep(config.size);
  const limit = range.limit || VECTOR_CELL_LIMIT;
  const cellsLabel = range.cells.toLocaleString('en-US');
  const isVector = config.outputFormat === 'vector';

  const handleTextChange = (raw: string) => {
    setDraft(raw);
    const normalized = raw.trim().replace(',', '.');
    if (!normalized) return;
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const rounded = Math.round(parsed * SIZE_PRECISION) / SIZE_PRECISION;
    if (rounded > 0) onChange(rounded);
  };

  const handleSliderChange = (value: number) => {
    setDraft(null);
    onChange(sliderToSize(value, min, max));
  };

  return (
    <section className="section spacing-section" aria-label="格距">
      <div className="spacing-head">
        <label className="field-label" htmlFor="spacing-size">
          格距
        </label>
        <div className="spacing-input-wrap">
          <input
            ref={inputRef}
            id="spacing-size"
            className="text-input spacing-input"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={shown}
            disabled={disabled}
            aria-describedby="spacing-hint"
            onChange={event => handleTextChange(event.target.value)}
            onBlur={() => setDraft(null)}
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
        value={sliderValue}
        disabled={sliderDisabled}
        onChange={handleSliderChange}
        aria-label="格距滑块"
        aria-describedby="spacing-hint"
      />

      <p id="spacing-hint" className="hint">
        可用范围 {formatStep(min)}–{formatStep(max)} px · 约 {cellsLabel} /{' '}
        {limit.toLocaleString('en-US')} 格
      </p>

      {range.exceedsLimit && (
        <div className="limit-warning" role="alert">
          <AlertIcon size={13} className="limit-icon" />
          <div className="limit-body">
            <span className="limit-text">
              当前 {cellsLabel} 格，已超过 {limit.toLocaleString('en-US')} 格上限。
            </span>
            {isVector ? (
              <button type="button" className="inline-action" onClick={onUseRaster}>
                改用像素图
              </button>
            ) : (
              <span className="limit-text">请增大格距后再生成。</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
