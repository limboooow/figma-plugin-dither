import type { DitherConfig } from './types';

export const VECTOR_CELL_LIMIT = 50000;

/** 最小格距（纯整数 1 px） */
export const MIN_SPACING = 1;

export const MAX_SPACING = 1000;

export const PLUGIN_DATA_KEY = 'dither-vector-v1';

export const DEFAULT_CONFIG: DitherConfig = {
  mode: 'gradient',
  algorithm: 'bayer8',
  outputFormat: 'vector',
  size: 4,
  seed: 1,
  merge: true,
  hideOriginal: true,
  colorA: '#000000',
  colorB: '#FFFFFF',
  opacityA: 100,
  opacityB: 100,
  mixRatio: 50,
  pairSourceId: '',
};

/**
 * 将任意输入规范化为合法整数格距：
 * 非有限数或 <= 0 时回退到默认格距；否则四舍五入并夹紧到 [MIN_SPACING, MAX_SPACING]。
 */
export function normalizeSpacing(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_CONFIG.size;
  }
  return Math.min(MAX_SPACING, Math.max(MIN_SPACING, Math.round(value)));
}
