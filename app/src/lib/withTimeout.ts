export const withTimeout = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  onTimeout?: () => void
) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(message));
    }, timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });

export const withReadDeadline = async <T>(
  read: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  message: string,
  parent?: AbortSignal
) => {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", abort, { once: true });
  try {
    return await withTimeout(
      read(controller.signal),
      timeoutMs,
      message,
      abort
    );
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    parent?.removeEventListener("abort", abort);
  }
};

export const waitForRead = <T>(read: Promise<T>, signal?: AbortSignal) => {
  if (!signal) return read;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    read
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
};
