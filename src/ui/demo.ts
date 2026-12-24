import { DEFAULT_CONFIG } from '../shared/constants';
import { DEFAULT_LOCALE, resolveLocale } from '../shared/i18n';
import type { SelectionSummary } from '../shared/messages';
import type {
  DitherConfig,
  DitherMode,
  GradientData,
  GradientStopData,
  Locale,
  SourceNodeInfo,
} from '../shared/types';

export type DemoState =
  | 'normal'
  | 'empty'
  | 'limit'
  | 'multi'
  | 'restored'
  | 'incompatible'
  | 'no-gradient';

export interface DemoOptions {
  demo: boolean;
  theme: 'light' | 'dark' | null;
  mode: DitherMode | null;
  state: DemoState;
  /** 界面语言：?lang=en（默认）/ ?lang=zh */
  locale: Locale;
}

export function parseDemoOptions(search: string): DemoOptions {
  const params = new URLSearchParams(search);
  const themeRaw = params.get('theme');
  const modeRaw = params.get('mode');
  const stateRaw = params.get('state');
  const states: DemoState[] = [
    'empty',
    'limit',
    'multi',
    'restored',
    'incompatible',
    'no-gradient',
  ];
  return {
    demo: params.get('demo') === '1',
    theme: themeRaw === 'dark' || themeRaw === 'light' ? themeRaw : null,
    mode: modeRaw === 'solid' || modeRaw === 'gradient' ? modeRaw : null,
    state: states.includes(stateRaw as DemoState) ? (stateRaw as DemoState) : 'normal',
    locale: resolveLocale(params.get('lang'), DEFAULT_LOCALE),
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

/** 模拟图层名称（随语言切换，英文默认、中文模式自然翻译） */
const DEMO_LAYER_NAMES: Record<string, { en: string; zh: string }> = {
  'demo-gradient-sunset': { en: 'Sunset Gradient / Hero', zh: '日落渐变 / Hero' },
  'demo-gradient-ocean': { en: 'Ocean Gradient / Card', zh: '海洋渐变 / Card' },
  'demo-gradient-radial': { en: 'Aurora Radial / Icon', zh: '极光径向 / Icon' },
  'demo-gradient-large': { en: 'Hero / Large Gradient', zh: '主视觉 / 大幅渐变' },
  'demo-solid-button': { en: 'Button / Solid', zh: '按钮 / 纯色' },
  'demo-no-gradient-rect': { en: 'Solid Rectangle / Shape', zh: '纯色矩形 / Shape' },
};

function localizedName(id: string, fallback: string, locale: Locale): string {
  const entry = DEMO_LAYER_NAMES[id];
  return entry ? entry[locale] : fallback;
}

/** 切换语言时同步更新 Demo 模拟图层的显示名称（保留已应用的渐变等状态） */
export function localizeDemoSelection(
  selection: SelectionSummary,
  locale: Locale,
): SelectionSummary {
  return {
    ...selection,
    items: selection.items.map(item => ({
      ...item,
      name: localizedName(item.id, item.name, locale),
    })),
  };
}

const gradientSunsetBase: SourceNodeInfo = {
  id: 'demo-gradient-sunset',
  name: 'Sunset Gradient / Hero',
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

const gradientOceanBase: SourceNodeInfo = {
  id: 'demo-gradient-ocean',
  name: 'Ocean Gradient / Card',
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

const gradientRadialBase: SourceNodeInfo = {
  id: 'demo-gradient-radial',
  name: 'Aurora Radial / Icon',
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

const gradientLargeBase: SourceNodeInfo = {
  id: 'demo-gradient-large',
  name: 'Hero / Large Gradient',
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

const solidLayerBase: SourceNodeInfo = {
  id: 'demo-solid-button',
  name: 'Button / Solid',
  width: 320,
  height: 240,
  opacity: 1,
  solid: {
    color: { r: 0.36, g: 0.45, b: 0.9, a: 1 },
    opacity: 1,
  },
};

const solidRectBase: SourceNodeInfo = {
  id: 'demo-no-gradient-rect',
  name: 'Solid Rectangle / Shape',
  width: 360,
  height: 260,
  opacity: 1,
  solid: {
    color: { r: 0.56, g: 0.36, b: 0.86, a: 1 },
    opacity: 1,
  },
};

function gradientSunset(locale: Locale): SourceNodeInfo {
  return {
    ...gradientSunsetBase,
    name: localizedName(gradientSunsetBase.id, gradientSunsetBase.name, locale),
  };
}

function gradientOcean(locale: Locale): SourceNodeInfo {
  return {
    ...gradientOceanBase,
    name: localizedName(gradientOceanBase.id, gradientOceanBase.name, locale),
  };
}

function gradientRadial(locale: Locale): SourceNodeInfo {
  return {
    ...gradientRadialBase,
    name: localizedName(gradientRadialBase.id, gradientRadialBase.name, locale),
  };
}

function gradientLarge(locale: Locale): SourceNodeInfo {
  return {
    ...gradientLargeBase,
    name: localizedName(gradientLargeBase.id, gradientLargeBase.name, locale),
  };
}

function solidLayer(locale: Locale): SourceNodeInfo {
  return {
    ...solidLayerBase,
    name: localizedName(solidLayerBase.id, solidLayerBase.name, locale),
  };
}

function solidRect(locale: Locale): SourceNodeInfo {
  return {
    ...solidRectBase,
    name: localizedName(solidRectBase.id, solidRectBase.name, locale),
  };
}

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
  const { locale } = options;
  switch (options.state) {
    case 'empty':
      return { items: [], skippedCount: 0, totalSelected: 0 };
    case 'incompatible':
      return { items: [], skippedCount: 2, totalSelected: 2 };
    case 'no-gradient':
      // 选中了一个纯色图层但停留在渐变模式：用于验收“一键填充随机渐变”空态引导
      return { items: [solidRect(locale)], skippedCount: 0, totalSelected: 1 };
    case 'multi':
      return {
        items: [gradientSunset(locale), gradientOcean(locale), gradientRadial(locale)],
        skippedCount: 1,
        totalSelected: 4,
      };
    case 'restored':
      return {
        items: [gradientSunset(locale)],
        skippedCount: 0,
        totalSelected: 1,
        restoredFromResult: {
          resultNodeId: 'demo-result-group',
          config: restoredConfig,
        },
      };
    case 'limit':
      return {
        items: [gradientLarge(locale)],
        skippedCount: 0,
        totalSelected: 1,
      };
    case 'normal':
    default:
      if (options.mode === 'solid') {
        return { items: [solidLayer(locale)], skippedCount: 0, totalSelected: 1 };
      }
      return { items: [gradientSunset(locale)], skippedCount: 0, totalSelected: 1 };
  }
}

/**
 * Demo 模式下把随机渐变色标写入当前模拟选区：
 * 已有渐变的图层替换 stops；无渐变的纯色图层自动补一个对角线性渐变，
 * 以便“无渐变空态”点击填充后立即在 Canvas 上预览新配色。
 */
export function applyDemoGradientStops(
  selection: SelectionSummary,
  stops: GradientStopData[],
): { selection: SelectionSummary; updatedCount: number } {
  const cloneStops = (): GradientStopData[] =>
    stops.map(stop => ({ position: stop.position, color: { ...stop.color } }));

  let updatedCount = 0;
  const items = selection.items.map(item => {
    updatedCount += 1;
    if (item.gradient) {
      return {
        ...item,
        gradient: { ...item.gradient, stops: cloneStops() },
      };
    }
    return {
      ...item,
      gradient: {
        type: 'GRADIENT_LINEAR' as const,
        transform: LINEAR_DIAGONAL,
        stops: cloneStops(),
        opacity: 1,
      },
    };
  });

  return { selection: { ...selection, items }, updatedCount };
}
