import { MAX_SPACING, MIN_SPACING, VECTOR_CELL_LIMIT } from '../shared/constants';
import { hexToRgb } from '../shared/color';
import type { DitherConfig, GradientData, RGBA, SolidData } from '../shared/types';
import { createOrderedThreshold } from './algorithms';
import { evaluateGradientT, sampleSortedGradientStops, sortStopsByPosition } from './gradient';

export interface DitherGrid {
  cols: number;
  rows: number;
  step: number;
  width: number;
  height: number;
  palette: RGBA[];
  /** 行优先（row 0 为顶部），-1 表示透明 */
  labels: Int16Array;
}

export interface SpacingRange {
  minStep: number;
  maxStep: number;
  cells: number;
  limit: number;
  exceedsLimit: boolean;
}

export interface GenerateDitherGridParams {
  width: number;
  height: number;
  config: DitherConfig;
  gradient?: GradientData;
  /** solid 模式双色来源；当前色调参数以 config.colorA/colorB/opacity* 为准 */
  solid?: SolidData;
  stepOverride?: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 与 Old Dither 一致：处理浮点误差（1e-9） */
export function cellCount(span: number, step: number): number {
  if (!(span > 0) || !(step > 0)) return 0;
  const ratio = span / step;
  const whole = Math.round(ratio);
  return whole > 0 && Math.abs(ratio - whole) < 1e-9 ? whole : Math.ceil(ratio);
}

/**
 * 计算在 VECTOR_CELL_LIMIT 限制下允许的格距范围（纯整数格距）。
 * minStep 为满足格数 ≤ limit 的最小正整数（>= MIN_SPACING）；maxStep 为 MAX_SPACING。
 */
export function computeSpacingRange(
  width: number,
  height: number,
  step: number,
  limit: number = VECTOR_CELL_LIMIT,
): SpacingRange {
  const count = (s: number): number => cellCount(width, s) * cellCount(height, s);
  const maxStep = MAX_SPACING;
  const requested = step > 0 && Number.isFinite(step) ? count(step) : 0;
  if (!(width > 0) || !(height > 0)) {
    return { minStep: MIN_SPACING, maxStep, cells: 0, limit, exceedsLimit: false };
  }
  if (count(maxStep) > limit) {
    return { minStep: maxStep, maxStep, cells: requested, limit, exceedsLimit: true };
  }
  let minStep = MIN_SPACING;
  if (count(minStep) > limit) {
    // 整数二分：low 始终超限，high 始终不超限，最终 high 即最小合法整数格距
    let low = MIN_SPACING;
    let high = maxStep;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (count(mid) > limit) low = mid;
      else high = mid;
    }
    minStep = high;
  }
  return { minStep, maxStep, cells: requested, limit, exceedsLimit: requested > limit };
}

function cellCenterUV(
  x: number,
  y: number,
  step: number,
  width: number,
  height: number,
): [number, number] {
  const x0 = x * step;
  const x1 = Math.min(width, x0 + step);
  const y0 = y * step;
  const y1 = Math.min(height, y0 + step);
  return [((x0 + x1) / 2) / width, ((y0 + y1) / 2) / height];
}

/** 确定性 0..1 哈希，用于 Atkinson 的微小抖动 */
function hash01(x: number, y: number, seed: number): number {
  let h = Math.imul((x | 0) + 0x9e3779b9, 0x85ebca6b);
  h ^= Math.imul((y | 0) + 0x7f4a7c15, 0xc2b2ae35);
  h ^= Math.imul(((seed | 0) + 0x165667b1) | 0, 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Atkinson 误差扩散：按行扫描，误差 1/8 分配给 6 个邻居
 * (x+1,y), (x+2,y), (x-1,y+1), (x,y+1), (x+1,y+1), (x,y+2)，丢弃剩余 2/8。
 */
function atkinsonDiffuse(
  cols: number,
  rows: number,
  targetAt: (x: number, y: number) => number,
): Uint8Array {
  const total = cols * rows;
  const buf = new Float64Array(total);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      buf[y * cols + x] = targetAt(x, y);
    }
  }
  const out = new Uint8Array(total);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      const v = buf[i];
      const o = v >= 0.5 ? 1 : 0;
      out[i] = o;
      const err = (v - o) / 8;
      if (err === 0) continue;
      if (x + 1 < cols) buf[i + 1] += err;
      if (x + 2 < cols) buf[i + 2] += err;
      if (y + 1 < rows) {
        const below = i + cols;
        if (x - 1 >= 0) buf[below - 1] += err;
        buf[below] += err;
        if (x + 1 < cols) buf[below + 1] += err;
      }
      if (y + 2 < rows) buf[i + 2 * cols] += err;
    }
  }
  return out;
}

/**
 * Atkinson 误差扩散每格丢弃 2/8 的误差，常数目标值下输出密度会偏离目标：
 * 实测 f(x) 在 x ≤ 0.12 时饱和为 0、x ≥ 0.88 时饱和为 1（如 10% 目标几乎全空）。
 * 下表为 [输入目标 x, 实测输出面积占比 f]，用于把期望的 mixRatio 反算为有效目标值，
 * 保证 solid 模式下 B 色面积占比准确。
 */
const ATKINSON_SOLID_TABLE: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0.12, 0],
  [0.14, 0.0451],
  [0.16, 0.0749],
  [0.18, 0.1017],
  [0.2, 0.1311],
  [0.22, 0.1577],
  [0.24, 0.1686],
  [0.26, 0.1961],
  [0.28, 0.2252],
  [0.3, 0.2536],
  [0.32, 0.2812],
  [0.34, 0.308],
  [0.36, 0.3332],
  [0.38, 0.3488],
  [0.4, 0.3778],
  [0.42, 0.4058],
  [0.44, 0.4326],
  [0.46, 0.445],
  [0.48, 0.4729],
  [0.5, 0.5],
  [0.52, 0.5277],
  [0.54, 0.5544],
  [0.56, 0.5679],
  [0.58, 0.594],
  [0.6, 0.6221],
  [0.62, 0.6512],
  [0.64, 0.6667],
  [0.66, 0.6924],
  [0.68, 0.7186],
  [0.7, 0.747],
  [0.72, 0.7746],
  [0.74, 0.8041],
  [0.76, 0.8314],
  [0.78, 0.8418],
  [0.8, 0.8688],
  [0.82, 0.8982],
  [0.84, 0.9254],
  [0.86, 0.9542],
  [0.88, 1],
  [1, 1],
];

function compensateAtkinsonRatio(ratio: number): number {
  if (ratio <= 0) return 0;
  if (ratio >= 1) return 1;
  for (let i = 1; i < ATKINSON_SOLID_TABLE.length; i++) {
    const [x1, f1] = ATKINSON_SOLID_TABLE[i];
    if (ratio <= f1) {
      const [x0, f0] = ATKINSON_SOLID_TABLE[i - 1];
      if (f1 <= f0) return x0;
      const t = (ratio - f0) / (f1 - f0);
      return x0 + (x1 - x0) * t;
    }
  }
  return 1;
}

function generateSolidGrid(
  width: number,
  height: number,
  config: DitherConfig,
  cols: number,
  rows: number,
  step: number,
  labels: Int16Array,
): DitherGrid {
  const rgbA = hexToRgb(config.colorA);
  const rgbB = hexToRgb(config.colorB);
  const palette: RGBA[] = [
    { r: rgbA.r, g: rgbA.g, b: rgbA.b, a: clamp01(config.opacityA / 100) },
    { r: rgbB.r, g: rgbB.g, b: rgbB.b, a: clamp01(config.opacityB / 100) },
  ];
  const ratio = clamp01(config.mixRatio / 100);

  if (config.algorithm === 'atkinson') {
    // 目标值为常数的 1D 序列，按行扫描并加微小确定性抖动打破首行全平；
    // 先经密度补偿，抵消 Atkinson 丢弃误差带来的面积占比偏差
    const effective = compensateAtkinsonRatio(ratio);
    const out = atkinsonDiffuse(cols, rows, (x, y) =>
      clamp01(effective + (hash01(x, y, config.seed) - 0.5) * 0.02),
    );
    for (let i = 0; i < out.length; i++) labels[i] = out[i] ? 1 : 0;
  } else {
    const thresholds = createOrderedThreshold(config.algorithm, config.seed);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const [alphaThreshold] = thresholds(x, y);
        // alphaThreshold < ratio ? 1(B) : 0(A)
        labels[y * cols + x] = alphaThreshold < ratio ? 1 : 0;
      }
    }
  }

  return { cols, rows, step, width, height, palette, labels };
}

function generateGradientGrid(
  width: number,
  height: number,
  config: DitherConfig,
  gradient: GradientData | undefined,
  cols: number,
  rows: number,
  step: number,
  labels: Int16Array,
): DitherGrid {
  if (!gradient) throw new Error('缺少渐变数据，无法生成渐变点阵。');
  if (!gradient.stops || gradient.stops.length === 0) throw new Error('渐变没有可用的色标。');

  const sortedStops = sortStopsByPosition(gradient.stops);
  // 与 Old Dither 一致：矢量导出色标保留纯 RGB（不透明），
  // 透明度通过 alphaThreshold 决定是否留空 -1 实现，整体透明度由图层 opacity 控制。
  const palette: RGBA[] = sortedStops.map(stop => ({
    r: clamp01(stop.color.r),
    g: clamp01(stop.color.g),
    b: clamp01(stop.color.b),
    a: 1,
  }));
  const total = cols * rows;

  if (config.algorithm === 'atkinson') {
    const targetAlpha = new Float64Array(total);
    const targetR = new Float64Array(total);
    const targetG = new Float64Array(total);
    const targetB = new Float64Array(total);
    const idxA = new Int16Array(total);
    const idxB = new Int16Array(total);

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const [u, v] = cellCenterUV(x, y, step, width, height);
        const t = evaluateGradientT(gradient, u, v);
        const s = sampleSortedGradientStops(sortedStops, t);
        targetAlpha[i] = clamp01(s.alpha);
        // 对颜色混合比例做与 solid 相同的 Atkinson 密度补偿，
        // 避免渐变两端出现约 12% 的色阶硬截断
        const a = s.indexA;
        const b = s.indexB;
        const mix = a === b ? 0 : compensateAtkinsonRatio(s.u);
        const ca = palette[a];
        const cb = palette[b];
        targetR[i] = ca.r + (cb.r - ca.r) * mix;
        targetG[i] = ca.g + (cb.g - ca.g) * mix;
        targetB[i] = ca.b + (cb.b - ca.b) * mix;
        idxA[i] = a;
        idxB[i] = b;
      }
    }

    // 1) 先对 alpha 做扩散决定是否留空（同样补偿覆盖率偏差）
    const keep = atkinsonDiffuse(cols, rows, (x, y) =>
      compensateAtkinsonRatio(clamp01(targetAlpha[y * cols + x])),
    );

    // 2) 对非空格子在相邻两色标之间做 RGB 误差扩散（只使用渐变色标颜色）
    const errR = new Float64Array(total);
    const errG = new Float64Array(total);
    const errB = new Float64Array(total);

    const pushError = (x: number, y: number, i: number, er: number, eg: number, eb: number) => {
      if (x + 1 < cols) {
        errR[i + 1] += er;
        errG[i + 1] += eg;
        errB[i + 1] += eb;
      }
      if (x + 2 < cols) {
        errR[i + 2] += er;
        errG[i + 2] += eg;
        errB[i + 2] += eb;
      }
      if (y + 1 < rows) {
        const below = i + cols;
        if (x - 1 >= 0) {
          errR[below - 1] += er;
          errG[below - 1] += eg;
          errB[below - 1] += eb;
        }
        errR[below] += er;
        errG[below] += eg;
        errB[below] += eb;
        if (x + 1 < cols) {
          errR[below + 1] += er;
          errG[below + 1] += eg;
          errB[below + 1] += eb;
        }
      }
      if (y + 2 < rows) {
        const twoBelow = i + 2 * cols;
        errR[twoBelow] += er;
        errG[twoBelow] += eg;
        errB[twoBelow] += eb;
      }
    };

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (!keep[i]) continue;
        const tr = targetR[i] + errR[i];
        const tg = targetG[i] + errG[i];
        const tb = targetB[i] + errB[i];
        const a = idxA[i];
        const b = idxB[i];
        let label: number;
        let chosen: RGBA;
        if (a === b) {
          label = a;
          chosen = palette[a];
        } else {
          const ca = palette[a];
          const cb = palette[b];
          const dr = cb.r - ca.r;
          const dg = cb.g - ca.g;
          const db = cb.b - ca.b;
          const len2 = dr * dr + dg * dg + db * db;
          let ue = 0;
          if (len2 > 1e-12) {
            ue = clamp01(((tr - ca.r) * dr + (tg - ca.g) * dg + (tb - ca.b) * db) / len2);
          }
          if (ue >= 0.5) {
            label = b;
            chosen = cb;
          } else {
            label = a;
            chosen = ca;
          }
        }
        labels[i] = label;
        const er = (tr - chosen.r) / 8;
        const eg = (tg - chosen.g) / 8;
        const eb = (tb - chosen.b) / 8;
        pushError(x, y, i, er, eg, eb);
      }
    }
  } else {
    const thresholds = createOrderedThreshold(config.algorithm, config.seed);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const [u, v] = cellCenterUV(x, y, step, width, height);
        const t = evaluateGradientT(gradient, u, v);
        const s = sampleSortedGradientStops(sortedStops, t);
        const alpha = clamp01(s.alpha);
        const [alphaThreshold] = thresholds(x, y);
        // 与 Old Dither 的 gradientKey 一致：用 alpha 做覆盖率抖动，输出纯 RGB 色标索引
        if (alpha <= 0 || alphaThreshold >= alpha) {
          labels[i] = -1;
          continue;
        }
        labels[i] = alphaThreshold < alpha * s.u ? s.indexB : s.indexA;
      }
    }
  }

  return { cols, rows, step, width, height, palette, labels };
}

export function generateDitherGrid(params: GenerateDitherGridParams): DitherGrid {
  const { width, height, config, gradient, stepOverride } = params;
  if (!(width > 0) || !(height > 0)) throw new Error('图层尺寸无效，无法生成点阵。');
  const step = stepOverride !== undefined ? stepOverride : config.size;
  if (!(step > 0) || !Number.isFinite(step)) throw new Error('格距必须为大于 0 的数值。');

  const cols = cellCount(width, step);
  const rows = cellCount(height, step);
  if (cols <= 0 || rows <= 0) throw new Error('网格为空。');
  const total = cols * rows;
  if (total > VECTOR_CELL_LIMIT) {
    throw new Error(`网格超过 ${VECTOR_CELL_LIMIT} 格限制（当前 ${total} 格），请增大格距。`);
  }

  const labels = new Int16Array(total);
  labels.fill(-1);

  if (config.mode === 'solid') {
    return generateSolidGrid(width, height, config, cols, rows, step, labels);
  }
  return generateGradientGrid(width, height, config, gradient, cols, rows, step, labels);
}
