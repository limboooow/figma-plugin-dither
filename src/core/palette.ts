import { hexToRgb, rgbToHex } from '../shared/color';
import type { GradientStopData, RGBA } from '../shared/types';

/* -------------------------------------------------------------------------- */
/*  OKLCH / OKLab ↔ sRGB 数学转换                                             */
/* -------------------------------------------------------------------------- */

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * OKLCH → OKLab：极坐标 (L, C, h) 展开为直角坐标 (L, a, b)。
 */
export function oklchToOklab(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  return [l, c * Math.cos(h), c * Math.sin(h)];
}

/**
 * OKLab → 线性 sRGB（Björn Ottosson 标准矩阵），可能超出 [0, 1] 色域。
 */
export function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * 线性 sRGB → gamma 编码 sRGB（标准 sRGB 传递函数，保留负值以便色域判定）。
 */
export function linearToSrgb(x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x <= 0.0031308) return 12.92 * x;
  return 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** 判断 gamma 编码后的 sRGB 三通道是否严格落入 [0, 1]^3 色域 */
export function isInSrgbGamut(r: number, g: number, b: number): boolean {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  const ok = (v: number) => v >= 0 && v <= 1;
  return ok(r) && ok(g) && ok(b);
}

/**
 * 色域安全裁剪：固定 L 与 H，二分收缩彩度 C，直到 sRGB 严格落入 [0, 1]^3。
 * 相比逐通道粗暴 clamp，可保留色相与感知明度，避免偏色。
 */
export function oklchToSafeSrgb(l: number, c: number, hDeg: number): RGBA {
  const L = clamp01(Number.isFinite(l) ? l : 0);
  const C = Number.isFinite(c) && c > 0 ? c : 0;
  const hue = Number.isFinite(hDeg) ? hDeg : 0;

  const encode = (chroma: number): [number, number, number] => {
    const [labL, a, b] = oklchToOklab(L, chroma, hue);
    const [lr, lg, lb] = oklabToLinearSrgb(labL, a, b);
    return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
  };

  let rgb = encode(C);
  if (!isInSrgbGamut(rgb[0], rgb[1], rgb[2])) {
    let low = 0;
    let high = C;
    for (let i = 0; i < 32; i++) {
      const mid = (low + high) / 2;
      const test = encode(mid);
      if (isInSrgbGamut(test[0], test[1], test[2])) low = mid;
      else high = mid;
    }
    rgb = encode(low);
  }
  return { r: clamp01(rgb[0]), g: clamp01(rgb[1]), b: clamp01(rgb[2]), a: 1 };
}

/** gamma 编码 sRGB → 线性 sRGB */
export function srgbToLinear(x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x <= 0.04045) return x / 12.92;
  return Math.pow((x + 0.055) / 1.055, 2.4);
}

/** sRGB (0..1) → OKLab，用于对既有色板做感知明度 / 彩度检验 */
export function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

export interface OklchColor {
  l: number;
  c: number;
  h: number;
}

/** sRGB (0..1) → OKLCH，h ∈ [0, 360) */
export function srgbToOklch(r: number, g: number, b: number): OklchColor {
  const [l, a, bb] = srgbToOklab(r, g, b);
  const c = Math.hypot(a, bb);
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l, c, h };
}

/** 将 RGBA 转为 hex 字符串（忽略 alpha） */
export function rgbaToHex(color: RGBA): string {
  return rgbToHex(color.r, color.g, color.b);
}

/* -------------------------------------------------------------------------- */
/*  色板数据结构与签名                                                         */
/* -------------------------------------------------------------------------- */

export interface CuratedStop {
  position: number;
  hex: string;
}

export interface CuratedPalette {
  id: string;
  name: string;
  stops: ReadonlyArray<CuratedStop>;
}

export function stopsFromHex(
  stops: ReadonlyArray<{ position: number; hex: string }>,
): GradientStopData[] {
  return stops.map(stop => {
    const { r, g, b } = hexToRgb(stop.hex);
    return { position: stop.position, color: { r, g, b, a: 1 } };
  });
}

/** 由色标生成稳定签名：颜色 hex + 位置（三舍五入到 3 位） */
export function gradientSignature(stops: GradientStopData[]): string {
  return stops
    .map(stop => {
      const pos = Math.round(stop.position * 1000) / 1000;
      return `${rgbaToHex(stop.color)}@${pos}`;
    })
    .join('|');
}

/* -------------------------------------------------------------------------- */
/*  内置 24 套精选大师渐变（均满足首尾 OKLCH 明度差 ≥ 0.35）                   */
/* -------------------------------------------------------------------------- */

export const CURATED_GRADIENT_PALETTES: readonly CuratedPalette[] = [
  {
    id: 'riso-berry-milk',
    name: 'Risograph · Berry & Milk',
    stops: [
      { position: 0, hex: '#1C2E6B' },
      { position: 0.5, hex: '#F0507E' },
      { position: 1, hex: '#FFE9D6' },
    ],
  },
  {
    id: 'riso-teal-tangerine',
    name: 'Risograph · Teal & Tangerine',
    stops: [
      { position: 0, hex: '#0E3B43' },
      { position: 1, hex: '#F07C33' },
    ],
  },
  {
    id: 'riso-violet-citrus',
    name: 'Risograph · Violet & Citrus',
    stops: [
      { position: 0, hex: '#33175C' },
      { position: 1, hex: '#C9E265' },
    ],
  },
  {
    id: 'riso-ink-blush',
    name: 'Risograph · Ink & Blush',
    stops: [
      { position: 0, hex: '#17203B' },
      { position: 0.48, hex: '#E85D75' },
      { position: 1, hex: '#FCE3D2' },
    ],
  },
  {
    id: 'sunset-ember',
    name: 'Sunset · Ember & Honey',
    stops: [
      { position: 0, hex: '#2B1B4A' },
      { position: 0.5, hex: '#D9483B' },
      { position: 1, hex: '#FFC978' },
    ],
  },
  {
    id: 'sunset-apricot',
    name: 'Sunset · Plum & Apricot',
    stops: [
      { position: 0, hex: '#4A1B33' },
      { position: 1, hex: '#FFC08A' },
    ],
  },
  {
    id: 'cyber-indigo-cyan',
    name: 'Cyber · Indigo & Cyan',
    stops: [
      { position: 0, hex: '#0B1033' },
      { position: 0.5, hex: '#4C5BFF' },
      { position: 1, hex: '#4FE3E8' },
    ],
  },
  {
    id: 'cyber-violet-magenta',
    name: 'Cyber · Violet & Magenta',
    stops: [
      { position: 0, hex: '#1A052E' },
      { position: 1, hex: '#F264D8' },
    ],
  },
  {
    id: 'film-forest-linen',
    name: 'Film · Forest & Linen',
    stops: [
      { position: 0, hex: '#14261F' },
      { position: 0.5, hex: '#4C7A58' },
      { position: 1, hex: '#E8D7B4' },
    ],
  },
  {
    id: 'film-moss-butter',
    name: 'Film · Moss & Butter',
    stops: [
      { position: 0, hex: '#1E2B1A' },
      { position: 1, hex: '#F2E3A0' },
    ],
  },
  {
    id: 'retro-mustard-cream',
    name: 'Retro Poster · Mustard & Cream',
    stops: [
      { position: 0, hex: '#2A1B12' },
      { position: 0.5, hex: '#D68A2A' },
      { position: 1, hex: '#F7E3B5' },
    ],
  },
  {
    id: 'retro-brick-paper',
    name: 'Retro Poster · Brick & Paper',
    stops: [
      { position: 0, hex: '#3A1512' },
      { position: 0.5, hex: '#C84B31' },
      { position: 1, hex: '#F1CDA0' },
    ],
  },
  {
    id: 'bauhaus-navy-red-gold',
    name: 'Bauhaus · Navy, Red & Gold',
    stops: [
      { position: 0, hex: '#14213D' },
      { position: 0.5, hex: '#E63946' },
      { position: 1, hex: '#F9C74F' },
    ],
  },
  {
    id: 'bauhaus-cobalt-amber',
    name: 'Bauhaus · Cobalt & Amber',
    stops: [
      { position: 0, hex: '#0D2C54' },
      { position: 1, hex: '#F7B955' },
    ],
  },
  {
    id: 'cream-mocha-curd',
    name: 'Cream · Mocha & Curd',
    stops: [
      { position: 0, hex: '#5C3F33' },
      { position: 1, hex: '#F5E0C3' },
    ],
  },
  {
    id: 'cream-sage-milk',
    name: 'Cream · Sage & Milk',
    stops: [
      { position: 0, hex: '#33473C' },
      { position: 1, hex: '#F3EBD6' },
    ],
  },
  {
    id: 'ink-green-lime',
    name: 'High Contrast · Ink Green & Pale Lime',
    stops: [
      { position: 0, hex: '#071F1A' },
      { position: 0.52, hex: '#1E7A57' },
      { position: 1, hex: '#E4F2D3' },
    ],
  },
  {
    id: 'klein-blue-ice',
    name: 'High Contrast · Klein Blue & Ice',
    stops: [
      { position: 0, hex: '#050B24' },
      { position: 0.5, hex: '#0A2FA7' },
      { position: 1, hex: '#DCE6FF' },
    ],
  },
  {
    id: 'mint-coral-soda',
    name: 'Soda · Mint, Coral & Cream',
    stops: [
      { position: 0, hex: '#123E3A' },
      { position: 0.46, hex: '#F26D5B' },
      { position: 1, hex: '#FFE8DC' },
    ],
  },
  {
    id: 'plum-peach-blush',
    name: 'Blush · Plum, Rose & Peach',
    stops: [
      { position: 0, hex: '#2E1236' },
      { position: 0.52, hex: '#D6597A' },
      { position: 1, hex: '#FFE0C2' },
    ],
  },
  {
    id: 'olive-terracotta-clay',
    name: 'Clay · Olive, Terracotta & Sand',
    stops: [
      { position: 0, hex: '#242A12' },
      { position: 0.5, hex: '#B0663A' },
      { position: 1, hex: '#F0D9B5' },
    ],
  },
  {
    id: 'ocean-coral-sun',
    name: 'Ocean · Deep Sea, Lagoon & Sun',
    stops: [
      { position: 0, hex: '#08324F' },
      { position: 0.5, hex: '#1E9BB0' },
      { position: 1, hex: '#FFE9A8' },
    ],
  },
  {
    id: 'mono-obsidian-sand',
    name: 'Monochrome · Obsidian & Sand',
    stops: [
      { position: 0, hex: '#121212' },
      { position: 0.5, hex: '#9C7B54' },
      { position: 1, hex: '#F3E9D8' },
    ],
  },
  {
    id: 'electric-lime-night',
    name: 'Electric · Night Green & Acid Lime',
    stops: [
      { position: 0, hex: '#101C08' },
      { position: 0.55, hex: '#6FD42B' },
      { position: 1, hex: '#F2FBD0' },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/*  OKLCH 感知和谐渐变算法                                                      */
/* -------------------------------------------------------------------------- */

export type HarmonyRule = 'analogous' | 'split-complementary' | 'complementary' | 'triadic';

const HARMONY_RULES: readonly HarmonyRule[] = [
  'analogous',
  'split-complementary',
  'complementary',
  'triadic',
];

const GAMUT_SAFE_CHROMA_MIN = 0.09;
const GAMUT_SAFE_CHROMA_MAX = 0.21;
const MIN_LIGHTNESS_CONTRAST = 0.35;

function rand(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

function normalizeHue(h: number): number {
  const wrapped = h % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * 生成一组 OKLCH 感知和谐的 2–3 色渐变（专为点阵仿色优化）：
 *  - 4 种和谐规则随机：邻近色 / 分裂互补 / 互补 / 三色和谐
 *  - 明度阶梯严格分离（首尾 OKLCH L 差 ≥ 0.35），避免点阵中两色糊在一起
 *  - 彩度被限制在安全区间，暗部深沉、中段高饱和、亮部清透不荧光
 *  - 通过二分色域映射确保所有输出严格落入 sRGB [0, 1]^3
 */
export function generateOklchGradientStops(rng: () => number = Math.random): GradientStopData[] {
  const r = (): number => {
    const v = rng();
    if (!Number.isFinite(v)) return 0.5;
    return v <= 0 ? 0 : v >= 1 ? 0.999999 : v;
  };

  const baseH = r() * 360;
  const rule = HARMONY_RULES[Math.floor(r() * HARMONY_RULES.length)];
  const count = r() < 0.5 ? 2 : 3;

  // 1) 色相规划
  let hues: number[];
  if (rule === 'analogous') {
    const dir = r() < 0.5 ? 1 : -1;
    const spread = rand(r, 25, 55);
    hues = count === 3 ? [baseH, baseH + dir * spread * 0.45, baseH + dir * spread] : [baseH, baseH + dir * spread];
  } else if (rule === 'split-complementary') {
    const h1 = baseH + rand(r, 145, 165);
    const h2 = baseH + rand(r, 195, 215);
    hues = count === 3 ? [baseH, h1, h2] : [baseH, h1];
  } else if (rule === 'complementary') {
    const comp = baseH + rand(r, 165, 195);
    // 中间过渡色偏向暖侧或冷侧，避免互补色直接混合得到脏灰
    const warmSide = r() < 0.5;
    const midHue = warmSide ? baseH + rand(r, 55, 100) : baseH + rand(r, 260, 305);
    hues = count === 3 ? [baseH, midHue, comp] : [baseH, comp];
  } else {
    const h1 = baseH + rand(r, 110, 130);
    const h2 = baseH + rand(r, 222, 248);
    hues = count === 3 ? [baseH, h1, h2] : [baseH, h1];
  }

  // 2) 明度阶梯：深 →（中高饱和）→ 浅亮
  const lStart = rand(r, 0.22, 0.4);
  const lEndMin = Math.max(0.76, lStart + MIN_LIGHTNESS_CONTRAST);
  const lEnd = rand(r, lEndMin, 0.93);

  // 3) 安全彩度：暗部克制、中段最饱满、亮部柔和
  const cStart = rand(r, GAMUT_SAFE_CHROMA_MIN, 0.16);
  const cEnd = rand(r, GAMUT_SAFE_CHROMA_MIN, 0.12);

  const stops: GradientStopData[] = [];
  if (count === 2) {
    stops.push({
      position: 0,
      color: oklchToSafeSrgb(lStart, cStart, normalizeHue(hues[0])),
    });
    stops.push({
      position: 1,
      color: oklchToSafeSrgb(lEnd, cEnd, normalizeHue(hues[1])),
    });
    return stops;
  }

  const lMidRaw = lerp(lStart, lEnd, rand(r, 0.42, 0.56));
  const lMid = Math.min(lEnd - 0.08, Math.max(lStart + 12 / 100, lMidRaw));
  const cMid = rand(r, 0.15, GAMUT_SAFE_CHROMA_MAX);
  const midPos = rand(r, 0.45, 0.55);

  stops.push({
    position: 0,
    color: oklchToSafeSrgb(lStart, cStart, normalizeHue(hues[0])),
  });
  stops.push({
    position: Math.round(midPos * 100) / 100,
    color: oklchToSafeSrgb(lMid, cMid, normalizeHue(hues[1])),
  });
  stops.push({
    position: 1,
    color: oklchToSafeSrgb(lEnd, cEnd, normalizeHue(hues[2])),
  });
  return stops;
}

/* -------------------------------------------------------------------------- */
/*  混合入口：精选色板 + OKLCH 生成                                             */
/* -------------------------------------------------------------------------- */

export type GradientSource = 'curated' | 'oklch';

export interface GenerateHarmoniousOptions {
  /** 上一次使用的签名；命中时自动重抽（最多 5 次） */
  avoidSignature?: string;
  /** 默认 'mixed'：50% 精选 / 50% OKLCH 算法 */
  prefer?: 'curated' | 'oklch' | 'mixed';
  rng?: () => number;
}

export interface GeneratedGradient {
  stops: GradientStopData[];
  source: GradientSource;
  signature: string;
}

const MAX_REROLL_ATTEMPTS = 6; // 首次 + 最多 5 次重抽

export function generateHarmoniousGradientStops(
  options: GenerateHarmoniousOptions = {},
): GeneratedGradient {
  const { avoidSignature, prefer = 'mixed', rng = Math.random } = options;
  const roll = (): number => {
    const v = rng();
    if (!Number.isFinite(v)) return 0;
    return v <= 0 ? 0 : v >= 1 ? 0.999999 : v;
  };

  let last: GeneratedGradient | null = null;
  for (let attempt = 0; attempt < MAX_REROLL_ATTEMPTS; attempt++) {
    let source: GradientSource;
    if (prefer === 'curated') source = 'curated';
    else if (prefer === 'oklch') source = 'oklch';
    else source = roll() < 0.5 ? 'curated' : 'oklch';

    let stops: GradientStopData[];
    if (source === 'curated') {
      const index = Math.min(
        CURATED_GRADIENT_PALETTES.length - 1,
        Math.floor(roll() * CURATED_GRADIENT_PALETTES.length),
      );
      stops = stopsFromHex(CURATED_GRADIENT_PALETTES[index].stops);
    } else {
      stops = generateOklchGradientStops(rng);
    }

    const signature = gradientSignature(stops);
    last = { stops, source, signature };
    if (!avoidSignature || signature !== avoidSignature) return last;
  }
  // 极端情况下（rng 恒定）重抽耗尽，返回最后一次结果
  return last as GeneratedGradient;
}
