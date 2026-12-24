import type { DitherConfig, GradientStopData, Locale, SourceNodeInfo } from './types';

export interface SelectionSummary {
  /** 可处理的有效源图层列表（支持单选或多选；选中已有结果组时会解析出原图层） */
  items: SourceNodeInfo[];
  /** 选中但被跳过（不支持或无有效填充）的图层数量 */
  skippedCount: number;
  /** 原始选区总数量 */
  totalSelected: number;
  /** 当选区包含已有结果组（单选）时，用于自动回填配置 */
  restoredFromResult?: {
    resultNodeId: string;
    config: DitherConfig;
  };
}

export interface RasterPayloadItem {
  sourceId: string;
  /** PNG 二进制字节（由 UI 离屏 Canvas 渲染） */
  bytes: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
}

export interface SavedPluginMetadata {
  version: 1;
  sourceId: string;
  config: DitherConfig;
}

export type PluginToUIMessage =
  | { type: 'selection-change'; payload: SelectionSummary }
  | { type: 'generate-progress'; current: number; total: number; name: string }
  | { type: 'generate-done'; createdCount: number; skippedCount: number; message: string }
  | { type: 'generate-error'; message: string }
  | { type: 'locale-init'; locale: Locale }
  | { type: 'random-gradient-applied'; updatedCount: number; message: string };

export type UIToPluginMessage =
  | { type: 'ui-ready' }
  | { type: 'refresh-selection' }
  | { type: 'generate-vector'; config: DitherConfig; locale?: Locale }
  | {
      type: 'generate-raster';
      config: DitherConfig;
      rasters: RasterPayloadItem[];
      locale?: Locale;
    }
  | { type: 'set-locale'; locale: Locale }
  | { type: 'apply-random-gradient'; stops: GradientStopData[]; locale: Locale }
  | { type: 'resize-ui'; width: number; height: number };
