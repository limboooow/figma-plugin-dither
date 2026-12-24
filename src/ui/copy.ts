import type { DitherMode, Locale } from '../shared/types';

/**
 * UI 专属补充文案（`Messages` 接口之外、仅面板内部使用的提示与无障碍标签）。
 * 与 `getMessages(locale)` 配合使用，确保中英模式下界面无任何残留中文。
 */
export interface UiCopy {
  htmlLang: string;
  langSwitchAria: (target: Locale) => string;
  modeTabsAria: string;
  previewAria: string;
  settingsAria: string;
  outputSectionAria: string;
  algorithm: string;
  seed: string;
  randomSeedTitle: string;
  layerOptionsAria: string;
  mergeTitle: string;
  hideOriginalTitle: string;
  closeNotice: string;
  close: string;
  restoredTitle: string;
  restoredSide: string;
  multiTitle: (count: number) => string;
  /** 多选状态行的紧凑文案（英文全量文案过长，避免 320px 面板截断） */
  layersSelectedCompact: (count: number) => string;
  skipped: (count: number) => string;
  selectedNoCompatible: (count: number) => string;
  noSelection: string;
  noLayersGenerated: string;
  generationFailed: string;
  unknownError: string;
  sendFailed: string;
  randomGradientFailed: string;
  demoVectorGenerated: (count: number) => string;
  demoRasterGenerated: (count: number, sizeLabel: string) => string;
  rasterRenderFailed: string;
  preparingLabel: string;
  generatingVerb: string;
  renderingRaster: string;
  writingToCanvas: string;
  primaryGeneratingTitle: string;
  primaryNoCompatibleTitle: string;
  primaryExceedsTitle: (limitLabel: string) => string;
  previewAriaLabel: (name: string, width: string, height: string, coarse: boolean) => string;
  previewFailed: (error: string) => string;
  previewRenderFailed: string;
  previewPagerAria: string;
  previewPrevAria: string;
  previewNextAria: string;
  prevLayer: string;
  nextLayer: string;
  coarseTitle: string;
  emptyGradientTitle: string;
  emptySolidTitle: string;
  emptySelectLayer: string;
  emptyOtherMode: (other: Exclude<DitherMode, never>) => string;
  emptyNoGradientHint: string;
  emptyNoCompatible: (count: number, mode: DitherMode) => string;
  spacingSliderAria: string;
  colorPairSectionAria: string;
  swatchAria: (label: 'A' | 'B', hex: string) => string;
  opacityAria: (label: 'A' | 'B') => string;
  mixRatioAria: string;
}

const EN: UiCopy = {
  htmlLang: 'en',
  langSwitchAria: target =>
    target === 'zh' ? 'Switch language to Chinese' : 'Switch language to English',
  modeTabsAria: 'Conversion mode',
  previewAria: 'Live preview',
  settingsAria: 'Dither settings',
  outputSectionAria: 'Output settings',
  algorithm: 'Algorithm',
  seed: 'Random seed',
  randomSeedTitle: 'Randomize seed',
  layerOptionsAria: 'Layer options',
  mergeTitle: 'Merge adjacent cells of the same color into one vector contour to reduce node count',
  hideOriginalTitle: 'Hide the original layer after generating to compare results',
  closeNotice: 'Dismiss notification',
  close: 'Close',
  restoredTitle: 'Editing an existing result; settings were restored from the result group',
  restoredSide: 'Restored',
  multiTitle: count => `Selected ${count} layers, previewing the first`,
  layersSelectedCompact: count => `${count} layers selected`,
  skipped: count => `${count} skipped`,
  selectedNoCompatible: count => `${count} selected · no compatible layers`,
  noSelection: 'No layer selected',
  noLayersGenerated: 'No layers were generated',
  generationFailed: 'Generation failed. Please try again.',
  unknownError: 'Unknown error',
  sendFailed: 'Could not send the generation request. Please try again.',
  randomGradientFailed: 'Could not apply the random gradient. Please try again.',
  demoVectorGenerated: count =>
    `Generated ${count} vector ${count === 1 ? 'layer' : 'layers'} (demo mode, canvas not modified)`,
  demoRasterGenerated: (count, sizeLabel) =>
    `Generated ${count} raster ${count === 1 ? 'layer' : 'layers'}` +
    `${sizeLabel ? ` · ${sizeLabel}` : ''} (demo mode, canvas not modified)`,
  rasterRenderFailed: 'Raster rendering failed. Please try again.',
  preparingLabel: 'Preparing…',
  generatingVerb: 'Generating',
  renderingRaster: 'Rendering raster',
  writingToCanvas: 'Writing to canvas',
  primaryGeneratingTitle: 'Generating, please wait',
  primaryNoCompatibleTitle: 'No compatible layers to generate',
  primaryExceedsTitle: limitLabel =>
    `Current grid size exceeds the ${limitLabel}-cell limit. Increase the grid size.`,
  previewAriaLabel: (name, width, height, coarse) =>
    `${name} dither preview, ${width} × ${height} px${coarse ? ', preview downsampled' : ''}`,
  previewFailed: error => `Preview failed: ${error}`,
  previewRenderFailed: 'Preview rendering failed',
  previewPagerAria: 'Switch preview layer',
  previewPrevAria: 'Preview previous layer',
  previewNextAria: 'Preview next layer',
  prevLayer: 'Previous layer',
  nextLayer: 'Next layer',
  coarseTitle: 'Preview uses coarser sampling to stay smooth; export still uses full precision',
  emptyGradientTitle: 'Select a layer with a gradient fill',
  emptySolidTitle: 'Select a layer with a solid fill',
  emptySelectLayer: 'Select a layer on the canvas to preview in real time.',
  emptyOtherMode: other =>
    `The current selection has ${other === 'gradient' ? 'gradient' : 'solid'} layers ready to convert.`,
  emptyNoGradientHint:
    'The selected layer has no gradient fill. Fill a random gradient to start, or switch to Solid.',
  emptyNoCompatible: (count, mode) =>
    `Selected ${count} ${count === 1 ? 'layer' : 'layers'}, but none has a fill usable in ${
      mode === 'gradient' ? 'Gradient' : 'Solid'
    } mode.`,
  spacingSliderAria: 'Grid size slider',
  colorPairSectionAria: 'Color pair settings',
  swatchAria: (label, hex) => `Color ${label}, ${hex}`,
  opacityAria: label => `Color ${label} opacity`,
  mixRatioAria: 'Color B area share',
};

const ZH: UiCopy = {
  htmlLang: 'zh-CN',
  langSwitchAria: target => (target === 'zh' ? '切换为中文' : '切换为英文'),
  modeTabsAria: '转换模式',
  previewAria: '实时预览',
  settingsAria: '仿色参数',
  outputSectionAria: '输出设置',
  algorithm: '算法',
  seed: '随机种子',
  randomSeedTitle: '随机生成种子',
  layerOptionsAria: '图层选项',
  mergeTitle: '将同一颜色相邻的格子合并为一个矢量轮廓，减少节点数量',
  hideOriginalTitle: '生成后隐藏原始图层，便于对比结果',
  closeNotice: '关闭提示',
  close: '关闭',
  restoredTitle: '正在编辑已有结果，参数已从结果组回填',
  restoredSide: '已回填',
  multiTitle: count => `已选 ${count} 个图层，预览首个`,
  layersSelectedCompact: count => `已选 ${count} 个图层`,
  skipped: count => `跳过 ${count} 个`,
  selectedNoCompatible: count => `已选 ${count} 个图层 · 无兼容图层`,
  noSelection: '未选择图层',
  noLayersGenerated: '未生成任何图层',
  generationFailed: '生成失败，请重试。',
  unknownError: '未知错误',
  sendFailed: '无法发送生成指令，请重试。',
  randomGradientFailed: '无法应用随机渐变，请重试。',
  demoVectorGenerated: count => `已生成 ${count} 个矢量图层（演示模式，未写入画布）`,
  demoRasterGenerated: (count, sizeLabel) =>
    `已生成 ${count} 个像素图图层${sizeLabel ? `（${sizeLabel}）` : ''}（演示模式，未写入画布）`,
  rasterRenderFailed: '像素图渲染失败，请重试。',
  preparingLabel: '准备中…',
  generatingVerb: '生成中',
  renderingRaster: '渲染像素图',
  writingToCanvas: '写入画布',
  primaryGeneratingTitle: '正在生成，请稍候',
  primaryNoCompatibleTitle: '当前没有可生成的兼容图层',
  primaryExceedsTitle: limitLabel => `当前格距超过 ${limitLabel} 格上限，请增大格距`,
  previewAriaLabel: (name, width, height, coarse) =>
    `${name} 仿色预览，${width} × ${height} 像素${coarse ? '，预览已降采样' : ''}`,
  previewFailed: error => `预览失败：${error}`,
  previewRenderFailed: '预览渲染失败',
  previewPagerAria: '切换预览图层',
  previewPrevAria: '预览上一个图层',
  previewNextAria: '预览下一个图层',
  prevLayer: '上一个图层',
  nextLayer: '下一个图层',
  coarseTitle: '预览使用较粗采样以保持流畅，导出仍使用完整精度',
  emptyGradientTitle: '请选择带渐变填充的图层',
  emptySolidTitle: '请选择纯色填充的图层',
  emptySelectLayer: '在画布中选中图层即可实时预览。',
  emptyOtherMode: other => `当前选区包含可转换的${other === 'gradient' ? '渐变' : '纯色'}图层。`,
  emptyNoGradientHint: '当前图层没有渐变填充，可一键填充随机渐变，或切换到色块模式。',
  emptyNoCompatible: (count, mode) =>
    `已选 ${count} 个图层，但没有可用于${mode === 'gradient' ? '渐变' : '色块'}模式的图层。`,
  spacingSliderAria: '格距滑块',
  colorPairSectionAria: '双色设置',
  swatchAria: (label, hex) => `颜色 ${label}，${hex}`,
  opacityAria: label => `颜色 ${label} 不透明度`,
  mixRatioAria: 'B 色面积占比',
};

export const UI_COPY: Record<Locale, UiCopy> = {
  en: EN,
  zh: ZH,
};

export function getUiCopy(locale: Locale): UiCopy {
  return UI_COPY[locale] ?? UI_COPY.en;
}
