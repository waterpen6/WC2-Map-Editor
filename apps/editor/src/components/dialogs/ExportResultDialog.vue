<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from "vue";
import { AlertCircle, CheckCircle2, ExternalLink, FolderOpen, X } from "@lucide/vue";
import type { MessageKey } from "@wc2/i18n";
import { handoffSavedMapPackage, revealSavedFile } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";

type ExportResultKind = "native-package" | "map-resource";
type ExportResultPayload =
  | { kind: ExportResultKind; status: "success"; filePath: string; revealToken: string | null }
  | { kind: ExportResultKind; status: "failure"; message: string };

const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const result = shallowRef<ExportResultPayload | null>(null);
const revealing = ref(false);
const revealError = ref("");
const handingOff = ref(false);
const handoffRequestId = ref("");
const handoffError = ref("");
const succeeded = computed(() => result.value?.status === "success");
const resourceExport = computed(() => result.value?.kind === "map-resource");
const filePath = computed(() => result.value?.status === "success" ? result.value.filePath : "");
const revealToken = computed(() => result.value?.status === "success" ? result.value.revealToken : null);
const failureMessage = computed(() => result.value?.status === "failure" ? result.value.message : "");
const canHandoff = computed(() => resourceExport.value
  && Boolean(revealToken.value)
  && typeof window.wc2Desktop?.handoffMapPackage === "function");
const eyebrowKey = computed<MessageKey>(() => resourceExport.value ? "toolbar.exportMapResources" : "toolbar.exportPackage");
const resultTitleKey = computed<MessageKey>(() => resourceExport.value
  ? succeeded.value ? "dialog.mapResourceExportCompleted" : "dialog.mapResourceExportFailed"
  : succeeded.value ? "dialog.exportCompleted" : "dialog.exportFailed");

async function open(payload: ExportResultPayload): Promise<void> {
  result.value = payload;
  revealError.value = "";
  revealing.value = false;
  handingOff.value = false;
  handoffRequestId.value = "";
  handoffError.value = "";
  await nextTick();
  const modal = dialog.value;
  if (!modal) return;
  if (modal.open) modal.close();
  modal.showModal();
}

function close(): void {
  if (dialog.value?.open) dialog.value.close();
}

async function reveal(): Promise<void> {
  const token = revealToken.value;
  if (!token || revealing.value) return;
  revealing.value = true;
  revealError.value = "";
  try {
    await revealSavedFile(token);
  } catch (error) {
    revealError.value = error instanceof Error ? error.message : t("error.revealSavedFile");
  } finally {
    revealing.value = false;
  }
}

async function handoff(): Promise<void> {
  const token = revealToken.value;
  if (!token || handingOff.value) return;
  handingOff.value = true;
  handoffError.value = "";
  try {
    const receipt = await handoffSavedMapPackage(token);
    handoffRequestId.value = receipt.requestId;
  } catch (error) {
    handoffError.value = error instanceof Error ? error.message : t("error.mapHandoff");
  } finally {
    handingOff.value = false;
  }
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog export-result-dialog"
    aria-labelledby="export-result-title"
    @cancel.prevent="close"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow">{{ t(eyebrowKey) }}</span>
          <h2 id="export-result-title">{{ t(resultTitleKey) }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close">
          <X :size="18" />
        </button>
      </header>

      <template v-if="succeeded">
        <p class="export-path-label">{{ t('dialog.savedLocation') }}</p>
        <button
          v-if="revealToken"
          class="export-path-button"
          type="button"
          :title="filePath"
          :disabled="revealing"
          @click="reveal"
        >
          <FolderOpen :size="18" />
          <span>{{ filePath }}</span>
        </button>
        <div v-else class="export-path-static" :title="filePath">{{ filePath }}</div>
      </template>

      <div v-else class="diagnostic-item error export-result-error" role="alert">
        <AlertCircle :size="16" />
        <span>{{ failureMessage }}</span>
      </div>

      <div v-if="handoffRequestId" class="diagnostic-item ok export-result-feedback" role="status">
        <CheckCircle2 :size="16" />
        <span>{{ t('dialog.handoffSubmitted') }}</span>
      </div>

      <div v-if="revealError" class="diagnostic-item error export-result-error" role="alert">
        <AlertCircle :size="16" />
        <span>{{ revealError }}</span>
      </div>

      <div v-if="handoffError" class="diagnostic-item error export-result-feedback" role="alert">
        <AlertCircle :size="16" />
        <span>{{ handoffError }}</span>
      </div>

      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="close">{{ t('common.close') }}</button>
        <button v-if="succeeded && revealToken" :class="['command-button', { primary: !canHandoff }]" type="button" :disabled="revealing || handingOff" @click="reveal">
          <FolderOpen :size="16" />
          {{ t('dialog.openContainingFolder') }}
        </button>
        <button v-if="succeeded && canHandoff" class="command-button primary" type="button" :disabled="handingOff || revealing" @click="handoff">
          <ExternalLink :size="16" />
          {{ t(handingOff ? 'dialog.openingConqueringEditor' : 'dialog.openInConqueringEditor') }}
        </button>
      </footer>
    </section>
  </dialog>
</template>
