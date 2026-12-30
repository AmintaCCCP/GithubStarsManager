/**
 * Frontend Logger — ring-buffer in-memory, write-time sanitization, console forwarding.
 */

import { sanitizeForLog, sanitizeError } from '../utils/logSanitizer';
import { createSecureId } from '../utils/cryptoRandom';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  module: string;
  message: string;
  data?: unknown;
  source: 'frontend';
  /**
   * Flood-aggregation count (set by diagnosticsBridge for repeated
   * module+level+message entries; additive field, never required).
   */
  repeatCount?: number;
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function isErrorValue(value: unknown): boolean {
  return (
    value instanceof Error || (typeof DOMException !== 'undefined' && value instanceof DOMException)
  );
}

/**
 * Error → 日志记录：{ name, message, stack } 之外保留错误上的自有可枚举
 * 属性（如 Object.assign 挂上去的 code 等诊断字段）——在引入 Error 预处理
 * 之前这些字段经 sanitizeForLog 的对象遍历可见，不能因改走 sanitizeError
 * 而丢失。附加字段同样走脱敏与循环引用守卫；标准字段放在后面以附加字段
 * 同名时为准（已脱敏）。
 */
function errorToLogRecord(error: unknown): Record<string, unknown> {
  const extras = sanitizeForLog({ ...(error as object) }) as Record<string, unknown>;
  return { ...extras, ...sanitizeError(error) };
}

/**
 * Error values need a pre-pass before sanitizeForLog: `message` / `stack` are
 * non-enumerable, so the object walk cannot see them and a bare Error would
 * be logged as `{}`. Errors are replaced — at the top level, inside plain
 * objects at any depth, and inside arrays — with errorToLogRecord's
 * { name, message, stack } record plus the error's own enumerable diagnostic
 * fields (all inline-redacted, stack capped). Structures
 * without any Error are returned by reference, so the existing field-name
 * masking behavior is unchanged; the `seen` WeakSet guards cycles the same
 * way sanitizeForLog does (a revisited node is left as-is for that walk to
 * redact).
 */
function prepareErrorValues(data: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (isErrorValue(data)) return errorToLogRecord(data);
  if (typeof data !== 'object' || data === null) return data;
  if (seen.has(data)) return data;
  seen.add(data);
  let changed = false;
  const convert = (value: unknown): unknown => {
    const next = prepareErrorValues(value, seen);
    if (next !== value) changed = true;
    return next;
  };
  const converted: unknown = Array.isArray(data)
    ? data.map(convert)
    : Object.fromEntries(
        Object.entries(data as Record<string, unknown>).map(([key, value]) => [
          key,
          convert(value),
        ]),
      );
  seen.delete(data);
  return changed ? converted : data;
}

class Logger {
  private buffer: LogEntry[] = [];
  private maxEntries = 2000;
  private minLevel: LogLevel = 'info';

  log(level: LogLevel, module: string, message: string, data?: unknown): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.minLevel]) return;

    // Sanitize at write time — buffer never contains secrets
    const sanitizedMessage =
      typeof message === 'string' ? (sanitizeForLog(message) as string) : String(message);
    const sanitizedData = data !== undefined ? sanitizeForLog(prepareErrorValues(data)) : undefined;

    const entry: LogEntry = {
      id: createSecureId('log'),
      timestamp: new Date().toISOString(),
      level,
      module,
      message: sanitizedMessage,
      data: sanitizedData,
      source: 'frontend',
    };

    this.buffer.push(entry);
    if (this.buffer.length > this.maxEntries) {
      this.buffer.shift();
    }

    // Forward to console for dev experience
    this.forwardToConsole(entry);

    // Notify UI listeners
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gsm:diagnostic-log-added', { detail: entry }));
    }
  }

  debug(module: string, message: string, data?: unknown): void {
    this.log('debug', module, message, data);
  }

  info(module: string, message: string, data?: unknown): void {
    this.log('info', module, message, data);
  }

  warn(module: string, message: string, data?: unknown): void {
    this.log('warn', module, message, data);
  }

  error(module: string, message: string, data?: unknown): void {
    this.log('error', module, message, data);
  }

  /**
   * Convenience: log an error with sanitized Error object.
   */
  errorFromError(module: string, message: string, err: unknown, extra?: unknown): void {
    const sanitizedExtra =
      extra !== undefined && typeof extra === 'object' && extra !== null && !Array.isArray(extra)
        ? (sanitizeForLog(extra) as Record<string, unknown>)
        : extra !== undefined
          ? { extra: sanitizeForLog(extra) }
          : {};
    this.log('error', module, message, { ...sanitizeError(err), ...sanitizedExtra });
  }

  private formatConsoleValue(
    value: unknown,
    depth = 0,
    seen: WeakSet<object> = new WeakSet(),
  ): string {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    if (typeof value !== 'object') return String(value);
    if (seen.has(value)) return '[Circular]';
    if (depth >= 3) return Array.isArray(value) ? '[Array]' : '[Object]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const items = value
          .slice(0, 20)
          .map((item) => this.formatConsoleValue(item, depth + 1, seen));
        if (value.length > 20) items.push(`…(+${value.length - 20})`);
        return `[${items.join(', ')}]`;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      const parts = entries.slice(0, 20).map(([k, v]) => {
        const formatted =
          typeof v === 'string'
            ? `"${v.length > 200 ? `${v.slice(0, 200)}…` : v}"`
            : this.formatConsoleValue(v, depth + 1, seen);
        return `${k}: ${formatted}`;
      });
      if (entries.length > 20) parts.push(`…(+${entries.length - 20})`);
      return `{${parts.join(', ')}}`;
    } finally {
      seen.delete(value);
    }
  }

  private formatConsoleData(data: unknown): string {
    if (data === undefined) return '';
    if (typeof data === 'string') return data;
    const serialized = this.formatConsoleValue(data);
    return serialized.length > 1000 ? `${serialized.slice(0, 1000)}…` : serialized;
  }

  private forwardToConsole(entry: LogEntry): void {
    const prefix = `[${entry.module}]`;
    const dataStr = this.formatConsoleData(entry.data);
    switch (entry.level) {
      case 'debug':
        if (dataStr) console.debug(prefix, entry.message, dataStr);
        else console.debug(prefix, entry.message);
        break;
      case 'info':
        if (dataStr) console.info(prefix, entry.message, dataStr);
        else console.info(prefix, entry.message);
        break;
      case 'warn':
        if (dataStr) console.warn(prefix, entry.message, dataStr);
        else console.warn(prefix, entry.message);
        break;
      case 'error':
        if (dataStr) console.error(prefix, entry.message, dataStr);
        else console.error(prefix, entry.message);
        break;
    }
  }

  getEntries(filter?: { level?: LogLevel; since?: string; module?: string }): LogEntry[] {
    let entries = this.buffer;
    if (filter?.level) {
      const minOrder = LEVEL_ORDER[filter.level];
      entries = entries.filter((e) => LEVEL_ORDER[e.level] >= minOrder);
    }
    if (filter?.since) {
      entries = entries.filter((e) => e.timestamp >= filter.since!);
    }
    if (filter?.module) {
      entries = entries.filter((e) => e.module.startsWith(filter.module!));
    }
    return entries;
  }

  clear(): void {
    this.buffer = [];
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gsm:diagnostic-logs-cleared'));
    }
  }

  setLevel(level: LogLevel): void {
    this.minLevel = level;
  }

  isDebugMode(): boolean {
    return this.minLevel === 'debug';
  }
}

export const logger = new Logger();
