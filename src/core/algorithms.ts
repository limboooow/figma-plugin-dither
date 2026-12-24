const BAYER_QUADRANT: readonly (readonly number[])[] = [
  [0, 2],
  [3, 1],
];

/**
 * 与 Old Dither 一致的标准 Bayer 递归/循环计算。
 * `n` 为 4 或 8，返回 `[0, n*n)` 内的 rank。
 */
export function bayerRank(x: number, y: number, n: 4 | 8): number {
  let px = ((Math.floor(x) % n) + n) % n;
  let py = ((Math.floor(y) % n) + n) % n;
  let size = n;
  let rank = 0;
  while (size > 1) {
    rank = rank * 4 + BAYER_QUADRANT[py % 2][px % 2];
    px = Math.floor(px / 2);
    py = Math.floor(py / 2);
    size /= 2;
  }
  return rank;
}

export type OrderedAlgorithm = 'bayer8' | 'bayer4' | 'blueNoise' | 'random';

export type OrderedThresholdFn = (x: number, y: number) => [number, number];

const BLUE_NOISE_SIZE = 32;
const BLUE_NOISE_COLOR_OFFSET_X = 7;
const BLUE_NOISE_COLOR_OFFSET_Y = 11;

function normalizeSeed(seed: number): number {
  let s = Math.floor(seed);
  if (!Number.isFinite(s)) s = 1;
  s = Math.abs(s) % 2147483646;
  return s + 1;
}

function createLcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * 确定性 Void-and-Cluster 生成 32×32 可无缝平铺的蓝噪点阈值矩阵。
 * 结果为 0..N-1 的 rank 排列，阈值 = (rank + 0.5) / N ∈ (0, 1)。
 */
function buildBlueNoiseThresholds(): Float64Array {
  const n = BLUE_NOISE_SIZE;
  const total = n * n;
  const sigma = 1.5;

  // 环面高斯核
  const kernel = new Float64Array(total);
  for (let dy = 0; dy < n; dy++) {
    const wy = Math.min(dy, n - dy);
    for (let dx = 0; dx < n; dx++) {
      const wx = Math.min(dx, n - dx);
      kernel[dy * n + dx] = Math.exp(-(wx * wx + wy * wy) / (2 * sigma * sigma));
    }
  }

  const point = new Uint8Array(total);
  const energy = new Float64Array(total);

  const addPoint = (idx: number) => {
    point[idx] = 1;
    const px = idx % n;
    const py = (idx - px) / n;
    for (let y = 0; y < n; y++) {
      const ky = ((y - py + n) % n) * n;
      const rowBase = y * n;
      for (let x = 0; x < n; x++) {
        const kx = (x - px + n) % n;
        energy[rowBase + x] += kernel[ky + kx];
      }
    }
  };

  const removePoint = (idx: number) => {
    point[idx] = 0;
    const px = idx % n;
    const py = (idx - px) / n;
    for (let y = 0; y < n; y++) {
      const ky = ((y - py + n) % n) * n;
      const rowBase = y * n;
      for (let x = 0; x < n; x++) {
        const kx = (x - px + n) % n;
        energy[rowBase + x] -= kernel[ky + kx];
      }
    }
  };

  const findTightestCluster = (): number => {
    let best = -1;
    let bestEnergy = -Infinity;
    for (let i = 0; i < total; i++) {
      if (point[i] && energy[i] > bestEnergy) {
        bestEnergy = energy[i];
        best = i;
      }
    }
    return best;
  };

  const findLargestVoid = (): number => {
    let best = -1;
    let bestEnergy = Infinity;
    for (let i = 0; i < total; i++) {
      if (!point[i] && energy[i] < bestEnergy) {
        bestEnergy = energy[i];
        best = i;
      }
    }
    return best;
  };

  // 约 10% 的确定性随机初始点
  const rng = createLcg(0x5eed1234);
  const order = new Uint16Array(total);
  for (let i = 0; i < total; i++) order[i] = i;
  for (let i = total - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }
  const initialCount = Math.max(1, Math.round(total * 0.1));
  for (let i = 0; i < initialCount; i++) addPoint(order[i]);

  // 阶段 1：迭代找到原型二值图案（PBP）
  const maxIterations = total * 8;
  for (let iter = 0; iter < maxIterations; iter++) {
    const cluster = findTightestCluster();
    if (cluster < 0) break;
    removePoint(cluster);
    const voidPoint = findLargestVoid();
    if (voidPoint < 0 || voidPoint === cluster) {
      addPoint(cluster);
      break;
    }
    addPoint(voidPoint);
  }

  let ones = 0;
  const prototypePoints: number[] = [];
  for (let i = 0; i < total; i++) {
    if (point[i]) {
      ones++;
      prototypePoints.push(i);
    }
  }

  const ranks = new Uint16Array(total);

  // 阶段 2：对 PBP 中的点按“最紧密簇优先移除”降序赋 rank
  for (let r = ones - 1; r >= 0; r--) {
    const cluster = findTightestCluster();
    if (cluster < 0) break;
    removePoint(cluster);
    ranks[cluster] = r;
  }

  // 恢复原型二值图案（PBP），再对其余空格按“最大空洞优先插入”升序赋 rank
  energy.fill(0);
  for (const idx of prototypePoints) addPoint(idx);

  // 阶段 3：仅向不在 PBP 中的最大空洞插入点
  for (let r = ones; r < total; r++) {
    const voidPoint = findLargestVoid();
    if (voidPoint < 0) break;
    addPoint(voidPoint);
    ranks[voidPoint] = r;
  }

  const table = new Float64Array(total);
  for (let i = 0; i < total; i++) {
    table[i] = (ranks[i] + 0.5) / total;
  }
  return table;
}

let blueNoiseTable: Float64Array | null = null;

function getBlueNoiseTable(): Float64Array {
  if (!blueNoiseTable) blueNoiseTable = buildBlueNoiseThresholds();
  return blueNoiseTable;
}

/**
 * 返回 `(x, y) => [alphaThreshold, colorThreshold]`，两个阈值均在 (0, 1) 内。
 */
export function createOrderedThreshold(algorithm: OrderedAlgorithm, seed: number): OrderedThresholdFn {
  if (algorithm === 'random') {
    // Park-Miller LCG：state = (state * 16807) % 2147483647
    let state = normalizeSeed(seed);
    return () => {
      state = (state * 16807) % 2147483647;
      const alpha = state / 2147483647;
      state = (state * 16807) % 2147483647;
      const color = state / 2147483647;
      return [alpha, color];
    };
  }

  if (algorithm === 'blueNoise') {
    const table = getBlueNoiseTable();
    const n = BLUE_NOISE_SIZE;
    const query = (x: number, y: number): number => {
      const ix = ((Math.floor(x) % n) + n) % n;
      const iy = ((Math.floor(y) % n) + n) % n;
      return table[iy * n + ix];
    };
    return (x, y) => [
      query(x, y),
      query(x + BLUE_NOISE_COLOR_OFFSET_X, y + BLUE_NOISE_COLOR_OFFSET_Y),
    ];
  }

  const n = algorithm === 'bayer4' ? 4 : 8;
  const levels = n * n;
  return (x, y) => {
    const rank = bayerRank(x, y, n);
    const alpha = (rank + 0.5) / levels;
    // 旋转 rank 位以减弱透明度与颜色之间的相关性
    const color = (((2 * rank) % levels) + Math.floor((2 * rank) / levels) + 0.5) / levels;
    return [alpha, color];
  };
}
