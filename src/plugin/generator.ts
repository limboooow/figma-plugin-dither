import { rgbToHex } from '../shared/color';
import { normalizeSpacing, PLUGIN_DATA_KEY } from '../shared/constants';
import { DEFAULT_LOCALE, getMessages } from '../shared/i18n';
import { extractUnmergedRects, traceMergedPathsByColor } from '../core/contour';
import { computeSpacingRange, generateDitherGrid } from '../core/dither';
import type { RasterPayloadItem, SavedPluginMetadata } from '../shared/messages';
import type {
  DitherConfig,
  DitherMode,
  Locale,
  RGBA,
  SourceNodeInfo,
} from '../shared/types';
import type { ResolvedTarget } from './selection';
import { logError, logInfo } from './logger';

type FillsCapableNode = SceneNode & {
  fills: ReadonlyArray<Paint> | PluginAPI['mixed'];
  opacity: number;
};

type MaskCapableNode = SceneNode & {
  isMask: boolean;
  maskType: MaskType;
  opacity: number;
};

interface Placement {
  parent: BaseNode & ChildrenMixin;
  /** 结果节点在 parent.children 中的插入索引 */
  index: number;
  /** 需要被替换的旧结果节点（若有） */
  previous: SceneNode | null;
}

/**
 * 判断目标是否支持以指定模式生成：
 * gradient 模式需要有效的渐变填充；solid 模式需要有效的纯色填充（双色来源当前以 config 参数为准）。
 */
export function isTargetCompatible(info: SourceNodeInfo, mode: DitherMode): boolean {
  if (mode === 'gradient') return !!info.gradient;
  if (mode === 'solid') return !!info.solid;
  return false;
}

function supportsFills(node: SceneNode): node is FillsCapableNode {
  try {
    return 'fills' in node;
  } catch (error) {
    logError('error', error, {
      context: 'generator:supports-fills',
      nodeId: node.id,
      nodeType: node.type,
    });
    return false;
  }
}

function getNodeOpacity(node: SceneNode, fallback: number): number {
  try {
    const opacity = (node as SceneNode & { opacity?: unknown }).opacity;
    return typeof opacity === 'number' && Number.isFinite(opacity) ? opacity : fallback;
  } catch (error) {
    logError('error', error, {
      context: 'generator:read-opacity',
      nodeId: node.id,
      nodeType: node.type,
    });
    return fallback;
  }
}

function asMaskCapable(node: SceneNode): MaskCapableNode {
  return node as MaskCapableNode;
}

function solidPaint(color: RGBA): SolidPaint {
  return {
    type: 'SOLID',
    color: { r: color.r, g: color.g, b: color.b },
    opacity: color.a,
  };
}

function writeResultMetadata(node: BaseNode, sourceId: string, config: DitherConfig): void {
  const metadata: SavedPluginMetadata = { version: 1, sourceId, config };
  node.setPluginData(PLUGIN_DATA_KEY, JSON.stringify(metadata));
}

function clearPluginMetadata(node: BaseNode): void {
  try {
    if (node.getPluginData(PLUGIN_DATA_KEY)) {
      node.setPluginData(PLUGIN_DATA_KEY, '');
    }
  } catch (error) {
    // 某些节点类型不支持插件数据，忽略即可
    logError('error', error, {
      context: 'generator:clear-plugin-data',
      nodeId: node.id,
      nodeType: node.type,
    });
  }
}

/** 绕开群组：Figma 的 relativeTransform 以“容器父级”（页面/Frame/Component/Instance）为参照 */
function resolvePlacement(target: ResolvedTarget, locale: Locale): Placement {
  const { sourceNode, previousResultNode } = target;
  const previous =
    previousResultNode &&
    !previousResultNode.removed &&
    previousResultNode !== sourceNode
      ? previousResultNode
      : null;

  if (previous && previous.parent) {
    const parent = previous.parent;
    const index = parent.children.indexOf(previous);
    if (index >= 0) {
      return { parent, index, previous };
    }
  }

  const parent = sourceNode.parent;
  if (!parent) {
    throw new Error(getMessages(locale).plugin.invalidNodeSize(sourceNode.name));
  }
  const sourceIndex = parent.children.indexOf(sourceNode);
  return {
    parent,
    index: sourceIndex >= 0 ? sourceIndex + 1 : parent.children.length,
    previous,
  };
}

/**
 * 在源图层局部坐标 (dx, dy) 处放置内容节点：
 * 保持源图层 absoluteTransform 的旋转/线性部分，平移分量取 base · (dx, dy)。
 * 内容节点先位于页面根级，其 relativeTransform 即绝对变换；随后 figma.group 会保持绝对位置，
 * 因此无论源图层在页面、Frame 还是旋转容器内，内容都能精确覆盖蒙版。
 */
function translateTransform(
  base: Transform,
  dx: number,
  dy: number,
): Transform {
  const tx = base[0][0] * dx + base[0][1] * dy + base[0][2];
  const ty = base[1][0] * dx + base[1][1] * dy + base[1][2];
  return [
    [base[0][0], base[0][1], tx],
    [base[1][0], base[1][1], ty],
  ];
}

function cloneTransform(transform: Transform): Transform {
  return [
    [transform[0][0], transform[0][1], transform[0][2]],
    [transform[1][0], transform[1][1], transform[1][2]],
  ];
}

/** 解析点阵轮廓路径（仅含 M/L/Z 绝对坐标）的包围盒最小值 */
function pathMinPoint(data: string): { x: number; y: number } | null {
  const tokens = data.trim().split(/\s+/);
  let minX = Infinity;
  let minY = Infinity;
  let found = false;
  let i = 0;
  while (i < tokens.length) {
    const command = tokens[i++];
    if (command === 'M' || command === 'L') {
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        found = true;
      }
    }
  }
  return found ? { x: minX, y: minY } : null;
}

/**
 * 准备蒙版克隆：
 * - 保持原有几何轮廓（圆角、文字字形、布尔运算、矢量路径等）；
 * - 填充改为完全不透明的纯色，避免源渐变/纯色自身的透明度或渐变透明色标导致蒙版出现孔洞；
 * - opacity 设为 1，整体透明度统一由结果组承担。
 */
function prepareMaskClone(maskNode: SceneNode): void {
  const mask = asMaskCapable(maskNode);
  maskNode.visible = true;
  try {
    mask.isMask = false;
  } catch (error) {
    // 忽略不支持蒙版属性的节点
    logError('error', error, {
      context: 'generator:mask-reset',
      nodeId: maskNode.id,
      nodeType: maskNode.type,
    });
  }
  try {
    mask.opacity = 1;
  } catch (error) {
    // 忽略不支持 opacity 的节点
    logError('error', error, {
      context: 'generator:mask-opacity',
      nodeId: maskNode.id,
      nodeType: maskNode.type,
    });
  }
  clearPluginMetadata(maskNode);
  if (supportsFills(maskNode)) {
    try {
      maskNode.fills = [
        {
          type: 'SOLID',
          color: { r: 1, g: 1, b: 1 },
          opacity: 1,
          visible: true,
        },
      ];
    } catch (error) {
      // 个别节点（如实例子层）不允许覆盖填充时保留原填充
      logError('error', error, {
        context: 'generator:mask-fill',
        nodeId: maskNode.id,
        nodeType: maskNode.type,
      });
    }
  }
}

function removeNodeSafely(node: SceneNode | null | undefined): void {
  if (!node || node.removed) return;
  try {
    node.remove();
  } catch (error) {
    // 忽略清理失败
    logError('error', error, {
      context: 'generator:remove-node',
      nodeId: node.id,
      nodeType: node.type,
    });
  }
}

/**
 * 矢量模式：生成可编辑的矢量点阵图层，并用源图层克隆作为蒙版裁切。
 * 返回生成的群组；若结果为空（全部透明）则返回 null 且不改动原图层/旧结果。
 */
export function generateVectorForTarget(
  target: ResolvedTarget,
  config: DitherConfig,
  locale: Locale = DEFAULT_LOCALE,
): GroupNode | null {
  const startedAt = Date.now();
  const messages = getMessages(locale);
  const { sourceNode, info } = target;
  const step = normalizeSpacing(config.size);
  const normalizedConfig: DitherConfig = config.size === step ? config : { ...config, size: step };

  if (sourceNode.removed) {
    throw new Error(messages.plugin.invalidNodeSize(info.name));
  }
  if (!isTargetCompatible(info, config.mode)) {
    throw new Error(
      config.mode === 'gradient'
        ? messages.plugin.noGradientFill(sourceNode.name)
        : messages.plugin.noSolidFill(sourceNode.name),
    );
  }

  const width = sourceNode.width;
  const height = sourceNode.height;
  if (!(width > 0) || !(height > 0)) {
    throw new Error(messages.plugin.invalidNodeSize(sourceNode.name));
  }

  const spacing = computeSpacingRange(width, height, step);
  if (spacing.exceedsLimit) {
    const minStep = Math.ceil(spacing.minStep * 100) / 100;
    throw new Error(
      messages.plugin.exceedsCellLimit(sourceNode.name, step, spacing.limit, minStep),
    );
  }

  const grid = generateDitherGrid({
    width,
    height,
    config: normalizedConfig,
    gradient: info.gradient,
    solid: info.solid,
  });

  const placement = resolvePlacement(target, locale);
  const sourceTransform = cloneTransform(sourceNode.absoluteTransform);
  const contentNodes: SceneNode[] = [];
  let maskNode: SceneNode | null = null;
  let group: GroupNode | null = null;
  let colorLayers = 0;
  let totalLoops = 0;
  let totalRects = 0;

  try {
    if (config.merge) {
      const layers = traceMergedPathsByColor(grid);
      colorLayers = layers.length;
      totalLoops = layers.reduce((sum, layer) => sum + layer.loopCount, 0);
      for (const layer of layers) {
        const vector = figma.createVector();
        vector.vectorPaths = [{ windingRule: 'EVENODD', data: layer.svgPathData }];
        vector.fills = [solidPaint(layer.color)];
        vector.strokes = [];
        vector.name = rgbToHex(layer.color.r, layer.color.g, layer.color.b);
        // VectorNode 会根据顶点自动调整位置/尺寸，读取回来的路径坐标以节点自身为原点。
        // 用“原始最小点 − 回读最小点”得到节点原点对应的源图层局部坐标，
        // 再把包围盒对齐到源图层的绝对变换（兼容任意平移、旋转与父级容器）。
        const originalMin = pathMinPoint(layer.svgPathData);
        let offsetX = originalMin ? originalMin.x : 0;
        let offsetY = originalMin ? originalMin.y : 0;
        try {
          const readBack = vector.vectorPaths;
          if (readBack && readBack.length > 0 && typeof readBack[0].data === 'string') {
            const readMin = pathMinPoint(readBack[0].data);
            if (originalMin && readMin) {
              offsetX = originalMin.x - readMin.x;
              offsetY = originalMin.y - readMin.y;
            }
          }
        } catch (error) {
          // 回读失败时按“路径已归一化到节点原点”处理
          logError('error', error, {
            context: 'generate:vector:read-back-paths',
            nodeName: sourceNode.name,
            colorLayer: layer.colorIndex,
          });
        }
        vector.relativeTransform = translateTransform(sourceTransform, offsetX, offsetY);
        contentNodes.push(vector);
      }
    } else {
      const layers = extractUnmergedRects(grid);
      colorLayers = layers.length;
      totalRects = layers.reduce((sum, layer) => sum + layer.rects.length, 0);
      for (const layer of layers) {
        const hex = rgbToHex(layer.color.r, layer.color.g, layer.color.b);
        const fill = solidPaint(layer.color);
        for (const rect of layer.rects) {
          const rectangle = figma.createRectangle();
          rectangle.resize(rect.w, rect.h);
          rectangle.fills = [fill];
          rectangle.strokes = [];
          rectangle.name = hex;
          rectangle.relativeTransform = translateTransform(sourceTransform, rect.x, rect.y);
          contentNodes.push(rectangle);
        }
      }
    }

    if (contentNodes.length === 0) {
      // 全部透明：跳过，不改动原图层与旧结果
      logInfo('generate:vector', {
        nodeName: sourceNode.name,
        cols: grid.cols,
        rows: grid.rows,
        colorLayers: 0,
        ...(config.merge ? { totalLoops: 0 } : { totalRects: 0 }),
        durationMs: Date.now() - startedAt,
        groupOpacity: null,
        insertIndex: null,
        empty: true,
      });
      return null;
    }

    maskNode = sourceNode.clone();
    prepareMaskClone(maskNode);

    // figma.group 会保持各节点的绝对位置：先把内容节点按绝对变换放好，再与蒙版克隆一起分组
    group = figma.group([maskNode, ...contentNodes], placement.parent, placement.index);
    const mask = asMaskCapable(maskNode);
    mask.isMask = true;
    mask.maskType = 'ALPHA';

    group.name = messages.plugin.layerName(sourceNode.name);
    const sourceOpacity = getNodeOpacity(sourceNode, info.opacity);
    group.opacity =
      config.mode === 'gradient'
        ? sourceOpacity * (info.gradient?.opacity ?? 1)
        : sourceOpacity;
    writeResultMetadata(group, sourceNode.id, normalizedConfig);
  } catch (error) {
    logError('error', error, {
      context: 'generate:vector',
      nodeId: sourceNode.id,
      nodeName: sourceNode.name,
      mode: config.mode,
      merge: config.merge,
      size: step,
    });
    if (group) {
      removeNodeSafely(group);
    } else {
      removeNodeSafely(maskNode);
      for (const node of contentNodes) removeNodeSafely(node);
    }
    throw error;
  }

  if (config.hideOriginal) {
    sourceNode.visible = false;
  }
  if (placement.previous && placement.previous !== group) {
    removeNodeSafely(placement.previous);
  }

  logInfo('generate:vector', {
    nodeName: sourceNode.name,
    cols: grid.cols,
    rows: grid.rows,
    colorLayers,
    ...(config.merge ? { totalLoops } : { totalRects }),
    durationMs: Date.now() - startedAt,
    groupOpacity: group.opacity,
    insertIndex: placement.parent.children.indexOf(group),
  });

  return group;
}

/**
 * 像素图模式：用 UI 离屏渲染的 PNG 替换克隆图层的填充，
 * 保持源图层原有形状/旋转/位置，并把旧结果原地替换。
 */
export function generateRasterForTarget(
  target: ResolvedTarget,
  config: DitherConfig,
  rasterItem: RasterPayloadItem,
  locale: Locale = DEFAULT_LOCALE,
): SceneNode {
  const startedAt = Date.now();
  const messages = getMessages(locale);
  const { sourceNode, info } = target;
  const step = normalizeSpacing(config.size);
  const normalizedConfig: DitherConfig = config.size === step ? config : { ...config, size: step };

  if (sourceNode.removed) {
    throw new Error(messages.plugin.invalidNodeSize(info.name));
  }
  if (!isTargetCompatible(info, config.mode)) {
    throw new Error(
      config.mode === 'gradient'
        ? messages.plugin.noGradientFill(sourceNode.name)
        : messages.plugin.noSolidFill(sourceNode.name),
    );
  }
  if (!rasterItem || !rasterItem.bytes || rasterItem.bytes.length === 0) {
    throw new Error(messages.plugin.missingGradientData);
  }

  const placement = resolvePlacement(target, locale);
  const image = figma.createImage(rasterItem.bytes);
  let clone: SceneNode | null = null;

  try {
    clone = sourceNode.clone();
    clone.visible = true;
    clone.name = messages.plugin.layerName(sourceNode.name);
    if (!supportsFills(clone)) {
      throw new Error(messages.plugin.invalidNodeSize(sourceNode.name));
    }
    const paintOpacity = config.mode === 'gradient' ? (info.gradient?.opacity ?? 1) : 1;
    clone.fills = [
      {
        type: 'IMAGE',
        scaleMode: 'FILL',
        imageHash: image.hash,
        opacity: paintOpacity,
      },
    ];
    clearPluginMetadata(clone);
    writeResultMetadata(clone, sourceNode.id, normalizedConfig);
  } catch (error) {
    logError('error', error, {
      context: 'generate:raster:prepare',
      nodeId: sourceNode.id,
      nodeName: sourceNode.name,
      mode: config.mode,
      size: step,
    });
    removeNodeSafely(clone);
    throw error;
  }

  try {
    const parent = placement.parent;
    if (clone.parent !== parent) {
      const index = Math.min(placement.index, parent.children.length);
      parent.insertChild(index, clone);
    } else {
      const currentIndex = parent.children.indexOf(clone);
      const index = Math.min(placement.index, parent.children.length - 1);
      if (currentIndex !== index) {
        parent.insertChild(index, clone);
      }
    }
  } catch (error) {
    logError('error', error, {
      context: 'generate:raster:place',
      nodeId: sourceNode.id,
      nodeName: sourceNode.name,
    });
    removeNodeSafely(clone);
    throw error;
  }

  if (config.hideOriginal) {
    sourceNode.visible = false;
  }
  if (placement.previous && placement.previous !== clone) {
    removeNodeSafely(placement.previous);
  }

  logInfo('generate:raster', {
    nodeName: sourceNode.name,
    pixelWidth: rasterItem.pixelWidth,
    pixelHeight: rasterItem.pixelHeight,
    bytesSize: rasterItem.bytes.length,
    durationMs: Date.now() - startedAt,
  });

  return clone;
}
