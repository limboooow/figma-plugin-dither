import { generateDitherGrid } from '../core/dither';
import type { RasterPayloadItem } from '../shared/messages';
import type { DitherConfig, RGBA, SourceNodeInfo } from '../shared/types';
import { logError, logInfo, summarizeConfig } from './logger';

export interface PreviewRenderResult {
  /** 预览采样步长大于真实格距（已降采样以保证拖动流畅） */
  coarse: boolean;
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

function buildFillStyles(palette: RGBA[], alphaScale: number): (string | null)[] {
  const scale = clamp01(alphaScale);
  return palette.map(color => {
    const alpha = clamp01(color.a) * scale;
    if (alpha <= 0) return null;
    const r = clampByte(color.r);
    const g = clampByte(color.g);
    const b = clampByte(color.b);
    if (alpha >= 0.999) return `rgb(${r},${g},${b})`;
    return `rgba(${r},${g},${b},${Number(alpha.toFixed(4))})`;
  });
}

/**
 * 将仿色点阵预览绘制到可见 Canvas：
 * - 支持 DPR 清晰渲染，并在预览框内居中留 12px 内边距；
 * - 在图层范围内绘制透明棋盘格底纹；
 * - 拖动滑块时对采样步长做上限（最长边约 96 格），返回 { coarse } 供 UI 提示。
 */
export function renderPreviewToCanvas(
  canvas: HTMLCanvasElement,
  item: SourceNodeInfo,
  config: DitherConfig,
): PreviewRenderResult {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(canvas.clientWidth || rect.width || 296));
  const cssH = Math.max(1, Math.round(canvas.clientHeight || rect.height || 166));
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

  const maxDim = Math.max(item.width, item.height);
  const previewStep = Math.max(config.size, maxDim / PREVIEW_MAX_SAMPLES);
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
  const right = left + widthPx;
  const bottom = top + heightPx;

  const dark = isDarkElement(canvas);
  const [checkerA, checkerB] = dark ? DARK_CHECKER : LIGHT_CHECKER;

  // 透明棋盘格底纹（仅铺在图层绘制范围内）
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, widthPx, heightPx);
  ctx.clip();
  const checkerSize = Math.max(4, Math.round(6 * dpr));
  for (let y = top, row = 0; y < bottom; y += checkerSize, row++) {
    const h = Math.min(checkerSize, bottom - y);
    for (let x = left, col = 0; x < right; x += checkerSize, col++) {
      const w = Math.min(checkerSize, right - x);
      ctx.fillStyle = (row + col) % 2 === 0 ? checkerA : checkerB;
      ctx.fillRect(x, y, w, h);
    }
  }
  ctx.restore();

  // 预计算每一列/行的设备像素边界，保证相邻格子无缝且最后一行/列贴合图层边缘
  const edgeScaleX = viewScale * dpr;
  const xs = new Array<number>(grid.cols + 1);
  for (let c = 0; c <= grid.cols; c++) {
    const xi = Math.min(item.width, c * grid.step);
    xs[c] = Math.min(right, Math.max(left, left + Math.round(xi * edgeScaleX)));
  }
  const ys = new Array<number>(grid.rows + 1);
  for (let r = 0; r <= grid.rows; r++) {
    const yi = Math.min(item.height, r * grid.step);
    ys[r] = Math.min(bottom, Math.max(top, top + Math.round(yi * edgeScaleX)));
  }
  xs[grid.cols] = right;
  ys[grid.rows] = bottom;

  const styles = buildFillStyles(grid.palette, sourceAlphaScale(item, config));

  for (let row = 0; row < grid.rows; row++) {
    const y0 = ys[row];
    const y1 = ys[row + 1];
    const h = y1 - y0;
    if (h <= 0) continue;
    const rowOffset = row * grid.cols;
    for (let col = 0; col < grid.cols; col++) {
      const label = grid.labels[rowOffset + col];
      if (label < 0) continue;
      const style = styles[label];
      if (!style) continue;
      const x0 = xs[col];
      const w = xs[col + 1] - x0;
      if (w <= 0) continue;
      ctx.fillStyle = style;
      ctx.fillRect(x0, y0, w, h);
    }
  }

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

  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布，像素图渲染失败。');

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);

  const xs = new Array<number>(grid.cols + 1);
  for (let c = 0; c <= grid.cols; c++) {
    const xi = Math.min(item.width, c * grid.step);
    xs[c] = Math.min(pixelWidth, Math.max(0, Math.round(xi * scale)));
  }
  xs[grid.cols] = pixelWidth;

  const ys = new Array<number>(grid.rows + 1);
  for (let r = 0; r <= grid.rows; r++) {
    const yi = Math.min(item.height, r * grid.step);
    ys[r] = Math.min(pixelHeight, Math.max(0, Math.round(yi * scale)));
  }
  ys[grid.rows] = pixelHeight;

  const styles = buildFillStyles(grid.palette, sourceAlphaScale(item, config));

  for (let row = 0; row < grid.rows; row++) {
    const y0 = ys[row];
    const h = ys[row + 1] - y0;
    if (h <= 0) continue;
    const rowOffset = row * grid.cols;
    for (let col = 0; col < grid.cols; col++) {
      const label = grid.labels[rowOffset + col];
      if (label < 0) continue;
      const style = styles[label];
      if (!style) continue;
      const x0 = xs[col];
      const w = xs[col + 1] - x0;
      if (w <= 0) continue;
      ctx.fillStyle = style;
      ctx.fillRect(x0, y0, w, h);
    }
  }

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
