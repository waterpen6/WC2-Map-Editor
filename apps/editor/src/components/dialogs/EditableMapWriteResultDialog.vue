<script setup lang="ts">
import { nextTick, ref, shallowRef } from "vue";
import { AlertCircle, CheckCircle2, FolderOpen, X } from "@lucide/vue";
import { revealSavedFile, type EditableMapWriteResult } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";

const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const result = shallowRef<EditableMapWriteResult | null>(null);
const revealing = ref<"source" | "backup" | null>(null);
const revealError = ref("");

async function open(nextResult: EditableMapWriteResult): Promise<void> {
  result.value = nextResult;
  revealing.value = null;
  revealError.value = "";
  await nextTick();
  if (!dialog.value) return;
  if (dialog.value.open) dialog.value.close();
  dialog.value.showModal();
}

function close(): void {
  dialog.value?.close();
}

async function reveal(kind: "source" | "backup"): Promise<void> {
  const current = result.value;
  if (!current || revealing.value) return;
  revealing.value = kind;
  revealError.value = "";
  try {
    await revealSavedFile(kind === "source" ? current.revealToken : current.backupRevealToken);
  } catch (error) {
    revealError.value = error instanceof Error ? error.message : t("error.revealSavedFile");
  } finally {
    revealing.value = null;
  }
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog editable-map-write-result-dialog"
    aria-labelledby="editable-map-write-result-title"
    @cancel.prevent="close"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><CheckCircle2 :size="13" />{{ t('source.writeCompletedEyebrow') }}</span>
          <h2 id="editable-map-write-result-title">{{ t('source.writeCompletedTitle') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close">
          <X :size="18" />
        </button>
      </header>

      <p class="editable-map-write-result-label">{{ t('source.updatedLocation') }}</p>
      <button class="export-path-button" type="button" :title="result?.filePath" :disabled="revealing !== null" @click="reveal('source')">
        <FolderOpen :size="18" />
        <span>{{ result?.filePath }}</span>
      </button>

      <p class="editable-map-write-result-label">{{ t('source.backupLocation') }}</p>
      <button class="export-path-button" type="button" :title="result?.backupPath" :disabled="revealing !== null" @click="reveal('backup')">
        <FolderOpen :size="18" />
        <span>{{ result?.backupPath }}</span>
      </button>

      <div v-if="revealError" class="diagnostic-item error export-result-error" role="alert">
        <AlertCircle :size="16" />
        <span>{{ revealError }}</span>
      </div>

      <footer class="dialog-actions">
        <button class="command-button primary" type="button" @click="close">{{ t('common.close') }}</button>
      </footer>
    </section>
  </dialog>
</template>
