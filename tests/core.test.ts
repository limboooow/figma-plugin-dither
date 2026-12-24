import { describe, expect, it } from 'vitest';
import { bayerRank, createOrderedThreshold } from '../src/core/algorithms';
import { evaluateGradientT, sampleGradientStops, sortStopsByPosition } from '../src/core/gradient';
import { cellCount, computeSpacingRange, generateDitherGrid, type DitherGrid } from '../src/core/dither';
import { extractUnmergedRects, traceMergedPathsByColor } from '../src/core/contour';
import { hexToRgb, nearbyPair, rgbToHex } from '../src/shared/color';
import { DEFAULT_CONFIG, PLUGIN_DATA_KEY, VECTOR_CELL_LIMIT } from '../src/shared/constants';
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
    expect(ok.minStep).toBe(0.5);
    expect(ok.maxStep).toBe(1000);
    expect(ok.limit).toBe(VECTOR_CELL_LIMIT);
    expect(ok.exceedsLimit).toBe(false);

    const big = computeSpacingRange(10000, 10000, 1);
    expect(big.exceedsLimit).toBe(true);
    expect(big.cells).toBe(100000000);
    // minStep 由 ceil(10000 / s)^2 ≤ 50000 决定：10000 / 223 ≈ 44.843
    expect(big.minStep).toBeGreaterThan(44.84);
    expect(big.minStep).toBeLessThan(44.85);
    expect(cellCount(10000, big.minStep) ** 2).toBeLessThanOrEqual(VECTOR_CELL_LIMIT);
    expect(cellCount(10000, big.minStep - 0.01) ** 2).toBeGreaterThan(VECTOR_CELL_LIMIT);

    const mid = computeSpacingRange(1000, 1000, 5);
    expect(mid.cells).toBe(40000);
    expect(mid.exceedsLimit).toBe(false);
    expect(mid.minStep).toBeGreaterThan(4.48);
    expect(mid.minStep).toBeLessThan(4.49);

    const impossible = computeSpacingRange(1e9, 1e9, 1000);
    expect(impossible.exceedsLimit).toBe(true);
    expect(impossible.minStep).toBe(1000);

    const empty = computeSpacingRange(0, 100, 4);
    expect(empty.cells).toBe(0);
    expect(empty.exceedsLimit).toBe(false);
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
