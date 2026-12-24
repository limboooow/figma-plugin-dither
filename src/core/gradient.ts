import type { GradientData, GradientStopData, RGBA } from '../shared/types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function cloneColor(color: RGBA): RGBA {
  return { r: color.r, g: color.g, b: color.b, a: color.a };
}

function lerpColor(a: RGBA, b: RGBA, u: number): RGBA {
  return {
    r: a.r + (b.r - a.r) * u,
    g: a.g + (b.g - a.g) * u,
    b: a.b + (b.b - a.b) * u,
    a: a.a + (b.a - a.a) * u,
  };
}

/**
 * 评估归一化图层坐标 (u, v) ∈ [0, 1] 处的渐变位置 t。
 * Figma gradientTransform [[a, c, tx], [b, d, ty]] 将图层坐标映射到渐变空间：
 *   gx = a*u + c*v + tx
 *   gy = b*u + d*v + ty
 */
export function evaluateGradientT(gradient: GradientData, u: number, v: number): number {
  const [[a, c, tx], [b, d, ty]] = gradient.transform;
  const gx = a * u + c * v + tx;
  const gy = b * u + d * v + ty;
  switch (gradient.type) {
    case 'GRADIENT_LINEAR':
      return clamp01(gx);
    case 'GRADIENT_RADIAL':
      return clamp01(Math.hypot((gx - 0.5) * 2, (gy - 0.5) * 2));
    case 'GRADIENT_ANGULAR':
      return ((Math.atan2(gy - 0.5, gx - 0.5) / (2 * Math.PI)) + 1) % 1;
    case 'GRADIENT_DIAMOND':
      return clamp01((Math.abs(gx - 0.5) + Math.abs(gy - 0.5)) * 2);
    default:
      throw new Error(`不支持的渐变类型：${String((gradient as GradientData).type)}`);
  }
}

/** 按 position 升序稳定排序，相同位置保持原始顺序 */
export function sortStopsByPosition(stops: GradientStopData[]): GradientStopData[] {
  return stops
    .map((stop, index) => ({ stop, index }))
    .sort((a, b) => a.stop.position - b.stop.position || a.index - b.index)
    .map(entry => entry.stop);
}

export interface GradientSample {
  /** 排序后色标数组中左端色标的索引 */
  indexA: number;
  /** 排序后色标数组中右端色标的索引（端点处与 indexA 相同） */
  indexB: number;
  /** 0..1 的混合比例（A + (B - A) * u） */
  u: number;
  /** 插值后的不透明度 */
  alpha: number;
  colorA: RGBA;
  colorB: RGBA;
  interpolated: RGBA;
}

/** 对已按 position 升序排序的色标采样，O(log n) 可接受但直接线性扫描即可 */
export function sampleSortedGradientStops(sorted: GradientStopData[], t: number): GradientSample {
  const n = sorted.length;
  if (n === 0) throw new Error('渐变没有可用的色标。');
  let i = 0;
  while (i + 1 < n && sorted[i + 1].position <= t) i++;
  const a = sorted[i];
  if (t < a.position || i + 1 >= n) {
    const colorA = cloneColor(a.color);
    return {
      indexA: i,
      indexB: i,
      u: 0,
      alpha: colorA.a,
      colorA,
      colorB: cloneColor(a.color),
      interpolated: cloneColor(a.color),
    };
  }
  const b = sorted[i + 1];
  const span = b.position - a.position;
  const u = span > 0 ? clamp01((t - a.position) / span) : 0;
  const interpolated = lerpColor(a.color, b.color, u);
  return {
    indexA: i,
    indexB: i + 1,
    u,
    alpha: interpolated.a,
    colorA: cloneColor(a.color),
    colorB: cloneColor(b.color),
    interpolated,
  };
}

/**
 * 对任意顺序的色标采样：先按 position 升序排序，
 * 返回的 indexA / indexB 为排序后数组中的索引。
 */
export function sampleGradientStops(stops: GradientStopData[], t: number): GradientSample {
  if (!stops || stops.length === 0) throw new Error('渐变没有可用的色标。');
  return sampleSortedGradientStops(sortStopsByPosition(stops), t);
}
