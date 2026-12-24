/**
 * 主线程结构化日志：统一前缀，输出到 Figma Desktop 的 Open Console。
 * 仅在关键节点打印，保持克制，避免在 selectionchange 等高频回调中刷屏。
 */
declare const __RELEASE__: boolean | undefined;

const LOG_PREFIX = '[DitherVector:main]';

export type LogData = Record<string, unknown>;

/** 控制台打印用的错误结构（保证 message / stack 始终存在） */
export interface ErrorLogInfo {
  name: string;
  message: string;
  stack: string;
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

export function toErrorInfo(error: unknown): ErrorLogInfo {
  if (error instanceof Error) {
    return {
      name: error.name || 'Error',
      message: error.message || String(error),
      stack: error.stack || '(no stack)',
    };
  }
  if (typeof error === 'string') {
    return { name: 'Error', message: error, stack: '(no stack)' };
  }
  if (error && typeof error === 'object') {
    const candidate = error as { name?: unknown; message?: unknown; stack?: unknown };
    return {
      name: typeof candidate.name === 'string' && candidate.name ? candidate.name : 'Error',
      message:
        typeof candidate.message === 'string' && candidate.message
          ? candidate.message
          : safeStringify(error) || '未知错误',
      stack: typeof candidate.stack === 'string' && candidate.stack ? candidate.stack : '(no stack)',
    };
  }
  return {
    name: 'Error',
    message: safeStringify(error) || `未知错误（${String(error)}）`,
    stack: '(no stack)',
  };
}

/** 普通信息：`[DitherVector:main] <tag>` + 可选的结构化数据对象（release 模式自动剥离） */
export function logInfo(tag: string, data?: unknown): void {
  if (typeof __RELEASE__ !== 'undefined' && __RELEASE__) return;
  if (data === undefined) {
    console.log(`${LOG_PREFIX} ${tag}`);
  } else {
    console.log(`${LOG_PREFIX} ${tag}`, data);
  }
}

/** 警告信息：用于可恢复 / 预期的降级场景 */
export function logWarn(tag: string, data?: unknown): void {
  if (data === undefined) {
    console.warn(`${LOG_PREFIX} ${tag}`);
  } else {
    console.warn(`${LOG_PREFIX} ${tag}`, data);
  }
}

/**
 * 错误日志：打印调用上下文 + error.message + error.stack。
 * 约定 tag 使用 'error'，上下文字段通过 data 传入（如 context、nodeName 等）。
 */
export function logError(tag: string, error: unknown, data?: LogData): void {
  const info = toErrorInfo(error);
  const payload: LogData = {
    ...(data ?? {}),
    errorName: info.name,
    message: info.message,
    stack: info.stack,
  };
  console.error(`${LOG_PREFIX} ${tag}`, payload);
}
