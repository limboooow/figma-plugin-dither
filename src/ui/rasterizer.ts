import { generateDitherGrid, type DitherGrid } from '../core/dither';
import type { RasterPayloadItem } from '../shared/messages';
import type { DitherConfig, RGBA, SourceNodeInfo } from '../shared/types';
import { logError, logInfo, summarizeConfig } from './logger';

export interface PreviewRenderResult {
  /** 预览采样步长大于真实格距（已降采样以保证拖动流畅） */
  coarse: boolean;
}

/** 可选覆盖项：拖滑块时由调用方传入缓存尺寸与主题，避免每帧触发同步回流 */
export interface PreviewRenderOptions {
  width?: number;
  height?: number;
  dark?: boolean;
}

const PREVIEW_PADDING = 12;
/** 预览最长边最多采样约 96 格，单帧上限约 9,216 格 */
const PREVIEW_MAX_SAMPLES = 96;
const MAX_DIMENSION = 4096;
const LIGHT_CHECKER: readonly [string, string] = ['#f2f2f2', '#e1e1e1'];
const DARK_CHECKER: readonly [string, string] = ['#3f3f3f', '#4b4b4b'];

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return Math.round(clamp01(v) * 255);
}

function parseCssColor(value: string): { r: number; g: number; b: number; a: number } | null {
  const match = /rgba?\(([^)]+)\)/i.exec(value);
  if (!match) return null;
  const parts = match[1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some(v => !Number.isFinite(v))) return null;
  return {
    r: parts[0],
    g: parts[1],
    b: parts[2],
    a: parts.length >= 4 && Number.isFinite(parts[3]) ? parts[3] : 1,
  };
}

/**
 * 通过元素自身（或最近的带背景色的祖先）判断当前表面是否为深色主题。
 * Figma 注入的 CSS 变量与本地预览的 fallback 都会真实体现在 computed backgroundColor 上。
 */
export function isDarkElement(el: HTMLElement): boolean {
  let node: HTMLElement | null = el;
  while (node) {
    const parsed = parseCssColor(getComputedStyle(node).backgroundColor);
    if (parsed && parsed.a > 0) {
      return 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b < 128;
    }
    node = node.parentElement;
  }
  const theme = document.documentElement.dataset.theme;
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function sourceAlphaScale(item: SourceNodeInfo, config: DitherConfig): number {
  const layerOpacity = Number.isFinite(item.opacity) ? clamp01(item.opacity) : 1;
  if (config.mode === 'gradient') {
    const gradientOpacity =
      item.gradient && Number.isFinite(item.gradient.opacity) ? clamp01(item.gradient.opacity) : 1;
    return layerOpacity * gradientOpacity;
  }
  return layerOpacity;
}

/**
 * 预计算调色板 RGBA 字节（每色 4 字节），直接写入 ImageData，不依赖平台端序。
 * alpha 为 0 的颜色置零，与原先跳过绘制的透明格效果一致。
 */
function buildPaletteBytes(palette: RGBA[], alphaScale: number): Uint8Array {
  const scale = clamp01(alphaScale);
  const bytes = new Uint8Array(palette.length * 4);
  for (let i = 0; i < palette.length; i++) {
    const color = palette[i];
    const alpha = clamp01(color.a) * scale;
    if (alpha <= 0) continue;
    const offset = i * 4;
    bytes[offset] = clampByte(color.r);
    bytes[offset + 1] = clampByte(color.g);
    bytes[offset + 2] = clampByte(color.b);
    bytes[offset + 3] = Math.round(clamp01(alpha) * 255);
  }
  return bytes;
}

/* -------------------------------------------------------------------------- */
/*  模块级离屏 scratch canvas（复用，避免每帧 createElement）                   */
/* -------------------------------------------------------------------------- */

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;
let scratchWidth = 0;
let scratchHeight = 0;
let scratchImageData: ImageData | null = null;

interface ScratchTarget {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
}

function getScratch(cols: number, rows: number): ScratchTarget | null {
  if (typeof document === 'undefined') return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
  }
  if (!scratchCtx) {
    scratchCtx = scratchCanvas.getContext('2d');
    if (!scratchCtx) return null;
  }
  if (scratchWidth !== cols || scratchHeight !== rows) {
    scratchCanvas.width = cols;
    scratchCanvas.height = rows;
    scratchWidth = cols;
    scratchHeight = rows;
    scratchImageData = null;
  }
  if (!scratchImageData || scratchImageData.width !== cols || scratchImageData.height !== rows) {
    scratchImageData = scratchCtx.createImageData(cols, rows);
  }
  return { canvas: scratchCanvas, ctx: scratchCtx, imageData: scratchImageData };
}

/**
 * 将点阵每个格子写入 ImageData 的一个像素（透明格写零）。
 * 末尾可按需向右/向下复制最后一列/行（padCols/padRows），用于覆盖非整除边缘的圆整余量。
 */
function paintGridToImageData(
  imageData: ImageData,
  grid: DitherGrid,
  paletteBytes: Uint8Array,
  padCols: number,
  padRows: number,
): void {
  const data = imageData.data;
  const labels = grid.labels;
  const cols = grid.cols;
  const rows = grid.rows;
  let p = 0;
  for (let y = 0; y < padRows; y++) {
    const sy = y < rows ? y : rows - 1;
    const rowOffset = sy * cols;
    for (let x = 0; x < padCols; x++, p += 4) {
      const sx = x < cols ? x : cols - 1;
      const label = labels[rowOffset + sx];
      if (label < 0) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 0;
        continue;
      }
      const q = label * 4;
      data[p] = paletteBytes[q];
      data[p + 1] = paletteBytes[q + 1];
      data[p + 2] = paletteBytes[q + 2];
      data[p + 3] = paletteBytes[q + 3];
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  棋盘格 Pattern 缓存（按上下文 + 深/浅色 + checkerSize 复用）                 */
/* -------------------------------------------------------------------------- */

interface PatternCacheEntry {
  ctx: CanvasRenderingContext2D;
  pattern: CanvasPattern;
}

const patternCache = new Map<string, PatternCacheEntry>();

function getCheckerPattern(
  ctx: CanvasRenderingContext2D,
  dark: boolean,
  checkerSize: number,
): CanvasPattern | null {
  const key = `${dark ? 'd' : 'l'}:${checkerSize}`;
  const cached = patternCache.get(key);
  if (cached && cached.ctx === ctx) return cached.pattern;

  const tile = document.createElement('canvas');
  tile.width = checkerSize * 2;
  tile.height = checkerSize * 2;
  const tileCtx = tile.getContext('2d');
  if (!tileCtx) return null;

  const [checkerA, checkerB] = dark ? DARK_CHECKER : LIGHT_CHECKER;
  tileCtx.fillStyle = checkerA;
  tileCtx.fillRect(0, 0, checkerSize * 2, checkerSize * 2);
  tileCtx.fillStyle = checkerB;
  tileCtx.fillRect(checkerSize, 0, checkerSize, checkerSize);
  tileCtx.fillRect(0, checkerSize, checkerSize, checkerSize);

  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return null;
  patternCache.set(key, { ctx, pattern });
  return pattern;
}

/** 预览实际生效的采样步长（大图会被限制在最长边约 96 格） */
export function getPreviewStep(item: SourceNodeInfo, config: DitherConfig): number {
  const maxDim = Math.max(item.width, item.height);
  return Math.max(config.size, maxDim / PREVIEW_MAX_SAMPLES);
}

/**
 * 将仿色点阵预览绘制到可见 Canvas：
 * - 支持 DPR 清晰渲染，并在预览框内居中留 12px 内边距；
 * - 点阵写入模块级 scratch ImageData 后一次性 drawImage 放大（关闭平滑保持锐利）；
 * - 透明棋盘格底纹使用缓存的 CanvasPattern 一次 fillRect 铺满；
 * - 拖动滑块时对采样步长做上限（最长边约 96 格），返回 { coarse } 供 UI 提示。
 */
export function renderPreviewToCanvas(
  canvas: HTMLCanvasElement,
  item: SourceNodeInfo,
  config: DitherConfig,
  options?: PreviewRenderOptions,
): PreviewRenderResult {
  let cssW: number;
  let cssH: number;
  if (options?.width !== undefined && options?.height !== undefined) {
    cssW = Math.max(1, Math.round(options.width));
    cssH = Math.max(1, Math.round(options.height));
  } else {
    const rect = canvas.getBoundingClientRect();
    cssW =
      options?.width !== undefined
        ? Math.max(1, Math.round(options.width))
        : Math.max(1, Math.round(canvas.clientWidth || rect.width || 296));
    cssH =
      options?.height !== undefined
        ? Math.max(1, Math.round(options.height))
        : Math.max(1, Math.round(canvas.clientHeight || rect.height || 166));
  }
  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
  const deviceW = Math.max(1, Math.round(cssW * dpr));
  const deviceH = Math.max(1, Math.round(cssH * dpr));

  if (canvas.width !== deviceW) canvas.width = deviceW;
  if (canvas.height !== deviceH) canvas.height = deviceH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return { coarse: false };

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, deviceW, deviceH);
  ctx.imageSmoothingEnabled = false;

  if (!(item.width > 0) || !(item.height > 0)) return { coarse: false };

  const previewStep = getPreviewStep(item, config);
  const coarse = previewStep > config.size + 1e-9;

  const grid = generateDitherGrid({
    width: item.width,
    height: item.height,
    config,
    gradient: item.gradient,
    solid: item.solid,
    stepOverride: previewStep,
  });

  const availW = cssW - PREVIEW_PADDING * 2;
  const availH = cssH - PREVIEW_PADDING * 2;
  const paddedScale =
    availW > 0 && availH > 0
      ? Math.min(availW / item.width, availH / item.height)
      : 0;
  const viewScale =
    paddedScale > 0
      ? paddedScale
      : Math.min(cssW / item.width, cssH / item.height);

  const drawW = item.width * viewScale;
  const drawH = item.height * viewScale;
  const offX = (cssW - drawW) / 2;
  const offY = (cssH - drawH) / 2;

  const left = Math.round(offX * dpr);
  const top = Math.round(offY * dpr);
  const widthPx = Math.max(1, Math.round((offX + drawW) * dpr) - left);
  const heightPx = Math.max(1, Math.round((offY + drawH) * dpr) - top);

  const dark = options?.dark ?? isDarkElement(canvas);
  const checkerSize = Math.max(4, Math.round(6 * dpr));

  // 透明棋盘格底纹（仅铺在图层绘制范围内），一次 fillRect 完成
  const checkerPattern = getCheckerPattern(ctx, dark, checkerSize);
  if (checkerPattern) {
    ctx.save();
    ctx.translate(left, top);
    ctx.fillStyle = checkerPattern;
    ctx.fillRect(0, 0, widthPx, heightPx);
    ctx.restore();
  }

  // 绘制区域为圆整后的 [left, left+widthPx] × [top, top+heightPx]；
  // 选择源宽度 sw = widthPx / (step * edgeScale)，使每个格子的设备像素边界与原逐格
  // Math.round(cell * step * edgeScaleX) 完全一致。非整除末格的圆整余量通过复制末列/末行的
  // scratch 像素覆盖，视觉裁切与逐格绘制一致。
  const edgeScale = viewScale * dpr;
  const sw = widthPx / (grid.step * edgeScale);
  const sh = heightPx / (grid.step * edgeScale);
  const padCols = Math.max(grid.cols, Math.ceil(sw - 1e-9));
  const padRows = Math.max(grid.rows, Math.ceil(sh - 1e-9));
  const scratch = getScratch(padCols, padRows);
  if (!scratch) return { coarse };
  const paletteBytes = buildPaletteBytes(grid.palette, sourceAlphaScale(item, config));
  paintGridToImageData(scratch.imageData, grid, paletteBytes, padCols, padRows);
  scratch.ctx.putImageData(scratch.imageData, 0, 0);

  // +0.001px 的微小前向偏置：让恰好落在 k+0.5 的格边界按四舍五入进 1（与原 Math.round 一致），
  // 不影响其余像素归属，也不会多画到圆整矩形之外。
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch.canvas, 0, 0, sw, sh, left, top, widthPx + 0.001, heightPx + 0.001);

  // 极细边界，便于透明图层在棋盘格上保持清晰轮廓
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, widthPx - 1), Math.max(0, heightPx - 1));

  return { coarse };
}

/**
 * 用真实格距（不降采样）把仿色点阵绘制到离屏 Canvas，并编码为 PNG：
 * - 最长边 ≤ 2048 时输出 2× 高清像素图；
 * - 更大尺寸时输出倍率不超过 1，且最长边不超过 4096px。
 */
export async function renderRasterPng(
  item: SourceNodeInfo,
  config: DitherConfig,
): Promise<RasterPayloadItem> {
  const startedAt = now();
  try {
    return await encodeRasterPng(item, config, startedAt);
  } catch (err) {
    logError('raster:encode 失败', err, {
      sourceId: item.id,
      name: item.name,
      source: `${item.width}×${item.height} px`,
      mode: config.mode,
      algorithm: config.algorithm,
      size: config.size,
      config: summarizeConfig(config),
    });
    throw err;
  }
}

async function encodeRasterPng(
  item: SourceNodeInfo,
  config: DitherConfig,
  startedAt: number,
): Promise<RasterPayloadItem> {
  if (!(item.width > 0) || !(item.height > 0)) {
    throw new Error('图层尺寸无效，无法生成像素图。');
  }

  const maxDim = Math.max(item.width, item.height);
  const scale = maxDim <= 2048 ? 2 : Math.min(1, MAX_DIMENSION / maxDim);
  const pixelWidth = Math.max(1, Math.min(MAX_DIMENSION, Math.round(item.width * scale)));
  const pixelHeight = Math.max(1, Math.min(MAX_DIMENSION, Math.round(item.height * scale)));

  const grid = generateDitherGrid({
    width: item.width,
    height: item.height,
    config,
    gradient: item.gradient,
    solid: item.solid,
  });

  const sw = pixelWidth / (grid.step * scale);
  const sh = pixelHeight / (grid.step * scale);
  const padCols = Math.max(grid.cols, Math.ceil(sw - 1e-9));
  const padRows = Math.max(grid.rows, Math.ceil(sh - 1e-9));
  const scratch = getScratch(padCols, padRows);
  if (!scratch) throw new Error('无法创建离屏画布，像素图渲染失败。');
  const paletteBytes = buildPaletteBytes(grid.palette, sourceAlphaScale(item, config));
  paintGridToImageData(scratch.imageData, grid, paletteBytes, padCols, padRows);
  scratch.ctx.putImageData(scratch.imageData, 0, 0);

  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布，像素图渲染失败。');

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);

  // 与预览同理：源宽度 = 目标像素宽 / (step * scale)，格子边界与原 round(xi * scale) 一致，
  // 非整除末格按真实比例截取，同时避免大图导出时几十万次 fillRect。
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch.canvas, 0, 0, sw, sh, 0, 0, pixelWidth + 0.001, pixelHeight + 0.001);

  const blob = await new Promise<Blob | null>(resolve => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('像素图导出失败，无法编码 PNG。');
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const durationMs = Math.round((now() - startedAt) * 10) / 10;
  const sizeKB = bytes.byteLength / 1024;

  logInfo(
    `raster:encode ${item.id} ${item.width}×${item.height} → ${pixelWidth}×${pixelHeight} px, ${sizeKB.toFixed(
      1,
    )} KB, ${durationMs} ms`,
    {
      sourceId: item.id,
      name: item.name,
      sourceWidth: item.width,
      sourceHeight: item.height,
      pixelWidth,
      pixelHeight,
      pngBytes: bytes.byteLength,
      sizeKB: Number(sizeKB.toFixed(2)),
      durationMs,
      scale,
      gridCols: grid.cols,
      gridRows: grid.rows,
      config: summarizeConfig(config),
    },
  );

  return {
    sourceId: item.id,
    bytes,
    pixelWidth,
    pixelHeight,
  };
}
