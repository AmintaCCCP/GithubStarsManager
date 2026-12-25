import { createAbortError, isAbortError } from './abortUtils';

/**
 * 受控并发映射：对 items 中每个元素调用 mapper，至多 concurrency 个并发执行，
 * 保持结果顺序与输入一致。
 *
 * - 任一 mapper 抛错时立即中止内部 AbortController，通知在途兄弟任务取消并停止派发新元素，
 *   等待所有活跃 worker 结束后再抛出首个非 AbortError 的真实失败原因。
 * - 支持外部 AbortSignal：外部取消时立即中止内部 AbortController，不再派发新元素，
 *   等待在途 worker 结束后抛出 AbortError。
 */
export async function mapPool<T, R>(
  items: readonly T[],
  mapper: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  concurrency: number,
  signal?: AbortSignal,
): Promise<R[]> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (items.length === 0) {
    return [];
  }

  const results: R[] = new Array(items.length);
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;

  const recordError = (err: unknown) => {
    if (!failed) {
      failed = true;
      firstError = signal?.aborted ? createAbortError() : err;
      controller.abort();
    } else if (!signal?.aborted && !isAbortError(err) && isAbortError(firstError)) {
      // 优先保留真实失败原因，而非随后被取消的兄弟任务抛出的 AbortError
      firstError = err;
    }
  };

  const worker = async () => {
    while (!failed) {
      if (signal?.aborted || controller.signal.aborted) {
        recordError(createAbortError());
        return;
      }
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index], index, controller.signal);
      } catch (err) {
        recordError(err);
        return;
      }
    }
  };

  const limit =
    concurrency === Infinity
      ? items.length
      : Number.isFinite(concurrency)
        ? Math.floor(concurrency)
        : 1;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  try {
    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }

  if (failed) {
    throw firstError;
  }
  return results;
}
