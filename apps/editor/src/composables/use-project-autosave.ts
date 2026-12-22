import { computed, onBeforeUnmount, ref, toRaw, watch } from "vue";
import { useI18n } from "./use-i18n";
import {
  deleteAutosave,
  loadAutosave,
  loadAutosaveHistory,
  loadLatestAutosave,
  saveLatestAutosave,
  type ProjectAutosave,
  type ProjectAutosaveSummary
} from "@/services/project-autosave";
import type { useEditorStore } from "@/stores/editor";
import { useSmallAreaMergeStore } from "@/stores/small-area-merge";
import { writeDesktopError } from '@/services/desktop-logging';

type EditorStore = ReturnType<typeof useEditorStore>;
const AUTOSAVE_DEBOUNCE_MS = 5_000;

export function useProjectAutosave(store: EditorStore) {
  const smallAreaMerge = useSmallAreaMergeStore();
  const { t, dateTime } = useI18n();
  const saving = ref(false);
  const pending = ref(false);
  const savedAt = ref<string | null>(null);
  const error = ref<string | null>(null);
  let requestedRevision = store.revision;
  let savedRevision = 0;
  let failedRevision: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeSave: Promise<void> | null = null;
  let interactionGeneration = 0;
  let disposed = false;
  const activePointerIds = new Set<number>();
  const interactionWaiters = new Set<() => void>();

  function resumePendingSaves(): void {
    if (activePointerIds.size > 0 || interactionWaiters.size === 0) return;
    const waiting = [...interactionWaiters];
    interactionWaiters.clear();
    
    setTimeout(() => { for (const resolve of waiting) resolve(); }, 0);
  }

  const label = computed(() => {
    if (error.value) return t("status.autosaveFailed");
    if (saving.value) return t("status.autosaving");
    if (pending.value) return t("status.autosaveWaiting");
    if (savedAt.value) return t("status.autosavedAt", { time: dateTime(savedAt.value, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) });
    return t("status.autosaveEnabled");
  });

  function schedule(): void {
    if (disposed || failedRevision === requestedRevision) return;
    pending.value = true;
    cancelScheduledSave();
    if (activePointerIds.size > 0) return;
    timer = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS);
  }

  function postponeScheduledSave(): void {
    if (activePointerIds.size === 0) return;
    if (!timer) return;
    cancelScheduledSave();
    timer = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS);
  }

  function cancelScheduledSave(): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
  }

  function onPointerDown(event: PointerEvent): void {
    interactionGeneration += 1;
    activePointerIds.add(event.pointerId);
    cancelScheduledSave();
  }

  function onPointerEnd(event: PointerEvent): void {
    interactionGeneration += 1;
    activePointerIds.delete(event.pointerId);
    resumePendingSaves();
    if (activePointerIds.size === 0 && requestedRevision > savedRevision) schedule();
  }

  function onWindowBlur(): void {
    if (activePointerIds.size === 0) return;
    interactionGeneration += 1;
    activePointerIds.clear();
    resumePendingSaves();
    if (requestedRevision > savedRevision) schedule();
  }

  async function runSave(): Promise<void> {
    const targetRevision = requestedRevision;
    const targetProject = toRaw(store.project);
    const targetInteractionGeneration = interactionGeneration;
    saving.value = true;
    pending.value = false;
    error.value = null;
    try {
      const record = await saveLatestAutosave(
        targetProject,
        () => targetRevision === requestedRevision
          && toRaw(store.project) === targetProject
          && targetInteractionGeneration === interactionGeneration
          && activePointerIds.size === 0
      );
      if (!record) return;
      if (toRaw(store.project) !== targetProject) return;
      savedAt.value = record.savedAt;
      savedRevision = targetRevision;
      failedRevision = null;
    } catch (reason) {
      if (toRaw(store.project) !== targetProject) return;
      failedRevision = targetRevision;
      error.value = reason instanceof Error ? reason.message : t("status.autosaveFailed");
      writeDesktopError('autosave.write_failed', reason, { projectId: targetProject.id, revision: targetRevision });
    } finally {
      saving.value = false;
    }
  }

  function flush(): Promise<void> {
    cancelScheduledSave();
    if (!activeSave) {
      activeSave = runSave().finally(() => {
        activeSave = null;
        if (savedRevision < requestedRevision && failedRevision !== requestedRevision) schedule();
      });
    }
    return activeSave;
  }

  async function prepareForSave(): Promise<void> {
    store.commitAreaEffectPreview();
    await store.waitForCompatibilityUpgrade();
    await store.waitForMapTransform();
    await smallAreaMerge.flushForSave();
  }

  async function flushLatest(): Promise<void> {
    await prepareForSave();
    if (!error.value && savedAt.value && savedRevision >= requestedRevision) return;
    do {
      while (activePointerIds.size > 0) await new Promise<void>(resolve => interactionWaiters.add(resolve));
      await flush();
      if (error.value) throw new Error(error.value);
    } while (savedRevision < requestedRevision);
  }

  async function loadRecovery(): Promise<ProjectAutosave | null> {
    try {
      const record = await loadLatestAutosave();
      return record;
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : t("error.autosaveRead");
      writeDesktopError('autosave.read_failed', reason);
      return null;
    }
  }

  async function loadHistory(): Promise<ProjectAutosaveSummary[]> {
    try {
      return await loadAutosaveHistory();
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : t("error.autosaveRead");
      writeDesktopError('autosave.history_failed', reason);
      return [];
    }
  }

  async function loadHistoryProject(projectId: string): Promise<ProjectAutosave | null> {
    try {
      const record = await loadAutosave(projectId);
      return record;
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : t("error.autosaveRead");
      writeDesktopError('autosave.read_failed', reason, { projectId });
      throw reason;
    }
  }

  async function deleteHistoryProject(projectId: string): Promise<void> {
    try {
      await deleteAutosave(projectId);
    } catch (reason) {
      const failure = reason instanceof Error ? reason : new Error(t("error.autosaveDelete"));
      error.value = failure.message;
      throw failure;
    }
  }

  const stopWatching = watch(() => [store.project, store.revision] as const, ([project, revision], [previous]) => {
    if (project !== previous) {
      savedAt.value = null;
      savedRevision = -1;
    }
    failedRevision = null;
    error.value = null;
    requestedRevision = revision;
    schedule();
  }, { flush: "sync" });
  const stopCloseListener = window.wc2Desktop?.onCloseRequested?.(async () => {
    store.commitAreaEffectPreview();
    await store.waitForCompatibilityUpgrade();
    await store.waitForMapTransform();
    await smallAreaMerge.flushForSave();
    if (requestedRevision > savedRevision) await flushLatest();
    return savedRevision >= requestedRevision;
  });
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden" && requestedRevision > savedRevision
      && failedRevision !== requestedRevision) void flush();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerEnd, true);
  document.addEventListener("pointercancel", onPointerEnd, true);
  document.addEventListener("pointermove", postponeScheduledSave, { passive: true });
  document.addEventListener("wheel", postponeScheduledSave, { passive: true });
  window.addEventListener("blur", onWindowBlur);

  onBeforeUnmount(() => {
    disposed = true;
    interactionGeneration += 1;
    activePointerIds.clear();
    resumePendingSaves();
    stopCloseListener?.();
    stopWatching();
    cancelScheduledSave();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerEnd, true);
    document.removeEventListener("pointercancel", onPointerEnd, true);
    document.removeEventListener("pointermove", postponeScheduledSave);
    document.removeEventListener("wheel", postponeScheduledSave);
    window.removeEventListener("blur", onWindowBlur);
    if (requestedRevision > savedRevision) {
      void flushLatest().catch((reason: unknown) => console.error("Final project autosave failed", reason));
    }
  });

  return {
    deleteHistoryProject,
    error,
    flush,
    flushLatest,
    label,
    loadHistory,
    loadHistoryProject,
    loadRecovery,
    pending,
    prepareForSave,
    savedAt,
    saving
  };
}
