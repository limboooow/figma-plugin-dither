import { useEffect, useRef, useState } from 'react';
import type { DitherConfig, DitherMode, SourceNodeInfo } from '../../shared/types';
import { renderPreviewToCanvas } from '../rasterizer';
import { logError, logInfo, summarizeConfig } from '../logger';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DitherIcon,
} from '../icons';

interface PreviewCanvasProps {
  /** 当前模式下兼容的源图层列表 */
  items: SourceNodeInfo[];
  activeItem: SourceNodeInfo | null;
  activeIndex: number;
  config: DitherConfig;
  mode: DitherMode;
  totalSelected: number;
  /** 当前模式无兼容图层、但另一模式有兼容图层时，提供快捷切换 */
  otherMode: DitherMode | null;
  onCycle: (delta: number) => void;
  onSwitchMode: (mode: DitherMode) => void;
}

function formatDim(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function describeEmpty(
  mode: DitherMode,
  totalSelected: number,
  otherMode: DitherMode | null,
): { title: string; description: string } {
  const title = mode === 'gradient' ? '请选择带渐变填充的图层' : '请选择纯色填充的图层';
  if (totalSelected === 0) {
    return {
      title,
      description: '在画布中选中图层即可实时预览。',
    };
  }
  if (otherMode) {
    return {
      title,
      description: `当前选区包含可转换的${otherMode === 'gradient' ? '渐变' : '纯色'}图层。`,
    };
  }
  return {
    title,
    description: `已选 ${totalSelected} 个图层，但没有可用于${mode === 'gradient' ? '渐变' : '色块'}模式的图层。`,
  };
}

export function PreviewCanvas({
  items,
  activeItem,
  activeIndex,
  config,
  mode,
  totalSelected,
  otherMode,
  onCycle,
  onSwitchMode,
}: PreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastCoarseRef = useRef<{ itemId: string; coarse: boolean } | null>(null);
  const lastErrorKeyRef = useRef<string | null>(null);
  const [coarse, setCoarse] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeItem) {
      setCoarse(false);
      setError(null);
      lastCoarseRef.current = null;
      lastErrorKeyRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let raf = 0;

    const draw = () => {
      if (cancelled) return;
      try {
        const result = renderPreviewToCanvas(canvas, activeItem, config);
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
            const previewStep = Math.max(
              config.size,
              Math.max(activeItem.width, activeItem.height) / 96,
            );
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
        const message = err instanceof Error ? err.message : '预览渲染失败';
        lastCoarseRef.current = null;
        setError(message);
        const errorKey = `${activeItem.id}:${message}`;
        // 同一图层的同一错误只完整打印一次，避免 ResizeObserver 等重复触发刷屏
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

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };

    schedule();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule);
      observer.observe(canvas);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [activeItem, config]);

  if (!activeItem) {
    const empty = describeEmpty(mode, totalSelected, otherMode);
    return (
      <div className="preview-frame">
        <div className="preview-empty">
          <DitherIcon size={24} className="preview-empty-icon" />
          <p className="preview-empty-title">{empty.title}</p>
          <p className="preview-empty-desc">{empty.description}</p>
          {otherMode && (
            <button
              type="button"
              className="secondary-btn"
              onClick={() => onSwitchMode(otherMode)}
            >
              {otherMode === 'gradient' ? '改用渐变模式' : '改用色块模式'}
            </button>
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
        aria-label={`${activeItem.name} 仿色预览，${formatDim(activeItem.width)} × ${formatDim(
          activeItem.height,
        )} 像素${coarse ? '，预览已降采样' : ''}`}
      />
      {error && (
        <div className="preview-error" role="alert">
          预览失败：{error}
        </div>
      )}
      <span className="preview-chip preview-chip--size">
        {formatDim(activeItem.width)} × {formatDim(activeItem.height)} px
      </span>
      {multi && (
        <div className="preview-chip preview-chip--pager" role="group" aria-label="切换预览图层">
          <button
            type="button"
            className="pager-btn"
            onClick={() => onCycle(-1)}
            aria-label="预览上一个图层"
            title="上一个图层"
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
            aria-label="预览下一个图层"
            title="下一个图层"
          >
            <ChevronRightIcon size={11} />
          </button>
        </div>
      )}
      {coarse && (
        <span
          className="preview-chip preview-chip--coarse"
          title="预览使用较粗采样以保持流畅，导出仍使用完整精度"
        >
          预览降采样
        </span>
      )}
    </div>
  );
}
