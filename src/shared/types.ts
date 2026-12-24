export type DitherMode = 'gradient' | 'solid';

export type DitherAlgorithm = 'bayer8' | 'bayer4' | 'blueNoise' | 'random' | 'atkinson';

export type OutputFormat = 'vector' | 'raster';

export type Locale = 'en' | 'zh';

/** 通道范围与 Figma API 一致：r/g/b ∈ [0,1]，a ∈ [0,1] */
export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type GradientKind =
  | 'GRADIENT_LINEAR'
  | 'GRADIENT_RADIAL'
  | 'GRADIENT_ANGULAR'
  | 'GRADIENT_DIAMOND';

export interface GradientStopData {
  position: number;
  color: RGBA;
}

export interface GradientData {
  type: GradientKind;
  /** [[a, c, tx], [b, d, ty]]：将归一化图层坐标映射到渐变空间 */
  transform: [[number, number, number], [number, number, number]];
  stops: GradientStopData[];
  opacity: number;
}

export interface SolidData {
  color: RGBA;
  opacity: number;
}

export interface DitherConfig {
  mode: DitherMode;
  algorithm: DitherAlgorithm;
  outputFormat: OutputFormat;
  size: number; // 格距 (px)
  seed: number; // 随机种子 (整数, 默认 1)
  merge: boolean; // 矢量模式是否按颜色合并相邻轮廓 (默认 true)
  hideOriginal: boolean; // 是否隐藏原图层 (默认 true)
  // solid 模式双色参数
  colorA: string; // #RRGGBB
  colorB: string; // #RRGGBB
  opacityA: number; // 0..100
  opacityB: number; // 0..100
  mixRatio: number; // 0..100 (B 色面积占比)
  pairSourceId: string; // 上次自动生成双色对的源节点 ID
}

export interface SourceNodeInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  opacity: number;
  gradient?: GradientData;
  solid?: SolidData;
  isResultGroup?: boolean;
  savedConfig?: DitherConfig;
  sourceId?: string;
}
