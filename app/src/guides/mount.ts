const mounting = (
  root: HTMLElement,
  strings: unknown,
  signal: AbortSignal
) => ({
  root,
  strings,
  signal,
  onCleanup: (cleanup: () => void) => {
    if (signal.aborted) cleanup();
    else signal.addEventListener("abort", cleanup, { once: true });
  }
});

// The type of a setup comes from a function: the lint rule reports the parameter of a function type.
const idle = (guide: ReturnType<typeof mounting>) => void guide;

// A setup that throws takes its listeners and cleanups with it: a guide is mounted whole or not at all.
export const defineMount =
  (setup: typeof idle) =>
  (root: HTMLElement, strings: unknown): (() => void) => {
    const controller = new AbortController();
    try {
      setup(mounting(root, strings, controller.signal));
    } catch (error) {
      controller.abort();
      throw error;
    }
    return () => controller.abort();
  };

export type GuideMount = ReturnType<typeof defineMount>;
