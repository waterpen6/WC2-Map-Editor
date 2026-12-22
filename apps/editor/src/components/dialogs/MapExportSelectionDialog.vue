<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { FileArchive, X } from "@lucide/vue";
import type { MapDocument } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const selectedMapIds = ref<Set<number>>(new Set());
const onlyMapId = ref<number | undefined>();
const textureSize = ref<512 | 1024 | "source">("source");
const maps = computed(() => store.project.maps.filter(map => onlyMapId.value === undefined || map.mapId === onlyMapId.value));
const selectedCount = computed(() => maps.value.reduce(
  (count, map) => count + Number(selectedMapIds.value.has(map.mapId)),
  0
));
const allSelected = computed(() => maps.value.length > 0 && selectedCount.value === maps.value.length);
const partiallySelected = computed(() => selectedCount.value > 0 && !allSelected.value);
let pendingPromise: Promise<number[] | null> | null = null;
let resolvePending: ((mapIds: number[] | null) => void) | null = null;

function open(mapId?: number): Promise<number[] | null> {
  if (pendingPromise) return pendingPromise;
  onlyMapId.value = mapId;
  selectedMapIds.value = new Set(maps.value.map((map) => map.mapId));
  const promise = new Promise<number[] | null>((resolve) => {
    resolvePending = resolve;
  });
  pendingPromise = promise;
  void nextTick(() => {
    const modal = dialog.value;
    if (!modal) {
      settle(null);
      return;
    }
    if (!modal.open) modal.showModal();
  });
  return promise;
}

function settle(mapIds: number[] | null): void {
  const resolve = resolvePending;
  resolvePending = null;
  pendingPromise = null;
  if (dialog.value?.open) dialog.value.close();
  resolve?.(mapIds);
}

function handleClosed(): void {
  if (!resolvePending) return;
  const resolve = resolvePending;
  resolvePending = null;
  pendingPromise = null;
  resolve(null);
}

function toggleAll(checked: boolean): void {
  selectedMapIds.value = checked
    ? new Set(maps.value.map((map) => map.mapId))
    : new Set();
}

function toggleMap(mapId: number, checked: boolean): void {
  const next = new Set(selectedMapIds.value);
  if (checked) next.add(mapId);
  else next.delete(mapId);
  selectedMapIds.value = next;
}

function confirmSelection(): void {
  const mapIds = maps.value
    .filter((map) => selectedMapIds.value.has(map.mapId))
    .map((map) => map.mapId);
  if (mapIds.length > 0) settle(mapIds);
}

function areaCount(map: MapDocument): number {
  return Object.keys(map.areas).length;
}

onBeforeUnmount(() => settle(null));

defineExpose({ open, textureSize });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog export-resource-dialog"
    aria-labelledby="export-resource-title"
    aria-describedby="export-resource-selection-summary"
    @cancel.prevent="settle(null)"
    @close="handleClosed"
  >
    <section class="dialog-panel export-resource-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><FileArchive :size="13" />{{ t('dialog.exportResourceEyebrow') }}</span>
          <h2 id="export-resource-title">{{ t('dialog.exportResourceTitle') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="settle(null)">
          <X :size="18" />
        </button>
      </header>

      <div class="export-resource-toolbar">
        <label class="export-resource-select-all">
          <input
            type="checkbox"
            autofocus
            :checked="allSelected"
            :indeterminate="partiallySelected"
            @change="toggleAll(($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t('dialog.exportResourceSelectAll') }}</span>
        </label>
        <output id="export-resource-selection-summary" aria-live="polite">
          {{ t('dialog.exportResourceSelectedCount', { selected: selectedCount, total: maps.length }) }}
        </output>
      </div>

      <label class="export-resource-toolbar">
        <span>{{ t('dialog.exportTextureSize') }}</span>
        <select v-model="textureSize">
          <option value="source">{{ t('dialog.exportTextureOriginal') }}</option>
          <option :value="512">{{ t('dialog.exportTextureStandard') }}</option>
          <option :value="1024">{{ t('dialog.exportTextureHd') }}</option>
        </select>
      </label>

      <div class="export-resource-list">
        <label
          v-for="map in maps"
          :key="map.uid"
          :class="['export-resource-item', { selected: selectedMapIds.has(map.mapId) }]"
        >
          <input
            type="checkbox"
            :checked="selectedMapIds.has(map.mapId)"
            @change="toggleMap(map.mapId, ($event.target as HTMLInputElement).checked)"
          />
          <span class="export-resource-map-id" aria-hidden="true">{{ map.mapId }}</span>
          <span class="export-resource-copy">
            <strong>{{ map.name }}</strong>
            <small>{{ t('common.map') }} {{ map.mapId }} &middot; {{ map.width }} &times; {{ map.height }} &middot; {{ t('common.areaCount', { count: areaCount(map) }) }}</small>
          </span>
        </label>
      </div>

      <p v-if="selectedCount === 0" class="export-resource-validation" role="status">
        {{ t('dialog.exportResourceRequired') }}
      </p>

      <footer class="dialog-actions export-resource-actions">
        <button class="command-button" type="button" @click="settle(null)">{{ t('common.cancel') }}</button>
        <button class="command-button primary" type="button" :disabled="selectedCount === 0" @click="confirmSelection">
          <FileArchive :size="16" />{{ t('dialog.exportSelectedResources', { count: selectedCount }) }}
        </button>
      </footer>
    </section>
  </dialog>
</template>
