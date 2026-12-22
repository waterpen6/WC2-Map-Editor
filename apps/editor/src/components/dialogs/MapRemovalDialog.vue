<script setup lang="ts">
import { computed, ref } from "vue";
import { AlertTriangle, Trash2, X } from "@lucide/vue";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const targetMapId = ref<number | null>(null);
const targetMap = computed(() => targetMapId.value === null
  ? null
  : store.project.maps.find((map) => map.mapId === targetMapId.value) ?? null
);

function open(mapId: number): void {
  if (store.project.maps.length <= 1 || !store.project.maps.some((map) => map.mapId === mapId)) return;
  targetMapId.value = mapId;
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

function close(): void {
  dialog.value?.close();
  targetMapId.value = null;
}

function remove(): void {
  const mapId = targetMapId.value;
  if (mapId === null || !store.removeMap(mapId)) return;
  close();
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog area-removal-dialog"
    aria-labelledby="map-removal-title"
    aria-describedby="map-removal-description"
    @cancel.prevent="close"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><AlertTriangle :size="13" />{{ t('map.removalEyebrow') }}</span>
          <h2 id="map-removal-title">{{ t('map.removalTitle') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close"><X :size="18" /></button>
      </header>
      <p v-if="targetMap" class="area-removal-target">
        <strong>{{ targetMap.name }}</strong>
        <code>{{ t('common.mapId') }} {{ targetMap.mapId }}</code>
      </p>
      <p id="map-removal-description" class="area-removal-description">{{ t('map.removalDescription') }}</p>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="close">{{ t('common.cancel') }}</button>
        <button class="command-button area-removal-confirm" type="button" :disabled="!targetMap" @click="remove">
          <Trash2 :size="16" />{{ t('map.confirmRemoval') }}
        </button>
      </footer>
    </section>
  </dialog>
</template>
