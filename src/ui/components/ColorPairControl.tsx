import { hexToRgb } from '../../shared/color';
import { getMessages } from '../../shared/i18n';
import type { DitherConfig, Locale } from '../../shared/types';
import { getUiCopy } from '../copy';
import { RefreshIcon } from '../icons';
import { RangeInput } from './RangeInput';

interface ColorPairControlProps {
  config: DitherConfig;
  locale: Locale;
  disabled?: boolean;
  canReset: boolean;
  onChange: (patch: Partial<DitherConfig>) => void;
  onReset: () => void;
}

function normalizeHex(value: string): string {
  const trimmed = String(value ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase();
  }
  return '#000000';
}

function colorWithOpacity(hex: string, opacityPercent: number): string {
  try {
    const { r, g, b } = hexToRgb(hex);
    const alpha = Math.min(1, Math.max(0, opacityPercent / 100));
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
  } catch {
    return normalizeHex(hex);
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

interface SwatchProps {
  label: 'A' | 'B';
  color: string;
  opacity: number;
  disabled: boolean;
  ariaLabel: string;
  onColorChange: (hex: string) => void;
}

function PairSwatch({ label, color, opacity, disabled, ariaLabel, onColorChange }: SwatchProps) {
  const hex = normalizeHex(color);
  return (
    <label className={disabled ? 'swatch is-disabled' : 'swatch'}>
      <span className="swatch-checker" aria-hidden="true" />
      <span
        className="swatch-fill"
        style={{ backgroundColor: colorWithOpacity(hex, opacity) }}
        aria-hidden="true"
      />
      <span className="swatch-tag" aria-hidden="true">
        {label}
      </span>
      <span className="swatch-hex" aria-hidden="true">
        {hex}
      </span>
      <input
        type="color"
        value={hex}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={event => onColorChange(normalizeHex(event.target.value))}
      />
    </label>
  );
}

export function ColorPairControl({
  config,
  locale,
  disabled = false,
  canReset,
  onChange,
  onReset,
}: ColorPairControlProps) {
  const messages = getMessages(locale);
  const copy = getUiCopy(locale);

  const hexA = normalizeHex(config.colorA);
  const hexB = normalizeHex(config.colorB);
  const ratioB = clampPercent(config.mixRatio);
  const ratioA = 100 - ratioB;

  return (
    <section className="section color-section" aria-label={copy.colorPairSectionAria}>
      <div className="section-head">
        <span className="field-label">{messages.solid.colorPair}</span>
        <button
          type="button"
          className="text-btn"
          onClick={onReset}
          disabled={disabled || !canReset}
          title={canReset ? messages.solid.resetTitle : messages.solid.resetDisabledTitle}
        >
          <RefreshIcon size={11} />
          {messages.solid.reset}
        </button>
      </div>

      <div className="pair-grid">
        <div className="pair-col">
          <PairSwatch
            label="A"
            color={config.colorA}
            opacity={config.opacityA}
            disabled={disabled}
            ariaLabel={copy.swatchAria('A', hexA)}
            onColorChange={value => onChange({ colorA: value })}
          />
          <div className="mini-head">
            <span>{messages.solid.opacity}</span>
            <span className="num">{clampPercent(config.opacityA)}%</span>
          </div>
          <RangeInput
            min={0}
            max={100}
            step={1}
            value={clampPercent(config.opacityA)}
            disabled={disabled}
            onChange={value => onChange({ opacityA: clampPercent(value) })}
            aria-label={copy.opacityAria('A')}
          />
        </div>

        <div className="pair-col">
          <PairSwatch
            label="B"
            color={config.colorB}
            opacity={config.opacityB}
            disabled={disabled}
            ariaLabel={copy.swatchAria('B', hexB)}
            onColorChange={value => onChange({ colorB: value })}
          />
          <div className="mini-head">
            <span>{messages.solid.opacity}</span>
            <span className="num">{clampPercent(config.opacityB)}%</span>
          </div>
          <RangeInput
            min={0}
            max={100}
            step={1}
            value={clampPercent(config.opacityB)}
            disabled={disabled}
            onChange={value => onChange({ opacityB: clampPercent(value) })}
            aria-label={copy.opacityAria('B')}
          />
        </div>
      </div>

      <div className="ratio-block">
        <div className="ratio-readout">
          <span className="ratio-side">
            <span
              className="ratio-dot"
              style={{ backgroundColor: hexA }}
              aria-hidden="true"
            />
            A {ratioA}%
          </span>
          <span className="ratio-sep" aria-hidden="true">
            /
          </span>
          <span className="ratio-side">
            <span
              className="ratio-dot"
              style={{ backgroundColor: hexB }}
              aria-hidden="true"
            />
            B {ratioB}%
          </span>
        </div>
        <RangeInput
          min={0}
          max={100}
          step={1}
          value={ratioB}
          disabled={disabled}
          onChange={value => onChange({ mixRatio: clampPercent(value) })}
          aria-label={copy.mixRatioAria}
        />
      </div>
    </section>
  );
}
