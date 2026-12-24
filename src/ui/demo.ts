import { DEFAULT_CONFIG } from '../shared/constants';
import type { SelectionSummary } from '../shared/messages';
import type { DitherConfig, DitherMode, GradientData, SourceNodeInfo } from '../shared/types';

export type DemoState = 'normal' | 'empty' | 'limit' | 'multi' | 'restored' | 'incompatible';

export interface DemoOptions {
  demo: boolean;
  theme: 'light' | 'dark' | null;
  mode: DitherMode | null;
  state: DemoState;
}

export function parseDemoOptions(search: string): DemoOptions {
  const params = new URLSearchParams(search);
  const themeRaw = params.get('theme');
  const modeRaw = params.get('mode');
  const stateRaw = params.get('state');
  const states: DemoState[] = ['empty', 'limit', 'multi', 'restored', 'incompatible'];
  return {
    demo: params.get('demo') === '1',
    theme: themeRaw === 'dark' || themeRaw === 'light' ? themeRaw : null,
    mode: modeRaw === 'solid' || modeRaw === 'gradient' ? modeRaw : null,
    state: states.includes(stateRaw as DemoState) ? (stateRaw as DemoState) : 'normal',
  };
}

const LINEAR_DIAGONAL: GradientData['transform'] = [
  [0.6, 0.4, 0],
  [-0.4, 0.6, 0.4],
];

const IDENTITY: GradientData['transform'] = [
  [1, 0, 0],
  [0, 1, 0],
];

const gradientSunset: SourceNodeInfo = {
  id: 'demo-gradient-sunset',
  name: '日落渐变 / Hero',
  width: 360,
  height: 270,
  opacity: 1,
  gradient: {
    type: 'GRADIENT_LINEAR',
    transform: LINEAR_DIAGONAL,
    stops: [
      { position: 0, color: { r: 0.15, g: 0.13, b: 0.47, a: 1 } },
      { position: 0.52, color: { r: 0.93, g: 0.33, b: 0.43, a: 1 } },
      { position: 1, color: { r: 0.99, g: 0.78, b: 0.38, a: 1 } },
    ],
    opacity: 1,
  },
};

const gradientOcean: SourceNodeInfo = {
  id: 'demo-gradient-ocean',
  name: '海洋渐变 / Card',
  width: 420,
  height: 280,
  opacity: 1,
  gradient: {
    type: 'GRADIENT_LINEAR',
    transform: LINEAR_DIAGONAL,
    stops: [
      { position: 0, color: { r: 0.04, g: 0.16, b: 0.32, a: 1 } },
      { position: 0.5, color: { r: 0.09, g: 0.62, b: 0.68, a: 1 } },
      { position: 1, color: { r: 0.86, g: 0.92, b: 0.62, a: 1 } },
    ],
    opacity: 1,
  },
};

const gradientRadial: SourceNodeInfo = {
  id: 'demo-gradient-radial',
  name: '极光径向 / Icon',
  width: 300,
  height: 300,
  opacity: 1,
  gradient: {
    type: 'GRADIENT_RADIAL',
    transform: IDENTITY,
    stops: [
      { position: 0, color: { r: 0.996, g: 0.886, b: 0.604, a: 1 } },
      { position: 0.55, color: { r: 0.949, g: 0.42, b: 0.357, a: 1 } },
      { position: 1, color: { r: 0.227, g: 0.11, b: 0.443, a: 1 } },
    ],
    opacity: 1,
  },
};

const gradientLarge: SourceNodeInfo = {
  id: 'demo-gradient-large',
  name: '主视觉 / 大幅渐变',
  width: 1200,
  height: 800,
  opacity: 1,
  gradient: {
    type: 'GRADIENT_LINEAR',
    transform: [
      [0.55, 0.45, 0],
      [-0.45, 0.55, 0.45],
    ],
    stops: [
      { position: 0, color: { r: 0.12, g: 0.16, b: 0.42, a: 1 } },
      { position: 0.5, color: { r: 0.8, g: 0.27, b: 0.5, a: 1 } },
      { position: 1, color: { r: 0.99, g: 0.72, b: 0.35, a: 1 } },
    ],
    opacity: 1,
  },
};

const solidLayer: SourceNodeInfo = {
  id: 'demo-solid-button',
  name: '按钮 / 纯色',
  width: 320,
  height: 240,
  opacity: 1,
  solid: {
    color: { r: 0.36, g: 0.45, b: 0.9, a: 1 },
    opacity: 1,
  },
};

const restoredConfig: DitherConfig = {
  ...DEFAULT_CONFIG,
  mode: 'gradient',
  algorithm: 'blueNoise',
  outputFormat: 'vector',
  size: 5,
  seed: 9,
  merge: false,
  hideOriginal: true,
};

/** 构建本地浏览器预览（?demo=1）使用的模拟选区数据 */
export function buildDemoSelection(options: DemoOptions): SelectionSummary {
  switch (options.state) {
    case 'empty':
      return { items: [], skippedCount: 0, totalSelected: 0 };
    case 'incompatible':
      return { items: [], skippedCount: 2, totalSelected: 2 };
    case 'multi':
      return {
        items: [gradientSunset, gradientOcean, gradientRadial],
        skippedCount: 1,
        totalSelected: 4,
      };
    case 'restored':
      return {
        items: [gradientSunset],
        skippedCount: 0,
        totalSelected: 1,
        restoredFromResult: {
          resultNodeId: 'demo-result-group',
          config: restoredConfig,
        },
      };
    case 'limit':
      return {
        items: [gradientLarge],
        skippedCount: 0,
        totalSelected: 1,
      };
    case 'normal':
    default:
      if (options.mode === 'solid') {
        return { items: [solidLayer], skippedCount: 0, totalSelected: 1 };
      }
      return { items: [gradientSunset], skippedCount: 0, totalSelected: 1 };
  }
}
