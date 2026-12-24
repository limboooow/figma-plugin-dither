import { useCallback, useEffect, useRef, useState } from 'react';
import { getMessages } from '../../shared/i18n';
import type { DitherConfig, DitherMode, Locale, SourceNodeInfo } from '../../shared/types';
import { getUiCopy, type UiCopy } from '../copy';
import { getPreviewStep, isDarkElement, renderPreviewToCanvas } from '../rasterizer';
import { logError, logInfo, summarizeConfig } from '../logger';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DitherIcon,
  ShuffleIcon,
} from '../icons';

interface PreviewCanvasProps {
  /** 当前模式下兼容的源图层列表 */
  items: SourceNodeInfo[];
  activeItem: SourceNodeInfo | null;
  activeIndex: number;
  config: DitherConfig;
  mode: DitherMode;
  locale: Locale;
  totalSelected: number;
  /** 当前模式无兼容图层、但另一模式有兼容图层时，提供快捷切换 */
  otherMode: DitherMode | null;
  disabled?: boolean;
  onCycle: (delta: number) => void;
  onSwitchMode: (mode: DitherMode) => void;
  /** 渐变模式下选区有图层但没有渐变填充时，一键写入随机渐变 */
  onFillRandomGradient: () => void;
}

interface CanvasSize {
  width: number;
  height: number;
}

function formatDim(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

/**
 * 当前渲染的视觉签名：仅包含真正影响画面的输入。
 * 例如大图降采样区间内 config.size 从 1px 拖到 3px 时 previewStep 未变，签名一致可直接跳过重绘。
 */
function buildVisualSignature(
  item: SourceNodeInfo,
  config: DitherConfig,
  canvasW: number,
  canvasH: number,
  dpr: number,
  dark: boolean,
): string {
  const parts: Array<string | number> = [
    item.id,
    item.width,
    item.height,
    item.opacity,
    getPreviewStep(item, config),
    config.mode,
    config.algorithm,
    config.seed,
    canvasW,
    canvasH,
    dpr,
    dark ? 1 : 0,
  ];

  if (config.mode === 'solid') {
    const solid = item.solid;
    parts.push(
      config.colorA,
      config.colorB,
      config.opacityA,
      config.opacityB,
      config.mixRatio,
      solid ? solid.opacity : 'no-solid',
      solid ? solid.color.r : 0,
      solid ? solid.color.g : 0,
      solid ? solid.color.b : 0,
      solid ? solid.color.a : 0,
    );
  } else {
    const gradient = item.gradient;
    if (gradient) {
      parts.push(
        gradient.type,
        gradient.opacity,
        gradient.transform[0][0],
        gradient.transform[0][1],
        gradient.transform[0][2],
        gradient.transform[1][0],
        gradient.transform[1][1],
        gradient.transform[1][2],
      );
      for (const stop of gradient.stops) {
        parts.push(
          stop.position,
          stop.color.r,
          stop.color.g,
          stop.color.b,
          stop.color.a,
        );
      }
    } else {
      parts.push('no-gradient');
    }
  }

  return parts.join('|');
}

function describeEmpty(
  mode: DitherMode,
  totalSelected: number,
  otherMode: DitherMode | null,
  copy: UiCopy,
): { title: string; description: string } {
  const title = mode === 'gradient' ? copy.emptyGradientTitle : copy.emptySolidTitle;
  if (totalSelected === 0) {
    return { title, description: copy.emptySelectLayer };
  }
  if (mode === 'gradient' && otherMode === 'solid') {
    return { title, description: copy.emptyNoGradientHint };
  }
  if (otherMode) {
    return { title, description: copy.emptyOtherMode(otherMode) };
  }
  return { title, description: copy.emptyNoCompatible(totalSelected, mode) };
}

export function PreviewCanvas({
  items,
  activeItem,
  activeIndex,
  config,
  mode,
  locale,
  totalSelected,
  otherMode,
  disabled = false,
  onCycle,
  onSwitchMode,
  onFillRandomGradient,
}: PreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastCoarseRef = useRef<{ itemId: string; coarse: boolean } | null>(null);
  const lastErrorKeyRef = useRef<string | null>(null);
  const lastSignatureRef = useRef<string | null>(null);
  const sizeRef = useRef<CanvasSize | null>(null);
  const darkRef = useRef(false);
  const [resizeTick, setResizeTick] = useState(0);
  const [darkTick, setDarkTick] = useState(0);
  const [coarse, setCoarse] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const messages = getMessages(locale);
  const copy = getUiCopy(locale);
  const hasCanvas = activeItem !== null;

  const detectDark = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const next = isDarkElement(canvas);
    if (darkRef.current !== next) {
      darkRef.current = next;
      setDarkTick(tick => tick + 1);
    }
  }, []);

  // ResizeObserver 只随 canvas 挂载/卸载创建和销毁一次；尺寸真实变化时才递增 resizeTick 触发重绘
  useEffect(() => {
    if (!hasCanvas) {
      sizeRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    const applySize = (width?: number, height?: number): boolean => {
      if (disposed) return false;
      const nextW = Math.max(1, Math.round(width !== undefined ? width : canvas.clientWidth));
      const nextH = Math.max(1, Math.round(height !== undefined ? height : canvas.clientHeight));
      const prev = sizeRef.current;
      if (!prev || prev.width !== nextW || prev.height !== nextH) {
        sizeRef.current = { width: nextW, height: nextH };
        // 首次挂载仅写入尺寸缓存，不额外触发渲染；后续真实尺寸变化才递增 tick
        if (prev) setResizeTick(tick => tick + 1);
        return true;
      }
      return false;
    };

    // 挂载时测量一次尺寸与主题（之后仅在尺寸变化 / html 属性变化时重新检测）
    applySize();
    detectDark();

    let observer: ResizeObserver | null = null;
    const onWindowResize = () => {
      if (applySize()) detectDark();
    };

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(entries => {
        const entry = entries[entries.length - 1];
        const rect = entry?.contentRect;
        const changed = rect ? applySize(rect.width, rect.height) : applySize();
        if (changed) detectDark();
      });
      observer.observe(canvas);
    } else {
      window.addEventListener('resize', onWindowResize);
    }

    return () => {
      disposed = true;
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', onWindowResize);
    };
  }, [hasCanvas, detectDark]);

  // 主题深浅仅在 documentElement 属性变化（如切换 theme / class / style）时重新检测
  useEffect(() => {
    if (!hasCanvas || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new MutationObserver(() => detectDark());
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-theme'],
    });
    return () => observer.disconnect();
  }, [hasCanvas, detectDark]);

  useEffect(() => {
    if (!activeItem) {
      setCoarse(false);
      setError(null);
      lastCoarseRef.current = null;
      lastErrorKeyRef.current = null;
      lastSignatureRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let raf = 0;

    const draw = () => {
      if (cancelled) return;
      const size = sizeRef.current;
      const cssW = size?.width ?? canvas.clientWidth;
      const cssH = size?.height ?? canvas.clientHeight;
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
      const dark = darkRef.current;

      const signature = buildVisualSignature(activeItem, config, cssW, cssH, dpr, dark);
      if (signature === lastSignatureRef.current) return;

      try {
        const result = renderPreviewToCanvas(canvas, activeItem, config, {
          width: cssW,
          height: cssH,
          dark,
        });
        lastSignatureRef.current = signature;
        setCoarse(result.coarse);
        setError(null);
        lastErrorKeyRef.current = null;

        const previous = lastCoarseRef.current;
        const identityChanged = !previous || previous.itemId !== activeItem.id;
        const coarseChanged = !identityChanged && previous.coarse !== result.coarse;
        if (identityChanged || coarseChanged) {
          lastCoarseRef.current = { itemId: activeItem.id, coarse: result.coarse };
          // 仅在图层的降采样状态首次出现或发生变化时记录，常规滑块拖动不刷屏
          if (result.coarse || coarseChanged) {
            const previewStep = getPreviewStep(activeItem, config);
            logInfo(result.coarse ? '预览降采样已启用' : '预览降采样已关闭', {
              itemId: activeItem.id,
              name: activeItem.name,
              sourceWidth: activeItem.width,
              sourceHeight: activeItem.height,
              mode: config.mode,
              algorithm: config.algorithm,
              size: config.size,
              previewStep: Number(previewStep.toFixed(2)),
              coarse: result.coarse,
            });
          }
        }
      } catch (err) {
        lastSignatureRef.current = null;
        const message = err instanceof Error && err.message ? err.message : copy.previewRenderFailed;
        lastCoarseRef.current = null;
        setError(message);
        const errorKey = `${activeItem.id}:${message}`;
        // 同一图层的同一错误只完整打印一次，避免重复触发刷屏
        if (lastErrorKeyRef.current !== errorKey) {
          lastErrorKeyRef.current = errorKey;
          logError('预览渲染异常', err, {
            itemId: activeItem.id,
            name: activeItem.name,
            sourceWidth: activeItem.width,
            sourceHeight: activeItem.height,
            mode: config.mode,
            algorithm: config.algorithm,
            size: config.size,
            seed: config.seed,
            config: summarizeConfig(config),
          });
        }
      }
    };

    raf = requestAnimationFrame(draw);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [activeItem, config, copy, resizeTick, darkTick]);

  if (!activeItem) {
    const empty = describeEmpty(mode, totalSelected, otherMode, copy);
    const gradientEmptyActions = mode === 'gradient' && totalSelected > 0;
    return (
      <div className="preview-frame">
        <div className="preview-empty">
          <DitherIcon size={24} className="preview-empty-icon" />
          <p className="preview-empty-title">{empty.title}</p>
          <p className="preview-empty-desc">{empty.description}</p>
          {gradientEmptyActions ? (
            <div className="preview-empty-actions">
              <button
                type="button"
                className="secondary-btn secondary-btn--primary"
                onClick={onFillRandomGradient}
                disabled={disabled}
                title={messages.gradient.randomGradientTitle}
              >
                <ShuffleIcon size={11} />
                {messages.gradient.fillRandomGradient}
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => onSwitchMode('solid')}
                disabled={disabled}
              >
                {messages.gradient.switchToSolid}
              </button>
            </div>
          ) : (
            otherMode && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => onSwitchMode(otherMode)}
                disabled={disabled}
              >
                {otherMode === 'gradient'
                  ? messages.gradient.switchToGradient
                  : messages.gradient.switchToSolid}
              </button>
            )
          )}
        </div>
      </div>
    );
  }

  const multi = items.length > 1;
  const indexLabel = `${activeIndex + 1} / ${items.length}`;

  return (
    <div className="preview-frame">
      <canvas
        ref={canvasRef}
        className="preview-canvas"
        role="img"
        aria-label={copy.previewAriaLabel(
          activeItem.name,
          formatDim(activeItem.width),
          formatDim(activeItem.height),
          coarse,
        )}
      />
      {error && (
        <div className="preview-error" role="alert">
          {copy.previewFailed(error)}
        </div>
      )}
      <span className="preview-chip preview-chip--size">
        {formatDim(activeItem.width)} × {formatDim(activeItem.height)} px
      </span>
      {multi && (
        <div className="preview-chip preview-chip--pager" role="group" aria-label={copy.previewPagerAria}>
          <button
            type="button"
            className="pager-btn"
            onClick={() => onCycle(-1)}
            aria-label={copy.previewPrevAria}
            title={copy.prevLayer}
          >
            <ChevronLeftIcon size={11} />
          </button>
          <span className="pager-index" aria-live="polite">
            {indexLabel}
          </span>
          <button
            type="button"
            className="pager-btn"
            onClick={() => onCycle(1)}
            aria-label={copy.previewNextAria}
            title={copy.nextLayer}
          >
            <ChevronRightIcon size={11} />
          </button>
        </div>
      )}
      {coarse && (
        <span className="preview-chip preview-chip--coarse" title={copy.coarseTitle}>
          {messages.footer.previewDownsampled}
        </span>
      )}
    </div>
  );
}
