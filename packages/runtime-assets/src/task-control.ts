import { t } from "@wc2/i18n";

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException(t("error.operationCanceled"), "AbortError");
}

export function yieldToBrowser(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield(): Promise<void> } }).scheduler;
  if (scheduler) return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function createSerialQueue() {
  let tail = Promise.resolve();
  let lastYield = performance.now();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(async () => {
      if (performance.now() - lastYield >= 8) {
        await yieldToBrowser();
        lastYield = performance.now();
      }
      return run();
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
}

export async function forEachConcurrent(
  count: number,
  concurrency: number | ((active: number) => Promise<number>),
  visit: (index: number) => Promise<void>,
  retry?: (error: unknown) => boolean
): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const active = new Set<Promise<void>>();
  let wake: (() => void) | undefined;
  const retries: number[] = [];
  const retried = new Set<number>();
  const launch = (index: number): void => {
    const task = Promise.resolve().then(() => visit(index)).catch((error: unknown) => {
      if (failed) return;
      if (!retried.has(index) && retry?.(error)) {
        retried.add(index);
        retries.push(index);
      } else {
        failed = true;
        failure = error;
      }
    }).finally(() => {
      active.delete(task);
      wake?.();
      wake = undefined;
    });
    active.add(task);
  };
  try {
    while (!failed && (next < count || retries.length > 0 || active.size > 0)) {
      const limit = typeof concurrency === "number" ? concurrency : await concurrency(active.size);
      if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Invalid export concurrency");
      while (!failed && active.size < limit && (retries.length > 0 || next < count)) {
        launch(retries.pop() ?? next++);
      }
      
      if (active.size > 0) await new Promise<void>(resolve => { wake = resolve; });
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    
    await Promise.all(active);
  }
  if (failed) throw failure;
}
