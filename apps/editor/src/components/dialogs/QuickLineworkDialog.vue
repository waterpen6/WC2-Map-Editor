<script setup lang="ts">
import { ref, shallowRef } from "vue";
import { PenLine, X } from "@lucide/vue";
import type { Point } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";

const emit = defineEmits<{ closed: [] }>();
const store = useEditorStore();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const pendingPoints = shallowRef<Point[]>([]);

function open(points: readonly Point[]): void {
  pendingPoints.value = points.map((point) => ({ ...point }));
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

function close(): void {
  pendingPoints.value = [];
  dialog.value?.close();
  emit("closed");
}

function enterLinework(): void {
  const points = pendingPoints.value;
  close();
  requestAnimationFrame(() => store.enterQuickLinework(points));
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog quick-linework-dialog"
    aria-labelledby="quick-linework-title"
    aria-describedby="quick-linework-description"
    @cancel.prevent="close"
  >
    <form class="dialog-panel" method="dialog" @submit.prevent="enterLinework">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><PenLine :size="13" />{{ t('dialog.quickLineworkMode') }}</span>
          <h2 id="quick-linework-title">{{ t('dialog.openLineworkDetected') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close"><X :size="18" /></button>
      </header>
      <p id="quick-linework-description" class="quick-linework-description">{{ t('dialog.quickLineworkDescription') }}</p>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="close">{{ t('dialog.discardOpenLine') }}</button>
        <button class="command-button primary" type="submit"><PenLine :size="16" />{{ t('dialog.enterLineworkLayer') }}</button>
      </footer>
    </form>
  </dialog>
</template>
