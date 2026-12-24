import type {
  PluginToUIMessage,
  RasterPayloadItem,
  UIToPluginMessage,
} from '../shared/messages';
import type { DitherConfig } from '../shared/types';
import {
  generateRasterForTarget,
  generateVectorForTarget,
  isTargetCompatible,
} from './generator';
import { inspectSelection, type ResolvedTarget } from './selection';
import { logError, logInfo } from './logger';

const INSPECT_DEBOUNCE_MS = 60;

/** 影响点阵结果的图层属性：属性面板内的渐变/色标/手柄/纯色/透明度/尺寸等改动会触发这些变更 */
const WATCHED_PROPERTIES: ReadonlySet<string> = new Set([
  'fills',
  'fillStyleId',
  'opacity',
  'width',
  'height',
  'relativeTransform',
  'vectorPaths',
  'visible',
  'name',
]);

let inspectTimer: ReturnType<typeof setTimeout> | null = null;
let inspectSeq = 0;
let generationBusy = false;
let watchedPage: PageNode | null = null;
let watchedNodeIds: Set<string> = new Set();

function post(message: PluginToUIMessage): void {
  try {
    figma.ui.postMessage(message);
  } catch (error) {
    // UI 已关闭时忽略发送失败
    logError('error', error, { context: 'ui:post', messageType: message.type });
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.length > 0) return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
  }
  return '生成失败，请重试。';
}

/** 取消尚未执行的选区检查，并让先前发出的异步检查结果失效 */
function cancelPendingInspection(): void {
  if (inspectTimer !== null) {
    clearTimeout(inspectTimer);
    inspectTimer = null;
  }
  inspectSeq++;
}

/** 解析当前选区并把 selection-change 发送给 UI；过期结果会被丢弃 */
async function inspectAndSend(): Promise<void> {
  const seq = ++inspectSeq;
  try {
    const { summary, resolved } = await inspectSelection();
    if (seq !== inspectSeq) return;
    updateWatchedNodeIds(resolved);
    post({ type: 'selection-change', payload: summary });
  } catch (error) {
    logError('error', error, {
      context: 'selection:inspect-and-send',
      stale: seq !== inspectSeq,
    });
    if (seq !== inspectSeq) return;
  }
}

/** 记录当前选中的节点 ID 以及结果组对应的原图层 ID，供 nodechange 精确匹配 */
function updateWatchedNodeIds(resolved: ResolvedTarget[]): void {
  const ids = new Set<string>();
  for (const node of figma.currentPage.selection) {
    ids.add(node.id);
  }
  for (const target of resolved) {
    ids.add(target.sourceNode.id);
  }
  watchedNodeIds = ids;
}

/**
 * 监听当前页的 nodechange：同一图层保持选中时，属性面板的修改不会触发 selectionchange，
 * 这里通过关注属性交集补发一次节流后的选区解析；生成期间忽略（避免插件自身改动引起刷新）。
 */
function handleNodeChange(event: NodeChangeEvent): void {
  if (generationBusy) return;
  const changes = event && Array.isArray(event.nodeChanges) ? event.nodeChanges : [];
  if (changes.length === 0) return;

  let selectedIds: Set<string> | null = null;
  for (const change of changes) {
    if (!change || change.type !== 'PROPERTY_CHANGE') continue;
    const properties = Array.isArray(change.properties) ? change.properties : [];
    const matchedProps = properties.filter(property => WATCHED_PROPERTIES.has(property));
    if (matchedProps.length === 0) continue;

    if (!watchedNodeIds.has(change.id)) {
      if (!selectedIds) {
        selectedIds = new Set(
          figma.currentPage.selection.map(node => node.id),
        );
      }
      if (!selectedIds.has(change.id)) continue;
    }

    logInfo('selection:nodechange', {
      nodeId: change.id,
      properties: matchedProps,
    });
    scheduleInspection();
  }
}

/** 解绑旧页面并绑定新的 nodechange 监听（仅在当前页绑定，不调用 loadAllPagesAsync） */
function bindWatchedPage(page: PageNode | null): void {
  if (watchedPage) {
    const previousPage = watchedPage;
    watchedPage = null;
    try {
      previousPage.off('nodechange', handleNodeChange);
    } catch (error) {
      logError('error', error, { context: 'nodechange:unbind', pageId: previousPage.id });
    }
  }
  watchedNodeIds = new Set();
  if (!page) return;
  try {
    page.on('nodechange', handleNodeChange);
    watchedPage = page;
  } catch (error) {
    logError('error', error, { context: 'nodechange:bind', pageId: page.id });
  }
}

/** selectionchange 事件可能连续触发，节流后统一检查一次 */
function scheduleInspection(): void {
  if (inspectTimer !== null) clearTimeout(inspectTimer);
  inspectTimer = setTimeout(() => {
    inspectTimer = null;
    void inspectAndSend();
  }, INSPECT_DEBOUNCE_MS);
}

function isConfigLike(config: unknown): config is DitherConfig {
  return !!config && typeof config === 'object';
}

async function handleGenerateVector(config: DitherConfig): Promise<void> {
  if (!isConfigLike(config)) {
    post({ type: 'generate-error', message: '缺少生成配置，请重试。' });
    return;
  }
  cancelPendingInspection();
  const startedAt = Date.now();
  let currentTargetName: string | null = null;
  try {
    const { resolved } = await inspectSelection();
    const compatible = resolved.filter(target =>
      isTargetCompatible(target.info, config.mode),
    );
    let skippedCount = resolved.length - compatible.length;

    logInfo('generate:start', {
      mode: config.mode,
      algorithm: config.algorithm,
      outputFormat: config.outputFormat,
      size: config.size,
      merge: config.merge,
      targetCount: compatible.length,
    });

    if (compatible.length === 0) {
      post({
        type: 'generate-done',
        createdCount: 0,
        skippedCount,
        message:
          resolved.length === 0
            ? '请先选择带渐变或纯色填充的图层。'
            : config.mode === 'gradient'
              ? '所选图层没有可用的渐变填充。'
              : '所选图层没有可用的纯色填充。',
      });
      logInfo('generate:done', {
        createdCount: 0,
        skippedCount,
        totalDurationMs: Date.now() - startedAt,
      });
      return;
    }

    const created: SceneNode[] = [];
    for (let i = 0; i < compatible.length; i++) {
      const target = compatible[i];
      currentTargetName = target.info.name;
      post({
        type: 'generate-progress',
        current: i + 1,
        total: compatible.length,
        name: target.info.name,
      });
      const group = generateVectorForTarget(target, config);
      if (group) {
        created.push(group);
      } else {
        skippedCount++;
      }
    }
    currentTargetName = null;

    if (created.length > 0) {
      try {
        figma.currentPage.selection = created;
      } catch (error) {
        logError('error', error, {
          context: 'generate:select-result',
          mode: config.mode,
          createdCount: created.length,
        });
      }
    }

    const message =
      created.length === 0
        ? '没有生成结果：所选图层的点阵可能全部透明，请调整参数后重试。'
        : `已生成 ${created.length} 个矢量点阵图层${
            skippedCount > 0 ? `，跳过 ${skippedCount} 个` : ''
          }。`;
    post({
      type: 'generate-done',
      createdCount: created.length,
      skippedCount,
      message,
    });
    logInfo('generate:done', {
      createdCount: created.length,
      skippedCount,
      totalDurationMs: Date.now() - startedAt,
    });
    await inspectAndSend();
  } catch (error) {
    logError('error', error, {
      context: 'generate-vector',
      mode: config.mode,
      outputFormat: config.outputFormat,
      currentTargetName,
    });
    post({ type: 'generate-error', message: describeError(error) });
  }
}

async function handleGenerateRaster(
  config: DitherConfig,
  rasters: RasterPayloadItem[],
): Promise<void> {
  if (!isConfigLike(config)) {
    post({ type: 'generate-error', message: '缺少生成配置，请重试。' });
    return;
  }
  if (!Array.isArray(rasters) || rasters.length === 0) {
    post({ type: 'generate-error', message: '缺少像素图数据，请重试。' });
    return;
  }

  cancelPendingInspection();
  const startedAt = Date.now();
  let currentTargetName: string | null = null;
  try {
    const { resolved } = await inspectSelection();
    const rasterById = new Map<string, RasterPayloadItem>();
    for (const item of rasters) {
      if (item && typeof item.sourceId === 'string') {
        rasterById.set(item.sourceId, item);
      }
    }

    const matched: Array<{ target: ResolvedTarget; raster: RasterPayloadItem }> = [];
    let skippedCount = 0;
    for (const target of resolved) {
      if (!isTargetCompatible(target.info, config.mode)) {
        skippedCount++;
        continue;
      }
      const raster =
        rasterById.get(target.sourceNode.id) ?? rasterById.get(target.info.id);
      if (!raster) {
        skippedCount++;
        continue;
      }
      matched.push({ target, raster });
    }

    logInfo('generate:start', {
      mode: config.mode,
      algorithm: config.algorithm,
      outputFormat: config.outputFormat,
      size: config.size,
      merge: config.merge,
      targetCount: matched.length,
    });

    if (matched.length === 0) {
      post({
        type: 'generate-done',
        createdCount: 0,
        skippedCount,
        message:
          resolved.length === 0
            ? '请先选择带渐变或纯色填充的图层。'
            : '没有匹配的像素图数据，请重新选择图层后再试。',
      });
      logInfo('generate:done', {
        createdCount: 0,
        skippedCount,
        totalDurationMs: Date.now() - startedAt,
      });
      return;
    }

    const created: SceneNode[] = [];
    for (let i = 0; i < matched.length; i++) {
      const { target, raster } = matched[i];
      currentTargetName = target.info.name;
      post({
        type: 'generate-progress',
        current: i + 1,
        total: matched.length,
        name: target.info.name,
      });
      created.push(generateRasterForTarget(target, config, raster));
    }
    currentTargetName = null;

    try {
      figma.currentPage.selection = created;
    } catch (error) {
      logError('error', error, {
        context: 'generate:select-result',
        mode: config.mode,
        createdCount: created.length,
      });
    }

    const message = `已生成 ${created.length} 个像素图仿色图层${
      skippedCount > 0 ? `，跳过 ${skippedCount} 个` : ''
    }。`;
    post({
      type: 'generate-done',
      createdCount: created.length,
      skippedCount,
      message,
    });
    logInfo('generate:done', {
      createdCount: created.length,
      skippedCount,
      totalDurationMs: Date.now() - startedAt,
    });
    await inspectAndSend();
  } catch (error) {
    logError('error', error, {
      context: 'generate-raster',
      mode: config.mode,
      outputFormat: config.outputFormat,
      currentTargetName,
    });
    post({ type: 'generate-error', message: describeError(error) });
  }
}

async function runGeneration(task: () => Promise<void>): Promise<void> {
  if (generationBusy) {
    post({ type: 'generate-error', message: '正在生成中，请稍候再试。' });
    return;
  }
  generationBusy = true;
  try {
    await task();
  } catch (error) {
    logError('error', error, { context: 'generate:run' });
    post({ type: 'generate-error', message: describeError(error) });
  } finally {
    generationBusy = false;
  }
}

async function handleMessage(message: UIToPluginMessage): Promise<void> {
  try {
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'ui-ready':
      case 'refresh-selection':
        cancelPendingInspection();
        await inspectAndSend();
        break;
      case 'resize-ui': {
        const width = Math.round(Number(message.width));
        const height = Math.round(Number(message.height));
        if (
          Number.isFinite(width) &&
          Number.isFinite(height) &&
          width > 0 &&
          height > 0
        ) {
          figma.ui.resize(width, height);
        }
        break;
      }
      case 'generate-vector':
        await runGeneration(() => handleGenerateVector(message.config));
        break;
      case 'generate-raster':
        await runGeneration(() =>
          handleGenerateRaster(message.config, message.rasters),
        );
        break;
      default:
        break;
    }
  } catch (error) {
    logError('error', error, {
      context: 'message:handle',
      messageType:
        message && typeof message === 'object' ? String(message.type) : typeof message,
    });
    post({ type: 'generate-error', message: describeError(error) });
  }
}

figma.showUI(__html__, {
  width: 320,
  height: 640,
  themeColors: true,
  title: '点阵仿色',
});

figma.ui.onmessage = (message: UIToPluginMessage) => {
  void handleMessage(message);
};

figma.on('selectionchange', () => {
  scheduleInspection();
});

bindWatchedPage(figma.currentPage);

figma.on('currentpagechange', () => {
  bindWatchedPage(figma.currentPage);
});

figma.on('close', () => {
  bindWatchedPage(null);
  if (inspectTimer !== null) {
    clearTimeout(inspectTimer);
    inspectTimer = null;
  }
});

logInfo('plugin:init', {
  plugin: '点阵仿色',
  editorType: figma.editorType,
  apiVersion: figma.apiVersion,
  ui: { width: 320, height: 640 },
});
