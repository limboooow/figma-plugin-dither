import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { cellCount, computeSpacingRange, type SpacingRange } from '../core/dither';
import { nearbyPair } from '../shared/color';
import { DEFAULT_CONFIG, MAX_SPACING, MIN_SPACING, VECTOR_CELL_LIMIT } from '../shared/constants';
import type {
  PluginToUIMessage,
  RasterPayloadItem,
  SelectionSummary,
} from '../shared/messages';
import type {
  DitherAlgorithm,
  DitherConfig,
  DitherMode,
  OutputFormat,
  SourceNodeInfo,
} from '../shared/types';
import { ColorPairControl } from './components/ColorPairControl';
import { PreviewCanvas } from './components/PreviewCanvas';
import { SpacingControl } from './components/SpacingControl';
import {
  buildDemoSelection,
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
  SwatchIcon,
} from './icons';
import { isDarkElement, renderRasterPng } from './rasterizer';
import { logError, logInfo, logWarn, summarizeConfig } from './logger';

interface EditorState {
  mode: DitherMode;
  config: DitherConfig;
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

const ALGORITHM_OPTIONS: ReadonlyArray<{ value: DitherAlgorithm; label: string }> = [
  { value: 'bayer8', label: 'Bayer 8×8（经典网点）' },
  { value: 'bayer4', label: 'Bayer 4×4（粗像素）' },
  { value: 'blueNoise', label: '蓝噪点（自然颗粒）' },
  { value: 'random', label: '随机噪点' },
  { value: 'atkinson', label: 'Atkinson（复古高反差）' },
];

const OUTPUT_OPTIONS: ReadonlyArray<{ value: OutputFormat; label: string }> = [
  { value: 'vector', label: '矢量' },
  { value: 'raster', label: '像素图' },
];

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
    nextConfig = { ...DEFAULT_CONFIG, ...restored.config };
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

  nextConfig = { ...nextConfig, mode: nextMode };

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

function buildBoot(options: DemoOptions): { selection: SelectionSummary; editor: EditorState } {
  const initialMode: DitherMode = options.demo && options.mode ? options.mode : 'gradient';
  const baseEditor: EditorState = {
    mode: initialMode,
    config: { ...DEFAULT_CONFIG, mode: initialMode },
  };
  if (!options.demo) return { selection: EMPTY_SELECTION, editor: baseEditor };
  const payload = buildDemoSelection(options);
  const resolved = resolveEditor(baseEditor, payload, false);
  return { selection: payload, editor: resolved.editor };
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
  const manualModeLock = useRef(false);
  const generatingRef = useRef(false);
  const aliveRef = useRef(true);
  const timersRef = useRef<number[]>([]);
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
          const fallback = hasCreated
            ? `已生成 ${msg.createdCount} 个图层${
                msg.skippedCount > 0 ? `，跳过 ${msg.skippedCount} 个` : ''
              }`
            : '未生成任何图层';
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
            message: msg.message?.trim() || '生成失败，请重试。',
          });
          break;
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
    setEditor(prev => ({ ...prev, config: { ...prev.config, ...patch } }));
    setFeedback(null);
  }, []);

  const handleModeChange = useCallback(
    (nextMode: DitherMode) => {
      if (generatingRef.current) return;
      manualModeLock.current = true;
      setEditor(prev => {
        if (prev.mode === nextMode) return prev;
        let nextConfig: DitherConfig = { ...prev.config, mode: nextMode };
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
    () => computeBatchSpacingRange(compatibleItems, config.size),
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

  const handleSizeChange = (size: number) => updateConfig({ size });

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

  const handleRefresh = () => {
    if (generatingRef.current) return;
    setFeedback(null);
    if (demo) {
      applySelection(buildDemoSelection(options));
      return;
    }
    parent.postMessage({ pluginMessage: { type: 'refresh-selection' } }, '*');
  };

  const postToPlugin = (message: unknown) => {
    parent.postMessage({ pluginMessage: message }, '*');
  };

  const runDemoGenerate = async (items: SourceNodeInfo[], cfg: DitherConfig) => {
    setBusy(true);
    setFeedback(null);
    setProgress({ current: 0, total: items.length, name: items[0]?.name ?? '', phase: 'render' });
    try {
      let rasterInfo = '';
      if (cfg.outputFormat === 'raster') {
        for (let i = 0; i < items.length; i++) {
          setProgress({ current: i, total: items.length, name: items[i].name, phase: 'render' });
          await wait(160);
          if (!aliveRef.current) return;
          const raster = await renderRasterPng(items[i], cfg);
          rasterInfo = `（${raster.pixelWidth} × ${raster.pixelHeight} px）`;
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
      setFeedback({
        tone: 'success',
        message:
          cfg.outputFormat === 'vector'
            ? `已生成 ${items.length} 个矢量图层（演示模式，未写入画布）`
            : `已生成 ${items.length} 个像素图图层${rasterInfo}（演示模式，未写入画布）`,
      });
      setBusy(false);
    } catch (err) {
      if (aliveRef.current) {
        setBusy(false);
        setFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : '生成失败，请重试。',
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
      setProgress({ current: items.length, total: items.length, name: '写入画布', phase: 'plugin' });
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
      postToPlugin({ type: 'generate-raster', config: cfg, rasters });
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
          message: err instanceof Error ? err.message : '像素图渲染失败，请重试。',
        });
      }
    }
  };

  const handleGenerate = () => {
    if (generatingRef.current || !canGenerate || compatibleItems.length === 0) return;
    const cfg = config;
    const items = compatibleItems;
    setFeedback(null);
    setSeedDraft(null);

    if (demo) {
      void runDemoGenerate(items, cfg);
      return;
    }

    if (cfg.outputFormat === 'vector') {
      setBusy(true);
      setProgress({ current: 0, total: items.length, name: '准备中', phase: 'plugin' });
      logInfo('发送 generate-vector', {
        items: items.length,
        itemIds: items.map(item => item.id),
        config: summarizeConfig(cfg),
      });
      try {
        postToPlugin({ type: 'generate-vector', config: cfg });
      } catch (err) {
        logError('发送 generate-vector 失败', err, { config: summarizeConfig(cfg) });
        setBusy(false);
        setFeedback({ tone: 'error', message: '无法发送生成指令，请重试。' });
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
    ? '生成中…'
    : compatibleItems.length > 1
      ? `批量生成 (${compatibleItems.length})`
      : config.outputFormat === 'vector'
        ? '生成矢量'
        : '生成像素图';

  let primaryTitle: string | undefined;
  if (generating) primaryTitle = '正在生成，请稍候';
  else if (compatibleItems.length === 0) primaryTitle = '当前没有可生成的兼容图层';
  else if (spacingRange.exceedsLimit) primaryTitle = '当前格距超过 50,000 格上限，请增大格距';

  const progressPct =
    generating && progress
      ? progress.total > 0
        ? Math.min(100, Math.max(6, Math.round((progress.current / progress.total) * 100)))
        : 12
      : 0;

  const progressLabel = (() => {
    if (!progress) return '准备中…';
    const verb = progress.phase === 'render' ? '渲染像素图' : '生成中';
    const total = progress.total > 0 ? progress.total : compatibleItems.length;
    if (progress.current <= 0 || total <= 0) return `${verb}…`;
    const current = Math.min(progress.current, total);
    const name = progress.name && progress.name !== '准备中' ? ` · ${progress.name}` : '';
    return `${verb} ${current}/${total}${name}`;
  })();

  const restored = !!selection.restoredFromResult && compatibleItems.length > 0;

  return (
    <div className="app" ref={appRef} data-mode={mode}>
      <header className="topbar">
        <div className="mode-tabs" role="tablist" aria-label="转换模式">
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
            tabIndex={mode === 'gradient' ? 0 : -1}
            disabled={generating}
            onClick={() => handleModeChange('gradient')}
            onKeyDown={handleTabKeyDown}
          >
            <GradientIcon size={13} />
            渐变转仿色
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
            tabIndex={mode === 'solid' ? 0 : -1}
            disabled={generating}
            onClick={() => handleModeChange('solid')}
            onKeyDown={handleTabKeyDown}
          >
            <SwatchIcon size={13} />
            色块转仿色
          </button>
        </div>
      </header>

      <div
        className="panel"
        id="dither-panel"
        role="tabpanel"
        aria-labelledby={`mode-tab-${mode}`}
      >
        <section className="preview-section" aria-label="实时预览">
          <PreviewCanvas
            items={compatibleItems}
            activeItem={activeItem}
            activeIndex={safeIndex}
            config={config}
            mode={mode}
            totalSelected={selection.totalSelected}
            otherMode={otherModeAvailable}
            onCycle={handleCycle}
            onSwitchMode={handleModeChange}
          />
          <div className="selection-strip">
            {restored ? (
              <>
                <span
                  className="selection-main selection-restored"
                  title="正在编辑已有结果，参数已从结果组回填"
                >
                  <RefreshIcon size={11} />
                  <span className="selection-text">正在编辑已有结果</span>
                </span>
                <span className="selection-side">已回填参数</span>
              </>
            ) : activeItem && compatibleItems.length > 1 ? (
              <>
                <span
                  className="selection-main"
                  title={`已选 ${selection.totalSelected} 个图层，预览首个`}
                >
                  <LayersIcon size={11} />
                  <span className="selection-text">
                    已选 {selection.totalSelected} 个图层 · 预览首个
                  </span>
                </span>
                {selection.skippedCount > 0 && (
                  <span className="selection-side">跳过 {selection.skippedCount} 个</span>
                )}
              </>
            ) : activeItem ? (
              <>
                <span className="selection-main" title={activeItem.name}>
                  <span className="selection-text">{activeItem.name}</span>
                </span>
                {selection.skippedCount > 0 && (
                  <span className="selection-side">跳过 {selection.skippedCount} 个</span>
                )}
              </>
            ) : (
              <span className="selection-main">
                <span className="selection-text">
                  {selection.totalSelected > 0
                    ? `已选 ${selection.totalSelected} 个图层 · 无兼容图层`
                    : '未选择图层'}
                </span>
              </span>
            )}
          </div>
        </section>

        <main className="scroll-area" aria-label="仿色参数">
          <section className="section" aria-label="输出设置">
            <div className="field-row">
              <span className="field-label">输出格式</span>
              <div className="segmented" role="group" aria-label="输出格式">
                {OUTPUT_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    className="segmented-option"
                    aria-pressed={config.outputFormat === option.value}
                    disabled={generating}
                    onClick={() => updateConfig({ outputFormat: option.value })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-row">
              <label className="field-label" htmlFor="algorithm-select">
                算法
              </label>
              <div className="select-wrap">
                <select
                  id="algorithm-select"
                  className="select"
                  value={config.algorithm}
                  disabled={generating}
                  onChange={event => {
                    const value = event.target.value as DitherAlgorithm;
                    if (ALGORITHM_OPTIONS.some(option => option.value === value)) {
                      updateConfig({ algorithm: value });
                    }
                  }}
                >
                  {ALGORITHM_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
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
                  随机种子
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
                    aria-label="随机生成种子"
                    title="随机生成种子"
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
            disabled={generating || !activeItem}
            onChange={handleSizeChange}
            onUseRaster={() => updateConfig({ outputFormat: 'raster' })}
          />

          {mode === 'solid' && (
            <ColorPairControl
              config={config}
              disabled={generating}
              canReset={canResetPair}
              onChange={updateConfig}
              onReset={handleResetPair}
            />
          )}

          <section className="section" aria-label="图层选项">
            <div className="check-list">
              {config.outputFormat === 'vector' && (
                <label
                  className={generating ? 'check-row is-disabled' : 'check-row'}
                  title="将同一颜色相邻的格子合并为一个矢量轮廓，减少节点数量"
                >
                  <input
                    type="checkbox"
                    checked={config.merge}
                    disabled={generating}
                    onChange={event => updateConfig({ merge: event.target.checked })}
                  />
                  <span>合并相邻同色轮廓</span>
                </label>
              )}
              <label
                className={generating ? 'check-row is-disabled' : 'check-row'}
                title="生成后隐藏原始图层，便于对比结果"
              >
                <input
                  type="checkbox"
                  checked={config.hideOriginal}
                  disabled={generating}
                  onChange={event => updateConfig({ hideOriginal: event.target.checked })}
                />
                <span>隐藏原图层</span>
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
              aria-label="关闭提示"
              title="关闭"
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
                刷新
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
