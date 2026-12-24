import type { DitherAlgorithm, Locale } from './types';

export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_STORAGE_KEY = 'dither-vector-locale';

export interface AlgorithmCopy {
  name: string;
  description: string;
}

/** 完整中英双语词典（键结构必须与 Messages 完全一致） */
export interface Messages {
  tabs: {
    gradient: string;
    solid: string;
    gradientAria: string;
    solidAria: string;
  };
  output: {
    label: string;
    vector: string;
    raster: string;
  };
  algorithms: Record<DitherAlgorithm, AlgorithmCopy>;
  spacing: {
    label: string;
    /** `Range {min}–{max} px · ~{cells} / {limit} cells` */
    range: (min: number, max: number, cells: string, limit: string) => string;
    exceedsLimit: (cells: string, limit: string) => string;
    increaseSpacing: string;
    useRaster: string;
  };
  solid: {
    colorPair: string;
    reset: string;
    resetTitle: string;
    resetDisabledTitle: string;
    opacity: string;
    colorA: string;
    colorB: string;
    mixRatio: string;
  };
  gradient: {
    randomGradient: string;
    randomGradientTitle: string;
    fillRandomGradient: string;
    emptyHint: string;
    switchToSolid: string;
    switchToGradient: string;
  };
  options: {
    merge: string;
    hideOriginal: string;
  };
  footer: {
    refresh: string;
    generateVector: string;
    generateRaster: string;
    batchGenerate: (count: number) => string;
    generating: string;
    editingExistingResult: string;
    layersSelected: (count: number) => string;
    previewDownsampled: string;
  };
  plugin: {
    layerPrefix: string;
    layerName: (sourceName: string) => string;
    noGradientFill: (name: string) => string;
    noSolidFill: (name: string) => string;
    invalidNodeSize: (name: string) => string;
    exceedsCellLimit: (name: string, size: number, limit: number, minStep: number) => string;
    generationBusy: string;
    randomGradientApplied: (updatedCount: number) => string;
    randomGradientNoTarget: string;
    randomGradientInvalidStops: string;
    generated: (createdCount: number, skippedCount: number) => string;
    missingGradientData: string;
    noStops: string;
    invalidGridSize: string;
    invalidSpacing: string;
    gridEmpty: string;
    gridTooLarge: (limit: number, cells: number) => string;
    unsupportedGradient: (type: string) => string;
    invalidColor: (value: string) => string;
  };
}

const EN: Messages = {
  tabs: {
    gradient: 'Gradient',
    solid: 'Solid',
    gradientAria: 'Gradient to dither',
    solidAria: 'Solid to dither',
  },
  output: {
    label: 'Output Format',
    vector: 'Vector',
    raster: 'Raster',
  },
  algorithms: {
    bayer8: {
      name: 'Bayer 8×8 (Classic)',
      description: 'Fine, balanced checkerboard dithering',
    },
    bayer4: {
      name: 'Bayer 4×4 (Chunky)',
      description: 'Bold pixel clusters with chunky texture',
    },
    blueNoise: {
      name: 'Blue Noise (Organic)',
      description: 'Natural grain without visible patterns',
    },
    random: {
      name: 'Random Noise',
      description: 'Crisp, printer-like stipple',
    },
    atkinson: {
      name: 'Atkinson (Retro High-Contrast)',
      description: 'Retro error diffusion with punchy contrast',
    },
  },
  spacing: {
    label: 'Grid Size',
    range: (min, max, cells, limit) => `Range ${min}–${max} px · ~${cells} / ${limit} cells`,
    exceedsLimit: (cells, limit) => `${cells} cells exceeds the ${limit}-cell limit.`,
    increaseSpacing: 'Increase the grid size before generating.',
    useRaster: 'Use Raster',
  },
  solid: {
    colorPair: 'Color Pair',
    reset: 'Reset',
    resetTitle: 'Regenerate the pair from the source layer color',
    resetDisabledTitle: 'Select a solid layer to reset the pair',
    opacity: 'Opacity',
    colorA: 'Color A',
    colorB: 'Color B',
    mixRatio: 'Mix Ratio',
  },
  gradient: {
    randomGradient: 'Random Gradient',
    randomGradientTitle: 'Apply a random curated gradient to the selected layer',
    fillRandomGradient: 'Fill Random Gradient',
    emptyHint: 'Select a layer to start dithering.',
    switchToSolid: 'Switch to Solid',
    switchToGradient: 'Switch to Gradient',
  },
  options: {
    merge: 'Merge adjacent same-color paths',
    hideOriginal: 'Hide original layer',
  },
  footer: {
    refresh: 'Refresh',
    generateVector: 'Generate Vector',
    generateRaster: 'Generate Raster',
    batchGenerate: count => `Batch Generate (${count})`,
    generating: 'Generating…',
    editingExistingResult: 'Editing existing result',
    layersSelected: count => `${count} layers selected · previewing first`,
    previewDownsampled: 'Preview downsampled',
  },
  plugin: {
    layerPrefix: 'Dither · ',
    layerName: sourceName => `Dither · ${sourceName}`,
    noGradientFill: name =>
      `Layer “${name}” has no usable gradient fill and cannot be generated in Gradient mode.`,
    noSolidFill: name =>
      `Layer “${name}” has no usable solid fill and cannot be generated in Solid mode.`,
    invalidNodeSize: name => `Layer “${name}” has an invalid size and cannot be dithered.`,
    exceedsCellLimit: (name, size, limit, minStep) =>
      `Layer “${name}” exceeds the ${limit}-cell limit at ${size}px grid size. ` +
      `Increase the grid size to at least ${minStep}px, or switch to Raster mode and try again.`,
    generationBusy: 'Generation is already in progress. Please wait and try again.',
    randomGradientApplied: count =>
      `Applied a random gradient to ${count} ${count === 1 ? 'layer' : 'layers'}.`,
    randomGradientNoTarget: 'Select a layer with a gradient fill to apply a random gradient.',
    randomGradientInvalidStops: 'The random gradient data is invalid.',
    generated: (createdCount, skippedCount) =>
      skippedCount > 0
        ? `Generated ${createdCount} result${createdCount === 1 ? '' : 's'}, skipped ${skippedCount}.`
        : `Generated ${createdCount} result${createdCount === 1 ? '' : 's'}.`,
    missingGradientData: 'Gradient data is missing; cannot generate the dither pattern.',
    noStops: 'The gradient has no usable color stops.',
    invalidGridSize: 'Layer size is invalid; cannot generate the dither grid.',
    invalidSpacing: 'Grid size must be a number greater than 0.',
    gridEmpty: 'The grid is empty.',
    gridTooLarge: (limit, cells) =>
      `Grid exceeds the ${limit}-cell limit (currently ${cells} cells). Increase the grid size.`,
    unsupportedGradient: type => `Unsupported gradient type: ${type}`,
    invalidColor: value => `Invalid color value: ${value}`,
  },
};

const ZH: Messages = {
  tabs: {
    gradient: '渐变转仿色',
    solid: '色块转仿色',
    gradientAria: '渐变转仿色',
    solidAria: '色块转仿色',
  },
  output: {
    label: '输出格式',
    vector: '矢量',
    raster: '像素图',
  },
  algorithms: {
    bayer8: {
      name: 'Bayer 8×8（经典网点）',
      description: '细腻均衡的经典有序网点',
    },
    bayer4: {
      name: 'Bayer 4×4（粗像素）',
      description: '颗粒更大、平面感更强的粗网点',
    },
    blueNoise: {
      name: '蓝噪点（自然颗粒）',
      description: '无可见重复纹理的自然颗粒',
    },
    random: {
      name: '随机噪点',
      description: '干脆利落的印刷式散点',
    },
    atkinson: {
      name: 'Atkinson（复古高反差）',
      description: '复古误差扩散，对比更强烈',
    },
  },
  spacing: {
    label: '格距',
    range: (min, max, cells, limit) =>
      `可用范围 ${min}–${max} px · 约 ${cells} / ${limit} 格`,
    exceedsLimit: (cells, limit) => `当前 ${cells} 格，已超过 ${limit} 格上限。`,
    increaseSpacing: '请增大格距后再生成。',
    useRaster: '改用像素图',
  },
  solid: {
    colorPair: '双色',
    reset: '重置',
    resetTitle: '根据源图层颜色重新生成双色',
    resetDisabledTitle: '选择纯色图层后可重置双色',
    opacity: '不透明度',
    colorA: '颜色 A',
    colorB: '颜色 B',
    mixRatio: '混合比例',
  },
  gradient: {
    randomGradient: '随机渐变',
    randomGradientTitle: '为选中图层应用一套随机渐变',
    fillRandomGradient: '填充随机渐变',
    emptyHint: '请选择图层开始仿色。',
    switchToSolid: '切换到色块',
    switchToGradient: '切换到渐变',
  },
  options: {
    merge: '合并相邻同色轮廓',
    hideOriginal: '隐藏原图层',
  },
  footer: {
    refresh: '刷新',
    generateVector: '生成矢量',
    generateRaster: '生成像素图',
    batchGenerate: count => `批量生成（${count}）`,
    generating: '生成中…',
    editingExistingResult: '正在编辑已有结果',
    layersSelected: count => `已选 ${count} 个图层 · 预览第一个`,
    previewDownsampled: '预览已降采样',
  },
  plugin: {
    layerPrefix: '点阵仿色 · ',
    layerName: sourceName => `点阵仿色 · ${sourceName}`,
    noGradientFill: name =>
      `图层“${name}”没有可用的渐变填充，无法以渐变模式生成。`,
    noSolidFill: name =>
      `图层“${name}”没有可用的纯色填充，无法以双色模式生成。`,
    invalidNodeSize: name => `图层“${name}”尺寸无效，无法生成点阵。`,
    exceedsCellLimit: (name, size, limit, minStep) =>
      `图层“${name}”在格距 ${size}px 下超过 ${limit} 格上限，` +
      `请将格距增大到至少 ${minStep}px，或切换为像素图模式后重试。`,
    generationBusy: '正在生成中，请稍候再试。',
    randomGradientApplied: count => `已将随机渐变应用到 ${count} 个图层。`,
    randomGradientNoTarget: '请选择带渐变填充的图层后再应用随机渐变。',
    randomGradientInvalidStops: '随机渐变色标数据无效。',
    generated: (createdCount, skippedCount) =>
      skippedCount > 0
        ? `已生成 ${createdCount} 个结果，跳过 ${skippedCount} 个。`
        : `已生成 ${createdCount} 个结果。`,
    missingGradientData: '缺少渐变数据，无法生成渐变点阵。',
    noStops: '渐变没有可用的色标。',
    invalidGridSize: '图层尺寸无效，无法生成点阵。',
    invalidSpacing: '格距必须为大于 0 的数值。',
    gridEmpty: '网格为空。',
    gridTooLarge: (limit, cells) =>
      `网格超过 ${limit} 格限制（当前 ${cells} 格），请增大格距。`,
    unsupportedGradient: type => `不支持的渐变类型：${type}`,
    invalidColor: value => `无效的颜色值：${value}`,
  },
};

export const MESSAGES: Record<Locale, Messages> = {
  en: EN,
  zh: ZH,
};

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh';
}

/** 读取词典；未知 / 缺省时回退英文 */
export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
}

/** 规范化语言代码，无法识别时回退默认语言 */
export function resolveLocale(value: unknown, fallback: Locale = DEFAULT_LOCALE): Locale {
  return isLocale(value) ? value : fallback;
}

/** 主线程生成图层名称：`Dither · ` / `点阵仿色 · ` 前缀 */
export function formatLayerName(locale: Locale, sourceName: string): string {
  return getMessages(locale).plugin.layerName(sourceName);
}

/** 主线程生成图层前缀 */
export function getLayerPrefix(locale: Locale): string {
  return getMessages(locale).plugin.layerPrefix;
}
