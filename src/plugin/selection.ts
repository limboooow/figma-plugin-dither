import { normalizeSpacing, PLUGIN_DATA_KEY } from '../shared/constants';
import type { SavedPluginMetadata, SelectionSummary } from '../shared/messages';
import type {
  DitherConfig,
  GradientData,
  GradientKind,
  GradientStopData,
  SolidData,
  SourceNodeInfo,
} from '../shared/types';
import { logError, logInfo } from './logger';

/** 可作为仿色源图层的节点类型（均带有 fills、尺寸与 clone()） */
const SOURCE_NODE_TYPES: ReadonlySet<string> = new Set([
  'RECTANGLE',
  'ELLIPSE',
  'POLYGON',
  'STAR',
  'VECTOR',
  'BOOLEAN_OPERATION',
  'FRAME',
  'COMPONENT',
  'INSTANCE',
  'TEXT',
]);

const GRADIENT_TYPES: ReadonlySet<string> = new Set([
  'GRADIENT_LINEAR',
  'GRADIENT_RADIAL',
  'GRADIENT_ANGULAR',
  'GRADIENT_DIAMOND',
]);

/** 选区中的一个有效目标：原图层 + （若选中的是已有结果）对应的旧结果节点 */
export interface ResolvedTarget {
  sourceNode: SceneNode;
  previousResultNode: SceneNode | null;
  info: SourceNodeInfo;
}

interface NodeShape {
  width?: number;
  height?: number;
  opacity?: number;
  clone?: () => SceneNode;
  fills?: ReadonlyArray<Paint> | PluginAPI['mixed'];
}

interface ExtractedPaint {
  gradient?: GradientData;
  solid?: SolidData;
}

function isGradientPaint(paint: Paint): paint is GradientPaint {
  return typeof paint.type === 'string' && GRADIENT_TYPES.has(paint.type);
}

function toGradientKind(type: GradientPaint['type']): GradientKind {
  return type as GradientKind;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidSavedConfig(value: unknown): value is DitherConfig {
  if (!value || typeof value !== 'object') return false;
  const config = value as Partial<DitherConfig>;
  return (
    (config.mode === 'gradient' || config.mode === 'solid') &&
    typeof config.size === 'number' &&
    Number.isFinite(config.size) &&
    config.size > 0
  );
}

/**
 * 读取并校验结果节点上的插件元数据。
 * 注意：manifest 使用 dynamic-page，原图层需通过异步 API 找回。
 */
export function parseSavedMetadata(node: BaseNode): SavedPluginMetadata | null {
  let raw = '';
  try {
    raw = node.getPluginData(PLUGIN_DATA_KEY);
  } catch (error) {
    logError('error', error, {
      context: 'selection:read-plugin-data',
      nodeId: node.id,
      nodeType: node.type,
    });
    return null;
  }
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<SavedPluginMetadata> | null;
    if (!data || typeof data !== 'object') return null;
    if (data.version !== 1) return null;
    if (typeof data.sourceId !== 'string' || data.sourceId.length === 0) return null;
    if (!isValidSavedConfig(data.config)) return null;
    return {
      version: 1,
      sourceId: data.sourceId,
      // 旧版本结果中的小数格距归一化为正整数格距
      config: { ...data.config, size: normalizeSpacing(data.config.size) },
    };
  } catch (error) {
    logError('error', error, {
      context: 'selection:parse-metadata',
      nodeId: node.id,
      nodeType: node.type,
    });
    return null;
  }
}

function getNodeShape(node: SceneNode): NodeShape {
  return node as unknown as NodeShape;
}

function getFillsArray(node: SceneNode): ReadonlyArray<Paint> | null {
  try {
    const shape = getNodeShape(node);
    if (!('fills' in shape)) return null;
    const fills = shape.fills;
    if (!Array.isArray(fills)) return null;
    return fills;
  } catch (error) {
    logError('error', error, {
      context: 'selection:read-fills',
      nodeId: node.id,
      nodeType: node.type,
    });
    return null;
  }
}

function getNodeOpacity(node: SceneNode): number {
  const opacity = getNodeShape(node).opacity;
  return typeof opacity === 'number' && Number.isFinite(opacity) ? opacity : 1;
}

/** 判断节点是否具备成为源图层的基本条件：受支持的类型、有效尺寸、可克隆、可读取 fills */
function canBeSource(node: SceneNode): boolean {
  if (!node || node.removed) return false;
  if (node.type === 'GROUP' || !SOURCE_NODE_TYPES.has(node.type)) return false;
  const shape = getNodeShape(node);
  if (typeof shape.clone !== 'function') return false;
  if (!isFinitePositive(shape.width) || !isFinitePositive(shape.height)) return false;
  if (!('fills' in shape)) return false;
  return true;
}

/**
 * 提取填充：从顶层到底层（数组从后往前）分别取最顶层可见渐变与最顶层可见纯色。
 * 只要两者之一有效即返回非 null。
 */
export function extractPaintData(node: SceneNode): ExtractedPaint | null {
  const fills = getFillsArray(node);
  if (!fills) return null;

  let gradient: GradientData | undefined;
  let solid: SolidData | undefined;

  for (let i = fills.length - 1; i >= 0; i--) {
    const paint = fills[i];
    if (!paint || paint.visible === false) continue;

    if (!gradient && isGradientPaint(paint)) {
      const transform = paint.gradientTransform;
      gradient = {
        type: toGradientKind(paint.type),
        transform: [
          [transform[0][0], transform[0][1], transform[0][2]],
          [transform[1][0], transform[1][1], transform[1][2]],
        ],
        stops: paint.gradientStops.map(stop => ({
          position: stop.position,
          color: {
            r: stop.color.r,
            g: stop.color.g,
            b: stop.color.b,
            a: stop.color.a,
          },
        })),
        opacity: paint.opacity ?? 1,
      };
      continue;
    }

    if (!solid && paint.type === 'SOLID') {
      const opacity = paint.opacity ?? 1;
      solid = {
        color: {
          r: paint.color.r,
          g: paint.color.g,
          b: paint.color.b,
          a: opacity,
        },
        opacity,
      };
    }

    if (gradient && solid) break;
  }

  if (!gradient && !solid) return null;
  return { gradient, solid };
}

function buildSourceInfo(node: SceneNode, paint: ExtractedPaint): SourceNodeInfo {
  const shape = getNodeShape(node);
  const info: SourceNodeInfo = {
    id: node.id,
    name: node.name,
    width: shape.width ?? 0,
    height: shape.height ?? 0,
    opacity: getNodeOpacity(node),
  };
  if (paint.gradient) info.gradient = paint.gradient;
  if (paint.solid) info.solid = paint.solid;
  return info;
}

/** 从原图层构建 SourceNodeInfo；metadata 非空表示选中节点是已有结果 */
function buildInfoFromSource(
  sourceNode: SceneNode,
  paint: ExtractedPaint,
  metadata: SavedPluginMetadata | null,
): SourceNodeInfo {
  const info = buildSourceInfo(sourceNode, paint);
  if (metadata) {
    info.isResultGroup = true;
    info.savedConfig = metadata.config;
    info.sourceId = sourceNode.id;
  }
  return info;
}

async function lookupOriginal(sourceId: string): Promise<SceneNode | null> {
  try {
    // manifest 使用 "documentAccess": "dynamic-page"，必须使用异步 API
    const node = await figma.getNodeByIdAsync(sourceId);
    if (!node) return null;
    if (node.type === 'DOCUMENT' || node.type === 'PAGE') return null;
    const sceneNode = node as SceneNode;
    if (sceneNode.removed) return null;
    return sceneNode;
  } catch (error) {
    logError('error', error, { context: 'selection:lookup-original', sourceId });
    return null;
  }
}

/**
 * 解析单个选中节点：
 * 1. 若带有效的 SavedPluginMetadata（结果组 / 像素图结果），异步找回原图层，并记录旧结果节点；
 * 2. 否则作为普通源图层解析。
 */
async function resolveNode(node: SceneNode): Promise<ResolvedTarget | null> {
  if (!node || node.removed) return null;

  const metadata = parseSavedMetadata(node);
  if (metadata) {
    const original = await lookupOriginal(metadata.sourceId);
    if (original && canBeSource(original)) {
      const paint = extractPaintData(original);
      if (paint) {
        return {
          sourceNode: original,
          previousResultNode: node,
          info: buildInfoFromSource(original, paint, metadata),
        };
      }
    }
    // 原图层不存在/已失效：仅当节点本身是受支持的源类型时继续按普通源解析
    // （例如 GROUP 结果组找不到原图层时会在下方被跳过）
  }

  if (!canBeSource(node)) return null;
  const paint = extractPaintData(node);
  if (!paint) return null;
  return {
    sourceNode: node,
    previousResultNode: null,
    info: buildInfoFromSource(node, paint, null),
  };
}

/**
 * 检查当前选区，返回用于 UI 的摘要与主线程内部使用的已解析目标列表。
 * 同一 sourceNode 只保留一次（选中原图层及其结果组时会去重）。
 */
export async function inspectSelection(): Promise<{
  summary: SelectionSummary;
  resolved: ResolvedTarget[];
}> {
  const selection = figma.currentPage.selection;
  const totalSelected = selection.length;
  const resolved: ResolvedTarget[] = [];
  const seenSourceIds = new Set<string>();
  let skippedCount = 0;
  let restoredFromResult: SelectionSummary['restoredFromResult'];

  for (const node of selection) {
    let target: ResolvedTarget | null = null;
    try {
      target = await resolveNode(node);
    } catch (error) {
      logError('error', error, {
        context: 'selection:resolve-node',
        nodeId: node.id,
        nodeType: node.type,
      });
      target = null;
    }
    if (!target) {
      skippedCount++;
      continue;
    }
    if (seenSourceIds.has(target.sourceNode.id)) {
      skippedCount++;
      continue;
    }
    seenSourceIds.add(target.sourceNode.id);
    resolved.push(target);

    if (
      totalSelected === 1 &&
      target.previousResultNode &&
      target.info.savedConfig
    ) {
      restoredFromResult = {
        resultNodeId: target.previousResultNode.id,
        config: target.info.savedConfig,
      };
    }
  }

  const summary: SelectionSummary = {
    items: resolved.map(target => target.info),
    skippedCount,
    totalSelected,
  };
  if (restoredFromResult) summary.restoredFromResult = restoredFromResult;

  const firstTarget = resolved[0];
  logInfo('selection:inspect', {
    totalSelected,
    validCount: resolved.length,
    skippedCount,
    restoredFromResult: Boolean(restoredFromResult),
    restoredResultNodeId: restoredFromResult?.resultNodeId ?? null,
    firstLayer: firstTarget
      ? {
          type: firstTarget.sourceNode.type,
          name: firstTarget.info.name,
          width: firstTarget.info.width,
          height: firstTarget.info.height,
          gradientType: firstTarget.info.gradient?.type ?? null,
          gradientTransform: firstTarget.info.gradient?.transform ?? null,
          hasSolid: Boolean(firstTarget.info.solid),
        }
      : null,
  });

  return { summary, resolved };
}

interface FillsWritableNode {
  fills?: ReadonlyArray<Paint> | PluginAPI['mixed'];
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function supportsFillTarget(node: SceneNode): boolean {
  if (!node || node.removed) return false;
  if (!SOURCE_NODE_TYPES.has(node.type)) return false;
  try {
    return 'fills' in node;
  } catch (error) {
    logError('error', error, {
      context: 'selection:supports-fill-target',
      nodeId: node.id,
      nodeType: node.type,
    });
    return false;
  }
}

/** 校验并规范化随机渐变色标：至少 2 个有效色标才返回，否则返回 null */
export function normalizeGradientStops(input: unknown): GradientStopData[] | null {
  if (!Array.isArray(input)) return null;
  const stops: GradientStopData[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const source = item as { position?: unknown; color?: unknown };
    const position = source.position;
    if (typeof position !== 'number' || !Number.isFinite(position)) continue;
    if (!source.color || typeof source.color !== 'object') continue;
    const color = source.color as { r?: unknown; g?: unknown; b?: unknown; a?: unknown };
    const alpha = color.a === undefined ? 1 : color.a;
    if (
      typeof color.r !== 'number' ||
      !Number.isFinite(color.r) ||
      typeof color.g !== 'number' ||
      !Number.isFinite(color.g) ||
      typeof color.b !== 'number' ||
      !Number.isFinite(color.b) ||
      typeof alpha !== 'number' ||
      !Number.isFinite(alpha)
    ) {
      continue;
    }
    stops.push({
      position: clampUnit(position),
      color: {
        r: clampUnit(color.r),
        g: clampUnit(color.g),
        b: clampUnit(color.b),
        a: clampUnit(alpha),
      },
    });
  }
  return stops.length >= 2 ? stops : null;
}

/**
 * 将传入色标写入图层：
 * - 已有可见渐变填充：保留原渐变类型/transform/opacity/blendMode/visible，仅替换 gradientStops；
 * - 否则（纯色、无填充或 fills 为 mixed）：写入覆盖左上到右下的对角线性渐变。
 */
export function applyGradientToNode(
  node: SceneNode,
  stops: GradientStopData[],
): boolean {
  const shape = node as unknown as FillsWritableNode;
  try {
    if (!('fills' in shape)) return false;
  } catch (error) {
    logError('error', error, {
      context: 'random-gradient:check-fills',
      nodeId: node.id,
      nodeType: node.type,
    });
    return false;
  }

  let fills: Paint[];
  try {
    const current = shape.fills;
    fills = Array.isArray(current) ? [...current] : [];
  } catch (error) {
    logError('error', error, {
      context: 'random-gradient:read-fills',
      nodeId: node.id,
      nodeType: node.type,
    });
    return false;
  }

  let gradientIndex = -1;
  for (let i = fills.length - 1; i >= 0; i--) {
    const paint = fills[i];
    if (!paint || paint.visible === false) continue;
    if (isGradientPaint(paint)) {
      gradientIndex = i;
      break;
    }
  }

  const gradientStops = stops.map(stop => ({
    position: stop.position,
    color: { ...stop.color },
  }));

  try {
    if (gradientIndex >= 0) {
      const existing = fills[gradientIndex] as GradientPaint;
      fills[gradientIndex] = {
        ...existing,
        gradientStops,
      };
      shape.fills = fills;
    } else {
      const gradient: GradientPaint = {
        type: 'GRADIENT_LINEAR',
        gradientTransform: [
          [0.5, 0.5, 0],
          [-0.5, 0.5, 0.5],
        ],
        gradientStops,
        opacity: 1,
      };
      shape.fills = [gradient];
    }
  } catch (error) {
    logError('error', error, {
      context: 'random-gradient:write-fills',
      nodeId: node.id,
      nodeType: node.type,
    });
    return false;
  }

  return true;
}

/**
 * 收集当前选区中可写入随机渐变的目标节点：
 * 1. 普通受支持形状/Frame/Text（即使当前无 fill 或只有纯色 fill）；
 * 2. 已有结果组通过元数据找回原图层；按 node.id 去重。
 */
export async function collectRandomGradientTargets(): Promise<SceneNode[]> {
  const selection = figma.currentPage.selection;
  const seen = new Set<string>();
  const targets: SceneNode[] = [];

  for (const node of selection) {
    if (!node || node.removed) continue;
    let target: SceneNode | null = null;
    const metadata = parseSavedMetadata(node);
    if (metadata) {
      const original = await lookupOriginal(metadata.sourceId);
      if (original && supportsFillTarget(original)) {
        target = original;
      }
    }
    if (!target && supportsFillTarget(node)) {
      target = node;
    }
    if (!target) continue;
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    targets.push(target);
  }

  logInfo('selection:random-gradient-targets', {
    totalSelected: selection.length,
    targetCount: targets.length,
    targetIds: targets.map(target => target.id),
  });

  return targets;
}
