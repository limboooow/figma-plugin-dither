import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { traceMergedPathsByColor, extractUnmergedRects } from '../src/core/contour';
import { generateDitherGrid } from '../src/core/dither';
import { DEFAULT_CONFIG, PLUGIN_DATA_KEY } from '../src/shared/constants';
import { LOCALE_STORAGE_KEY } from '../src/shared/i18n';
import type { SavedPluginMetadata } from '../src/shared/messages';
import type {
  DitherConfig,
  GradientData,
  GradientStopData,
  SolidData,
} from '../src/shared/types';
import {
  generateRasterForTarget,
  generateVectorForTarget,
  isTargetCompatible,
} from '../src/plugin/generator';
import { extractPaintData, inspectSelection, parseSavedMetadata } from '../src/plugin/selection';
import { logError, logInfo, logWarn } from '../src/plugin/logger';

(globalThis as unknown as { __html__?: string }).__html__ = '<html></html>';

type Mat = [[number, number, number], [number, number, number]];

function cloneMat(m: Mat): Mat {
  return [
    [m[0][0], m[0][1], m[0][2]],
    [m[1][0], m[1][1], m[1][2]],
  ];
}

function multiply(a: Mat, b: Mat): Mat {
  return [
    [
      a[0][0] * b[0][0] + a[0][1] * b[1][0],
      a[0][0] * b[0][1] + a[0][1] * b[1][1],
      a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2],
    ],
    [
      a[1][0] * b[0][0] + a[1][1] * b[1][0],
      a[1][0] * b[0][1] + a[1][1] * b[1][1],
      a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2],
    ],
  ];
}

function normalizePathData(
  data: string,
): { data: string; minX: number; minY: number; width: number; height: number } | null {
  const tokens = data.trim().split(/\s+/);
  const coords: number[] = [];
  for (const token of tokens) {
    if (token === 'M' || token === 'L' || token === 'Z' || token === 'z') continue;
    const value = Number(token);
    if (Number.isFinite(value)) coords.push(value);
  }
  if (coords.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    minX = Math.min(minX, coords[i]);
    maxX = Math.max(maxX, coords[i]);
    minY = Math.min(minY, coords[i + 1]);
    maxY = Math.max(maxY, coords[i + 1]);
  }
  let coordIndex = 0;
  const out = tokens.map(token => {
    if (token === 'M' || token === 'L') return token;
    if (token === 'Z' || token === 'z') return 'Z';
    const value = Number(token);
    const isX = coordIndex % 2 === 0;
    coordIndex++;
    const shifted = value - (isX ? minX : minY);
    return String(Math.round(shifted * 10000) / 10000);
  });
  return { data: out.join(' '), minX, minY, width: maxX - minX, height: maxY - minY };
}

class FakeNode {
  id: string;
  type: string;
  name = '';
  removed = false;
  visible = true;
  opacity = 1;
  isMask = false;
  maskType: 'ALPHA' | 'VECTOR' | 'LUMINANCE' = 'ALPHA';
  fills: unknown = [];
  strokes: unknown[] = [];
  width = 0;
  height = 0;
  rel: Mat = [
    [1, 0, 0],
    [0, 1, 0],
  ];
  parent: FakeNode | null = null;
  children: FakeNode[] | null = null;
  selection: FakeNode[] = [];
  private pluginData = new Map<string, string>();
  private paths: Array<{ windingRule: string; data: string }> = [];
  private eventListeners = new Map<string, Set<(event: any) => void>>();

  on(type: string, callback: (event: any) => void): void {
    let bucket = this.eventListeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.eventListeners.set(type, bucket);
    }
    bucket.add(callback);
  }
  off(type: string, callback: (event: any) => void): void {
    this.eventListeners.get(type)?.delete(callback);
  }
  emit(type: string, event: any): void {
    for (const callback of [...(this.eventListeners.get(type) ?? [])]) {
      callback(event);
    }
  }

  constructor(id: string, type: string) {
    this.id = id;
    this.type = type;
  }

  get x(): number {
    return this.rel[0][2];
  }
  set x(v: number) {
    this.rel[0][2] = v;
  }
  get y(): number {
    return this.rel[1][2];
  }
  set y(v: number) {
    this.rel[1][2] = v;
  }
  get relativeTransform(): Mat {
    return cloneMat(this.rel);
  }
  set relativeTransform(m: Mat) {
    this.rel = cloneMat(m);
  }
  get absoluteTransform(): Mat {
    if (this.type === 'PAGE' || !this.parent) return cloneMat(this.rel);
    return multiply(this.parent.absoluteTransform, this.rel);
  }

  get vectorPaths(): Array<{ windingRule: string; data: string }> {
    return this.paths;
  }
  set vectorPaths(paths: Array<{ windingRule: string; data: string }>) {
    this.paths = paths ?? [];
    if (this.paths.length === 0) return;
    const norm = normalizePathData(this.paths[0].data);
    if (!norm) return;
    this.paths = this.paths.map((p, i) =>
      i === 0 ? { windingRule: p.windingRule, data: norm.data } : p,
    );
    this.rel = [
      [this.rel[0][0], this.rel[0][1], this.rel[0][2] + norm.minX],
      [this.rel[1][0], this.rel[1][1], this.rel[1][2] + norm.minY],
    ];
    this.width = norm.width;
    this.height = norm.height;
  }

  getPluginData(key: string): string {
    return this.pluginData.get(key) ?? '';
  }
  setPluginData(key: string, value: string): void {
    if (value === '') this.pluginData.delete(key);
    else this.pluginData.set(key, value);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  insertChild(index: number, child: FakeNode): void {
    if (!this.children) throw new Error('Not a container');
    if (child.parent && child.parent.children) {
      const current = child.parent.children.indexOf(child);
      if (current >= 0) child.parent.children.splice(current, 1);
    }
    if (index < 0 || index > this.children.length) {
      throw new Error(`insertChild index out of range: ${index}`);
    }
    this.children.splice(index, 0, child);
    child.parent = this;
  }

  appendChild(child: FakeNode): void {
    if (!this.children) throw new Error('Not a container');
    this.insertChild(this.children.length, child);
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    if (this.parent && this.parent.children) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
    }
    for (const child of this.children ?? []) child.removed = true;
  }

  clone(): FakeNode {
    if (!this.parent || !this.parent.children) {
      throw new Error('Cannot clone without a parent');
    }
    const copy = makeNode(nextId(), this.type);
    copy.name = this.name;
    copy.visible = this.visible;
    copy.opacity = this.opacity;
    copy.width = this.width;
    copy.height = this.height;
    copy.rel = cloneMat(this.rel);
    copy.fills = Array.isArray(this.fills)
      ? this.fills.map(fill => ({ ...(fill as object) }))
      : this.fills;
    copy.strokes = [];
    copy.isMask = this.isMask;
    copy.maskType = this.maskType;
    copy.pluginData = new Map(this.pluginData);
    copy.paths = this.paths.map(p => ({ ...p }));
    const index = this.parent.children.indexOf(this);
    this.parent.children.splice(index + 1, 0, copy);
    copy.parent = this.parent;
    return copy;
  }
}

let idCounter = 0;
let registry = new Map<string, FakeNode>();

function nextId(): string {
  idCounter++;
  return `1:${idCounter}`;
}

function makeNode(id: string, type: string): FakeNode {
  const node = new FakeNode(id, type);
  if (type === 'PAGE' || type === 'GROUP' || type === 'FRAME') node.children = [];
  registry.set(id, node);
  return node;
}

interface MockFigma {
  currentPage: FakeNode;
  mixed: symbol;
  editorType: string;
  apiVersion: string;
  ui: {
    onmessage: ((message: any) => void) | null;
    postMessage(message: any): void;
    resize(width: number, height: number): void;
  };
  uiMessages: any[];
  showUIOptions: any[];
  storageData: Map<string, unknown>;
  clientStorage: {
    getAsync(key: string): Promise<unknown>;
    setAsync(key: string, value: unknown): Promise<void>;
  };
  showUI(html: string, options?: unknown): void;
  on(type: string, callback: (...args: any[]) => void): void;
  off(type: string, callback: (...args: any[]) => void): void;
  emitFigma(type: string, ...args: any[]): void;
  getNodeByIdAsync(id: string): Promise<FakeNode | null>;
  createVector(): FakeNode;
  createRectangle(): FakeNode;
  createImage(bytes: Uint8Array): { hash: string; bytes: Uint8Array };
  group(nodes: FakeNode[], parent: FakeNode, index?: number): FakeNode;
}

let mock: MockFigma;

function installMock(): MockFigma {
  idCounter = 0;
  registry = new Map();
  const page = makeNode('page', 'PAGE');
  const images: Array<{ hash: string; bytes: Uint8Array }> = [];
  const uiMessages: any[] = [];
  const showUIOptions: any[] = [];
  const storageData = new Map<string, unknown>();
  const figmaListeners = new Map<string, Set<(...args: any[]) => void>>();
  const figmaMock: MockFigma = {
    currentPage: page,
    mixed: Symbol('mixed'),
    editorType: 'figma',
    apiVersion: '1.0.0',
    ui: {
      onmessage: null,
      postMessage(message: any) {
        uiMessages.push(message);
      },
      resize() {},
    },
    uiMessages,
    showUIOptions,
    storageData,
    clientStorage: {
      async getAsync(key: string) {
        return storageData.get(key);
      },
      async setAsync(key: string, value: unknown) {
        storageData.set(key, value);
      },
    },
    showUI(_html, options) {
      showUIOptions.push(options);
    },
    on(type, callback) {
      let bucket = figmaListeners.get(type);
      if (!bucket) {
        bucket = new Set();
        figmaListeners.set(type, bucket);
      }
      bucket.add(callback);
    },
    off(type, callback) {
      figmaListeners.get(type)?.delete(callback);
    },
    emitFigma(type, ...args) {
      for (const callback of [...(figmaListeners.get(type) ?? [])]) {
        callback(...args);
      }
    },
    async getNodeByIdAsync(id: string) {
      const node = registry.get(id);
      return node ?? null;
    },
    createVector() {
      const node = makeNode(nextId(), 'VECTOR');
      page.appendChild(node);
      return node;
    },
    createRectangle() {
      const node = makeNode(nextId(), 'RECTANGLE');
      node.width = 100;
      node.height = 100;
      page.appendChild(node);
      return node;
    },
    createImage(bytes: Uint8Array) {
      const image = { hash: `hash-${images.length + 1}`, bytes };
      images.push(image);
      return image;
    },
    group(nodes: FakeNode[], parent: FakeNode, index?: number) {
      const group = makeNode(nextId(), 'GROUP');
      for (const node of nodes) {
        if (node.parent && node.parent.children) {
          const current = node.parent.children.indexOf(node);
          if (current >= 0) node.parent.children.splice(current, 1);
        }
        group.children!.push(node);
        node.parent = group;
      }
      const insertAt = index === undefined ? parent.children!.length : index;
      parent.insertChild(insertAt, group);
      return group;
    },
  };
  (globalThis as unknown as { figma: MockFigma }).figma = figmaMock;
  return figmaMock;
}

function config(overrides: Partial<DitherConfig> = {}): DitherConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

function metadataOf(node: FakeNode): SavedPluginMetadata | null {
  const raw = node.getPluginData(PLUGIN_DATA_KEY);
  return raw ? (JSON.parse(raw) as SavedPluginMetadata) : null;
}

function linearGradient(opacity = 1): GradientPaint {
  return {
    type: 'GRADIENT_LINEAR',
    gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [
      { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
      { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
    ],
    opacity,
  };
}

function solidPaint(r: number, g: number, b: number, opacity = 1): SolidPaint {
  return { type: 'SOLID', color: { r, g, b }, opacity };
}

describe('plugin selection', () => {
  beforeEach(() => {
    mock = installMock();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('提取最顶层可见渐变与最顶层可见纯色', () => {
    const rect = makeNode(nextId(), 'RECTANGLE');
    rect.width = 8;
    rect.height = 6;
    rect.opacity = 0.5;
    rect.fills = [
      solidPaint(0, 0, 1, 0.8),
      { ...solidPaint(1, 0, 0), visible: false },
      linearGradient(0.6),
    ];
    mock.currentPage.selection = [rect];

    const info = extractPaintData(rect as never)!;
    expect(info.gradient?.type).toBe('GRADIENT_LINEAR');
    expect(info.gradient?.opacity).toBe(0.6);
    expect(info.gradient?.stops).toHaveLength(2);
    expect(info.solid?.opacity).toBe(0.8);
    expect(info.solid?.color).toEqual({ r: 0, g: 0, b: 1, a: 0.8 });
  });

  it('fills 为 mixed 或非数组时视为无有效填充', async () => {
    const rect = makeNode(nextId(), 'TEXT');
    rect.width = 10;
    rect.height = 10;
    rect.fills = mock.mixed;
    mock.currentPage.selection = [rect];
    const { summary, resolved } = await inspectSelection();
    expect(summary.items).toEqual([]);
    expect(summary.skippedCount).toBe(1);
    expect(resolved).toEqual([]);
  });

  it('支持普通源图层、跳过不支持/无填充图层并统计数量', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '渐变矩形';
    source.width = 8;
    source.height = 8;
    source.opacity = 0.5;
    source.fills = [solidPaint(1, 0, 0, 1), linearGradient(0.7)];
    const group = makeNode(nextId(), 'GROUP');
    const empty = makeNode(nextId(), 'ELLIPSE');
    empty.width = 4;
    empty.height = 4;
    empty.fills = [];
    mock.currentPage.selection = [source, group, empty];

    const { summary, resolved } = await inspectSelection();
    expect(summary.totalSelected).toBe(3);
    expect(summary.skippedCount).toBe(2);
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      id: source.id,
      name: '渐变矩形',
      width: 8,
      height: 8,
      opacity: 0.5,
    });
    expect(summary.items[0].isResultGroup).toBeUndefined();
    expect(summary.restoredFromResult).toBeUndefined();
    expect(resolved[0].sourceNode).toBe(source);
    expect(resolved[0].previousResultNode).toBeNull();
  });

  it('选中已有结果组时通过 getNodeByIdAsync 找回原图层并回填配置', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '源';
    source.width = 12;
    source.height = 12;
    source.fills = [linearGradient(0.5)];
    const result = makeNode(nextId(), 'GROUP');
    mock.currentPage.appendChild(source);
    mock.currentPage.appendChild(result);
    const saved = config({ size: 3, mode: 'gradient', outputFormat: 'vector' });
    result.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: source.id, config: saved }),
    );
    mock.currentPage.selection = [result];

    const { summary, resolved } = await inspectSelection();
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0].isResultGroup).toBe(true);
    expect(summary.items[0].sourceId).toBe(source.id);
    expect(summary.items[0].savedConfig).toEqual(saved);
    expect(summary.restoredFromResult).toEqual({
      resultNodeId: result.id,
      config: saved,
    });
    expect(resolved[0].sourceNode).toBe(source);
    expect(resolved[0].previousResultNode).toBe(result);

    expect(parseSavedMetadata(result as never)?.sourceId).toBe(source.id);
  });

  it('旧 pluginData 中的小数格距回填时归一化为整数', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '源';
    source.width = 12;
    source.height = 12;
    source.fills = [linearGradient(0.5)];
    const result = makeNode(nextId(), 'GROUP');
    const legacy = config({ size: 3.7 });
    result.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: source.id, config: legacy }),
    );
    mock.currentPage.selection = [result];

    const { summary } = await inspectSelection();
    expect(summary.items[0].savedConfig?.size).toBe(4);
    expect(summary.restoredFromResult?.config.size).toBe(4);
    expect(parseSavedMetadata(result as never)?.config.size).toBe(4);
  });

  it('同时选中原图层与结果组时按 sourceNode.id 去重', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.width = 10;
    source.height = 10;
    source.fills = [solidPaint(0.2, 0.2, 0.2)];
    const result = makeNode(nextId(), 'GROUP');
    result.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: source.id, config: config() }),
    );
    mock.currentPage.selection = [source, result];

    const { summary } = await inspectSelection();
    expect(summary.totalSelected).toBe(2);
    expect(summary.items).toHaveLength(1);
    expect(summary.skippedCount).toBe(1);
    expect(summary.restoredFromResult).toBeUndefined();
  });

  it('原图层已删除或元数据损坏时跳过对应节点', async () => {
    const orphan = makeNode(nextId(), 'GROUP');
    orphan.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: 'missing', config: config() }),
    );
    const broken = makeNode(nextId(), 'GROUP');
    broken.setPluginData(PLUGIN_DATA_KEY, '{not-json');
    mock.currentPage.selection = [orphan, broken];

    const { summary, resolved } = await inspectSelection();
    expect(resolved).toEqual([]);
    expect(summary.skippedCount).toBe(2);
    expect(parseSavedMetadata(orphan as never)).not.toBeNull();
    expect(parseSavedMetadata(broken as never)).toBeNull();
  });
});

describe('plugin generator', () => {
  beforeEach(() => {
    mock = installMock();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeSolidSource(width = 4, height = 4) {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '源';
    source.width = width;
    source.height = height;
    source.opacity = 0.5;
    source.fills = [solidPaint(0.5, 0.5, 0.5)];
    source.rel = [
      [1, 0, 100],
      [0, 1, 50],
    ];
    mock.currentPage.appendChild(source);
    return source;
  }

  it('isTargetCompatible 按模式检查填充', () => {
    const info = {
      id: 'a',
      name: 'a',
      width: 1,
      height: 1,
      opacity: 1,
      gradient: linearGradient() as unknown as GradientData,
      solid: { color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1 } as SolidData,
    };
    expect(isTargetCompatible(info, 'gradient')).toBe(true);
    expect(isTargetCompatible(info, 'solid')).toBe(true);
    expect(isTargetCompatible({ ...info, gradient: undefined }, 'gradient')).toBe(false);
    expect(isTargetCompatible({ ...info, solid: undefined }, 'solid')).toBe(false);
  });

  it('矢量合并模式：按颜色合并轮廓、蒙版克隆、透明度、元数据与原地替换', async () => {
    const before = makeNode(nextId(), 'RECTANGLE');
    const source = makeSolidSource(4, 4);
    const after = makeNode(nextId(), 'RECTANGLE');
    mock.currentPage.children = [];
    mock.currentPage.appendChild(before);
    mock.currentPage.appendChild(source);
    mock.currentPage.appendChild(after);
    mock.currentPage.selection = [source];

    // 先构造一份旧结果，验证原地替换
    const previous = makeNode(nextId(), 'GROUP');
    previous.name = '旧结果';
    previous.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: source.id, config: config({ size: 9 }) }),
    );
    mock.currentPage.insertChild(2, previous);
    mock.currentPage.selection = [previous];

    const cfg = config({
      mode: 'solid',
      outputFormat: 'vector',
      size: 2,
      merge: true,
      hideOriginal: true,
      mixRatio: 50,
      seed: 1,
      algorithm: 'bayer8',
    });

    const { resolved } = await inspectSelection();
    expect(resolved[0].previousResultNode).toBe(previous);
    const group = generateVectorForTarget(resolved[0], cfg) as unknown as FakeNode;
    expect(group).not.toBeNull();

    // 旧结果被移除，新群组位于原位置
    expect(previous.removed).toBe(true);
    const names = mock.currentPage.children!.map(n => n.id);
    expect(names).toEqual([before.id, source.id, group.id, after.id]);
    expect(source.visible).toBe(false);

    // 群组属性（默认语言 en）
    expect(group.name).toBe('Dither · 源');
    expect(group.opacity).toBeCloseTo(0.5, 10);
    const meta = metadataOf(group)!;
    expect(meta).toEqual({ version: 1, sourceId: source.id, config: cfg });

    // 蒙版
    const mask = group.children![0];
    expect(mask.type).toBe('RECTANGLE');
    expect(mask.isMask).toBe(true);
    expect(mask.maskType).toBe('ALPHA');
    expect(mask.opacity).toBe(1);
    expect(mask.visible).toBe(true);
    expect(mask.fills).toEqual([
      { type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 1, visible: true },
    ]);
    expect(mask.relativeTransform).toEqual(source.relativeTransform);

    // 内容矢量的数量、颜色与坐标对齐
    const grid = generateDitherGrid({
      width: 4,
      height: 4,
      config: cfg,
      gradient: undefined,
      solid: { color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1 },
    });
    const layers = traceMergedPathsByColor(grid);
    expect(layers.length).toBeGreaterThan(0);
    const content = group.children!.slice(1);
    expect(content).toHaveLength(layers.length);
    for (let i = 0; i < layers.length; i++) {
      const vec = content[i];
      expect(vec.type).toBe('VECTOR');
      expect(vec.name).toMatch(/^#[0-9A-F]{6}$/);
      const fill = (vec.fills as SolidPaint[])[0];
      expect(fill.type).toBe('SOLID');
      expect(fill.color).toEqual({
        r: layers[i].color.r,
        g: layers[i].color.g,
        b: layers[i].color.b,
      });
      expect(fill.opacity).toBe(layers[i].color.a);
      expect(vec.strokes).toEqual([]);
      // 路径原始最小点应落在源图层的绝对坐标系上
      const nums = layers[i].svgPathData.match(/-?\d*\.?\d+/g)!.map(Number);
      let minX = Infinity;
      let minY = Infinity;
      for (let p = 0; p + 1 < nums.length; p += 2) {
        minX = Math.min(minX, nums[p]);
        minY = Math.min(minY, nums[p + 1]);
      }
      const rel = vec.relativeTransform;
      expect(rel[0][2]).toBeCloseTo(100 + minX, 3);
      expect(rel[1][2]).toBeCloseTo(50 + minY, 3);
    }
  });

  it('矢量独立方格模式（merge=false）在旋转容器下正确对齐矩形', async () => {
    const source = makeSolidSource(4, 4);
    // 旋转 90° 并平移：[[0, -1, 100], [1, 0, 50]]
    source.rel = [
      [0, -1, 100],
      [1, 0, 50],
    ];
    mock.currentPage.selection = [source];
    const cfg = config({ mode: 'solid', size: 2, merge: false, colorA: '#000000', colorB: '#FFFFFF' });

    const { resolved } = await inspectSelection();
    const group = generateVectorForTarget(resolved[0], cfg) as unknown as FakeNode;
    const grid = generateDitherGrid({
      width: 4,
      height: 4,
      config: cfg,
      solid: { color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1 },
    });
    const layers = extractUnmergedRects(grid);
    const expectedRects = layers.reduce((count, layer) => count + layer.rects.length, 0);
    const content = group.children!.slice(1);
    expect(content).toHaveLength(expectedRects);

    const expectedPositions = layers.flatMap(layer => layer.rects.map(rect => ({ rect, layer })));
    for (let i = 0; i < content.length; i++) {
      const rect = content[i];
      expect(rect.type).toBe('RECTANGLE');
      expect(rect.width).toBeCloseTo(expectedPositions[i].rect.w, 4);
      expect(rect.height).toBeCloseTo(expectedPositions[i].rect.h, 4);
      const rel = rect.relativeTransform;
      // base · (x, y) = (100 - y, 50 + x)，线性部分保持源旋转
      expect(rel[0][0]).toBe(0);
      expect(rel[0][1]).toBe(-1);
      expect(rel[1][0]).toBe(1);
      expect(rel[1][1]).toBe(0);
      expect(rel[0][2]).toBeCloseTo(100 - expectedPositions[i].rect.y, 4);
      expect(rel[1][2]).toBeCloseTo(50 + expectedPositions[i].rect.x, 4);
    }
  });

  it('超过格数限制时抛出清晰中文错误', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.width = 400;
    source.height = 400;
    source.fills = [solidPaint(0.5, 0.5, 0.5)];
    mock.currentPage.appendChild(source);
    mock.currentPage.selection = [source];
    const { resolved } = await inspectSelection();
    expect(() =>
      generateVectorForTarget(resolved[0], config({ mode: 'solid', size: 1 }), 'zh'),
    ).toThrow(/像素图模式/);
    expect(() =>
      generateVectorForTarget(resolved[0], config({ mode: 'solid', size: 1 }), 'en'),
    ).toThrow(/Raster mode/);
  });

  it('全透明结果返回 null 且不改动原图层', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.width = 4;
    source.height = 4;
    source.fills = [
      {
        type: 'GRADIENT_LINEAR',
        gradientTransform: [[1, 0, 0], [0, 1, 0]],
        gradientStops: [
          { position: 0, color: { r: 0, g: 0, b: 0, a: 0 } },
          { position: 1, color: { r: 1, g: 1, b: 1, a: 0 } },
        ],
        opacity: 1,
      },
    ];
    mock.currentPage.appendChild(source);
    mock.currentPage.selection = [source];
    const { resolved } = await inspectSelection();
    const result = generateVectorForTarget(resolved[0], config({ mode: 'gradient', size: 2 }));
    expect(result).toBeNull();
    expect(source.visible).toBe(true);
    expect(mock.currentPage.children).toHaveLength(1);
  });

  it('像素图模式替换克隆图层的 IMAGE 填充并原地替换旧结果', async () => {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '渐变源';
    source.width = 8;
    source.height = 8;
    source.opacity = 0.8;
    source.fills = [linearGradient(0.5)];
    source.rel = [
      [1, 0, 120],
      [0, 1, 30],
    ];
    const previous = makeNode(nextId(), 'GROUP');
    mock.currentPage.appendChild(source);
    mock.currentPage.appendChild(previous);
    const saved = config({ size: 2 });
    previous.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({ version: 1, sourceId: source.id, config: saved }),
    );
    mock.currentPage.selection = [previous];

    const cfg = config({ mode: 'gradient', outputFormat: 'raster', size: 2, hideOriginal: true });
    const { resolved } = await inspectSelection();
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const clone = generateRasterForTarget(resolved[0], cfg, {
      sourceId: source.id,
      bytes,
      pixelWidth: 8,
      pixelHeight: 8,
    }) as unknown as FakeNode;

    expect(clone.name).toBe('Dither · 渐变源');
    expect(clone.type).toBe('RECTANGLE');
    expect(clone.visible).toBe(true);
    expect(clone.opacity).toBe(0.8);
    expect(clone.relativeTransform).toEqual(source.relativeTransform);
    expect(clone.fills).toEqual([
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: 'hash-1', opacity: 0.5 },
    ]);
    expect(metadataOf(clone)).toEqual({ version: 1, sourceId: source.id, config: cfg });
    expect(source.visible).toBe(false);
    expect(previous.removed).toBe(true);
    expect(mock.currentPage.children!.map(n => n.id)).toEqual([source.id, clone.id]);
  });

  it('英文与中文模式下生成图层名前缀分别为 Dither · 与 点阵仿色 ·', async () => {
    const makeSource = (name: string) => {
      const node = makeNode(nextId(), 'RECTANGLE');
      node.name = name;
      node.width = 4;
      node.height = 4;
      node.fills = [solidPaint(0.5, 0.5, 0.5)];
      mock.currentPage.appendChild(node);
      return node;
    };
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const makeTarget = async (name: string) => {
      const source = makeSource(name);
      mock.currentPage.selection = [source];
      const { resolved } = await inspectSelection();
      return { source, target: resolved[0] };
    };

    const en = await makeTarget('En');
    const enGroup = generateVectorForTarget(
      en.target,
      config({ mode: 'solid', size: 2 }),
      'en',
    ) as unknown as FakeNode;
    expect(enGroup.name).toBe('Dither · En');

    const zh = await makeTarget('Zh');
    const zhGroup = generateVectorForTarget(
      zh.target,
      config({ mode: 'solid', size: 2 }),
      'zh',
    ) as unknown as FakeNode;
    expect(zhGroup.name).toBe('点阵仿色 · Zh');

    const enRaster = await makeTarget('EnRaster');
    const enRasterNode = generateRasterForTarget(
      enRaster.target,
      config({ mode: 'solid', size: 2 }),
      { sourceId: enRaster.source.id, bytes, pixelWidth: 4, pixelHeight: 4 },
      'en',
    ) as unknown as FakeNode;
    expect(enRasterNode.name).toBe('Dither · EnRaster');

    const zhRaster = await makeTarget('ZhRaster');
    const zhRasterNode = generateRasterForTarget(
      zhRaster.target,
      config({ mode: 'solid', size: 2 }),
      { sourceId: zhRaster.source.id, bytes, pixelWidth: 4, pixelHeight: 4 },
      'zh',
    ) as unknown as FakeNode;
    expect(zhRasterNode.name).toBe('点阵仿色 · ZhRaster');
  });

  it('生成时小数格距会先归一化为整数格距并写入元数据', async () => {
    const source = makeSolidSource(8, 8);
    mock.currentPage.selection = [source];
    const { resolved } = await inspectSelection();
    const group = generateVectorForTarget(
      resolved[0],
      config({ mode: 'solid', size: 3.7 }),
      'en',
    ) as unknown as FakeNode;
    expect(group).not.toBeNull();
    expect(metadataOf(group)?.config.size).toBe(4);
  });
});

describe('plugin logger', () => {
  it('统一前缀输出信息/警告/错误，错误包含上下文、message 与 stack', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      logInfo('plugin:init', { editorType: 'figma' });
      logWarn('ui:post', { reason: 'closed' });
      const failure = new TypeError('boom');
      logError('error', failure, { context: 'generate:vector', nodeName: '图层 A' });

      expect(logSpy).toHaveBeenCalledWith('[DitherVector:main] plugin:init', {
        editorType: 'figma',
      });
      expect(warnSpy).toHaveBeenCalledWith('[DitherVector:main] ui:post', {
        reason: 'closed',
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const call = errorSpy.mock.calls[0] as [string, Record<string, unknown>];
      expect(call[0]).toBe('[DitherVector:main] error');
      expect(call[1].context).toBe('generate:vector');
      expect(call[1].nodeName).toBe('图层 A');
      expect(call[1].errorName).toBe('TypeError');
      expect(call[1].message).toBe('boom');
      expect(String(call[1].stack)).toContain('boom');
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});

describe('plugin main nodechange watcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mock = installMock();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  function makeWatchedSource(width = 8, height = 8): FakeNode {
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = '渐变源';
    source.width = width;
    source.height = height;
    source.fills = [linearGradient()];
    mock.currentPage.appendChild(source);
    mock.currentPage.selection = [source];
    return source;
  }

  async function loadMainAndPrime(): Promise<void> {
    vi.resetModules();
    await import('../src/plugin/main');
    mock.ui.onmessage!({ type: 'ui-ready' });
    await vi.advanceTimersByTimeAsync(0);
    mock.uiMessages.length = 0;
    (console.log as unknown as { mockClear(): void }).mockClear();
  }

  function uiMessagesOfType(type: string): any[] {
    return mock.uiMessages.filter(message => message && message.type === type);
  }

  function logPayloads(tag: string): any[] {
    const calls = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    return calls
      .filter(call => call[0] === `[DitherVector:main] ${tag}`)
      .map(call => call[1]);
  }

  function emitNodeChange(page: FakeNode, changes: Array<Record<string, unknown>>): void {
    page.emit('nodechange', { nodeChanges: changes });
  }

  it('命中关注节点且包含 fills 属性变更时触发刷新', async () => {
    const source = makeWatchedSource();
    await loadMainAndPrime();

    emitNodeChange(mock.currentPage, [
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['fills', 'locked'] },
    ]);
    expect(uiMessagesOfType('selection-change')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(59);
    expect(uiMessagesOfType('selection-change')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2);
    expect(uiMessagesOfType('selection-change')).toHaveLength(1);
    expect(logPayloads('selection:nodechange')).toEqual([
      { nodeId: source.id, properties: ['fills'] },
    ]);
  });

  it('不相关节点或无关属性变更时不触发刷新', async () => {
    const source = makeWatchedSource();
    const stranger = makeNode(nextId(), 'RECTANGLE');
    stranger.width = 4;
    stranger.height = 4;
    stranger.fills = [linearGradient()];
    mock.currentPage.appendChild(stranger);
    await loadMainAndPrime();

    emitNodeChange(mock.currentPage, [
      { type: 'PROPERTY_CHANGE', id: stranger.id, properties: ['fills'] },
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['locked', 'strokes'] },
    ]);
    await vi.advanceTimersByTimeAsync(150);
    expect(uiMessagesOfType('selection-change')).toHaveLength(0);
    expect(logPayloads('selection:nodechange')).toHaveLength(0);
  });

  it('generationBusy 期间忽略 nodechange 不触发刷新', async () => {
    const source = makeWatchedSource(4, 4);
    source.fills = [solidPaint(0.5, 0.5, 0.5)];
    await loadMainAndPrime();

    mock.ui.onmessage!({
      type: 'generate-vector',
      config: config({ mode: 'solid', outputFormat: 'vector', size: 2, merge: true }),
    });

    // 生成流程停在首次 await 时，generationBusy 已为 true
    emitNodeChange(mock.currentPage, [
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['fills'] },
    ]);

    await vi.advanceTimersByTimeAsync(120);
    expect(logPayloads('selection:nodechange')).toHaveLength(0);
    expect(uiMessagesOfType('generate-done')).toHaveLength(1);
    // 仅生成开始与完成后的两次选区解析，没有 nodechange 带来的额外刷新
    expect(logPayloads('selection:inspect')).toHaveLength(2);
  });

  it('切换页面时解绑旧页监听并绑定新页，关闭时清理监听', async () => {
    const source = makeWatchedSource();
    const firstPage = mock.currentPage;
    await loadMainAndPrime();

    const secondPage = makeNode(nextId(), 'PAGE');
    mock.currentPage = secondPage;
    mock.emitFigma('currentpagechange');

    emitNodeChange(firstPage, [
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['fills'] },
    ]);
    await vi.advanceTimersByTimeAsync(120);
    expect(uiMessagesOfType('selection-change')).toHaveLength(0);

    // 新页尚未 inspect 过，节点通过当前选区 ID 命中
    secondPage.selection = [source];
    emitNodeChange(secondPage, [
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['fills'] },
    ]);
    await vi.advanceTimersByTimeAsync(120);
    expect(uiMessagesOfType('selection-change')).toHaveLength(1);
    expect(logPayloads('selection:nodechange')).toHaveLength(1);

    mock.emitFigma('close');
    mock.uiMessages.length = 0;
    emitNodeChange(secondPage, [
      { type: 'PROPERTY_CHANGE', id: source.id, properties: ['fills'] },
    ]);
    await vi.advanceTimersByTimeAsync(120);
    expect(uiMessagesOfType('selection-change')).toHaveLength(0);
    expect(logPayloads('selection:nodechange')).toHaveLength(1);
  });
});

describe('plugin main locale & random gradient', () => {
  const STOPS: GradientStopData[] = [
    { position: 0, color: { r: 1, g: 0.2, b: 0.4, a: 1 } },
    { position: 1, color: { r: 0.1, g: 0.2, b: 1, a: 1 } },
  ];

  const DIAGONAL_TRANSFORM: [[number, number, number], [number, number, number]] = [
    [0.5, 0.5, 0],
    [-0.5, 0.5, 0.5],
  ];

  beforeEach(() => {
    mock = installMock();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function flushAsync(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  async function loadMain(): Promise<void> {
    vi.resetModules();
    await import('../src/plugin/main');
  }

  function uiMessagesOfType(type: string): any[] {
    return mock.uiMessages.filter(message => message && message.type === type);
  }

  it('showUI 使用英文名 Dither Vector', async () => {
    await loadMain();
    expect(mock.showUIOptions[0]).toMatchObject({
      width: 320,
      height: 640,
      title: 'Dither Vector',
    });
  });

  it('ui-ready 读取持久化语言并发送 locale-init，set-locale 写回 clientStorage', async () => {
    mock.storageData.set(LOCALE_STORAGE_KEY, 'zh');
    await loadMain();

    mock.ui.onmessage!({ type: 'ui-ready' });
    await flushAsync();
    expect(uiMessagesOfType('locale-init')).toEqual([
      { type: 'locale-init', locale: 'zh' },
    ]);

    mock.uiMessages.length = 0;
    mock.ui.onmessage!({ type: 'set-locale', locale: 'en' });
    await flushAsync();
    expect(mock.storageData.get(LOCALE_STORAGE_KEY)).toBe('en');

    // 未显式传 locale 的生成消息沿用当前语言
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = 'Box';
    source.width = 4;
    source.height = 4;
    source.fills = [solidPaint(0.5, 0.5, 0.5)];
    mock.currentPage.appendChild(source);
    mock.currentPage.selection = [source];
    mock.ui.onmessage!({
      type: 'generate-vector',
      config: config({ mode: 'solid', size: 2 }),
    });
    await flushAsync();
    expect(uiMessagesOfType('generate-done')[0].message).toBe(
      'Generated 1 result.',
    );
  });

  it('clientStorage 读取失败时安静降级为默认英文', async () => {
    mock.clientStorage.getAsync = vi.fn().mockRejectedValue(new Error('storage down'));
    await loadMain();
    mock.ui.onmessage!({ type: 'ui-ready' });
    await flushAsync();
    expect(uiMessagesOfType('locale-init')).toEqual([
      { type: 'locale-init', locale: 'en' },
    ]);
    expect(uiMessagesOfType('generate-error')).toHaveLength(0);
  });

  it('apply-random-gradient 保留已有渐变的类型/transform 等属性，仅替换色标', async () => {
    await loadMain();
    const node = makeNode(nextId(), 'RECTANGLE');
    node.width = 10;
    node.height = 10;
    const existing: GradientPaint = {
      type: 'GRADIENT_RADIAL',
      gradientTransform: [
        [0.25, 0.5, 0.1],
        [-0.5, 0.25, 0.6],
      ],
      gradientStops: [
        { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
      ],
      opacity: 0.65,
      blendMode: 'MULTIPLY',
      visible: true,
    };
    const topSolid = solidPaint(0, 1, 0);
    node.fills = [existing, topSolid];
    mock.currentPage.appendChild(node);
    mock.currentPage.selection = [node];

    mock.ui.onmessage!({
      type: 'apply-random-gradient',
      stops: STOPS,
      locale: 'en',
    });
    await flushAsync();

    const fills = node.fills as Paint[];
    expect(fills).toHaveLength(2);
    const updated = fills[0] as GradientPaint;
    expect(updated.type).toBe('GRADIENT_RADIAL');
    expect(updated.gradientTransform).toEqual(existing.gradientTransform);
    expect(updated.opacity).toBe(0.65);
    expect(updated.blendMode).toBe('MULTIPLY');
    expect(updated.visible).toBe(true);
    expect(updated.gradientStops).toEqual(STOPS);
    expect(fills[1]).toEqual(topSolid);
    expect(uiMessagesOfType('random-gradient-applied')).toEqual([
      {
        type: 'random-gradient-applied',
        updatedCount: 1,
        message: 'Applied a random gradient to 1 layer.',
      },
    ]);
  });

  it('纯色、空填充与 mixed 填充节点自动写入对角 GRADIENT_LINEAR', async () => {
    await loadMain();
    const solidNode = makeNode(nextId(), 'RECTANGLE');
    solidNode.fills = [solidPaint(0.2, 0.4, 0.6)];
    const emptyNode = makeNode(nextId(), 'FRAME');
    emptyNode.fills = [];
    const mixedNode = makeNode(nextId(), 'TEXT');
    mixedNode.fills = mock.mixed;
    mock.currentPage.appendChild(solidNode);
    mock.currentPage.appendChild(emptyNode);
    mock.currentPage.appendChild(mixedNode);
    mock.currentPage.selection = [solidNode, emptyNode, mixedNode];

    mock.ui.onmessage!({
      type: 'apply-random-gradient',
      stops: STOPS,
      locale: 'zh',
    });
    await flushAsync();

    const expected = [
      {
        type: 'GRADIENT_LINEAR',
        gradientTransform: DIAGONAL_TRANSFORM,
        gradientStops: STOPS,
        opacity: 1,
      },
    ];
    expect(solidNode.fills).toEqual(expected);
    expect(emptyNode.fills).toEqual(expected);
    expect(mixedNode.fills).toEqual(expected);
    expect(uiMessagesOfType('random-gradient-applied')).toEqual([
      {
        type: 'random-gradient-applied',
        updatedCount: 3,
        message: '已将随机渐变应用到 3 个图层。',
      },
    ]);
  });

  it('选中结果组时解析出原图层并与其去重后应用渐变', async () => {
    await loadMain();
    const source = makeNode(nextId(), 'RECTANGLE');
    source.width = 20;
    source.height = 20;
    source.fills = [];
    const result = makeNode(nextId(), 'GROUP');
    result.setPluginData(
      PLUGIN_DATA_KEY,
      JSON.stringify({
        version: 1,
        sourceId: source.id,
        config: config({ size: 3.7 }),
      }),
    );
    mock.currentPage.appendChild(source);
    mock.currentPage.appendChild(result);
    mock.currentPage.selection = [result, source];

    mock.ui.onmessage!({
      type: 'apply-random-gradient',
      stops: STOPS,
      locale: 'en',
    });
    await flushAsync();

    expect(source.fills).toEqual([
      {
        type: 'GRADIENT_LINEAR',
        gradientTransform: DIAGONAL_TRANSFORM,
        gradientStops: STOPS,
        opacity: 1,
      },
    ]);
    expect(result.fills).toEqual([]);
    expect(uiMessagesOfType('random-gradient-applied')[0].updatedCount).toBe(1);
  });

  it('色标无效时发送 generate-error，无目标时返回 updatedCount 0', async () => {
    await loadMain();
    mock.ui.onmessage!({
      type: 'apply-random-gradient',
      stops: [{ position: 0, color: { r: 0, g: 0, b: 0, a: 1 } }],
      locale: 'zh',
    });
    await flushAsync();
    expect(uiMessagesOfType('generate-error')[0].message).toBe(
      '随机渐变色标数据无效。',
    );
    expect(uiMessagesOfType('random-gradient-applied')).toHaveLength(0);

    mock.uiMessages.length = 0;
    mock.currentPage.selection = [];
    mock.ui.onmessage!({
      type: 'apply-random-gradient',
      stops: STOPS,
      locale: 'en',
    });
    await flushAsync();
    expect(uiMessagesOfType('random-gradient-applied')).toEqual([
      {
        type: 'random-gradient-applied',
        updatedCount: 0,
        message:
          'Select a layer with a gradient fill to apply a random gradient.',
      },
    ]);
  });

  it('generate-done 与图层名使用消息 locale', async () => {
    await loadMain();
    const source = makeNode(nextId(), 'RECTANGLE');
    source.name = 'Box';
    source.width = 4;
    source.height = 4;
    source.fills = [solidPaint(0.5, 0.5, 0.5)];
    mock.currentPage.appendChild(source);
    mock.currentPage.selection = [source];

    mock.ui.onmessage!({
      type: 'generate-vector',
      config: config({ mode: 'solid', size: 2 }),
      locale: 'zh',
    });
    await flushAsync();

    expect(uiMessagesOfType('generate-done')[0].message).toBe(
      '已生成 1 个结果。',
    );
    const group = mock.currentPage.children!.find(node => node.type === 'GROUP');
    expect(group?.name).toBe('点阵仿色 · Box');
  });
});
