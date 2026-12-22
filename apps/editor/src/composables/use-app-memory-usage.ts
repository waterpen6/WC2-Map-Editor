import { onBeforeUnmount, onMounted, shallowRef } from "vue";
import { memoryTier, updateMemoryBudget } from "@/services/memory-budget";

const MEMORY_POLL_INTERVAL_MS = 5_000;
const MEMORY_PRESSURE_POLL_INTERVAL_MS = 1_500;
const MEMORY_INITIAL_POLL_DELAY_MS = 1_000;

export function useAppMemoryUsage() {
  const bridge = window.wc2Desktop;
  const supported = typeof bridge?.getMemoryUsage === "function";
  const usage = shallowRef<Wc2DesktopMemoryUsage | null>(null);
  let stopped = true;
  let timer: number | undefined;

  const cancelScheduledPoll = (): void => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };

  const schedulePoll = (delayMs = MEMORY_POLL_INTERVAL_MS): void => {
    cancelScheduledPoll();
    if (stopped || document.visibilityState === "hidden") return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void poll();
    }, delayMs);
  };

  const poll = async (): Promise<void> => {
    if (!bridge || !supported || stopped) return;
    try {
      const sample = await bridge.getMemoryUsage();
      if (stopped) return;
      if (
        Number.isFinite(sample.workingSetBytes)
        && sample.workingSetBytes >= 0
        && Number.isInteger(sample.processCount)
        && sample.processCount >= 0
      ) {
        usage.value = sample;
        updateMemoryBudget(sample);
      }
    } catch {
      
    } finally {
      schedulePoll(memoryTier() !== "normal" ? MEMORY_PRESSURE_POLL_INTERVAL_MS : MEMORY_POLL_INTERVAL_MS);
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") cancelScheduledPoll();
    else schedulePoll(MEMORY_INITIAL_POLL_DELAY_MS);
  };

  onMounted(() => {
    if (!supported) return;
    stopped = false;
    document.addEventListener("visibilitychange", onVisibilityChange);
    schedulePoll(MEMORY_INITIAL_POLL_DELAY_MS);
  });

  onBeforeUnmount(() => {
    stopped = true;
    cancelScheduledPoll();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });

  return { supported, usage };
}
