import { nextTick, computed, shallowRef } from "vue";
import { defineStore } from "pinia";
import { t, type MessageDescriptor } from "@wc2/i18n";
import { writeDesktopError, writeDesktopLog } from "@/services/desktop-logging";

export type LongTaskMessage = string | MessageDescriptor;

export interface LongTaskState {
  id: number;
  label: LongTaskMessage;
  detail: LongTaskMessage;
  percent: number | null;
  cancellable: boolean;
}

export interface LongTaskOptions {
  label: LongTaskMessage;
  detail: LongTaskMessage;
  percent?: number | null;
  cancellable?: boolean;
}

export interface LongTaskContext {
  signal: AbortSignal;
  update(patch: Partial<Omit<LongTaskState, "id">>): void;
}

export const useLongTaskStore = defineStore("long-task", () => {
  const activeTask = shallowRef<LongTaskState | null>(null);
  const isActive = computed(() => activeTask.value !== null);
  let nextId = 0;
  let activeController: AbortController | null = null;

  async function run<T>(
    options: LongTaskOptions,
    operation: (context: LongTaskContext) => Promise<T>
  ): Promise<T> {
    if (activeTask.value) throw new Error(t("error.longTaskActive"));
    const id = ++nextId;
    const controller = new AbortController();
    activeController = controller;
    activeTask.value = {
      id,
      label: options.label,
      detail: options.detail,
      percent: options.percent ?? null,
      cancellable: options.cancellable ?? false
    };
    const startedAt = performance.now();
    writeDesktopLog("info", "long_task.started", "Long task started", {
      taskId: id,
      label: options.label,
      cancellable: options.cancellable ?? false
    });
    try {
      await renderBeforeWork();
      if (controller.signal.aborted) throw abortError();
      const result = await operation({
        signal: controller.signal,
        update: (patch) => update(id, patch)
      });
      writeDesktopLog("info", "long_task.completed", "Long task completed", {
        taskId: id,
        durationMs: Math.round(performance.now() - startedAt)
      });
      return result;
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedAt);
      if (error instanceof Error && error.name === "AbortError") {
        writeDesktopLog("info", "long_task.canceled", "Long task canceled", { taskId: id, durationMs });
      } else {
        writeDesktopError("long_task.failed", error, { taskId: id, durationMs, label: options.label });
      }
      throw error;
    } finally {
      finish(id);
    }
  }

  function cancel(detail: LongTaskMessage): void {
    const task = activeTask.value;
    if (!task?.cancellable || !activeController) return;
    activeTask.value = { ...task, detail, cancellable: false };
    activeController.abort();
  }

  function update(id: number, patch: Partial<Omit<LongTaskState, "id">>): void {
    if (activeTask.value?.id !== id) return;
    if (patch.detail !== undefined && JSON.stringify(patch.detail) !== JSON.stringify(activeTask.value.detail)) {
      writeDesktopLog("info", "long_task.stage", "Long task stage changed", {
        taskId: id, detail: patch.detail, percent: patch.percent ?? null
      });
    }
    activeTask.value = { ...activeTask.value, ...patch };
  }

  function finish(id: number): void {
    if (activeTask.value?.id !== id) return;
    activeTask.value = null;
    activeController = null;
  }

  return { activeTask, isActive, run, cancel };
});

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}

async function renderBeforeWork(): Promise<void> {
  await nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
