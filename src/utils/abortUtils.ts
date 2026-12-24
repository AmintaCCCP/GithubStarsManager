/**
 * 判断错误是否为请求取消（AbortError），可选结合 AbortSignal 判定。
 * 识别已中止的 signal、带 name === 'AbortError' 的对象（含 DOMException 与 Error）、
 * 以及 message === 'Aborted' 的 Error 实例；原始值（如字符串 'Aborted'）返回 false。
 */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  if (
    error !== null &&
    typeof error === 'object' &&
    (error as { name?: unknown }).name === 'AbortError'
  ) {
    return true;
  }
  return error instanceof Error && error.message === 'Aborted';
}

/**
 * 创建标准 AbortError 实例：优先返回 DOMException，不支持的环境回退为 name === 'AbortError' 的 Error。
 */
export function createAbortError(message = 'Aborted'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * 组合外部信号与超时，返回单个 AbortController。
 * 不依赖 AbortSignal.timeout / AbortSignal.any（Chrome<124 / Safari<16 不支持），
 * 用原生 AbortController 实现等价语义：任一来源中止即中止。
 * controller 中止后清理定时器与监听，避免泄漏。
 */
export function createCombinedAbortController(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): AbortController {
  const controller = new AbortController();
  // 父信号已中止时立即中止并返回：此时注册监听器不会被触发（abort 事件只广播一次），
  // 先建定时器再靠监听器中止反而会白等一个完整超时周期。
  if (parentSignal?.aborted) {
    controller.abort();
    return controller;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  controller.signal.addEventListener(
    'abort',
    () => {
      if (timer) clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
    { once: true },
  );
  return controller;
}
