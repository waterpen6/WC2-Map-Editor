<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import { FileArchive, FolderOpen, X } from "@lucide/vue";
import type { OpenProjectSelectionKind } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";

const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
let pendingPromise: Promise<OpenProjectSelectionKind | null> | null = null;
let resolvePending: ((kind: OpenProjectSelectionKind | null) => void) | null = null;

function open(): Promise<OpenProjectSelectionKind | null> {
  if (pendingPromise) return pendingPromise;
  pendingPromise = new Promise((resolve) => {
    resolvePending = resolve;
  });
  void nextTick(() => {
    if (dialog.value && !dialog.value.open) dialog.value.showModal();
  });
  return pendingPromise;
}

function settle(kind: OpenProjectSelectionKind | null): void {
  const resolve = resolvePending;
  resolvePending = null;
  pendingPromise = null;
  if (dialog.value?.open) dialog.value.close();
  resolve?.(kind);
}

function handleClosed(): void {
  if (resolvePending) settle(null);
}

onBeforeUnmount(() => settle(null));

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog open-project-dialog"
    aria-labelledby="open-project-title"
    @cancel.prevent="settle(null)"
    @close="handleClosed"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow">{{ t('source.openEyebrow') }}</span>
          <h2 id="open-project-title">{{ t('source.openTitle') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="settle(null)">
          <X :size="18" />
        </button>
      </header>

      <div class="open-project-options">
        <button autofocus class="open-project-option" type="button" @click="settle('file')">
          <span class="open-project-icon"><FileArchive :size="22" /></span>
          <span>
            <strong>{{ t('source.openFile') }}</strong>
            <small>{{ t('source.openFileDetail') }}</small>
          </span>
        </button>
        <button class="open-project-option" type="button" @click="settle('directory')">
          <span class="open-project-icon"><FolderOpen :size="22" /></span>
          <span>
            <strong>{{ t('source.openDirectory') }}</strong>
            <small>{{ t('source.openDirectoryDetail') }}</small>
          </span>
        </button>
      </div>

      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="settle(null)">{{ t('common.cancel') }}</button>
      </footer>
    </section>
  </dialog>
</template>
