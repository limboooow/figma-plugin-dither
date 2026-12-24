import type { DitherConfig } from './types';

export const VECTOR_CELL_LIMIT = 50000;

export const MIN_SPACING = 0.5;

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
