<script setup lang="ts">
import { computed, ref } from "vue";
import { AlertCircle, FileImage, X } from "@lucide/vue";
import {
  MAX_NATIVE_AREA_COUNT,
  rebuildTerrainTopologyFromMap,
  type MapDocument,
  type TerrainType,
  type TopologyPattern
} from "@wc2/domain";
import { message } from "@wc2/i18n";
import { generateTopologyInWorker } from "@/composables/topology-generator-client";
import { replaceMapFromImage } from "@/composables/replace-map-from-image";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";
import { useLongTaskStore, type LongTaskContext } from "@/stores/long-task";

type RebuildMode = "procedural" | "image";

const store = useEditorStore();
const longTasks = useLongTaskStore();
const { number, t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const mode = ref<RebuildMode>("procedural");
const targetTerrain = ref<TerrainType>("land");
const pattern = ref<TopologyPattern>("voronoi");
const areaCount = ref(1947);
const seed = ref(1);
const working = ref(false);
const scope = ref<"map" | "selection">("map");
const targetAreaId = ref<number | null>(null);
const targetCellCount = ref(0);
const sourceMapId = ref<number | null>(null);
const selectedImageKey = ref("");
const pendingFile = ref<File | null>(null);
const previewUrl = ref("");
const sourceInput = ref<HTMLInputElement | null>(null);
const errorMessage = ref("");
const options = ref({
  terrainOnly: false,
  reuseExistingAreas: false,
  targetAreaCount: 1947
});

const maps = computed(() => store.project.maps);
const importedImages = computed(() => store.project.maps.flatMap((map) => map.visualLayers.flatMap((layer) =>
  layer.kind === "image"
    ? [{
        key: `${map.uid}:${layer.id}`,
        mapId: map.mapId,
        mapName: map.name,
        layerName: layer.name,
        asset: layer.asset
      }]
    : []
)));
const selectedImage = computed(() => importedImages.value.find((item) => item.key === selectedImageKey.value) ?? null);
const sourcePreviewUrl = computed(() => previewUrl.value || selectedImage.value?.asset.dataUrl || "");
const sourceName = computed(() => pendingFile.value?.name ?? selectedImage.value?.asset.name ?? t("dialog.chooseBaseImage"));
const targetMap = computed(() => sourceMapId.value === null
  ? store.activeMap
  : store.project.maps.find((map) => map.mapId === sourceMapId.value) ?? store.activeMap);
const targetTerrainCellCount = computed(() => isUnassignedMap(targetMap.value)
  ? targetMap.value.areaIds.length
  : countTerrainCells(targetMap.value, targetTerrain.value));
const otherTerrainAreaCount = computed(() => Object.values(targetMap.value.areas)
  .filter((area) => area.terrain !== targetTerrain.value).length);
const maxAreaCount = computed(() => mode.value === "image" || scope.value === "map"
  ? Math.min(targetTerrainCellCount.value, MAX_NATIVE_AREA_COUNT - otherTerrainAreaCount.value)
  : Math.min(targetCellCount.value, MAX_NATIVE_AREA_COUNT - Object.keys(targetMap.value.areas).length + 1));
const validAreaCount = computed(() => Number.isInteger(areaCount.value)
  && areaCount.value >= 1
  && areaCount.value <= maxAreaCount.value);
const validImageAreaCount = computed(() => Number.isInteger(options.value.targetAreaCount)
  && options.value.targetAreaCount >= 1
  && options.value.targetAreaCount <= maxAreaCount.value);
const canSubmit = computed(() => {
  if (working.value) return false;
  if (mode.value === "procedural") return validAreaCount.value;
  return Boolean(pendingFile.value || selectedImage.value) && (options.value.terrainOnly || validImageAreaCount.value);
});

function setScope(value: "map" | "selection"): void {
  if (value === "selection" && targetAreaId.value === null) return;
  scope.value = value;
  areaCount.value = value === "selection"
    ? Math.min(8, maxAreaCount.value)
    : Math.max(1, Math.min(maxAreaCount.value, countTerrainAreas(targetMap.value, targetTerrain.value) || 1947));
}

function countAreaCells(map: MapDocument, areaId: number): number {
  let count = 0;
  for (const id of map.areaIds) {
    if (id === areaId) count += 1;
  }
  return count;
}

function isUnassignedMap(map: MapDocument): boolean {
  return Object.keys(map.areas).length === 0 && map.areaIds.every((areaId) => areaId < 0);
}

function countTerrainCells(map: MapDocument, terrain: TerrainType): number {
  let count = 0;
  for (const id of map.areaIds) {
    if (map.areas[id]?.terrain === terrain) count += 1;
  }
  return count;
}

function countTerrainAreas(map: MapDocument, terrain: TerrainType): number {
  return Object.values(map.areas).filter((area) => area.terrain === terrain).length;
}

function replacePendingFile(file: File | null): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  pendingFile.value = file;
  previewUrl.value = file ? URL.createObjectURL(file) : "";
}

function chooseSource(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  replacePendingFile(file);
  if (file) selectedImageKey.value = "";
  input.value = "";
}

function chooseImportedImage(): void {
  replacePendingFile(null);
}

async function resolveSourceFile(): Promise<File | null> {
  if (pendingFile.value) return pendingFile.value;
  const asset = selectedImage.value?.asset;
  if (!asset) return null;
  const response = await fetch(asset.dataUrl);
  if (!response.ok) throw new Error(t("error.imageRead"));
  return new File([await response.blob()], asset.name, { type: asset.mimeType });
}

function open(terrain: TerrainType): void {
  targetTerrain.value = terrain;
  const selectedId = store.selection.length === 1 ? store.selection[0]! : null;
  targetAreaId.value = selectedId !== null && store.activeMap.areas[selectedId]?.terrain === terrain
    ? selectedId
    : null;
  targetCellCount.value = targetAreaId.value === null ? 0 : countAreaCells(store.activeMap, targetAreaId.value);
  sourceMapId.value = store.activeMap.mapId;
  mode.value = "image";
  errorMessage.value = "";
  replacePendingFile(null);
  selectedImageKey.value = importedImages.value.find((item) => item.mapId === store.activeMap.mapId)?.key
    ?? importedImages.value[0]?.key
    ?? "";
  const currentCount = Math.max(1, countTerrainAreas(store.activeMap, terrain));
  areaCount.value = currentCount;
  options.value.targetAreaCount = currentCount;
  options.value.terrainOnly = false;
  options.value.reuseExistingAreas = false;
  setScope(targetAreaId.value === null ? "map" : "selection");
  dialog.value?.showModal();
}

function selectTargetMap(): void {
  targetAreaId.value = null;
  targetCellCount.value = 0;
  scope.value = "map";
  const count = Math.max(1, countTerrainAreas(targetMap.value, targetTerrain.value));
  areaCount.value = Math.min(count, maxAreaCount.value);
  options.value.targetAreaCount = Math.min(count, maxAreaCount.value);
}

function close(): void {
  if (working.value) return;
  dialog.value?.close();
  replacePendingFile(null);
  errorMessage.value = "";
}

function warningSuffix(warnings: string[]): string {
  if (!warnings.length) return "";
  const separator = t("common.listSeparator");
  return `${separator}${warnings.join(separator)}`;
}

async function generateProcedural(): Promise<void> {
  const current = sourceMapId.value === null
    ? store.activeMap
    : store.project.maps.find((map) => map.mapId === sourceMapId.value) ?? store.activeMap;
  if (current.mapId !== store.activeMap.mapId) store.activateMap(current.mapId);
  const selectedAreaId = scope.value === "selection" ? targetAreaId.value ?? undefined : undefined;
  const initializingBlankMap = selectedAreaId === undefined && isUnassignedMap(current);
  if (!initializingBlankMap) {
    await store.runMapTransform({ kind: "topology", terrain: targetTerrain.value,
      ...(selectedAreaId === undefined ? {} : { sourceAreaId: selectedAreaId }),
      pattern: pattern.value, count: areaCount.value, seed: seed.value });
    return;
  }
  const result = await generateTopologyInWorker(current, pattern.value, areaCount.value, seed.value,
    initializingBlankMap
      ? {}
      : selectedAreaId === undefined ? { terrain: targetTerrain.value } : { sourceAreaId: selectedAreaId });
  const generated = result.map;
  generated.uid = current.uid;
  if (initializingBlankMap) {
    generated.visualLayers = structuredClone(current.visualLayers);
    for (const areaId of result.generatedAreaIds) generated.areas[areaId]!.terrain = targetTerrain.value;
  }
  generated.style = { ...current.style };
  generated.layers = { ...current.layers };
  generated.labels = structuredClone(current.labels);
  generated.labelGroups = structuredClone(current.labelGroups);
  generated.annotations = structuredClone(current.annotations);
  generated.annotationGroups = structuredClone(current.annotationGroups);
  generated.annotationAssets = structuredClone(current.annotationAssets);
  if (current.background) generated.background = structuredClone(current.background);
  if (current.sourceMask) generated.sourceMask = structuredClone(current.sourceMask);
  if (current.sourceColorGrid) generated.sourceColorGrid = structuredClone(current.sourceColorGrid);
  if (current.imageImport) generated.imageImport = structuredClone(current.imageImport);
  if (current.areaTexture) generated.areaTexture = structuredClone(current.areaTexture);
  if (current.oceanTexture) generated.oceanTexture = structuredClone(current.oceanTexture);
  if (current.textureLibrary) generated.textureLibrary = structuredClone(current.textureLibrary);
  const status = selectedAreaId === undefined
    ? t("status.terrainTopologyGenerated", {
      terrain: t(targetTerrain.value === "land" ? "area.land" : "area.sea"),
      count: result.generatedAreaIds.length,
      shape: t(pattern.value === "hex" ? "status.hexagonal" : "status.voronoi")
    })
    : t("status.topologyRegionGenerated", { id: selectedAreaId, count: result.generatedAreaIds.length });
  store.replaceActiveMap(generated, status, false);
  if (selectedAreaId !== undefined) store.setSelection(result.generatedAreaIds);
}

async function generateFromImage({ signal, update }: LongTaskContext): Promise<void> {
  const file = await resolveSourceFile();
  if (!file) return;
  const current = sourceMapId.value === null
    ? store.activeMap
    : store.project.maps.find((map) => map.mapId === sourceMapId.value) ?? store.activeMap;
  if (current.mapId !== store.activeMap.mapId) store.activateMap(current.mapId);
  const targetCount = options.value.targetAreaCount;
  const otherCount = countTerrainAreas(current, targetTerrain.value === "land" ? "sea" : "land");
  const totalCount = Math.min(MAX_NATIVE_AREA_COUNT, targetCount + otherCount);
  const landCount = targetTerrain.value === "land" ? targetCount : otherCount;
  const landAreaCountRatio = Math.max(1, Math.min(99, Math.round(landCount / totalCount * 100)));
  const result = await replaceMapFromImage(file, current, {
    mode: "smart",
    topologyOnly: true,
    ...(!options.value.terrainOnly ? { landAreaCountRatio } : {}),
    areaLimitMergePriority: targetTerrain.value === "land" ? "sea" : "land",
    targetAreaCount: totalCount,
    subdivideAreas: !options.value.terrainOnly,
    reuseExistingAreas: options.value.reuseExistingAreas,
    outputSize: current,
    signal,
    onProgress: (detail, percent) => update({ detail, percent: percent ?? null })
  });
  const rebuilt = rebuildTerrainTopologyFromMap(current, result.map, targetTerrain.value);
  store.replaceActiveMap(rebuilt.map, t("status.terrainTopologyGeneratedFromImage", {
    terrain: t(targetTerrain.value === "land" ? "area.land" : "area.sea"),
    count: rebuilt.generatedAreaIds.length,
    warnings: warningSuffix(result.warnings)
  }), false);
}

async function generate(): Promise<void> {
  working.value = true;
  errorMessage.value = "";
  let succeeded = false;
  try {
    await longTasks.run({
      label: message(mode.value === "image" ? "operation.generateMap" : "operation.generateTopology"),
      detail: message(mode.value === "image" ? "operation.analyzingImage" : "operation.generatingTopology"),
      cancellable: mode.value === "image"
    }, async ({ signal, update }) => {
      if (mode.value === "image") await generateFromImage({ signal, update });
      else await generateProcedural();
      update({
        detail: message("operation.refreshingMapDisplay"),
        percent: null,
        cancellable: false
      });
      await store.waitForMapDisplayReady(store.captureMapDisplayTarget(), signal);
    });
    succeeded = true;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      errorMessage.value = "";
      store.status = t("error.operationCanceled");
    } else {
      errorMessage.value = error instanceof Error ? error.message : t("error.topologyGenerate");
      store.status = errorMessage.value;
    }
  } finally {
    working.value = false;
    if (succeeded) close();
  }
}

defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="editor-dialog" @cancel.prevent="close">
    <form class="dialog-panel topology-rebuild-dialog" method="dialog" @submit.prevent="generate">
      <header class="dialog-header">
        <div>
          <span class="eyebrow">{{ t('dialog.nativeGridGeneration') }}</span>
          <h2>{{ t(targetTerrain === 'land' ? 'dialog.rebuildLandDivisions' : 'dialog.rebuildSeaDivisions') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" :disabled="working" @click="close">
          <X :size="18" />
        </button>
      </header>

      <div class="field-stack">
        <span>{{ t('dialog.rebuildSource') }}</span>
        <div class="segmented-control">
          <button type="button" :class="{ active: mode === 'procedural' }" :disabled="working" @click="mode = 'procedural'">{{ t('dialog.proceduralTopology') }}</button>
          <button type="button" :class="{ active: mode === 'image' }" :disabled="working" @click="mode = 'image'">{{ t('dialog.fromImportedImage') }}</button>
        </div>
      </div>

      <label class="field-stack">
        <span>{{ t('dialog.targetMap') }}</span>
        <select v-model.number="sourceMapId" class="text-input" :disabled="working" @change="selectTargetMap">
          <option v-for="map in maps" :key="map.mapId" :value="map.mapId">{{ map.name }} (#{{ map.mapId }})</option>
        </select>
      </label>

      <template v-if="mode === 'procedural'">
        <div class="field-stack">
          <span>{{ t('dialog.generationScope') }}</span>
          <div class="segmented-control">
            <button type="button" :class="{ active: scope === 'map' }" :disabled="working" @click="setScope('map')">{{ t('dialog.wholeMap') }}</button>
            <button type="button" :class="{ active: scope === 'selection' }" :disabled="working || targetAreaId === null" :title="targetAreaId === null ? t('dialog.selectRegionFirst') : undefined" @click="setScope('selection')">{{ t('dialog.selectedRegion') }}</button>
          </div>
          <output v-if="scope === 'selection' && targetAreaId !== null" class="field-note">{{ t('dialog.selectedRegionSummary', { id: targetAreaId, count: maxAreaCount }) }}</output>
        </div>
        <div class="field-stack">
          <span>{{ t('dialog.topologyType') }}</span>
          <div class="segmented-control">
            <button type="button" :class="{ active: pattern === 'voronoi' }" :disabled="working" @click="pattern = 'voronoi'">{{ t('common.topologyVoronoi') }}</button>
            <button type="button" :class="{ active: pattern === 'hex' }" :disabled="working" @click="pattern = 'hex'">{{ t('common.topologyHex') }}</button>
          </div>
        </div>
        <div class="dialog-fields">
          <label class="field-stack">
            <span>{{ t(scope === 'selection' ? 'dialog.generatedAreaCount' : 'dialog.areaCount') }}</span>
            <input v-model.number="areaCount" class="number-input" type="number" min="1" :max="maxAreaCount" required :disabled="working" />
          </label>
          <label class="field-stack">
            <span>{{ t('dialog.randomSeed') }}</span>
            <input v-model.number="seed" class="number-input" type="number" min="1" max="2147483647" required :disabled="working" />
          </label>
        </div>
      </template>

      <template v-else>
        <div class="field-stack base-image-field">
          <span>{{ t('dialog.referenceImage') }}</span>
          <select
            v-if="importedImages.length"
            v-model="selectedImageKey"
            class="text-input"
            :disabled="working"
            :aria-label="t('dialog.importedImageSource')"
            @change="chooseImportedImage"
          >
            <option value="">{{ t('dialog.uploadedReferenceImage') }}</option>
            <option v-for="image in importedImages" :key="image.key" :value="image.key">
              {{ image.mapName }} (#{{ image.mapId }}) · {{ image.layerName }} · {{ image.asset.name }}
            </option>
          </select>
          <button
            :class="['command-button', 'base-image-choice', { 'has-preview': sourcePreviewUrl }]"
            type="button"
            :disabled="working"
            @click="sourceInput?.click()"
          >
            <span v-if="sourcePreviewUrl" class="base-image-thumbnail"><img :src="sourcePreviewUrl" :alt="t('dialog.baseImagePreview')" /></span>
            <span class="base-image-choice-copy">
              <FileImage :size="18" />
              <span>
                <strong>{{ sourceName }}</strong>
                <small>{{ t(sourcePreviewUrl ? 'dialog.replaceBaseImage' : 'dialog.chooseBaseImageDetail') }}</small>
              </span>
            </span>
          </button>
          <input ref="sourceInput" class="visually-hidden" type="file" accept="image/png,image/webp,image/jpeg" @change="chooseSource" />
        </div>
        <label v-if="!options.terrainOnly" class="field-stack area-count-field">
          <span class="field-heading">
            <span>{{ t('dialog.targetTerrainAreaCount', { terrain: t(targetTerrain === 'land' ? 'area.land' : 'area.sea') }) }}</span>
            <span class="area-count-summary">
              <output>{{ number(options.targetAreaCount) }}</output>
              <small>{{ t('dialog.areaCountRange', { min: number(1), max: number(maxAreaCount) }) }}</small>
            </span>
          </span>
          <input
            v-model.number="options.targetAreaCount"
            class="dialog-range"
            type="range"
            min="1"
            :max="maxAreaCount"
            step="1"
            :disabled="working"
            :aria-label="t('dialog.targetTerrainAreaCount', { terrain: t(targetTerrain === 'land' ? 'area.land' : 'area.sea') })"
          />
        </label>
        <div class="field-stack import-strategy">
          <span>{{ t('dialog.areaGeneration') }}</span>
          <label class="checkbox-row dialog-checkbox subdivision-option">
            <input v-model="options.terrainOnly" type="checkbox" :disabled="working" />
            <span><strong>{{ t('dialog.terrainOnly') }}</strong><small>{{ t('dialog.terrainOnlyDetail') }}</small></span>
          </label>
          <label :class="['checkbox-row', 'dialog-checkbox', 'subdivision-option', { disabled: options.terrainOnly }]">
            <input v-model="options.reuseExistingAreas" type="checkbox" :disabled="working || options.terrainOnly" />
            <span><strong>{{ t('dialog.reuseExistingAreas') }}</strong><small>{{ t('dialog.reuseExistingAreasDetail') }}</small></span>
          </label>
        </div>
      </template>

      <div v-if="errorMessage" class="diagnostic-item error" role="alert">
        <AlertCircle :size="15" aria-hidden="true" /><span>{{ errorMessage }}</span>
      </div>
      <footer class="dialog-actions">
        <button class="command-button" type="button" :disabled="working" @click="close">{{ t('common.cancel') }}</button>
        <button class="command-button primary" type="submit" :disabled="!canSubmit">
          {{ t(working ? 'dialog.generating' : targetTerrain === 'land' ? 'dialog.confirmRebuildLand' : 'dialog.confirmRebuildSea') }}
        </button>
      </footer>
    </form>
  </dialog>
</template>
