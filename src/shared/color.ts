import type { RGBA } from './types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 输入 0..1，输出 `#RRGGBB` 大写 */
export function rgbToHex(r: number, g: number, b: number): string {
  const channel = (v: number) => {
    const n = Math.round(clamp01(v) * 255);
    return n.toString(16).padStart(2, '0').toUpperCase();
  };
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** 输入 `#RRGGBB` / `#RGB`，输出 0..1 */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!match) throw new Error(`无效的颜色值：${hex}`);
  let h = match[1];
  if (h.length === 3) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  return {
    r: parseInt(h.slice(0, 2), 16) / 255,
    g: parseInt(h.slice(2, 4), 16) / 255,
    b: parseInt(h.slice(4, 6), 16) / 255,
  };
}

/**
 * 参考 Old Dither 的 nearbyPair：各通道 ±min(0.16, c, 1-c)，
 * 全为 0 或 1 时轻微偏移 r 通道 0.04，默认面积比 50。
 */
export function nearbyPair(color: RGBA): { colorA: string; colorB: string; mixRatio: number } {
  const channels = [clamp01(color.r), clamp01(color.g), clamp01(color.b)];
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  let changed = false;
  for (let i = 0; i < 3; i++) {
    const c = channels[i];
    const delta = Math.min(0.16, c, 1 - c);
    a[i] = c - delta;
    b[i] = c + delta;
    if (delta > 0) changed = true;
  }
  if (!changed) {
    b[0] = channels[0] === 0 ? 0.04 : 0.96;
  }
  return {
    colorA: rgbToHex(a[0], a[1], a[2]),
    colorB: rgbToHex(b[0], b[1], b[2]),
    mixRatio: 50,
  };
}
