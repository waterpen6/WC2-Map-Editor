import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { t } from "@wc2/i18n";
import { countAreaCells, type MapDocument, type SmallAreaMergeAnalysis } from "@wc2/domain";
import { prepareSmallAreaMergeInWorker } from "@/composables/terrain-division-merge-client";
import { writeDesktopError, writeDesktopLog } from "@/services/desktop-logging";
import { useEditorStore } from "./editor";
import { useLongTaskStore } from "./long-task";


export const useSmallAreaMergeStore = defineStore("small-area-merge", () => {
  const editor = useEditorStore();
  const longTasks = useLongTaskStore();
  const threshold = ref(0);
  const calculating = ref(false);
  const pending = ref(false);
  const error = ref("");
  const outcome = ref("");
  const analysis = shallowRef<SmallAreaMergeAnalysis | null>(null);
  const applied = shallowRef<{ mapUid: string; revision: number; before: number; after: number } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let active: Promise<void> | null = null;
  const saving = ref(false);
  let saveFlush: Promise<void> | null = null;
  let disposed = false;
  type MergeRequest = { map: MapDocument; projectId: string; threshold: number };
  let queued: MergeRequest | null = null;

  const refreshing = computed(() => {
    const target = applied.value;
    if (!target || target.mapUid !== editor.activeMap.uid) return false;
    if (editor.mapDisplayFailure?.mapUid === target.mapUid
      && editor.mapDisplayFailure.revision >= target.revision) return false;
    return editor.geometryDisplayReady?.mapUid !== target.mapUid
      || editor.geometryDisplayReady.revision < target.revision;
  });
  const busy = computed(() => calculating.value || refreshing.value);
  const canMerge = computed(() => Number.isSafeInteger(threshold.value) && threshold.value > 0
    && !busy.value && !pending.value && !saving.value);
  const result = computed(() => {
    if (calculating.value) return t("topology.smallAreaWorking");
    const target = applied.value;
    if (refreshing.value && target) return t("topology.smallAreaRefreshing", target);
    if (pending.value) return t("topology.smallAreaQueued");
    return outcome.value;
  });

  function cancel(): void {
    clearTimeout(timer);
    timer = undefined;
    pending.value = false;
    queued = null;
    controller?.abort();
  }

  function validateThreshold(): boolean {
    if (!Number.isSafeInteger(threshold.value) || threshold.value < 0) {
      error.value = t("topology.smallAreaInvalid");
      return false;
    }
    error.value = "";
    return true;
  }

  function submit(): void {
    if (!validateThreshold() || !canMerge.value) return;
    queued = { map: editor.activeMap, projectId: editor.project.id, threshold: threshold.value };
    pending.value = true;
    analysis.value = null;
    outcome.value = "";
    void flush();
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (active) return active;
    if (disposed || !pending.value || !queued || (!saving.value && (longTasks.isActive || editor.mapTransformTask || refreshing.value))) return Promise.resolve();
    const submitted = queued;
    queued = null;
    pending.value = false;
    calculating.value = true;
    const request = new AbortController();
    controller = request;
    active = run(request, submitted).finally(() => {
      calculating.value = false;
      active = null;
      if (controller === request) controller = undefined;
      if (pending.value && !disposed && !saving.value) timer = setTimeout(() => void flush(), 250);
    });
    return active;
  }

  async function run(request: AbortController, submitted: MergeRequest): Promise<void> {
    const { map, threshold: requested, projectId } = submitted;
    if (editor.activeMap !== map || editor.project.id !== projectId) return;
    const mapRevision = editor.revision, geometryRevision = editor.geometryRevision;
    const before = Object.keys(map.areas).length;
    const startedAt = performance.now();
    let summary: SmallAreaMergeAnalysis | undefined;
    analysis.value = null;
    error.value = "";
    writeDesktopLog("info", "small_area_merge.started", "Small area merge started", { mapUid: map.uid, threshold: requested, before });
    try {
      
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (request.signal.aborted) return;
      const prepared = await prepareSmallAreaMergeInWorker(map, requested, mapRevision, geometryRevision,
        request.signal, value => {
          summary = value;
          if (!request.signal.aborted && threshold.value === requested && editor.revision === mapRevision
            && editor.activeMap === map && editor.project.id === projectId) analysis.value = value;
        });
      if (request.signal.aborted || disposed || editor.activeMap !== map || editor.project.id !== projectId) return;
      if ((!saving.value && (longTasks.isActive || editor.mapTransformTask)) || editor.revision !== mapRevision
        || editor.geometryRevision !== geometryRevision) {
        queued = submitted;
        pending.value = true;
        return;
      }
      if (!prepared) {
        const minimum = summary?.minimumAreaCells;
        const message = minimum && requested < minimum
          ? t("topology.smallAreaBelowMinimum", { threshold: requested, minimum })
          : summary?.candidateCount
          ? t("topology.smallAreaRetained", { threshold: requested, count: summary.candidateCount }) + retainedReasons(summary)
          : t("topology.smallAreaNoMatch");
        if (threshold.value === requested) outcome.value = message;
        editor.status = message;
        writeDesktopLog("info", "small_area_merge.no_match", message, { mapUid: map.uid, threshold: requested, ...summary });
        return;
      }
      const displayResult = threshold.value === requested;
      if (!editor.mergeSmallAreas(prepared)) {
        queued = submitted;
        pending.value = true;
        return;
      }
      
      
      if (displayResult) threshold.value = requested;
      const after = Object.keys(map.areas).length;
      applied.value = { mapUid: map.uid, revision: editor.geometryRevision, before, after };
      const completed = prepared.repairedFragments
        ? t("topology.smallAreaFragmentsRepaired", { before, after, count: prepared.repairedFragments })
        : t("topology.smallAreaCompleted", { before, after, count: before - after });
      if (threshold.value === requested) {
        analysis.value = summary ?? null;
        outcome.value = completed + (summary?.candidateCount
          ? t("topology.smallAreaRemaining", { threshold: requested, count: summary.candidateCount }) + retainedReasons(summary) : '');
      }
      editor.status = t("topology.smallAreaRefreshing", { before, after });
      writeDesktopLog("info", "small_area_merge.applied", "Small area merge applied", {
        mapUid: map.uid, threshold: requested, before, after, durationMs: Math.round(performance.now() - startedAt)
      });
    } catch (failure) {
      if (!(failure instanceof Error && failure.name === "AbortError")) {
        error.value = failure instanceof Error ? failure.message : t("error.workerTerrainMergeThread");
        pending.value = false;
        editor.reportToolFailure(error.value);
        writeDesktopError("small_area_merge.failed", failure, { mapUid: map.uid, threshold: requested });
      }
    }
  }

  function flushForSave(): Promise<void> {
    if (saveFlush) return saveFlush;
    saving.value = true;
    saveFlush = (async () => {
      while (active || pending.value) await flush();
    })().finally(() => {
      saving.value = false;
      saveFlush = null;
    });
    return saveFlush;
  }

  watch([threshold, () => editor.revision], () => {
    validateThreshold(); analysis.value = null; outcome.value = '';
  }, { flush: "sync" });
  watch([() => longTasks.isActive || Boolean(editor.mapTransformTask), refreshing], ([blocked, refreshingNow], [, wasRefreshing]) => {
    if (wasRefreshing && !refreshingNow && applied.value) {
      const failure = editor.mapDisplayFailure;
      if (failure?.mapUid === applied.value.mapUid && failure.revision >= applied.value.revision) {
        error.value = failure.message;
      } else if (!calculating.value && !pending.value) editor.status = outcome.value;
    }
    if (!blocked && !refreshingNow && pending.value) void flush();
  });
  watch([() => editor.project.id, () => editor.activeMap], () => {
    cancel();
    threshold.value = 0;
    analysis.value = applied.value = null;
    error.value = outcome.value = "";
  }, { immediate: true, flush: "sync" });
  function sampleSelection(): void {
    const selected = editor.selectedAreas;
    if (selected.length === 1) threshold.value = countAreaCells(editor.activeMap, selected[0]!.id);
  }
  watch(() => editor.selectionRevision, sampleSelection, { immediate: true, flush: "sync" });
  onScopeDispose(() => { disposed = true; cancel(); });

  return { threshold, busy, canMerge, error, result, analysis, sampleSelection, submit, flushForSave };
});

function retainedReasons(summary: SmallAreaMergeAnalysis): string {
  const labels = {
    terrain: 'topology.smallAreaReasonTerrain', attributes: 'topology.smallAreaReasonAttributes',
    passages: 'topology.smallAreaReasonPassages', shape: 'topology.smallAreaReasonShape'
  } as const;
  return (Object.keys(labels) as Array<keyof typeof labels>).flatMap(reason => {
    const count = summary.blockedCounts?.[reason];
    return count ? [t(labels[reason], { count })] : [];
  }).join(t('topology.smallAreaReasonSeparator'));
}
