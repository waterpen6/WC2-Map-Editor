import { onBeforeUnmount } from "vue";

export function useRafObjectPatch<T extends object>(
  apply: (values: Partial<T>) => void,
  target: () => unknown
) {
  let pending: Partial<T> = {};
  let pendingTarget: unknown;
  let frame = 0;

  function flush(): void {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const values = pending;
    pending = {};
    if (Object.keys(values).length > 0 && pendingTarget === target()) apply(values);
  }

  function queue(values: Partial<T>): void {
    const nextTarget = target();
    if (pendingTarget !== nextTarget) pending = {};
    pendingTarget = nextTarget;
    Object.assign(pending, values);
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function commit(values: Partial<T>): void {
    queue(values);
    flush();
  }

  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame);
    flush();
  });

  return { queue, flush, commit };
}
