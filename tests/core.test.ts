import { describe, expect, it } from 'vitest';
import { bayerRank, createOrderedThreshold } from '../src/core/algorithms';
import { evaluateGradientT, sampleGradientStops, sortStopsByPosition } from '../src/core/gradient';
import { cellCount, computeSpacingRange, generateDitherGrid, type DitherGrid } from '../src/core/dither';
import { extractUnmergedRects, traceMergedPathsByColor } from '../src/core/contour';
import { hexToRgb, nearbyPair, rgbToHex } from '../src/shared/color';
import {
  DEFAULT_CONFIG,
  MAX_SPACING,
  MIN_SPACING,
  normalizeSpacing,
  PLUGIN_DATA_KEY,
  VECTOR_CELL_LIMIT,
} from '../src/shared/constants';
import {
  CURATED_GRADIENT_PALETTES,
  generateHarmoniousGradientStops,
  generateOklchGradientStops,
  gradientSignature,
  isInSrgbGamut,
  linearToSrgb,
  oklabToLinearSrgb,
  oklchToOklab,
  oklchToSafeSrgb,
  srgbToOklch,
  stopsFromHex,
} from '../src/core/palette';
import {
  DEFAULT_LOCALE,
  formatLayerName,
  getLayerPrefix,
  getMessages,
  LOCALE_STORAGE_KEY,
  MESSAGES,
} from '../src/shared/i18n';
import type {
  DitherAlgorithm,
  DitherConfig,
  GradientData,
  GradientKind,
  RGBA,
} from '../src/shared/types';

const IDENTITY: [[number, number, number], [number, number, number]] = [
  [1, 0, 0],
  [0, 1, 0],
];

function color(r: number, g: number, b: number, a = 1): RGBA {
  return { r, g, b, a };
}

function makeGradient(
  type: GradientKind,
  stops: GradientData['stops'],
  transform = IDENTITY,
): GradientData {
  return { type, transform, stops, opacity: 1 };
}

function config(overrides: Partial<DitherConfig>): DitherConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

function makeGrid(
  width: number,
  height: number,
  step: number,
  palette: RGBA[],
  labels: number[],
): DitherGrid {
  const cols = cellCount(width, step);
  const rows = cellCount(height, step);
  const arr = new Int16Array(cols * rows);
  arr.set(labels);
  return { cols, rows, step, width, height, palette, labels: arr };
}

const ALL_ALGORITHMS: DitherAlgorithm[] = ['bayer8', 'bayer4', 'blueNoise', 'random', 'atkinson'];

describe('shared constants & color', () => {
  it('导出的常量符合规格', () => {
    expect(VECTOR_CELL_LIMIT).toBe(50000);
    expect(MIN_SPACING).toBe(1);
    expect(MAX_SPACING).toBe(1000);
    expect(PLUGIN_DATA_KEY.length).toBeGreaterThan(0);
    expect(DEFAULT_CONFIG.mode).toBe('gradient');
    expect(DEFAULT_CONFIG.algorithm).toBe('bayer8');
    expect(DEFAULT_CONFIG.merge).toBe(true);
    expect(DEFAULT_CONFIG.hideOriginal).toBe(true);
    expect(DEFAULT_CONFIG.size).toBe(4);
    expect(DEFAULT_CONFIG.seed).toBe(1);
  });

  it('rgbToHex / hexToRgb 互转', () => {
    expect(rgbToHex(1, 0, 0)).toBe('#FF0000');
    expect(rgbToHex(0, 1, 0)).toBe('#00FF00');
    expect(rgbToHex(0, 0, 1)).toBe('#0000FF');
    expect(rgbToHex(0, 0, 0)).toBe('#000000');
    expect(rgbToHex(1, 1, 1)).toBe('#FFFFFF');
    expect(rgbToHex(0.5, 0.5, 0.5)).toBe('#808080');
    const rgb = hexToRgb('#FF8000');
    expect(rgb.r).toBe(1);
    expect(rgb.g).toBeCloseTo(128 / 255, 10);
    expect(rgb.b).toBe(0);
    expect(rgbToHex(hexToRgb('#123456').r, hexToRgb('#123456').g, hexToRgb('#123456').b)).toBe(
      '#123456',
    );
    expect(() => hexToRgb('nope')).toThrow();
  });

  it('nearbyPair 参考 Old Dither 逻辑', () => {
    const mid = nearbyPair(color(0.5, 0.5, 0.5, 1));
    expect(mid.colorA).toBe('#575757'); // 0.34 * 255 = 86.7 -> 87
    expect(mid.colorB).toBe('#A8A8A8'); // 0.66 * 255 = 168.3 -> 168
    expect(mid.mixRatio).toBe(50);

    const black = nearbyPair(color(0, 0, 0, 1));
    expect(black.colorA).toBe('#000000');
    expect(black.colorB).toBe('#0A0000'); // 0.04 * 255 = 10.2 -> 10
    expect(black.mixRatio).toBe(50);

    const white = nearbyPair(color(1, 1, 1, 1));
    expect(white.colorA).toBe('#FFFFFF');
    expect(white.colorB).toBe('#F5FFFF'); // r 通道偏移到 0.96
    expect(white.mixRatio).toBe(50);
  });
});

describe('algorithms: bayer', () => {
  it('bayer8 覆盖 0..63 且无重复', () => {
    const values = new Set<number>();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const rank = bayerRank(x, y, 8);
        expect(Number.isInteger(rank)).toBe(true);
        expect(rank).toBeGreaterThanOrEqual(0);
        expect(rank).toBeLessThan(64);
        values.add(rank);
      }
    }
    expect(values.size).toBe(64);
  });

  it('bayer4 覆盖 0..15 且无重复', () => {
    const values = new Set<number>();
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const rank = bayerRank(x, y, 4);
        expect(Number.isInteger(rank)).toBe(true);
        expect(rank).toBeGreaterThanOrEqual(0);
        expect(rank).toBeLessThan(16);
        values.add(rank);
      }
    }
    expect(values.size).toBe(16);
  });

  it('bayer4 与标准矩阵一致', () => {
    const expected = [
      [0, 8, 2, 10],
      [12, 4, 14, 6],
      [3, 11, 1, 9],
      [15, 7, 13, 5],
    ];
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        expect(bayerRank(x, y, 4)).toBe(expected[y][x]);
      }
    }
  });

  it('createOrderedThreshold(bayer8/bayer4) 阈值覆盖 (0,1) 且无重复', () => {
    for (const [algorithm, n] of [
      ['bayer8', 8],
      ['bayer4', 4],
    ] as const) {
      const fn = createOrderedThreshold(algorithm, 1);
      const alphas = new Set<number>();
      const colors = new Set<number>();
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const [alpha, col] = fn(x, y);
          expect(alpha).toBeGreaterThan(0);
          expect(alpha).toBeLessThan(1);
          expect(col).toBeGreaterThan(0);
          expect(col).toBeLessThan(1);
          alphas.add(alpha);
          colors.add(col);
        }
      }
      expect(alphas.size).toBe(n * n);
      expect(colors.size).toBe(n * n);
      // 与公式一致
      const rank = bayerRank(1, 2, n);
      const levels = n * n;
      const [a, c] = fn(1, 2);
      expect(a).toBeCloseTo((rank + 0.5) / levels, 12);
      expect(c).toBeCloseTo(
        (((2 * rank) % levels) + Math.floor((2 * rank) / levels) + 0.5) / levels,
        12,
      );
    }
  });

  it('bayer8 在 50% 覆盖率下保持棋盘格中间调', () => {
    const fn = createOrderedThreshold('bayer8', 1);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const [alpha] = fn(x, y);
        expect(alpha < 0.5).toBe((x + y) % 2 === 0);
      }
    }
  });
});

describe('algorithms: random', () => {
  it('Park-Miller LCG 输出 (0,1) 且可复现', () => {
    const fn1 = createOrderedThreshold('random', 1);
    const fn2 = createOrderedThreshold('random', 1);
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 10; x++) {
        const [a1, c1] = fn1(x, y);
        const [a2, c2] = fn2(x, y);
        expect(a1).toBe(a2);
        expect(c1).toBe(c2);
        expect(a1).toBeGreaterThan(0);
        expect(a1).toBeLessThan(1);
        expect(c1).toBeGreaterThan(0);
        expect(c1).toBeLessThan(1);
      }
    }
    const fn3 = createOrderedThreshold('random', 2);
    expect(fn3(0, 0)[0]).not.toBe(createOrderedThreshold('random', 1)(0, 0)[0]);
  });

  it('种子归一化到 [1, 2147483646]', () => {
    for (const seed of [0, -5, 2147483647, 1e12, 1]) {
      const [a] = createOrderedThreshold('random', seed)(0, 0);
      expect(Number.isFinite(a)).toBe(true);
      expect(a).toBeGreaterThan(0);
      expect(a).toBeLessThan(1);
    }
    // 0 与 2147483646 归一化后状态相同
    expect(createOrderedThreshold('random', 0)(0, 0)).toEqual(
      createOrderedThreshold('random', 2147483646)(0, 0),
    );
  });
});

describe('algorithms: blueNoise', () => {
  it('阈值覆盖 (0,1) 且平铺周期一致', () => {
    const fn = createOrderedThreshold('blueNoise', 1);
    const alphas = new Set<number>();
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const [alpha, col] = fn(x, y);
        expect(alpha).toBeGreaterThan(0);
        expect(alpha).toBeLessThan(1);
        expect(col).toBeGreaterThan(0);
        expect(col).toBeLessThan(1);
        alphas.add(alpha);
        // 32×32 周期平铺
        expect(fn(x + 32, y)).toEqual([alpha, col]);
        expect(fn(x, y + 32)).toEqual([alpha, col]);
        expect(fn(x - 32, y - 32)).toEqual([alpha, col]);
      }
    }
    // 32×32 每格 rank 唯一
    expect(alphas.size).toBe(32 * 32);
  });

  it('colorThreshold 使用 (x+7, y+11) 偏移查表，与 alpha 去相关', () => {
    const fn = createOrderedThreshold('blueNoise', 1);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const [alpha, col] = fn(x, y);
        expect(col).toBe(fn(x + 7, y + 11)[0]);
        expect(col).not.toBe(alpha);
      }
    }
  });

  it('确定性与覆盖率均匀', () => {
    const a = createOrderedThreshold('blueNoise', 1);
    const b = createOrderedThreshold('blueNoise', 999);
    let belowHalf = 0;
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        expect(a(x, y)).toEqual(b(x, y));
        if (a(x, y)[0] < 0.5) belowHalf++;
      }
    }
    expect(belowHalf).toBe(512);
  });
});

describe('gradient: evaluateGradientT', () => {
  const stops = [
    { position: 0, color: color(0, 0, 0) },
    { position: 1, color: color(1, 1, 1) },
  ];

  it('GRADIENT_LINEAR', () => {
    const g = makeGradient('GRADIENT_LINEAR', stops);
    expect(evaluateGradientT(g, 0, 0)).toBe(0);
    expect(evaluateGradientT(g, 0.25, 0.7)).toBeCloseTo(0.25, 12);
    expect(evaluateGradientT(g, 1, 0.3)).toBe(1);
    // 带平移与缩放的 transform：gx = 2u - 0.5，越界 clamp
    const shifted = makeGradient('GRADIENT_LINEAR', stops, [
      [2, 0, -0.5],
      [0, 1, 0],
    ]);
    expect(evaluateGradientT(shifted, 0.1, 0)).toBe(0);
    expect(evaluateGradientT(shifted, 0.5, 0)).toBeCloseTo(0.5, 12);
    expect(evaluateGradientT(shifted, 0.9, 0)).toBe(1);
    // 旋转/转置：gx = v
    const transposed = makeGradient('GRADIENT_LINEAR', stops, [
      [0, 1, 0],
      [-1, 0, 1],
    ]);
    expect(evaluateGradientT(transposed, 0.2, 0.75)).toBeCloseTo(0.75, 12);
  });

  it('GRADIENT_RADIAL', () => {
    const g = makeGradient('GRADIENT_RADIAL', stops);
    expect(evaluateGradientT(g, 0.5, 0.5)).toBe(0);
    expect(evaluateGradientT(g, 1, 0.5)).toBeCloseTo(1, 12);
    expect(evaluateGradientT(g, 0.5, 0.25)).toBeCloseTo(0.5, 12);
    expect(evaluateGradientT(g, 0.75, 0.75)).toBeCloseTo(Math.SQRT1_2, 12);
    // 角落超界 clamp 到 1
    expect(evaluateGradientT(g, 0, 0)).toBe(1);
  });

  it('GRADIENT_ANGULAR', () => {
    const g = makeGradient('GRADIENT_ANGULAR', stops);
    expect(evaluateGradientT(g, 0.75, 0.5)).toBeCloseTo(0, 12);
    expect(evaluateGradientT(g, 0.5, 0.75)).toBeCloseTo(0.25, 12);
    expect(evaluateGradientT(g, 0.25, 0.5)).toBeCloseTo(0.5, 12);
    expect(evaluateGradientT(g, 0.5, 0.25)).toBeCloseTo(0.75, 12);
    const t = evaluateGradientT(g, 0.3, 0.8);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(t).toBeLessThan(1);
  });

  it('GRADIENT_DIAMOND', () => {
    const g = makeGradient('GRADIENT_DIAMOND', stops);
    expect(evaluateGradientT(g, 0.5, 0.5)).toBe(0);
    expect(evaluateGradientT(g, 1, 0.5)).toBeCloseTo(1, 12);
    expect(evaluateGradientT(g, 0.5, 0.25)).toBeCloseTo(0.5, 12);
    expect(evaluateGradientT(g, 0.6, 0.6)).toBeCloseTo(0.4, 12);
    expect(evaluateGradientT(g, 0, 0)).toBe(1);
  });
});

describe('gradient: sampleGradientStops', () => {
  const unsorted = [
    { position: 1, color: color(1, 1, 1, 1) },
    { position: 0, color: color(0, 0, 0, 0.8) },
  ];

  it('先按 position 排序并返回排序后索引', () => {
    const sorted = sortStopsByPosition(unsorted);
    expect(sorted[0].position).toBe(0);
    expect(sorted[1].position).toBe(1);
    const s = sampleGradientStops(unsorted, 0.5);
    expect(s.indexA).toBe(0);
    expect(s.indexB).toBe(1);
    expect(s.u).toBeCloseTo(0.5, 12);
    expect(s.interpolated.r).toBeCloseTo(0.5, 12);
    expect(s.interpolated.g).toBeCloseTo(0.5, 12);
    expect(s.interpolated.b).toBeCloseTo(0.5, 12);
    expect(s.interpolated.a).toBeCloseTo(0.9, 12);
    expect(s.alpha).toBeCloseTo(0.9, 12);
    expect(s.colorA.r).toBe(0);
    expect(s.colorB.r).toBe(1);
  });

  it('首尾端点与越界 t', () => {
    const first = sampleGradientStops(unsorted, -1);
    expect(first.indexA).toBe(0);
    expect(first.indexB).toBe(0);
    expect(first.u).toBe(0);
    expect(first.alpha).toBeCloseTo(0.8, 12);
    expect(first.interpolated.r).toBe(0);

    const last = sampleGradientStops(unsorted, 2);
    expect(last.indexA).toBe(1);
    expect(last.indexB).toBe(1);
    expect(last.u).toBe(0);
    expect(last.interpolated.r).toBe(1);
    expect(last.alpha).toBe(1);
  });

  it('多段渐变与相同位置色标', () => {
    const stops = [
      { position: 0, color: color(0, 0, 0) },
      { position: 0.5, color: color(1, 0, 0) },
      { position: 1, color: color(1, 0, 0) },
      { position: 1, color: color(0, 0, 1) },
    ];
    const mid = sampleGradientStops(stops, 0.25);
    expect(mid.indexA).toBe(0);
    expect(mid.indexB).toBe(1);
    expect(mid.u).toBeCloseTo(0.5, 12);
    expect(mid.interpolated.r).toBeCloseTo(0.5, 12);

    const atHalf = sampleGradientStops(stops, 0.5);
    expect(atHalf.indexA).toBe(1);
    expect(atHalf.u).toBe(0);
    expect(atHalf.interpolated.r).toBe(1);

    const atOne = sampleGradientStops(stops, 1);
    expect(atOne.indexA).toBe(3);
    expect(atOne.interpolated.b).toBe(1);
  });

  it('空色标抛错', () => {
    expect(() => sampleGradientStops([], 0.5)).toThrow();
  });
});

describe('dither: cellCount & computeSpacingRange', () => {
  it('cellCount 处理浮点误差', () => {
    expect(cellCount(100, 4)).toBe(25);
    expect(cellCount(101, 4)).toBe(26);
    expect(cellCount(10, 0.1)).toBe(100);
    expect(cellCount(100, 3)).toBe(34);
    expect(cellCount(1, 0.3)).toBe(4);
    expect(cellCount(0, 4)).toBe(0);
  });

  it('computeSpacingRange 正常与超限情况', () => {
    const ok = computeSpacingRange(100, 100, 4);
    expect(ok.cells).toBe(625);
    expect(ok.minStep).toBe(1);
    expect(ok.maxStep).toBe(1000);
    expect(ok.limit).toBe(VECTOR_CELL_LIMIT);
    expect(ok.exceedsLimit).toBe(false);

    const big = computeSpacingRange(10000, 10000, 1);
    expect(big.exceedsLimit).toBe(true);
    expect(big.cells).toBe(100000000);
    // minStep 为最小整数：ceil(10000 / 45)^2 = 223^2 = 49729 ≤ 50000，44 则超限
    expect(Number.isInteger(big.minStep)).toBe(true);
    expect(big.minStep).toBe(45);
    expect(cellCount(10000, big.minStep) ** 2).toBeLessThanOrEqual(VECTOR_CELL_LIMIT);
    expect(cellCount(10000, big.minStep - 1) ** 2).toBeGreaterThan(VECTOR_CELL_LIMIT);

    const mid = computeSpacingRange(1000, 1000, 5);
    expect(mid.cells).toBe(40000);
    expect(mid.exceedsLimit).toBe(false);
    expect(Number.isInteger(mid.minStep)).toBe(true);
    expect(mid.minStep).toBe(5);
    expect(cellCount(1000, 4) ** 2).toBeGreaterThan(VECTOR_CELL_LIMIT);

    const impossible = computeSpacingRange(1e9, 1e9, 1000);
    expect(impossible.exceedsLimit).toBe(true);
    expect(impossible.minStep).toBe(1000);

    const empty = computeSpacingRange(0, 100, 4);
    expect(empty.cells).toBe(0);
    expect(empty.exceedsLimit).toBe(false);
  });

  it('computeSpacingRange 的 minStep 始终为满足上限的最小正整数', () => {
    const sizes: Array<[number, number]> = [
      [100, 100],
      [1000, 500],
      [1234, 987],
      [5000, 3000],
      [20000, 8000],
      [333.3, 777.7],
    ];
    for (const [w, h] of sizes) {
      const range = computeSpacingRange(w, h, 1);
      expect(Number.isInteger(range.minStep)).toBe(true);
      expect(range.minStep).toBeGreaterThanOrEqual(MIN_SPACING);
      expect(range.minStep).toBeLessThanOrEqual(MAX_SPACING);
      const cells = (s: number) => cellCount(w, s) * cellCount(h, s);
      expect(cells(range.minStep)).toBeLessThanOrEqual(VECTOR_CELL_LIMIT);
      if (range.minStep > MIN_SPACING) {
        expect(cells(range.minStep - 1)).toBeGreaterThan(VECTOR_CELL_LIMIT);
      }
    }
  });

  it('normalizeSpacing 边界值', () => {
    expect(normalizeSpacing(4)).toBe(4);
    expect(normalizeSpacing(4.4)).toBe(4);
    expect(normalizeSpacing(4.6)).toBe(5);
    expect(normalizeSpacing(0.2)).toBe(MIN_SPACING);
    expect(normalizeSpacing(0.5)).toBe(MIN_SPACING);
    expect(normalizeSpacing(1)).toBe(1);
    expect(normalizeSpacing(999.6)).toBe(MAX_SPACING);
    expect(normalizeSpacing(5000)).toBe(MAX_SPACING);
    expect(normalizeSpacing(0)).toBe(DEFAULT_CONFIG.size);
    expect(normalizeSpacing(-3)).toBe(DEFAULT_CONFIG.size);
    expect(normalizeSpacing(NaN)).toBe(DEFAULT_CONFIG.size);
    expect(normalizeSpacing(Infinity)).toBe(DEFAULT_CONFIG.size);
    expect(normalizeSpacing(-Infinity)).toBe(DEFAULT_CONFIG.size);
    for (const v of [0.3, 1.5, 2.5, 17.2, 250.9, 1001, -1]) {
      expect(Number.isInteger(normalizeSpacing(v))).toBe(true);
    }
  });
});

describe('dither: generateDitherGrid gradient × 全部算法', () => {
  const gradient = makeGradient('GRADIENT_LINEAR', [
    { position: 0, color: color(0, 0, 0, 1) },
    { position: 1, color: color(1, 1, 1, 1) },
  ]);

  it('生成尺寸、调色板与标签范围', () => {
    for (const algorithm of ALL_ALGORITHMS) {
      const grid = generateDitherGrid({
        width: 80,
        height: 16,
        config: config({ mode: 'gradient', algorithm, size: 1, seed: 7 }),
        gradient,
      });
      expect(grid.cols).toBe(80);
      expect(grid.rows).toBe(16);
      expect(grid.step).toBe(1);
      expect(grid.width).toBe(80);
      expect(grid.height).toBe(16);
      expect(grid.palette).toEqual([color(0, 0, 0, 1), color(1, 1, 1, 1)]);
      expect(grid.labels.length).toBe(80 * 16);
      for (const label of grid.labels) {
        expect([-1, 0, 1]).toContain(label);
      }
    }
  });

  it('从左到右由暗到亮，像素颜色中位值递增且包含两种色标', () => {
    for (const algorithm of ALL_ALGORITHMS) {
      const grid = generateDitherGrid({
        width: 80,
        height: 16,
        config: config({ mode: 'gradient', algorithm, size: 1, seed: 3 }),
        gradient,
      });
      const cols = grid.cols;
      const rows = grid.rows;
      let leftOn = 0;
      let leftTotal = 0;
      let rightOn = 0;
      let rightTotal = 0;
      let zero = 0;
      let one = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const label = grid.labels[y * cols + x];
          if (label === 0) zero++;
          if (label === 1) one++;
          if (x < 20) {
            leftTotal++;
            if (label === 1) leftOn++;
          }
          if (x >= 60) {
            rightTotal++;
            if (label === 1) rightOn++;
          }
        }
      }
      expect(zero).toBeGreaterThan(0);
      expect(one).toBeGreaterThan(0);
      expect(rightOn / rightTotal).toBeGreaterThan(leftOn / leftTotal);
    }
  });

  it('alpha 通过阈值抖动控制覆盖率，色标保持不透明纯 RGB', () => {
    const halfAlpha = makeGradient('GRADIENT_LINEAR', [
      { position: 0, color: color(0.2, 0.4, 0.6, 0.5) },
      { position: 1, color: color(0.2, 0.4, 0.6, 0.5) },
    ]);
    const grid = generateDitherGrid({
      width: 16,
      height: 16,
      config: config({ mode: 'gradient', algorithm: 'bayer8', size: 1 }),
      gradient: halfAlpha,
    });
    expect(grid.palette).toEqual([
      color(0.2, 0.4, 0.6, 1),
      color(0.2, 0.4, 0.6, 1),
    ]);
    let kept = 0;
    for (const label of grid.labels) {
      if (label >= 0) kept++;
    }
    expect(kept).toBe(128);
  });

  it('透明渐变端点对应区域留空 -1', () => {
    const fadeIn = makeGradient('GRADIENT_LINEAR', [
      { position: 0, color: color(0, 0, 0, 0) },
      { position: 1, color: color(0, 0, 0, 1) },
    ]);
    const grid = generateDitherGrid({
      width: 80,
      height: 8,
      config: config({ mode: 'gradient', algorithm: 'bayer8', size: 1 }),
      gradient: fadeIn,
    });
    for (let y = 0; y < grid.rows; y++) {
      expect(grid.labels[y * grid.cols]).toBe(-1);
      expect(grid.labels[y * grid.cols + grid.cols - 1]).toBeGreaterThanOrEqual(0);
    }
  });

  it('随机与 Atkinson 算法可复现，随机种子改变结果', () => {
    for (const algorithm of ['random', 'atkinson'] as const) {
      const run = (seed: number) =>
        generateDitherGrid({
          width: 32,
          height: 32,
          config: config({ mode: 'gradient', algorithm, size: 1, seed }),
          gradient,
        });
      const a = run(5);
      const b = run(5);
      expect(Array.from(a.labels)).toEqual(Array.from(b.labels));
      if (algorithm === 'random') {
        const c = run(6);
        expect(Array.from(a.labels)).not.toEqual(Array.from(c.labels));
      }
    }
  });

  it('径向渐变中心暗边缘亮', () => {
    const radial = makeGradient('GRADIENT_RADIAL', [
      { position: 0, color: color(0, 0, 0, 1) },
      { position: 1, color: color(1, 1, 1, 1) },
    ]);
    const grid = generateDitherGrid({
      width: 40,
      height: 40,
      config: config({ mode: 'gradient', algorithm: 'bayer8', size: 1 }),
      gradient: radial,
    });
    let centerOnes = 0;
    let centerTotal = 0;
    let edgeOnes = 0;
    let edgeTotal = 0;
    for (let y = 0; y < grid.rows; y++) {
      for (let x = 0; x < grid.cols; x++) {
        const label = grid.labels[y * grid.cols + x];
        const dist = Math.hypot(x + 0.5 - 20, y + 0.5 - 20);
        if (dist < 8) {
          centerTotal++;
          if (label === 1) centerOnes++;
        } else if (dist > 17) {
          edgeTotal++;
          if (label === 1) edgeOnes++;
        }
      }
    }
    expect(edgeOnes / edgeTotal).toBeGreaterThan(centerOnes / centerTotal + 0.4);
    expect(edgeOnes / edgeTotal).toBeGreaterThan(0.75);
    // 圆盘平均 t 约为半径的 2/3，中心区域应明显偏暗
    expect(centerOnes / centerTotal).toBeLessThan(0.35);
  });

  it('stepOverride 覆盖 config.size', () => {
    const grid = generateDitherGrid({
      width: 100,
      height: 40,
      config: config({ mode: 'gradient', algorithm: 'bayer8', size: 4 }),
      gradient,
      stepOverride: 10,
    });
    expect(grid.cols).toBe(10);
    expect(grid.rows).toBe(4);
    expect(grid.step).toBe(10);
  });

  it('非法输入抛错', () => {
    expect(() =>
      generateDitherGrid({
        width: 1000,
        height: 1000,
        config: config({ mode: 'gradient', algorithm: 'bayer8', size: 1 }),
        gradient,
      }),
    ).toThrow(/50000/);
    expect(() =>
      generateDitherGrid({
        width: 100,
        height: 100,
        config: config({ mode: 'gradient', algorithm: 'bayer8', size: 0 }),
        gradient,
      }),
    ).toThrow();
    expect(() =>
      generateDitherGrid({
        width: 100,
        height: 100,
        config: config({ mode: 'gradient', algorithm: 'bayer8', size: 2 }),
      }),
    ).toThrow();
    expect(() =>
      generateDitherGrid({
        width: 0,
        height: 100,
        config: config({ mode: 'solid' }),
      }),
    ).toThrow();
  });
});

describe('dither: generateDitherGrid solid × 全部算法', () => {
  it('bayer8 在 50% 比例下生成精确棋盘格，调色板带透明度', () => {
    const grid = generateDitherGrid({
      width: 8,
      height: 8,
      config: config({
        mode: 'solid',
        algorithm: 'bayer8',
        size: 1,
        colorA: '#FF0000',
        colorB: '#0000FF',
        opacityA: 100,
        opacityB: 50,
        mixRatio: 50,
      }),
    });
    expect(grid.palette[0].r).toBe(1);
    expect(grid.palette[0].a).toBe(1);
    expect(grid.palette[1].b).toBe(1);
    expect(grid.palette[1].a).toBeCloseTo(0.5, 12);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        expect(grid.labels[y * 8 + x]).toBe((x + y) % 2 === 0 ? 1 : 0);
      }
    }
  });

  it('极端比例 0 与 100 输出纯色', () => {
    for (const algorithm of ALL_ALGORITHMS) {
      const none = generateDitherGrid({
        width: 16,
        height: 16,
        config: config({ mode: 'solid', algorithm, size: 1, mixRatio: 0, seed: 1 }),
      });
      expect(Array.from(none.labels).every(l => l === 0)).toBe(true);
      const all = generateDitherGrid({
        width: 16,
        height: 16,
        config: config({ mode: 'solid', algorithm, size: 1, mixRatio: 100, seed: 1 }),
      });
      expect(Array.from(all.labels).every(l => l === 1)).toBe(true);
    }
  });

  it('30% 混合比例下各算法 B 色占比接近目标', () => {
    for (const algorithm of ALL_ALGORITHMS) {
      const grid = generateDitherGrid({
        width: 64,
        height: 64,
        config: config({ mode: 'solid', algorithm, size: 1, mixRatio: 30, seed: 11 }),
      });
      let ones = 0;
      for (const label of grid.labels) {
        expect([0, 1]).toContain(label);
        if (label === 1) ones++;
      }
      const ratio = ones / grid.labels.length;
      expect(ratio).toBeGreaterThan(0.26);
      expect(ratio).toBeLessThan(0.34);
    }
  });

  it('Atkinson 经过密度补偿后极端比例也接近目标', () => {
    for (const mixRatio of [10, 90]) {
      const grid = generateDitherGrid({
        width: 64,
        height: 64,
        config: config({ mode: 'solid', algorithm: 'atkinson', size: 1, mixRatio, seed: 3 }),
      });
      let ones = 0;
      for (const label of grid.labels) if (label === 1) ones++;
      const ratio = ones / grid.labels.length;
      expect(Math.abs(ratio - mixRatio / 100)).toBeLessThan(0.05);
      expect(ones).toBeGreaterThan(0);
      expect(ones).toBeLessThan(grid.labels.length);
    }
  });

  it('Atkinson 渐变整体亮度守恒且无两端色阶截断', () => {
    const gradient = makeGradient('GRADIENT_LINEAR', [
      { position: 0, color: color(0, 0, 0, 1) },
      { position: 1, color: color(1, 1, 1, 1) },
    ]);
    const grid = generateDitherGrid({
      width: 128,
      height: 64,
      config: config({ mode: 'gradient', algorithm: 'atkinson', size: 1 }),
      gradient,
    });
    let ones = 0;
    for (const label of grid.labels) if (label === 1) ones++;
    expect(ones / grid.labels.length).toBeGreaterThan(0.46);
    expect(ones / grid.labels.length).toBeLessThan(0.54);
    // 靠左端（未到纯黑）仍应出现少量 B 色格点，靠右端（未到纯白）仍应出现少量 A 色格点
    let leftOn = 0;
    let rightOff = 0;
    let count = 0;
    for (let y = 0; y < grid.rows; y++) {
      for (let x = 3; x <= 11; x++) {
        if (grid.labels[y * grid.cols + x] === 1) leftOn++;
        if (grid.labels[y * grid.cols + (grid.cols - 1 - x)] === 0) rightOff++;
      }
      count += 9;
    }
    // 这些列的平均 t 约 2.5%~9.5%，补偿后应有约 3%~10% 的覆盖率而非被截断为 0
    expect(leftOn / count).toBeGreaterThan(0.02);
    expect(leftOn / count).toBeLessThan(0.12);
    expect(rightOff / count).toBeGreaterThan(0.02);
    expect(rightOff / count).toBeLessThan(0.12);
  });

  it('solid 各算法结果可复现且随机种子生效', () => {
    for (const algorithm of ALL_ALGORITHMS) {
      const run = (seed: number) =>
        generateDitherGrid({
          width: 24,
          height: 24,
          config: config({ mode: 'solid', algorithm, size: 1, mixRatio: 45, seed }),
        });
      const a = run(9);
      const b = run(9);
      expect(Array.from(a.labels)).toEqual(Array.from(b.labels));
      if (algorithm === 'random') {
        const c = run(10);
        expect(Array.from(a.labels)).not.toEqual(Array.from(c.labels));
      }
    }
  });

  it('非整除尺寸的末尾格子中心仍在 [0,1] 内', () => {
    const gradient = makeGradient('GRADIENT_LINEAR', [
      { position: 0, color: color(0, 0, 0, 1) },
      { position: 1, color: color(1, 1, 1, 1) },
    ]);
    const grid = generateDitherGrid({
      width: 10,
      height: 10,
      config: config({ mode: 'gradient', algorithm: 'bayer8', size: 4 }),
      gradient,
    });
    expect(grid.cols).toBe(3);
    expect(grid.rows).toBe(3);
    expect(grid.labels.every(l => l === 0 || l === 1)).toBe(true);
  });
});

describe('contour: traceMergedPathsByColor', () => {
  const black = color(0, 0, 0, 1);
  const white = color(1, 1, 1, 1);

  it('单块合并为单个 4 顶点环路', () => {
    const labels = new Array(16).fill(0);
    const grid = makeGrid(40, 40, 10, [black], labels);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].colorIndex).toBe(0);
    expect(layers[0].color).toEqual(black);
    expect(layers[0].loopCount).toBe(1);
    expect(layers[0].svgPathData).toBe('M 0 0 L 40 0 L 40 40 L 0 40 Z');
  });

  it('共线顶点简化：3×1 横向长条只保留 4 个角点', () => {
    const grid = makeGrid(30, 10, 10, [black], [0, 0, 0]);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].svgPathData).toBe('M 0 0 L 30 0 L 30 10 L 0 10 Z');
    expect((layers[0].svgPathData.match(/ L /g) ?? []).length).toBe(3);
  });

  it('L 形多格块：6 个角点且无共线中间点', () => {
    // 3×3 网格，第 0 行 3 格，第 1、2 行仅最左 1 格
    const labels = [
      0, 0, 0,
      0, -1, -1,
      0, -1, -1,
    ];
    const grid = makeGrid(30, 30, 10, [black], labels);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].loopCount).toBe(1);
    const numbers = layers[0].svgPathData.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < numbers.length; i += 2) pts.push([numbers[i], numbers[i + 1]]);
    expect(pts).toHaveLength(6);
    // 坐标应为一个 30×10 横条 + 10×20 竖条围成的 6 边形
    expect(layers[0].svgPathData).toBe('M 0 0 L 30 0 L 30 10 L 10 10 L 10 30 L 0 30 Z');
  });

  it('带镂空洞（ring/donut）的复合路径应产出 2 个 loops', () => {
    const labels = [
      0, 0, 0,
      0, -1, 0,
      0, 0, 0,
    ];
    const grid = makeGrid(30, 30, 10, [black], labels);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].loopCount).toBe(2);
    const path = layers[0].svgPathData;
    expect((path.match(/M /g) ?? []).length).toBe(2);
    expect((path.match(/Z/g) ?? []).length).toBe(2);
    // 每圈 4 个角点：M + 3 个 L + Z，两圈共 6 个 L
    expect((path.match(/ L /g) ?? []).length).toBe(6);
    const loops = path.split(' Z ').map(s => s.trim());
    expect(loops).toHaveLength(2);
    expect(loops[0]).toBe('M 0 0 L 30 0 L 30 30 L 0 30');
    expect(path.endsWith(' Z')).toBe(true);
    // 内孔：坐标限定在 [10, 20]
    const holeNumbers = loops[1].match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    for (const v of holeNumbers) {
      expect(v).toBeGreaterThanOrEqual(10);
      expect(v).toBeLessThanOrEqual(20);
    }
  });

  it('按颜色汇总为单层：同色不相连区域合并到同一 path', () => {
    const labels = [
      0, -1, 1,
      -1, -1, -1,
      -1, 0, -1,
    ];
    const grid = makeGrid(30, 30, 10, [black, white], labels);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(2);

    const layerA = layers.find(l => l.colorIndex === 0)!;
    expect(layerA.loopCount).toBe(2);
    expect((layerA.svgPathData.match(/M /g) ?? []).length).toBe(2);
    expect(layerA.color).toEqual(black);

    const layerB = layers.find(l => l.colorIndex === 1)!;
    expect(layerB.loopCount).toBe(1);
    expect(layerB.svgPathData).toBe('M 20 0 L 30 0 L 30 10 L 20 10 Z');
    expect(layerB.color).toEqual(white);
  });

  it('相同 RGBA 签名的调色板项合并为同一 canonical 层', () => {
    const red = color(1, 0, 0, 1);
    const redAgain = color(1, 0, 0, 1);
    const grid = makeGrid(20, 10, 10, [red, redAgain], [0, 1]);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].colorIndex).toBe(0);
    expect(layers[0].loopCount).toBe(1);
    expect(layers[0].svgPathData).toBe('M 0 0 L 20 0 L 20 10 L 0 10 Z');
  });

  it('坐标截断到 [0, width] / [0, height]（非整除末尾格）', () => {
    const grid = makeGrid(25, 10, 10, [black], [0, 0, 0]);
    const layers = traceMergedPathsByColor(grid);
    expect(layers[0].svgPathData).toBe('M 0 0 L 25 0 L 25 10 L 0 10 Z');
  });

  it('小数坐标保留最多 4 位并去掉尾随零', () => {
    const grid = makeGrid(1, 1, 0.3, [black], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(grid.cols).toBe(4);
    expect(grid.rows).toBe(4);
    const layers = traceMergedPathsByColor(grid);
    expect(layers[0].svgPathData).toBe('M 0 0 L 1 0 L 1 1 L 0 1 Z');

    const partial = makeGrid(1.1, 0.5, 0.25, [black], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(partial.cols).toBe(5);
    expect(partial.rows).toBe(2);
    const partialLayers = traceMergedPathsByColor(partial);
    expect(partialLayers[0].svgPathData).toBe('M 0 0 L 1.1 0 L 1.1 0.5 L 0 0.5 Z');
  });

  it('全透明网格返回空数组', () => {
    const grid = makeGrid(20, 20, 10, [black], [-1, -1, -1, -1]);
    expect(traceMergedPathsByColor(grid)).toEqual([]);
  });

  it('与 generateDitherGrid 集成：50% 棋盘格按颜色汇总为 2 层', () => {
    const grid = generateDitherGrid({
      width: 32,
      height: 32,
      config: config({
        mode: 'solid',
        algorithm: 'bayer8',
        size: 4,
        colorA: '#000000',
        colorB: '#FFFFFF',
        mixRatio: 50,
      }),
    });
    expect(grid.cols).toBe(8);
    expect(grid.rows).toBe(8);
    const layers = traceMergedPathsByColor(grid);
    expect(layers).toHaveLength(2);
    for (const layer of layers) {
      // 棋盘格每格独立（4 连通不连通）
      expect(layer.loopCount).toBe(32);
      expect((layer.svgPathData.match(/M /g) ?? []).length).toBe(32);
      expect((layer.svgPathData.match(/Z/g) ?? []).length).toBe(32);
    }
  });

  it('与 generateDitherGrid 渐变集成：调色板不透明且颜色干净', () => {
    const gradient = makeGradient('GRADIENT_DIAMOND', [
      { position: 0, color: color(1, 0, 0, 1) },
      { position: 1, color: color(0, 0, 1, 1) },
    ]);
    const grid = generateDitherGrid({
      width: 60,
      height: 60,
      config: config({ mode: 'gradient', algorithm: 'blueNoise', size: 3 }),
      gradient,
    });
    const layers = traceMergedPathsByColor(grid);
    expect(layers.length).toBeGreaterThan(0);
    for (const layer of layers) {
      expect(layer.color.a).toBe(1);
      expect(layer.loopCount).toBeGreaterThan(0);
      expect(layer.svgPathData.startsWith('M ')).toBe(true);
      expect(layer.svgPathData.endsWith('Z')).toBe(true);
    }
  });
});

describe('contour: extractUnmergedRects', () => {
  const black = color(0, 0, 0, 1);
  const white = color(1, 1, 1, 1);

  it('逐格输出矩形并按颜色分组', () => {
    const grid = makeGrid(10, 10, 5, [black, white], [0, 1, 0, -1]);
    const layers = extractUnmergedRects(grid);
    expect(layers).toHaveLength(2);
    expect(layers[0].colorIndex).toBe(0);
    expect(layers[0].rects).toEqual([
      { x: 0, y: 0, w: 5, h: 5 },
      { x: 0, y: 5, w: 5, h: 5 },
    ]);
    expect(layers[1].colorIndex).toBe(1);
    expect(layers[1].rects).toEqual([{ x: 5, y: 0, w: 5, h: 5 }]);
  });

  it('末尾部分格尺寸正确且相同颜色签名归并', () => {
    const red = color(1, 0, 0, 1);
    const grid = makeGrid(12, 7, 5, [red, color(1, 0, 0, 1)], [0, 1, 0, 0, -1, 0]);
    expect(grid.cols).toBe(3);
    expect(grid.rows).toBe(2);
    const layers = extractUnmergedRects(grid);
    expect(layers).toHaveLength(1);
    expect(layers[0].rects).toEqual([
      { x: 0, y: 0, w: 5, h: 5 },
      { x: 5, y: 0, w: 5, h: 5 },
      { x: 10, y: 0, w: 2, h: 5 },
      { x: 0, y: 5, w: 5, h: 2 },
      { x: 10, y: 5, w: 2, h: 2 },
    ]);
  });

  it('全透明网格返回空数组', () => {
    const grid = makeGrid(10, 10, 5, [black], [-1, -1, -1, -1]);
    expect(extractUnmergedRects(grid)).toEqual([]);
  });
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectValidStops(stops: Array<{ position: number; color: RGBA }>): void {
  expect(stops.length === 2 || stops.length === 3).toBe(true);
  expect(stops[0].position).toBe(0);
  expect(stops[stops.length - 1].position).toBe(1);
  for (let i = 0; i < stops.length; i++) {
    const { position, color } = stops[i];
    expect(Number.isFinite(position)).toBe(true);
    expect(position).toBeGreaterThanOrEqual(0);
    expect(position).toBeLessThanOrEqual(1);
    if (i > 0) expect(position).toBeGreaterThan(stops[i - 1].position);
    for (const ch of [color.r, color.g, color.b, color.a]) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThanOrEqual(0);
      expect(ch).toBeLessThanOrEqual(1);
    }
    expect(color.a).toBe(1);
  }
}

describe('palette: OKLCH ↔ sRGB 转换', () => {
  it('oklchToOklab / oklabToLinearSrgb / linearToSrgb 数学一致', () => {
    const [L, a, b] = oklchToOklab(0.6, 0.15, 90);
    expect(L).toBeCloseTo(0.6, 12);
    expect(a).toBeCloseTo(0, 12);
    expect(b).toBeCloseTo(0.15, 12);
    // 白色：L=1, C=0 → sRGB 1
    const white = oklabToLinearSrgb(1, 0, 0);
    expect(linearToSrgb(white[0])).toBeCloseTo(1, 5);
    expect(linearToSrgb(white[1])).toBeCloseTo(1, 5);
    expect(linearToSrgb(white[2])).toBeCloseTo(1, 5);
    // 黑色
    const black = oklabToLinearSrgb(0, 0, 0);
    expect(linearToSrgb(black[0])).toBeCloseTo(0, 12);
    // gamma 编码端点
    expect(linearToSrgb(0)).toBe(0);
    expect(linearToSrgb(1)).toBeCloseTo(1, 12);
  });

  it('isInSrgbGamut 严格判定 [0,1]^3 且拒绝 NaN', () => {
    expect(isInSrgbGamut(0, 0.5, 1)).toBe(true);
    expect(isInSrgbGamut(-0.001, 0.5, 0.5)).toBe(false);
    expect(isInSrgbGamut(0.5, 1.001, 0.5)).toBe(false);
    expect(isInSrgbGamut(NaN, 0.5, 0.5)).toBe(false);
    expect(isInSrgbGamut(0.5, Infinity, 0.5)).toBe(false);
  });

  it('oklchToSafeSrgb 随机输入全部严格落入 sRGB 且无 NaN', () => {
    const rng = mulberry32(12345);
    for (let i = 0; i < 500; i++) {
      const l = rng();
      const c = rng() * 0.4;
      const h = rng() * 720 - 180;
      const out = oklchToSafeSrgb(l, c, h);
      expect(Number.isFinite(out.r)).toBe(true);
      expect(Number.isFinite(out.g)).toBe(true);
      expect(Number.isFinite(out.b)).toBe(true);
      expect(out.r).toBeGreaterThanOrEqual(0);
      expect(out.r).toBeLessThanOrEqual(1);
      expect(out.g).toBeGreaterThanOrEqual(0);
      expect(out.g).toBeLessThanOrEqual(1);
      expect(out.b).toBeGreaterThanOrEqual(0);
      expect(out.b).toBeLessThanOrEqual(1);
      expect(out.a).toBe(1);
      // 固定明度（色域裁剪不会改变感知明度）
      expect(srgbToOklch(out.r, out.g, out.b).l).toBeCloseTo(l, 2);
    }
    // 极端输入不产生 NaN
    for (const [l, c, h] of [
      [NaN, 0.1, 30],
      [0.5, NaN, 30],
      [0.5, 0.1, NaN],
      [-1, 5, 400],
      [2, 1, -90],
    ] as const) {
      const out = oklchToSafeSrgb(l, c, h);
      expect(Number.isFinite(out.r) && Number.isFinite(out.g) && Number.isFinite(out.b)).toBe(true);
      expect(isInSrgbGamut(out.r, out.g, out.b)).toBe(true);
    }
  });

  it('oklchToSafeSrgb 超色域时通过收缩彩度而非粗暴 clamp 保色相', () => {
    const out = oklchToSafeSrgb(0.85, 0.4, 265);
    expect(isInSrgbGamut(out.r, out.g, out.b)).toBe(true);
    const lch = srgbToOklch(out.r, out.g, out.b);
    // 色相仍靠近目标蓝色系（265° 附近），彩度被收缩而非归零
    expect(Math.abs(lch.h - 265)).toBeLessThan(8);
    expect(lch.c).toBeGreaterThan(0);
    expect(lch.c).toBeLessThan(0.4);
  });
});

describe('palette: CURATED_GRADIENT_PALETTES', () => {
  it('至少 24 套、每套 2–3 色、position 合法递增且 id 唯一', () => {
    expect(CURATED_GRADIENT_PALETTES.length).toBeGreaterThanOrEqual(24);
    const ids = new Set<string>();
    for (const palette of CURATED_GRADIENT_PALETTES) {
      expect(palette.id.length).toBeGreaterThan(0);
      expect(ids.has(palette.id)).toBe(false);
      ids.add(palette.id);
      expect(palette.stops.length === 2 || palette.stops.length === 3).toBe(true);
      expect(palette.stops[0].position).toBe(0);
      expect(palette.stops[palette.stops.length - 1].position).toBe(1);
      for (let i = 0; i < palette.stops.length; i++) {
        const stop = palette.stops[i];
        expect(stop.hex).toMatch(/^#[0-9A-Fa-f]{6}$/);
        if (i > 0) expect(stop.position).toBeGreaterThan(palette.stops[i - 1].position);
      }
      // 转换为 GradientStopData 后合法
      const stops = stopsFromHex(palette.stops);
      expectValidStops(stops);
    }
  });

  it('每套均通过首尾明度对比检验（OKLCH L 差 ≥ 0.35）', () => {
    for (const palette of CURATED_GRADIENT_PALETTES) {
      const stops = stopsFromHex(palette.stops);
      const first = stops[0].color;
      const last = stops[stops.length - 1].color;
      const l0 = srgbToOklch(first.r, first.g, first.b).l;
      const l1 = srgbToOklch(last.r, last.g, last.b).l;
      expect(Math.abs(l1 - l0)).toBeGreaterThanOrEqual(0.35);
    }
  });
});

describe('palette: generateOklchGradientStops', () => {
  it('连续生成 50 次均合法且明度层次明显', () => {
    const rng = mulberry32(2026);
    for (let i = 0; i < 50; i++) {
      const stops = generateOklchGradientStops(rng);
      expectValidStops(stops);
      const first = stops[0].color;
      const last = stops[stops.length - 1].color;
      const l0 = srgbToOklch(first.r, first.g, first.b).l;
      const l1 = srgbToOklch(last.r, last.g, last.b).l;
      expect(l0).toBeGreaterThanOrEqual(0.2);
      expect(l0).toBeLessThanOrEqual(0.42);
      expect(l1).toBeGreaterThanOrEqual(0.74);
      expect(l1).toBeLessThanOrEqual(0.95);
      expect(l1 - l0).toBeGreaterThanOrEqual(0.34);
      if (stops.length === 3) {
        const mid = stops[1];
        expect(mid.position).toBeGreaterThanOrEqual(0.45);
        expect(mid.position).toBeLessThanOrEqual(0.55);
        const lMid = srgbToOklch(mid.color.r, mid.color.g, mid.color.b).l;
        expect(lMid).toBeGreaterThan(l0 + 0.08);
        expect(lMid).toBeLessThan(l1 - 0.05);
        // 中段保持明显彩度，避免脏灰
        expect(srgbToOklch(mid.color.r, mid.color.g, mid.color.b).c).toBeGreaterThan(0.08);
      }
    }
  });

  it('相同 rng 种子可复现，输出同时覆盖 2 色与 3 色', () => {
    const a = generateOklchGradientStops(mulberry32(77));
    const b = generateOklchGradientStops(mulberry32(77));
    expect(a).toEqual(b);

    const rng = mulberry32(99);
    const counts = new Set<number>();
    for (let i = 0; i < 40; i++) {
      counts.add(generateOklchGradientStops(rng).length);
    }
    expect(counts.has(2)).toBe(true);
    expect(counts.has(3)).toBe(true);
  });
});

describe('palette: generateHarmoniousGradientStops', () => {
  it('默认 mixed 模式 50 次均合法且同时命中所选与算法两种来源', () => {
    const rng = mulberry32(31415);
    const sources = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const result = generateHarmoniousGradientStops({ rng });
      expectValidStops(result.stops);
      expect(result.source === 'curated' || result.source === 'oklch').toBe(true);
      expect(result.signature).toBe(gradientSignature(result.stops));
      sources.add(result.source);
    }
    expect(sources.has('curated')).toBe(true);
    expect(sources.has('oklch')).toBe(true);
  });

  it('prefer 指定来源时稳定返回对应来源', () => {
    const rng = mulberry32(2718);
    for (let i = 0; i < 10; i++) {
      const curated = generateHarmoniousGradientStops({ prefer: 'curated', rng });
      expect(curated.source).toBe('curated');
      const oklch = generateHarmoniousGradientStops({ prefer: 'oklch', rng });
      expect(oklch.source).toBe('oklch');
    }
  });

  it('avoidSignature 防重复生效（curated / oklch / mixed）', () => {
    for (const prefer of ['curated', 'oklch', 'mixed'] as const) {
      const rng = mulberry32(4242);
      let prev: string | undefined;
      for (let i = 0; i < 30; i++) {
        const result = generateHarmoniousGradientStops({ prefer, rng, avoidSignature: prev });
        expectValidStops(result.stops);
        if (prev !== undefined) {
          expect(result.signature).not.toBe(prev);
        }
        prev = result.signature;
      }
    }
  });

  it('rng 恒定导致持续命中 avoidSignature 时最多重抽 5 次后兜底返回', () => {
    const constantRng = () => 0.25;
    const first = generateHarmoniousGradientStops({ prefer: 'curated', rng: constantRng });
    const again = generateHarmoniousGradientStops({
      prefer: 'curated',
      rng: constantRng,
      avoidSignature: first.signature,
    });
    expectValidStops(again.stops);
    expect(again.signature).toBe(first.signature);
  });
});

describe('i18n: 中英双语词典', () => {
  function collectShape(value: unknown, prefix = ''): Record<string, string> {
    const out: Record<string, string> = {};
    if (typeof value === 'function') {
      out[prefix] = 'function';
    } else if (typeof value === 'string') {
      out[prefix] = 'string';
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        Object.assign(out, collectShape(v, prefix ? `${prefix}.${k}` : k));
      }
    }
    return out;
  }

  it('常量与默认值', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(LOCALE_STORAGE_KEY.length).toBeGreaterThan(0);
    expect(MESSAGES.en).toBe(getMessages('en'));
    expect(MESSAGES.zh).toBe(getMessages('zh'));
  });

  it('en 与 zh 键结构完整一致', () => {
    const enShape = collectShape(getMessages('en'));
    const zhShape = collectShape(getMessages('zh'));
    expect(Object.keys(zhShape).sort()).toEqual(Object.keys(enShape).sort());
    for (const key of Object.keys(enShape)) {
      expect(zhShape[key]).toBe(enShape[key]);
    }
    // 关键分组齐全
    for (const key of [
      'tabs.gradient',
      'tabs.solid',
      'output.vector',
      'output.raster',
      'algorithms.bayer8.name',
      'algorithms.bayer4.name',
      'algorithms.blueNoise.name',
      'algorithms.random.name',
      'algorithms.atkinson.name',
      'spacing.label',
      'spacing.range',
      'spacing.exceedsLimit',
      'spacing.useRaster',
      'solid.colorPair',
      'solid.reset',
      'solid.opacity',
      'solid.colorA',
      'solid.colorB',
      'gradient.randomGradient',
      'gradient.fillRandomGradient',
      'gradient.switchToSolid',
      'gradient.switchToGradient',
      'options.merge',
      'options.hideOriginal',
      'footer.refresh',
      'footer.generateVector',
      'footer.generateRaster',
      'footer.batchGenerate',
      'footer.generating',
      'footer.editingExistingResult',
      'footer.layersSelected',
      'footer.previewDownsampled',
      'plugin.layerPrefix',
      'plugin.layerName',
      'plugin.randomGradientApplied',
      'plugin.exceedsCellLimit',
    ]) {
      expect(enShape[key]).toBeDefined();
    }
  });

  it('文案格式符合规格', () => {
    const en = getMessages('en');
    const zh = getMessages('zh');
    expect(en.tabs.gradient).toBe('Gradient');
    expect(zh.tabs.gradient).toBe('渐变转仿色');
    expect(en.tabs.solid).toBe('Solid');
    expect(zh.tabs.solid).toBe('色块转仿色');
    expect(en.output.vector).toBe('Vector');
    expect(zh.output.vector).toBe('矢量');
    expect(en.output.raster).toBe('Raster');
    expect(zh.output.raster).toBe('像素图');
    expect(en.algorithms.bayer8.name).toBe('Bayer 8×8 (Classic)');
    expect(en.algorithms.atkinson.name).toBe('Atkinson (Retro High-Contrast)');
    expect(en.spacing.label).toBe('Grid Size');
    expect(en.spacing.range(1, 1000, '625', '50,000')).toBe(
      'Range 1–1000 px · ~625 / 50,000 cells',
    );
    expect(zh.spacing.range(1, 1000, '625', '50,000')).toContain('625');
    expect(en.spacing.useRaster).toBe('Use Raster');
    expect(en.solid.colorPair).toBe('Color Pair');
    expect(en.solid.reset).toBe('Reset');
    expect(en.solid.opacity).toBe('Opacity');
    expect(en.solid.colorA).toBe('Color A');
    expect(en.solid.colorB).toBe('Color B');
    expect(en.gradient.randomGradient).toBe('Random Gradient');
    expect(zh.gradient.randomGradient).toBe('随机渐变');
    expect(en.gradient.fillRandomGradient).toBe('Fill Random Gradient');
    expect(zh.gradient.fillRandomGradient).toBe('填充随机渐变');
    expect(en.gradient.switchToSolid).toBe('Switch to Solid');
    expect(zh.gradient.switchToSolid).toBe('切换到色块');
    expect(en.gradient.switchToGradient).toBe('Switch to Gradient');
    expect(zh.gradient.switchToGradient).toBe('切换到渐变');
    expect(en.options.merge).toBe('Merge adjacent same-color paths');
    expect(zh.options.merge).toBe('合并相邻同色轮廓');
    expect(en.options.hideOriginal).toBe('Hide original layer');
    expect(zh.options.hideOriginal).toBe('隐藏原图层');
    expect(en.footer.refresh).toBe('Refresh');
    expect(en.footer.generateVector).toBe('Generate Vector');
    expect(en.footer.generateRaster).toBe('Generate Raster');
    expect(en.footer.batchGenerate(3)).toBe('Batch Generate (3)');
    expect(en.footer.generating).toBe('Generating…');
    expect(en.footer.editingExistingResult).toBe('Editing existing result');
    expect(en.footer.layersSelected(2)).toBe('2 layers selected · previewing first');
    expect(en.footer.previewDownsampled).toBe('Preview downsampled');
    expect(getLayerPrefix('en')).toBe('Dither · ');
    expect(getLayerPrefix('zh')).toBe('点阵仿色 · ');
    expect(formatLayerName('en', 'Hero')).toBe('Dither · Hero');
    expect(formatLayerName('zh', 'Hero')).toBe('点阵仿色 · Hero');
    for (const locale of ['en', 'zh'] as const) {
      const m = getMessages(locale);
      expect(m.plugin.randomGradientApplied(1).length).toBeGreaterThan(0);
      expect(m.plugin.exceedsCellLimit('Hero', 1, 50000, 5)).toContain('Hero');
      expect(m.spacing.exceedsLimit('600', '50,000').length).toBeGreaterThan(0);
      expect(m.plugin.noGradientFill('Hero')).toContain('Hero');
    }
  });
});
