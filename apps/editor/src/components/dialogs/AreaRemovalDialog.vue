<script setup lang="ts">
import { computed, ref } from "vue";
import { AlertTriangle, Trash2, X } from "@lucide/vue";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const areaId = ref<number | null>(null);
const area = computed(() => areaId.value === null ? null : store.activeMap.areas[areaId.value] ?? null);

function open(id: number): void {
  if (!store.activeMap.areas[id]) return;
  areaId.value = id;
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

function close(): void {
  dialog.value?.close();
  areaId.value = null;
}

function remove(): void {
  const id = areaId.value;
  if (id === null || !store.removeArea(id)) return;
  close();
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog area-removal-dialog"
    aria-labelledby="area-removal-title"
    aria-describedby="area-removal-description"
    @cancel.prevent="close"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><AlertTriangle :size="13" />{{ t('area.removalEyebrow') }}</span>
          <h2 id="area-removal-title">{{ t('area.remove') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close"><X :size="18" /></button>
      </header>
      <p v-if="area" class="area-removal-target"><strong>{{ area.name }}</strong><code>{{ t('area.areaId') }} {{ area.id }}</code></p>
      <p id="area-removal-description" class="area-removal-description">{{ t('area.removalDescription') }}</p>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="close">{{ t('common.cancel') }}</button>
        <button class="command-button area-removal-confirm" type="button" :disabled="!area" @click="remove"><Trash2 :size="16" />{{ t('area.confirmRemoval') }}</button>
      </footer>
    </section>
  </dialog>
</template>
