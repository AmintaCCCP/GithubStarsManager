/**
 * Runs an async operation with a bounded timeout while forwarding caller aborts.
 * Always clears the timer and detaches the caller abort listener in `finally`.
 */
export const withTimeoutSignal = async <T>(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
  timeoutMessage: string,
  action: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const controller = new AbortController();
  const abortForCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener('abort', abortForCaller, { once: true });
  }
  const timeoutId = globalThis.setTimeout(
    () => controller.abort(new DOMException(timeoutMessage, 'TimeoutError')),
    timeoutMs,
  );
  try {
    return await action(controller.signal);
  } finally {
    globalThis.clearTimeout(timeoutId);
    callerSignal?.removeEventListener('abort', abortForCaller);
  }
};

export const isTransientAgentError = (error: unknown): boolean =>
  /\b(?:429|5\d\d)\b|timeout|timed?\s*out|network|fetch|upstream|temporar(?:y|ily)|rate.?limit/i.test(
    error instanceof Error ? error.message : String(error ?? ''),
  );
