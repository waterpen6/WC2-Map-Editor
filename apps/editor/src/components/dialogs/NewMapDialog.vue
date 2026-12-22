<script setup lang="ts">
import { reactive, ref } from "vue";
import { X } from "@lucide/vue";
import {
  DEFAULT_MAP_SIZE_PRESET_ID,
  MAX_MAP_ID,
  getMapSizePreset,
  type MapSizePresetId
} from "@wc2/domain";
import MapSizeSelector from "@/components/MapSizeSelector.vue";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const standard = getMapSizePreset(DEFAULT_MAP_SIZE_PRESET_ID);
const selectedPreset = ref<MapSizePresetId | null>(DEFAULT_MAP_SIZE_PRESET_ID);
const form = reactive({ mapId: 2, name: t("common.newMap"), width: standard.width, height: standard.height });

function applyPreset(presetId: MapSizePresetId): void {
  const preset = getMapSizePreset(presetId);
  selectedPreset.value = presetId;
  if (presetId === "custom") return;
  form.width = preset.width;
  form.height = preset.height;
}

function markCustomSize(): void {
  selectedPreset.value = "custom";
}

function open(): void {
  try {
    form.mapId = store.suggestMapId();
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.mapCreate");
    return;
  }
  form.name = t("common.mapPrefix", { id: form.mapId });
  applyPreset(DEFAULT_MAP_SIZE_PRESET_ID);
  dialog.value?.showModal();
}

function create(): void {
  try {
    store.addMap(form.mapId, form.name, form.width, form.height);
    dialog.value?.close();
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.mapCreate");
  }
}

defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="editor-dialog" @cancel.prevent="dialog?.close()">
    <form class="dialog-panel" method="dialog" @submit.prevent="create">
      <header class="dialog-header">
        <div><span class="eyebrow">{{ t('dialog.multiMapProject') }}</span><h2>{{ t('dialog.newMap') }}</h2></div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="dialog?.close()"><X :size="18" /></button>
      </header>
      <MapSizeSelector :model-value="selectedPreset" :legend="t('mapSize.legend')" @update:model-value="applyPreset" />
      <div class="dialog-fields">
        <label class="field-stack"><span>{{ t('common.mapId') }}</span><input v-model.number="form.mapId" class="number-input" type="number" min="1" :max="MAX_MAP_ID" required /></label>
        <label class="field-stack field-wide"><span>{{ t('common.name') }}</span><input v-model="form.name" class="text-input" required /></label>
        <label class="field-stack"><span>{{ t('common.width') }}</span><input v-model.number="form.width" class="number-input" type="number" min="1" step="1" required @input="markCustomSize" /></label>
        <label class="field-stack"><span>{{ t('common.height') }}</span><input v-model.number="form.height" class="number-input" type="number" min="1" step="1" required @input="markCustomSize" /></label>
      </div>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="dialog?.close()">{{ t('common.cancel') }}</button>
        <button class="command-button primary" type="submit">{{ t('dialog.createMap') }}</button>
      </footer>
    </form>
  </dialog>
</template>
