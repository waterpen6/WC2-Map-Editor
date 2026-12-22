<script setup lang="ts">
import { RefreshCw, RotateCcw, SlidersHorizontal } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { type ImageImportRecipe, type TerrainColorMode } from "@wc2/domain";
import type { ImagePreviewAppearance } from '@/composables/image-preview-appearance';
import TerrainColorModeSelect from "@/components/TerrainColorModeSelect.vue";
import ImageRecognitionControls from '@/components/ImageRecognitionControls.vue';
import ImageAreaShapeSelect from "@/components/ImageAreaShapeSelect.vue";
import ImageGenerationPreviewDialog from "@/components/dialogs/ImageGenerationPreviewDialog.vue";
import { message } from "@wc2/i18n";
import { refineImportedMap, snapshotImageRefinementSource } from "@/composables/refine-imported-map";
import { useImageGenerationPreview } from "@/composables/use-image-generation-preview";
import { ImageImportPreviewSession } from "@/composables/image-import-preview-session";
import { materializeImagePreview } from "@/composables/materialize-image-preview";
import type { ImageRegionPreview } from '@/workers/image-import-protocol';
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";
import { useLongTaskStore } from "@/stores/long-task";

const store = useEditorStore();
const longTasks = useLongTaskStore();
const { t } = useI18n();
const clusterCount = ref(24);
const minimumCells = ref(2);
const tolerance = ref(18);
const targetAreaCount = ref(30000);
const landAreaCountRatio = ref(50);
const terrainColorMode = ref<TerrainColorMode>("light-land");
const reuseExistingAreas = ref(false);
const strictSourceRegions = ref(false);
const strictSubdivision = ref(false);
const strictMinRegionPixels = ref(16);
const busy = ref(false);
const previewOpen = ref(false);
let resumeValidation: (() => void) | undefined;
watch([previewOpen, busy], ([open, applying]) => {
  if (open || applying) resumeValidation ??= store.pauseProjectValidation();
  else { resumeValidation?.(); resumeValidation = undefined; }
}, { flush: "sync" });
onBeforeUnmount(() => resumeValidation?.());
const regionPreview = shallowRef<ImageRegionPreview | null>(null);
let previewSource: { source: typeof store.activeMap; project: typeof store.project; revision: number; signal: AbortSignal; map: Promise<typeof store.activeMap> } | undefined;
const previewSession = new ImageImportPreviewSession(value => { regionPreview.value = value; });
watch(previewOpen, open => { if (!open) { previewSession.dispose(); regionPreview.value = null; previewSource = undefined; } }, { flush: "sync" });
onBeforeUnmount(() => previewSession.dispose());
let generation = 0;
const previewThreshold = computed({
  get: () => strictSourceRegions.value ? strictMinRegionPixels.value : minimumCells.value,
  set: value => { if (strictSourceRegions.value) strictMinRegionPixels.value = value; else minimumCells.value = value; }
});
const preview = useImageGenerationPreview(() => {
  if (!previewOpen.value || !store.activeMap.imageImport || !store.activeMap.sourceColorGrid) return null;
  return { map: store.activeMap, revision: store.revision, project: store.project, refinement: {
    terrainColorMode: terrainColorMode.value, reuseExistingAreas: reuseExistingAreas.value,
    strictSourceRegions: strictSourceRegions.value, strictMinRegionPixels: strictMinRegionPixels.value,
    strictSubdivision: strictSubdivision.value,
    clusterCount: clusterCount.value, minComponentCells: minimumCells.value, colorTolerance: tolerance.value,
    targetAreaCount: targetAreaCount.value, landAreaCountRatio: landAreaCountRatio.value
  } };
}, async (request, signal) => {
  if (!previewSource || previewSource.source !== request.map || previewSource.revision !== request.revision
    || previewSource.project !== request.project || previewSource.signal.aborted) {
    const map = snapshotImageRefinementSource(request.map, signal).then(value => {
      signal.throwIfAborted();
      if (store.project !== request.project || store.revision !== request.revision) throw new Error(t("preview.stale"));
      return value;
    });
    previewSource = { source: request.map, project: request.project, revision: request.revision, signal, map };
  }
  return { result: await refineImportedMap({ ...request.map }, request.refinement, signal, previewSession, previewSource.map), dispose() {} };
}, () => t("error.importRefinement"));

watch(() => store.activeMap.imageImport, syncFromRecipe, { immediate: true });

function syncFromRecipe(recipe?: ImageImportRecipe): void {
  if (!recipe) return;
  clusterCount.value = recipe.clusterCount;
  minimumCells.value = recipe.minComponentCells;
  tolerance.value = recipe.colorTolerance;
  targetAreaCount.value = recipe.targetAreaCount ?? Object.keys(store.activeMap.areas).length;
  landAreaCountRatio.value = recipe.landAreaCountRatio ?? 50;
  terrainColorMode.value = recipe.terrainColorMode ?? "auto";
  reuseExistingAreas.value = recipe.reuseExistingAreas !== false;
  strictSourceRegions.value = recipe.strictSourceRegions === true;
  strictSubdivision.value = recipe.strictSubdivision === true;
  strictMinRegionPixels.value = recipe.strictMinRegionPixels ?? 16;
}

async function refine(appearance: ImagePreviewAppearance): Promise<void> {
  const accepted = preview.take();
  if (!accepted) return;
  const result = accepted.result;
  result.map.style = { ...result.map.style, ...appearance };
  const sourceRevision = store.revision;
  const sourceProject = store.project;
  const currentGeneration = ++generation;
  busy.value = true;
  previewOpen.value = false;
  try {
    await longTasks.run({
      label: message("operation.refineRecognition"),
      detail: message("operation.refreshingMapDisplay"),
      cancellable: false
    }, async ({ signal, update }) => {
      await materializeImagePreview(result.map);
      if (currentGeneration !== generation || store.activeMap.uid !== result.map.uid
        || store.project !== sourceProject || store.revision !== sourceRevision) throw new Error(t("preview.stale"));
      await store.replaceActiveMapAsync(
        result.map,
        [t("status.importRefinementApplied", { count: result.detectedAreas }), ...result.warnings].join("；"),
        false,
        `image-refinement:${result.map.mapId}`,
        signal
      );
      update({
        detail: message("operation.refreshingMapDisplay"),
        cancellable: false
      });
      await store.waitForMapDisplayReady(store.captureMapDisplayTarget(), signal);
    });
  } catch (error) {
    if (currentGeneration === generation) {
      store.status = error instanceof Error && error.name === "AbortError"
        ? t("error.operationCanceled")
        : error instanceof Error ? error.message : t("error.importRefinement");
    }
  } finally {
    if (currentGeneration === generation) busy.value = false;
  }
}

function reset(): void {
  clusterCount.value = 24;
  minimumCells.value = 2;
  tolerance.value = 18;
  terrainColorMode.value = "light-land";
  reuseExistingAreas.value = false;
  strictSourceRegions.value = false;
  strictSubdivision.value = false;
  strictMinRegionPixels.value = 16;
}
</script>

<template>
  <section v-if="store.activeMap.imageImport && store.activeMap.sourceColorGrid" class="property-section">
    <header class="section-header">
      <div class="section-title"><SlidersHorizontal :size="16" />{{ t('style.importRecognition') }}</div>
      <button class="icon-button" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" :disabled="busy" @click="reset"><RotateCcw :size="15" /></button>
    </header>
    <TerrainColorModeSelect v-model="terrainColorMode" :disabled="busy" />
    <ImageAreaShapeSelect
      v-if="store.activeMap.imageImport.mode === 'smart'"
      v-model="reuseExistingAreas"
      v-model:strict-source-regions="strictSourceRegions"
      :disabled="busy || store.activeMap.imageImport.subdivideAreas === false"
    />
    <div v-if="!strictSourceRegions" class="refinement-grid">
      <label class="field-stack">
        <span>{{ t('dialog.colorClusters') }}</span>
        <input v-model.number="clusterCount" class="number-input" type="number" min="2" max="64" :disabled="busy" />
      </label>
    </div>
    <ImageRecognitionControls v-model:threshold="previewThreshold" v-model:tolerance="tolerance" :strict="strictSourceRegions" :disabled="busy" />
    <div class="refinement-actions">
      <button class="command-button primary" type="button" :disabled="busy" @click="previewOpen = true">
        <RefreshCw :size="15" />{{ t(busy ? 'style.repartitioning' : 'preview.open') }}
      </button>
    </div>
  </section>
  <ImageGenerationPreviewDialog v-if="previewOpen"
    :initial-style="store.activeMap.style"
    v-model:strict-subdivision="strictSubdivision"
    v-model:threshold="previewThreshold" v-model:tolerance="tolerance"
    v-model:area-count="targetAreaCount" v-model:land-ratio="landAreaCountRatio"
    :partition-editable="store.activeMap.imageImport?.mode === 'smart' && store.activeMap.imageImport.subdivideAreas !== false"
    :map="preview.result.value?.map ?? null" :regions="regionPreview"
    :source-url="store.activeMap.background?.blob ?? store.activeMap.background?.dataUrl ?? store.activeMap.sourceColorGrid?.blob ?? store.activeMap.sourceColorGrid?.dataUrl"
    :texture-sources="{ land: store.activeMap.areaTexture, sea: store.activeMap.oceanTexture }"
    :busy="preview.busy.value" :current="preview.current.value" :error="preview.error.value"
    :warnings="preview.result.value?.warnings" :strict="strictSourceRegions" :applying="busy"
    @cancel="previewOpen = false" @confirm="refine" />
</template>

<style scoped>
.refinement-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 10px;
}

.refinement-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
