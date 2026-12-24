import type { DitherConfig } from '../shared/types';

declare const __RELEASE__: boolean | undefined;

const PREFIX = '[DitherVector:ui]';

type LogFn = (message: string, details?: unknown) => void;

/** 将异常转为可打印的完整堆栈文本 */
export function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.stack || `${error.name}: ${error.message}`;
  }
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function logInfo(message: string, details?: unknown): void {
  if (typeof __RELEASE__ !== 'undefined' && __RELEASE__) return;
  if (details === undefined) {
    console.info(`${PREFIX} ${message}`);
  } else {
    console.info(`${PREFIX} ${message}`, details);
  }
}

export function logWarn(message: string, details?: unknown): void {
  if (details === undefined) {
    console.warn(`${PREFIX} ${message}`);
  } else {
    console.warn(`${PREFIX} ${message}`, details);
  }
}

export function logError(
  message: string,
  error?: unknown,
  details?: Record<string, unknown>,
): void {
  const args: unknown[] = [`${PREFIX} ${message}`];
  if (error !== undefined) args.push(formatError(error));
  if (details !== undefined) args.push(details);
  console.error(...args);
}

/** 生成 config 的单行摘要，避免在日志中反复打印完整渐变等大对象 */
export function summarizeConfig(config: DitherConfig): string {
  const base =
    `mode=${config.mode} algorithm=${config.algorithm} format=${config.outputFormat} ` +
    `size=${config.size}px seed=${config.seed} merge=${config.merge} hideOriginal=${config.hideOriginal}`;
  if (config.mode === 'solid') {
    return (
      `${base} colorA=${config.colorA}@${config.opacityA}% ` +
      `colorB=${config.colorB}@${config.opacityB}% mixRatio=${config.mixRatio}% ` +
      `pairSourceId=${config.pairSourceId || '-'}`
    );
  }
  return base;
}

/** 供需要按日志级别选择输出通道的场景使用 */
export const loggers: { info: LogFn; warn: LogFn } = {
  info: logInfo,
  warn: logWarn,
};
