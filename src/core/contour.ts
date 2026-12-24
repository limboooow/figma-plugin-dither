import type { RGBA } from '../shared/types';
import type { DitherGrid } from './dither';

export interface ColorPathLayer {
  colorIndex: number;
  color: RGBA;
  svgPathData: string;
  loopCount: number;
}

export interface ColorRectLayer {
  colorIndex: number;
  color: RGBA;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
}

interface CanonicalInfo {
  canonicalOf: Int16Array;
  colors: RGBA[];
}

function colorSignature(color: RGBA): string {
  return [color.r, color.g, color.b, color.a]
    .map(v => Math.round(v * 1e6))
    .join(',');
}

/** 将相同 RGBA 签名的调色板项归并到同一 canonical index */
function buildCanonical(palette: RGBA[]): CanonicalInfo {
  const canonicalOf = new Int16Array(palette.length);
  const colors: RGBA[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < palette.length; i++) {
    const color = palette[i];
    const signature = colorSignature(color);
    const existing = seen.get(signature);
    if (existing !== undefined) {
      canonicalOf[i] = existing;
    } else {
      const index = colors.length;
      seen.set(signature, index);
      colors.push({ r: color.r, g: color.g, b: color.b, a: color.a });
      canonicalOf[i] = index;
    }
  }
  return { canonicalOf, colors };
}

function canonicalizeLabels(grid: DitherGrid, canonicalOf: Int16Array): Int16Array {
  const { labels } = grid;
  const out = new Int16Array(labels.length);
  out.fill(-1);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    if (label >= 0 && label < canonicalOf.length) out[i] = canonicalOf[label];
  }
  return out;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function formatNumber(value: number): string {
  const v = round4(value);
  return String(v === 0 ? 0 : v);
}

// 4 连通邻接方向：0=上, 1=右, 2=下, 3=左（行坐标向下增长）
const NEIGHBOR_X = [0, 1, 0, -1];
const NEIGHBOR_Y = [-1, 0, 1, 0];
// 每个方向对应格子边的起点偏移（左上角为原点）
const EDGE_VERTEX_X = [0, 1, 1, 0];
const EDGE_VERTEX_Y = [0, 0, 1, 1];
// 有向边沿边前进的顶点步进
const EDGE_DX = [1, 0, -1, 0];
const EDGE_DY = [0, 1, 0, -1];
// 到达顶点后优先选择的转向顺序：右转、直行、左转、掉头
const TURNS = [1, 0, 3, 2];

/**
 * 按颜色合并轮廓：对每个 colorIndex 的全部 4 连通区域追踪边界，
 * 把外轮廓与内孔（holes）合并拼接到同一条 svgPathData（`M x y L x y ... Z`）。
 */
export function traceMergedPathsByColor(grid: DitherGrid): ColorPathLayer[] {
  const { cols, rows, step, width, height } = grid;
  const total = cols * rows;
  if (total <= 0 || grid.palette.length === 0) return [];

  const { canonicalOf, colors } = buildCanonical(grid.palette);
  const labels = canonicalizeLabels(grid, canonicalOf);
  const visited = new Uint8Array(total);
  const stride = cols + 1;
  const loopsByColor = new Map<number, Array<Array<[number, number]>>>();

  // 局部缓冲区（按区域复用）
  const queue: number[] = [];
  const edgeStart: number[] = [];
  const edgeDir: number[] = [];
  const edgeUsed: number[] = [];
  const vertices: number[] = [];
  const directions: number[] = [];

  for (let startCell = 0; startCell < total; startCell++) {
    const key = labels[startCell];
    if (key < 0 || visited[startCell]) continue;

    queue.length = 0;
    edgeStart.length = 0;
    edgeDir.length = 0;
    edgeUsed.length = 0;
    const outgoing = new Map<number, number>();

    // 4 连通 BFS 收集区域并记录所有边界有向边
    queue.push(startCell);
    visited[startCell] = 1;
    let head = 0;
    while (head < queue.length) {
      const cell = queue[head++];
      const cx = cell % cols;
      const cy = (cell - cx) / cols;
      for (let d = 0; d < 4; d++) {
        const nx = cx + NEIGHBOR_X[d];
        const ny = cy + NEIGHBOR_Y[d];
        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
          const next = ny * cols + nx;
          if (labels[next] === key) {
            if (!visited[next]) {
              visited[next] = 1;
              queue.push(next);
            }
            continue;
          }
        }
        const edgeStartVertex = (cy + EDGE_VERTEX_Y[d]) * stride + cx + EDGE_VERTEX_X[d];
        const edgeIndex = edgeStart.length;
        edgeStart.push(edgeStartVertex);
        edgeDir.push(d);
        edgeUsed.push(0);
        outgoing.set(edgeStartVertex * 4 + d, edgeIndex);
      }
    }

    // 沿有向边追踪闭合环（外轮廓与内孔）
    let loops = loopsByColor.get(key);
    for (let e = 0; e < edgeStart.length; e++) {
      if (edgeUsed[e]) continue;
      let current = e;
      const firstStart = edgeStart[e];
      vertices.length = 0;
      directions.length = 0;
      for (;;) {
        edgeUsed[current] = 1;
        const dir = edgeDir[current];
        const startVertex = edgeStart[current];
        vertices.push(startVertex);
        directions.push(dir);
        const endVertex = startVertex + EDGE_DX[dir] + EDGE_DY[dir] * stride;
        if (endVertex === firstStart) break;
        let nextEdge = -1;
        for (let t = 0; t < TURNS.length; t++) {
          const nd = (dir + TURNS[t]) % 4;
          const candidate = outgoing.get(endVertex * 4 + nd);
          if (candidate !== undefined && !edgeUsed[candidate]) {
            nextEdge = candidate;
            break;
          }
        }
        if (nextEdge < 0) throw new Error('同色区域轮廓无法闭合。');
        current = nextEdge;
      }

      // 共线顶点简化：方向未变化的中间顶点丢弃
      const points: Array<[number, number]> = [];
      const count = vertices.length;
      for (let v = 0; v < count; v++) {
        if (directions[v] === directions[(v + count - 1) % count]) continue;
        const vertex = vertices[v];
        const gx = vertex % stride;
        const gy = (vertex - gx) / stride;
        const px = Math.min(width, Math.max(0, gx * step));
        const py = Math.min(height, Math.max(0, gy * step));
        points.push([px, py]);
      }
      if (points.length >= 3) {
        if (!loops) {
          loops = [];
          loopsByColor.set(key, loops);
        }
        loops.push(points);
      }
    }
  }

  const layers: ColorPathLayer[] = [];
  for (let c = 0; c < colors.length; c++) {
    const loops = loopsByColor.get(c);
    if (!loops || loops.length === 0) continue;
    const subpaths: string[] = [];
    for (const loop of loops) {
      let d = `M ${formatNumber(loop[0][0])} ${formatNumber(loop[0][1])}`;
      for (let p = 1; p < loop.length; p++) {
        d += ` L ${formatNumber(loop[p][0])} ${formatNumber(loop[p][1])}`;
      }
      subpaths.push(d + ' Z');
    }
    layers.push({
      colorIndex: c,
      color: colors[c],
      svgPathData: subpaths.join(' '),
      loopCount: loops.length,
    });
  }
  return layers;
}

/**
 * 用于 merge: false 独立方格模式：逐格输出矩形，不合并相邻格。
 * 颜色按相同 RGBA 签名归并到同一层。
 */
export function extractUnmergedRects(grid: DitherGrid): ColorRectLayer[] {
  const { cols, rows, step, width, height } = grid;
  const total = cols * rows;
  if (total <= 0 || grid.palette.length === 0) return [];

  const { canonicalOf, colors } = buildCanonical(grid.palette);
  const labels = canonicalizeLabels(grid, canonicalOf);
  const rectsByColor = new Map<number, Array<{ x: number; y: number; w: number; h: number }>>();

  for (let y = 0; y < rows; y++) {
    const y0 = y * step;
    const y1 = Math.min(height, y0 + step);
    const ry0 = round4(y0);
    const ry1 = round4(y1);
    const h = round4(ry1 - ry0);
    if (!(h > 0)) continue;
    for (let x = 0; x < cols; x++) {
      const key = labels[y * cols + x];
      if (key < 0) continue;
      const x0 = x * step;
      const x1 = Math.min(width, x0 + step);
      const rx0 = round4(x0);
      const rx1 = round4(x1);
      const w = round4(rx1 - rx0);
      if (!(w > 0)) continue;
      let rects = rectsByColor.get(key);
      if (!rects) {
        rects = [];
        rectsByColor.set(key, rects);
      }
      rects.push({ x: rx0, y: ry0, w, h });
    }
  }

  const layers: ColorRectLayer[] = [];
  for (let c = 0; c < colors.length; c++) {
    const rects = rectsByColor.get(c);
    if (!rects || rects.length === 0) continue;
    layers.push({ colorIndex: c, color: colors[c], rects });
  }
  return layers;
}
