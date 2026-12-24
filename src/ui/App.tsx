import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { cellCount, computeSpacingRange, type SpacingRange } from '../core/dither';
import { generateHarmoniousGradientStops } from '../core/palette';
import { nearbyPair } from '../shared/color';
import {
  DEFAULT_CONFIG,
  MAX_SPACING,
  MIN_SPACING,
  VECTOR_CELL_LIMIT,
  normalizeSpacing,
} from '../shared/constants';
import { DEFAULT_LOCALE, getMessages, resolveLocale } from '../shared/i18n';
import type {
  PluginToUIMessage,
  RasterPayloadItem,
  SelectionSummary,
} from '../shared/messages';
import type {
  DitherAlgorithm,
  DitherConfig,
  DitherMode,
  Locale,
  OutputFormat,
  SourceNodeInfo,
} from '../shared/types';
import { ColorPairControl } from './components/ColorPairControl';
import { PreviewCanvas } from './components/PreviewCanvas';
import { SpacingControl } from './components/SpacingControl';
import { getUiCopy } from './copy';
import {
  applyDemoGradientStops,
  buildDemoSelection,
  localizeDemoSelection,
  parseDemoOptions,
  type DemoOptions,
} from './demo';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  DiceIcon,
  GradientIcon,
  InfoIcon,
  LayersIcon,
  RefreshIcon,
  ShuffleIcon,
  SwatchIcon,
} from './icons';
import { isDarkElement, renderRasterPng } from './rasterizer';
import { logError, logInfo, logWarn, summarizeConfig } from './logger';

interface EditorState {
  mode: DitherMode;
  config: DitherConfig;
}

interface BootState {
  selection: SelectionSummary;
  editor: EditorState;
  lock: boolean;
}

interface FeedbackState {
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface ProgressState {
  current: number;
  total: number;
  name: string;
  phase: 'plugin' | 'render';
}

const EMPTY_SELECTION: SelectionSummary = {
  items: [],
  skippedCount: 0,
  totalSelected: 0,
};

const ALGORITHM_VALUES: readonly DitherAlgorithm[] = [
  'bayer8',
  'bayer4',
  'blueNoise',
  'random',
  'atkinson',
];

const OUTPUT_VALUES: readonly OutputFormat[] = ['vector', 'raster'];

function resolveEditor(
  prev: EditorState,
  payload: SelectionSummary,
  manualLocked: boolean,
): { editor: EditorState; manualLocked: boolean } {
  const gradientItems = payload.items.filter(item => !!item.gradient);
  const solidItems = payload.items.filter(item => !!item.solid);
  const restored = payload.restoredFromResult;

  let nextMode = prev.mode;
  let nextConfig = prev.config;
  let lock = manualLocked;

  if (restored) {
    const merged = { ...DEFAULT_CONFIG, ...restored.config };
    nextConfig = { ...merged, size: normalizeSpacing(merged.size) };
    nextMode = nextConfig.mode === 'solid' ? 'solid' : 'gradient';
    lock = false;
  } else {
    const hasGradient = gradientItems.length > 0;
    const hasSolid = solidItems.length > 0;
    const compatible = nextMode === 'gradient' ? hasGradient : hasSolid;
    if (!compatible && !lock) {
      if (nextMode === 'gradient' && hasSolid) nextMode = 'solid';
      else if (nextMode === 'solid' && hasGradient) nextMode = 'gradient';
    }
  }

  nextConfig = { ...nextConfig, mode: nextMode, size: normalizeSpacing(nextConfig.size) };

  if (nextMode === 'solid' && !restored) {
    const firstSolid = solidItems[0];
    if (firstSolid?.solid && nextConfig.pairSourceId !== firstSolid.id) {
      const pair = nearbyPair(firstSolid.solid.color);
      nextConfig = {
        ...nextConfig,
        colorA: pair.colorA,
        colorB: pair.colorB,
        mixRatio: pair.mixRatio,
        pairSourceId: firstSolid.id,
      };
    }
  }

  return { editor: { mode: nextMode, config: nextConfig }, manualLocked: lock };
}

/**
 * 批量场景下的格距范围：取所有兼容图层各自最小安全格距的最大值，
 * 格数显示当前格距下所有兼容图层中的最大值（与逐层生成时的真实上限一致）。
 */
function computeBatchSpacingRange(items: SourceNodeInfo[], step: number): SpacingRange {
  if (items.length === 0) return computeSpacingRange(0, 0, step);
  let minStep = MIN_SPACING;
  let cells = 0;
  let impossible = false;
  for (const item of items) {
    if (!(item.width > 0) || !(item.height > 0)) continue;
    const range = computeSpacingRange(item.width, item.height, step);
    if (range.minStep > minStep) minStep = range.minStep;
    const count = cellCount(item.width, step) * cellCount(item.height, step);
    if (count > cells) cells = count;
    const atMax = cellCount(item.width, MAX_SPACING) * cellCount(item.height, MAX_SPACING);
    if (atMax > VECTOR_CELL_LIMIT) impossible = true;
  }
  return {
    minStep: impossible ? MAX_SPACING : Math.min(MAX_SPACING, minStep),
    maxStep: MAX_SPACING,
    cells,
    limit: VECTOR_CELL_LIMIT,
    exceedsLimit: impossible || cells > VECTOR_CELL_LIMIT,
  };
}

function buildBoot(options: DemoOptions): BootState {
  const initialMode: DitherMode = options.demo && options.mode ? options.mode : 'gradient';
  const baseEditor: EditorState = {
    mode: initialMode,
    config: {
      ...DEFAULT_CONFIG,
      mode: initialMode,
      size: normalizeSpacing(DEFAULT_CONFIG.size),
    },
  };
  if (!options.demo) {
    return { selection: EMPTY_SELECTION, editor: baseEditor, lock: false };
  }
  const payload = buildDemoSelection(options);
  if (options.state === 'no-gradient') {
    // 模拟“选中纯色图层但停留在渐变模式”：锁定模式，展示一键填充随机渐变的空态引导
    const editor: EditorState = {
      mode: 'gradient',
      config: { ...baseEditor.config, mode: 'gradient' },
    };
    return { selection: payload, editor, lock: true };
  }
  const resolved = resolveEditor(baseEditor, payload, false);
  return { selection: payload, editor: resolved.editor, lock: resolved.manualLocked };
}

export default function App() {
  const options = useMemo<DemoOptions>(
    () => parseDemoOptions(typeof window !== 'undefined' ? window.location.search : ''),
    [],
  );
  const demo = options.demo;

  const [boot] = useState(() => buildBoot(options));
  const [selection, setSelection] = useState<SelectionSummary>(boot.selection);
  const [editor, setEditor] = useState<EditorState>(boot.editor);
  const { mode, config } = editor;

  const [locale, setLocale] = useState<Locale>(options.locale || DEFAULT_LOCALE);
  const messages = useMemo(() => getMessages(locale), [locale]);
  const copy = useMemo(() => getUiCopy(locale), [locale]);

  const [previewIndex, setPreviewIndex] = useState(0);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [generating, setGeneratingState] = useState(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [seedDraft, setSeedDraft] = useState<string | null>(null);

  const appRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<EditorState>(editor);
  editorRef.current = editor;
  const selectionRef = useRef<SelectionSummary>(selection);
  selectionRef.current = selection;
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;
  const manualModeLock = useRef(boot.lock);
  const generatingRef = useRef(false);
  const aliveRef = useRef(true);
  const timersRef = useRef<number[]>([]);
  const feedbackTimerRef = useRef<number | null>(null);
  const lastPaletteSig = useRef<string | null>(null);
  const tabRefs = useRef<Record<DitherMode, HTMLButtonElement | null>>({
    gradient: null,
    solid: null,
  });

  const setBusy = useCallback((busy: boolean) => {
    generatingRef.current = busy;
    setGeneratingState(busy);
    if (!busy) setProgress(null);
  }, []);

  const wait = useCallback(
    (ms: number) =>
      new Promise<void>(resolve => {
        const id = window.setTimeout(() => {
          timersRef.current = timersRef.current.filter(timer => timer !== id);
          resolve();
        }, ms);
        timersRef.current.push(id);
      }),
    [],
  );

  // 同步 <html lang>，便于屏幕阅读器与字体回退按当前语言工作
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = getUiCopy(locale).htmlLang;
    }
  }, [locale]);

  // 成功 / 信息提示 3 秒后自动消失；错误提示保持可见，直到用户点击或发起下一次操作。
  // 新消息到来或组件卸载时由 effect cleanup 清理旧定时器，避免误清后续消息。
  useEffect(() => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    if (!feedback || (feedback.tone !== 'success' && feedback.tone !== 'info')) return;
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, 3000);
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    };
  }, [feedback]);

  // 跟随 Figma 注入的主题变量（本地预览则回退到 prefers-color-scheme）
  useEffect(() => {
    const el = appRef.current;
    if (!el) return;
    const root = document.documentElement;
    const sense = () => {
      if (options.theme) return;
      const next = isDarkElement(el) ? 'dark' : 'light';
      if (root.dataset.theme !== next) root.dataset.theme = next;
    };
    sense();
    const mq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    mq?.addEventListener?.('change', sense);
    window.addEventListener('focus', sense);
    const observer = new MutationObserver(sense);
    observer.observe(root, { attributes: true, attributeFilter: ['style', 'class'] });
    if (document.body) {
      observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    return () => {
      mq?.removeEventListener?.('change', sense);
      window.removeEventListener('focus', sense);
      observer.disconnect();
    };
  }, [options.theme]);

  const applySelection = useCallback((payload: SelectionSummary) => {
    const resolved = resolveEditor(editorRef.current, payload, manualModeLock.current);
    manualModeLock.current = resolved.manualLocked;
    editorRef.current = resolved.editor;
    setEditor(resolved.editor);
    setSelection(payload);
    setPreviewIndex(0);
    // 选中已有结果组通常是生成完成后的自动选中，保留成功/错误反馈条；
    // 普通选区变化则清除上一轮提示。
    if (!payload.restoredFromResult) setFeedback(null);
    setSeedDraft(null);
  }, []);

  // 启动握手 + 插件消息监听
  useEffect(() => {
    aliveRef.current = true;
    if (!demo) {
      parent.postMessage({ pluginMessage: { type: 'ui-ready' } }, '*');
    }

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { pluginMessage?: PluginToUIMessage } | null | undefined;
      const msg = data?.pluginMessage;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'selection-change': {
          const payload = msg.payload;
          const resolved = resolveEditor(editorRef.current, payload, manualModeLock.current);
          logInfo('收到 selection-change', {
            items: payload.items.length,
            totalSelected: payload.totalSelected,
            skippedCount: payload.skippedCount,
            mode: resolved.editor.mode,
            restoredFromResult: Boolean(payload.restoredFromResult),
            restoredResultNodeId: payload.restoredFromResult?.resultNodeId,
          });
          applySelection(payload);
          break;
        }
        case 'generate-progress':
          generatingRef.current = true;
          setGeneratingState(true);
          setProgress({
            current: msg.current,
            total: msg.total,
            name: msg.name,
            phase: 'plugin',
          });
          break;
        case 'generate-done': {
          const hasCreated = msg.createdCount > 0;
          const writeLog = hasCreated ? logInfo : logWarn;
          writeLog('收到 generate-done', {
            items: selectionRef.current.items.length,
            mode: editorRef.current.mode,
            restoredFromResult: Boolean(selectionRef.current.restoredFromResult),
            createdCount: msg.createdCount,
            skippedCount: msg.skippedCount,
            message: msg.message,
          });
          generatingRef.current = false;
          setGeneratingState(false);
          setProgress(null);
          const currentMessages = getMessages(localeRef.current);
          const fallback = hasCreated
            ? currentMessages.plugin.generated(msg.createdCount, msg.skippedCount)
            : getUiCopy(localeRef.current).noLayersGenerated;
          setFeedback({
            tone: hasCreated ? 'success' : 'info',
            message: msg.message?.trim() || fallback,
          });
          break;
        }
        case 'generate-error':
          logError(
            `收到 generate-error：${msg.message?.trim() || '未知错误'}`,
            undefined,
            {
              items: selectionRef.current.items.length,
              totalSelected: selectionRef.current.totalSelected,
              mode: editorRef.current.mode,
              restoredFromResult: Boolean(selectionRef.current.restoredFromResult),
              message: msg.message,
            },
          );
          generatingRef.current = false;
          setGeneratingState(false);
          setProgress(null);
          setFeedback({
            tone: 'error',
            message: msg.message?.trim() || getUiCopy(localeRef.current).generationFailed,
          });
          break;
        case 'locale-init':
          setLocale(resolveLocale(msg.locale, DEFAULT_LOCALE));
          break;
        case 'random-gradient-applied': {
          const currentMessages = getMessages(localeRef.current);
          setFeedback({
            tone: msg.updatedCount > 0 ? 'success' : 'info',
            message:
              msg.message?.trim() ||
              currentMessages.plugin.randomGradientApplied(msg.updatedCount),
          });
          setSeedDraft(null);
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      aliveRef.current = false;
      timersRef.current.forEach(id => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, [demo, applySelection]);

  const updateConfig = useCallback((patch: Partial<DitherConfig>) => {
    setEditor(prev => {
      const nextConfig = { ...prev.config, ...patch };
      nextConfig.size = normalizeSpacing(nextConfig.size);
      return { ...prev, config: nextConfig };
    });
    setFeedback(null);
  }, []);

  const handleModeChange = useCallback(
    (nextMode: DitherMode) => {
      if (generatingRef.current) return;
      manualModeLock.current = true;
      setEditor(prev => {
        if (prev.mode === nextMode) return prev;
        let nextConfig: DitherConfig = {
          ...prev.config,
          mode: nextMode,
          size: normalizeSpacing(prev.config.size),
        };
        if (nextMode === 'solid') {
          const firstSolid = selection.items.find(item => !!item.solid);
          if (firstSolid?.solid && nextConfig.pairSourceId !== firstSolid.id) {
            const pair = nearbyPair(firstSolid.solid.color);
            nextConfig = {
              ...nextConfig,
              colorA: pair.colorA,
              colorB: pair.colorB,
              mixRatio: pair.mixRatio,
              pairSourceId: firstSolid.id,
            };
          }
        }
        return { mode: nextMode, config: nextConfig };
      });
      setPreviewIndex(0);
      setFeedback(null);
      setSeedDraft(null);
    },
    [selection.items],
  );

  const compatibleItems = useMemo(
    () => selection.items.filter(item => (mode === 'gradient' ? !!item.gradient : !!item.solid)),
    [selection.items, mode],
  );

  const safeIndex = compatibleItems.length > 0 ? Math.min(previewIndex, compatibleItems.length - 1) : 0;
  const activeItem: SourceNodeInfo | null = compatibleItems[safeIndex] ?? null;

  const otherModeAvailable = useMemo<DitherMode | null>(() => {
    if (compatibleItems.length > 0) return null;
    if (mode === 'gradient' && selection.items.some(item => !!item.solid)) return 'solid';
    if (mode === 'solid' && selection.items.some(item => !!item.gradient)) return 'gradient';
    return null;
  }, [compatibleItems.length, mode, selection.items]);

  const spacingRange = useMemo(
    () => computeBatchSpacingRange(compatibleItems, normalizeSpacing(config.size)),
    [compatibleItems, config.size],
  );

  const canGenerate = compatibleItems.length > 0 && !spacingRange.exceedsLimit;
  const canResetPair = selection.items.some(item => !!item.solid);
  const showSeed = config.algorithm === 'random' || config.algorithm === 'atkinson';
  const seedShown = seedDraft ?? String(config.seed);

  const handleCycle = (delta: number) => {
    if (compatibleItems.length <= 1) return;
    setPreviewIndex(prev => {
      const current = Math.min(prev, compatibleItems.length - 1);
      return (current + delta + compatibleItems.length) % compatibleItems.length;
    });
  };

  const handleSizeChange = (size: number) => updateConfig({ size: normalizeSpacing(size) });

  const handleResetPair = () => {
    const firstSolid = selection.items.find(item => !!item.solid);
    if (!firstSolid?.solid) return;
    const pair = nearbyPair(firstSolid.solid.color);
    updateConfig({
      colorA: pair.colorA,
      colorB: pair.colorB,
      mixRatio: pair.mixRatio,
      pairSourceId: firstSolid.id,
    });
  };

  const handleSeedInput = (raw: string) => {
    setSeedDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 0) {
      updateConfig({ seed: Math.min(2147483646, parsed) });
    }
  };

  const handleRandomSeed = () => {
    setSeedDraft(null);
    updateConfig({ seed: Math.floor(Math.random() * 999998) + 1 });
  };

  const postToPlugin = (message: unknown) => {
    parent.postMessage({ pluginMessage: message }, '*');
  };

  const handleToggleLocale = () => {
    const currentLocale = localeRef.current;
    const next: Locale = currentLocale === 'en' ? 'zh' : 'en';
    localeRef.current = next;
    setLocale(next);
    setFeedback(null);
    if (demo) {
      setSelection(prev => localizeDemoSelection(prev, next));
      return;
    }
    try {
      postToPlugin({ type: 'set-locale', locale: next });
    } catch (err) {
      logError('发送 set-locale 失败', err);
    }
  };

  const handleRandomGradient = () => {
    if (generatingRef.current) return;
    const generated = generateHarmoniousGradientStops({
      avoidSignature: lastPaletteSig.current ?? undefined,
    });
    lastPaletteSig.current = generated.signature;

    const currentLocale = localeRef.current;
    const currentMessages = getMessages(currentLocale);

    if (demo) {
      const current = selectionRef.current;
      if (current.items.length === 0) {
        setFeedback({
          tone: 'info',
          message: currentMessages.plugin.randomGradientNoTarget,
        });
        return;
      }
      const applied = applyDemoGradientStops(current, generated.stops);
      selectionRef.current = applied.selection;
      setSelection(applied.selection);
      setPreviewIndex(0);
      setSeedDraft(null);
      setFeedback({
        tone: 'success',
        message: currentMessages.plugin.randomGradientApplied(applied.updatedCount),
      });
      return;
    }

    try {
      postToPlugin({
        type: 'apply-random-gradient',
        stops: generated.stops,
        locale: currentLocale,
      });
    } catch (err) {
      logError('发送 apply-random-gradient 失败', err);
      setFeedback({
        tone: 'error',
        message: getUiCopy(currentLocale).randomGradientFailed,
      });
    }
  };

  const handleRefresh = () => {
    if (generatingRef.current) return;
    setFeedback(null);
    if (demo) {
      applySelection(buildDemoSelection({ ...options, locale: localeRef.current }));
      return;
    }
    parent.postMessage({ pluginMessage: { type: 'refresh-selection' } }, '*');
  };

  const runDemoGenerate = async (items: SourceNodeInfo[], cfg: DitherConfig) => {
    setBusy(true);
    setFeedback(null);
    setProgress({ current: 0, total: items.length, name: items[0]?.name ?? '', phase: 'render' });
    try {
      let rasterSizeLabel = '';
      if (cfg.outputFormat === 'raster') {
        for (let i = 0; i < items.length; i++) {
          setProgress({ current: i, total: items.length, name: items[i].name, phase: 'render' });
          await wait(160);
          if (!aliveRef.current) return;
          const raster = await renderRasterPng(items[i], cfg);
          rasterSizeLabel = `${raster.pixelWidth} × ${raster.pixelHeight} px`;
          setProgress({ current: i + 1, total: items.length, name: items[i].name, phase: 'render' });
          await wait(140);
        }
      } else {
        for (let i = 0; i < items.length; i++) {
          setProgress({ current: i + 1, total: items.length, name: items[i].name, phase: 'plugin' });
          await wait(360);
        }
      }
      if (!aliveRef.current) return;
      const currentCopy = getUiCopy(localeRef.current);
      setFeedback({
        tone: 'success',
        message:
          cfg.outputFormat === 'vector'
            ? currentCopy.demoVectorGenerated(items.length)
            : currentCopy.demoRasterGenerated(items.length, rasterSizeLabel),
      });
      setBusy(false);
    } catch (err) {
      if (aliveRef.current) {
        setBusy(false);
        setFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : getUiCopy(localeRef.current).generationFailed,
        });
      }
    }
  };

  const runRasterGenerate = async (items: SourceNodeInfo[], cfg: DitherConfig) => {
    setBusy(true);
    setFeedback(null);
    setProgress({ current: 0, total: items.length, name: items[0]?.name ?? '', phase: 'render' });
    try {
      const rasters: RasterPayloadItem[] = [];
      for (let i = 0; i < items.length; i++) {
        setProgress({ current: i, total: items.length, name: items[i].name, phase: 'render' });
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (!aliveRef.current) return;
        rasters.push(await renderRasterPng(items[i], cfg));
        setProgress({ current: i + 1, total: items.length, name: items[i].name, phase: 'render' });
      }
      if (!aliveRef.current) return;
      setProgress({
        current: items.length,
        total: items.length,
        name: getUiCopy(localeRef.current).writingToCanvas,
        phase: 'plugin',
      });
      logInfo('发送 generate-raster', {
        items: rasters.length,
        itemIds: rasters.map(raster => raster.sourceId),
        rasters: rasters.map(raster => ({
          sourceId: raster.sourceId,
          pixelWidth: raster.pixelWidth,
          pixelHeight: raster.pixelHeight,
          bytes: raster.bytes.byteLength,
        })),
        config: summarizeConfig(cfg),
      });
      postToPlugin({
        type: 'generate-raster',
        config: cfg,
        rasters,
        locale: localeRef.current,
      });
    } catch (err) {
      logError('生成像素图失败', err, {
        items: items.length,
        itemIds: items.map(item => item.id),
        config: summarizeConfig(cfg),
      });
      setBusy(false);
      if (aliveRef.current) {
        setFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : getUiCopy(localeRef.current).rasterRenderFailed,
        });
      }
    }
  };

  const handleGenerate = () => {
    if (generatingRef.current || !canGenerate || compatibleItems.length === 0) return;
    const cfg: DitherConfig = { ...config, size: normalizeSpacing(config.size) };
    const items = compatibleItems;
    setFeedback(null);
    setSeedDraft(null);

    if (demo) {
      void runDemoGenerate(items, cfg);
      return;
    }

    if (cfg.outputFormat === 'vector') {
      setBusy(true);
      setProgress({ current: 0, total: items.length, name: '', phase: 'plugin' });
      logInfo('发送 generate-vector', {
        items: items.length,
        itemIds: items.map(item => item.id),
        config: summarizeConfig(cfg),
      });
      try {
        postToPlugin({
          type: 'generate-vector',
          config: cfg,
          locale: localeRef.current,
        });
      } catch (err) {
        logError('发送 generate-vector 失败', err, { config: summarizeConfig(cfg) });
        setBusy(false);
        setFeedback({ tone: 'error', message: getUiCopy(localeRef.current).sendFailed });
      }
      return;
    }

    void runRasterGenerate(items, cfg);
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: DitherMode = mode === 'gradient' ? 'solid' : 'gradient';
    handleModeChange(next);
    tabRefs.current[next]?.focus();
  };

  const primaryLabel = generating
    ? messages.footer.generating
    : compatibleItems.length > 1
      ? messages.footer.batchGenerate(compatibleItems.length)
      : config.outputFormat === 'vector'
        ? messages.footer.generateVector
        : messages.footer.generateRaster;

  let primaryTitle: string | undefined;
  if (generating) primaryTitle = copy.primaryGeneratingTitle;
  else if (compatibleItems.length === 0) primaryTitle = copy.primaryNoCompatibleTitle;
  else if (spacingRange.exceedsLimit) {
    primaryTitle = copy.primaryExceedsTitle(VECTOR_CELL_LIMIT.toLocaleString('en-US'));
  }

  const progressPct =
    generating && progress
      ? progress.total > 0
        ? Math.min(100, Math.max(6, Math.round((progress.current / progress.total) * 100)))
        : 12
      : 0;

  const progressLabel = (() => {
    if (!progress) return copy.preparingLabel;
    const verb = progress.phase === 'render' ? copy.renderingRaster : copy.generatingVerb;
    const total = progress.total > 0 ? progress.total : compatibleItems.length;
    if (progress.current <= 0 || total <= 0) return `${verb}…`;
    const current = Math.min(progress.current, total);
    const name = progress.name ? ` · ${progress.name}` : '';
    return `${verb} ${current}/${total}${name}`;
  })();

  const restored = !!selection.restoredFromResult && compatibleItems.length > 0;
  const nextLocale: Locale = locale === 'en' ? 'zh' : 'en';
  const showRandomGradient = mode === 'gradient' && compatibleItems.length > 0;

  const randomGradientButton = showRandomGradient ? (
    <button
      type="button"
      className="strip-action"
      onClick={handleRandomGradient}
      disabled={generating}
      title={messages.gradient.randomGradientTitle}
      aria-label={messages.gradient.randomGradientTitle}
    >
      <ShuffleIcon size={10} />
      <span>{messages.gradient.randomGradient}</span>
    </button>
  ) : null;

  return (
    <div className="app" ref={appRef} data-mode={mode} data-locale={locale}>
      <header className="topbar">
        <div className="mode-tabs" role="tablist" aria-label={copy.modeTabsAria}>
          <button
            ref={el => {
              tabRefs.current.gradient = el;
            }}
            type="button"
            role="tab"
            id="mode-tab-gradient"
            className="mode-tab"
            aria-selected={mode === 'gradient'}
            aria-controls="dither-panel"
            aria-label={messages.tabs.gradientAria}
            tabIndex={mode === 'gradient' ? 0 : -1}
            disabled={generating}
            onClick={() => handleModeChange('gradient')}
            onKeyDown={handleTabKeyDown}
          >
            <GradientIcon size={13} />
            {messages.tabs.gradient}
          </button>
          <button
            ref={el => {
              tabRefs.current.solid = el;
            }}
            type="button"
            role="tab"
            id="mode-tab-solid"
            className="mode-tab"
            aria-selected={mode === 'solid'}
            aria-controls="dither-panel"
            aria-label={messages.tabs.solidAria}
            tabIndex={mode === 'solid' ? 0 : -1}
            disabled={generating}
            onClick={() => handleModeChange('solid')}
            onKeyDown={handleTabKeyDown}
          >
            <SwatchIcon size={13} />
            {messages.tabs.solid}
          </button>
        </div>
        <button
          type="button"
          className="lang-toggle"
          onClick={handleToggleLocale}
          aria-label={copy.langSwitchAria(nextLocale)}
          title={copy.langSwitchAria(nextLocale)}
        >
          <span
            className={locale === 'en' ? 'lang-option is-active' : 'lang-option'}
            aria-hidden="true"
          >
            EN
          </span>
          <span className="lang-sep" aria-hidden="true">
            /
          </span>
          <span
            className={locale === 'zh' ? 'lang-option is-active' : 'lang-option'}
            aria-hidden="true"
          >
            中
          </span>
        </button>
      </header>

      <div
        className="panel"
        id="dither-panel"
        role="tabpanel"
        aria-labelledby={`mode-tab-${mode}`}
      >
        <section className="preview-section" aria-label={copy.previewAria}>
          <PreviewCanvas
            items={compatibleItems}
            activeItem={activeItem}
            activeIndex={safeIndex}
            config={config}
            mode={mode}
            locale={locale}
            totalSelected={selection.totalSelected}
            otherMode={otherModeAvailable}
            disabled={generating}
            onCycle={handleCycle}
            onSwitchMode={handleModeChange}
            onFillRandomGradient={handleRandomGradient}
          />
          <div className="selection-strip">
            {restored ? (
              <>
                <span className="selection-main selection-restored" title={copy.restoredTitle}>
                  <RefreshIcon size={11} />
                  <span className="selection-text">
                    {messages.footer.editingExistingResult}
                  </span>
                </span>
                <div className="selection-actions">
                  <span className="selection-side">{copy.restoredSide}</span>
                  {randomGradientButton}
                </div>
              </>
            ) : activeItem && compatibleItems.length > 1 ? (
              <>
                <span
                  className="selection-main"
                  title={`${copy.multiTitle(selection.totalSelected)}${
                    selection.skippedCount > 0 ? ` · ${copy.skipped(selection.skippedCount)}` : ''
                  }`}
                >
                  <LayersIcon size={11} />
                  <span className="selection-text">
                    {randomGradientButton
                      ? copy.layersSelectedCompact(selection.totalSelected)
                      : messages.footer.layersSelected(selection.totalSelected)}
                  </span>
                </span>
                <div className="selection-actions">
                  {!randomGradientButton && selection.skippedCount > 0 && (
                    <span className="selection-side">{copy.skipped(selection.skippedCount)}</span>
                  )}
                  {randomGradientButton}
                </div>
              </>
            ) : activeItem ? (
              <>
                <span className="selection-main" title={activeItem.name}>
                  <span className="selection-text">{activeItem.name}</span>
                </span>
                <div className="selection-actions">
                  {selection.skippedCount > 0 && (
                    <span className="selection-side">{copy.skipped(selection.skippedCount)}</span>
                  )}
                  {randomGradientButton}
                </div>
              </>
            ) : (
              <>
                <span className="selection-main">
                  <span className="selection-text">
                    {selection.totalSelected > 0
                      ? copy.selectedNoCompatible(selection.totalSelected)
                      : copy.noSelection}
                  </span>
                </span>
                {selection.skippedCount > 0 && (
                  <span className="selection-side">{copy.skipped(selection.skippedCount)}</span>
                )}
              </>
            )}
          </div>
        </section>

        <main className="scroll-area" aria-label={copy.settingsAria}>
          <section className="section" aria-label={copy.outputSectionAria}>
            <div className="field-row">
              <span className="field-label">{messages.output.label}</span>
              <div className="segmented" role="group" aria-label={messages.output.label}>
                {OUTPUT_VALUES.map(value => (
                  <button
                    key={value}
                    type="button"
                    className="segmented-option"
                    aria-pressed={config.outputFormat === value}
                    disabled={generating}
                    onClick={() => updateConfig({ outputFormat: value })}
                  >
                    {value === 'vector' ? messages.output.vector : messages.output.raster}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-row">
              <label className="field-label" htmlFor="algorithm-select">
                {copy.algorithm}
              </label>
              <div className="select-wrap">
                <select
                  id="algorithm-select"
                  className="select"
                  value={config.algorithm}
                  disabled={generating}
                  onChange={event => {
                    const value = event.target.value as DitherAlgorithm;
                    if (ALGORITHM_VALUES.includes(value)) {
                      updateConfig({ algorithm: value });
                    }
                  }}
                >
                  {ALGORITHM_VALUES.map(value => (
                    <option
                      key={value}
                      value={value}
                      title={messages.algorithms[value].description}
                    >
                      {messages.algorithms[value].name}
                    </option>
                  ))}
                </select>
                <span className="select-chevron" aria-hidden="true">
                  <ChevronDownIcon size={12} />
                </span>
              </div>
            </div>

            {showSeed && (
              <div className="field-row">
                <label className="field-label" htmlFor="seed-input">
                  {copy.seed}
                </label>
                <div className="seed-controls">
                  <input
                    id="seed-input"
                    className="text-input seed-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    value={seedShown}
                    disabled={generating}
                    onChange={event => handleSeedInput(event.target.value)}
                    onBlur={() => setSeedDraft(null)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      else if (event.key === 'Escape') {
                        setSeedDraft(null);
                        event.currentTarget.blur();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={handleRandomSeed}
                    disabled={generating}
                    aria-label={copy.randomSeedTitle}
                    title={copy.randomSeedTitle}
                  >
                    <DiceIcon size={14} />
                  </button>
                </div>
              </div>
            )}
          </section>

          <SpacingControl
            config={config}
            range={spacingRange}
            locale={locale}
            disabled={generating || !activeItem}
            onChange={handleSizeChange}
            onUseRaster={() => updateConfig({ outputFormat: 'raster' })}
          />

          {mode === 'solid' && (
            <ColorPairControl
              config={config}
              locale={locale}
              disabled={generating}
              canReset={canResetPair}
              onChange={updateConfig}
              onReset={handleResetPair}
            />
          )}

          <section className="section" aria-label={copy.layerOptionsAria}>
            <div className="check-list">
              {config.outputFormat === 'vector' && (
                <label
                  className={generating ? 'check-row is-disabled' : 'check-row'}
                  title={copy.mergeTitle}
                >
                  <input
                    type="checkbox"
                    checked={config.merge}
                    disabled={generating}
                    onChange={event => updateConfig({ merge: event.target.checked })}
                  />
                  <span>{messages.options.merge}</span>
                </label>
              )}
              <label
                className={generating ? 'check-row is-disabled' : 'check-row'}
                title={copy.hideOriginalTitle}
              >
                <input
                  type="checkbox"
                  checked={config.hideOriginal}
                  disabled={generating}
                  onChange={event => updateConfig({ hideOriginal: event.target.checked })}
                />
                <span>{messages.options.hideOriginal}</span>
              </label>
            </div>
          </section>
        </main>
      </div>

      <div className="bottom-dock">
        {feedback && (
          <div
            className={`feedback feedback--${feedback.tone}`}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            onClick={() => setFeedback(null)}
          >
            {feedback.tone === 'success' ? (
              <CheckIcon size={13} className="feedback-icon" />
            ) : feedback.tone === 'error' ? (
              <AlertIcon size={13} className="feedback-icon" />
            ) : (
              <InfoIcon size={13} className="feedback-icon" />
            )}
            <span className="feedback-text">{feedback.message}</span>
            <button
              type="button"
              className="feedback-close"
              onClick={() => setFeedback(null)}
              aria-label={copy.closeNotice}
              title={copy.close}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        )}

        <footer className="action-bar">
          {generating && progress && (
            <span
              className="progress-line"
              style={{ width: `${progressPct}%` }}
              aria-hidden="true"
            />
          )}
          <div className="footer-left">
            {generating ? (
              <div className="progress-text" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <span className="progress-label" title={progressLabel}>
                  {progressLabel}
                </span>
              </div>
            ) : (
              <button
                type="button"
                className="ghost-btn"
                onClick={handleRefresh}
                disabled={generating}
              >
                <RefreshIcon size={12} />
                {messages.footer.refresh}
              </button>
            )}
          </div>
          <button
            type="button"
            className="primary-btn"
            onClick={handleGenerate}
            disabled={!canGenerate || generating}
            title={primaryTitle}
            aria-busy={generating}
          >
            {primaryLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}
