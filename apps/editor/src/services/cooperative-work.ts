const pending: Array<() => void> = [];
const channel = new MessageChannel();
channel.port1.onmessage = () => pending.shift()?.();



export function yieldToMainThread(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>(resolve => {
    pending.push(resolve);
    channel.port2.postMessage(null);
  }).then(() => signal?.throwIfAborted());
}

export async function consumeInSlices<T>(steps: Generator<void, T>, isCurrent: () => boolean): Promise<T> {
  let deadline = performance.now() + 6;
  for (;;) {
    if (!isCurrent()) throw new DOMException("Aborted", "AbortError");
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() >= deadline) {
      await yieldToMainThread();
      deadline = performance.now() + 6;
    }
  }
}
