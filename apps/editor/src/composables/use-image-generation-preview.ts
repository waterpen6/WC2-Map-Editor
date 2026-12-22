import { onScopeDispose, ref, shallowRef, watch } from "vue";
import type { ImageImportResult } from "@wc2/image-import";
import type { PreparedImagePreview } from "./replace-map-from-image";

export function useImageGenerationPreview<Request>(
  request: () => Request | null,
  generate: (request: Request, signal: AbortSignal) => Promise<PreparedImagePreview>,
  failureMessage: () => string
) {
  const result = shallowRef<ImageImportResult | null>(null);
  const busy = ref(false);
  const current = ref(false);
  const error = ref("");
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let owned: PreparedImagePreview | null = null;

  function cancel() {
    version++;
    clearTimeout(timer);
    controller?.abort();
    controller = undefined;
    busy.value = false;
    current.value = false;
  }

  function clear() {
    cancel();
    owned?.dispose();
    owned = null;
    result.value = null;
    error.value = "";
  }

  watch(request, value => {
    cancel();
    error.value = "";
    if (!value) { clear(); return; }
    const identity = version;
    busy.value = true;
    timer = setTimeout(async () => {
      const task = new AbortController();
      controller = task;
      try {
        const prepared = await generate(value, task.signal);
        if (identity !== version || task.signal.aborted) { prepared.dispose(); return; }
        owned?.dispose();
        owned = prepared;
        result.value = prepared.result;
        current.value = true;
      } catch (cause) {
        if (identity !== version || task.signal.aborted) return;
        error.value = cause instanceof Error ? cause.message : failureMessage();
      } finally {
        if (identity === version) { busy.value = false; controller = undefined; }
      }
    }, owned ? 40 : 0);
  }, { immediate: true, flush: "sync" });

  function take(): PreparedImagePreview | null {
    if (!current.value || busy.value || !owned) return null;
    const accepted = owned;
    owned = null;
    result.value = null;
    current.value = false;
    return accepted;
  }

  onScopeDispose(clear);
  return { result, busy, current, error, take, clear };
}
