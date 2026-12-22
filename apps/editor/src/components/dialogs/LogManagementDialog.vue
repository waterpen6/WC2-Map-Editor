<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { AlertCircle, CheckCircle2, FileDown, FolderCog, FolderOpen, LoaderCircle, Logs, RotateCcw, Save, TriangleAlert, X } from "@lucide/vue";
import type { MessageKey } from "@wc2/i18n";
import { useI18n } from "@/composables/use-i18n";

const STORAGE_LABEL_KEYS: Record<Wc2DesktopLogStorage, MessageKey> = {
  custom: "logs.storage.custom",
  installation: "logs.storage.installation",
  userData: "logs.storage.userData",
  temporary: "logs.storage.temporary"
};
const MEBIBYTE = 1024 * 1024;
const STORAGE_FALLBACK_KEYS: Record<Exclude<Wc2DesktopLogStorage, "custom" | "installation">, MessageKey> = {
  userData: "logs.storageFallback.userData",
  temporary: "logs.storageFallback.temporary"
};

const emit = defineEmits<{ status: [message: string] }>();
const { locale, number, t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const logStatus = ref<Wc2DesktopLogStatus | null>(null);
const startTime = ref("");
const endTime = ref("");
const loading = ref(false);
const openingDirectory = ref(false);
const changingDirectory = ref(false);
const resettingDirectory = ref(false);
const savingSettings = ref(false);
const exporting = ref(false);
const errorMessage = ref("");
const successMessage = ref("");
const policy = reactive({
  maxFiles: 30,
  maxAgeDays: 14,
  maxFileMiB: 8,
  maxTotalMiB: 64
});
const blocking = computed(() => openingDirectory.value
  || changingDirectory.value
  || resettingDirectory.value
  || savingSettings.value
  || exporting.value);
const busy = computed(() => loading.value || blocking.value);
const storageLabel = computed(() => logStatus.value
  ? t(STORAGE_LABEL_KEYS[logStatus.value.storage])
  : "");
const storageFallbackMessage = computed(() => {
  if (logStatus.value?.configuredDirectory && logStatus.value.storage !== "custom") {
    return t("logs.storageFallback.custom");
  }
  const storage = logStatus.value?.storage;
  return storage && storage !== "custom" && storage !== "installation" ? t(STORAGE_FALLBACK_KEYS[storage]) : "";
});
const policyValid = computed(() => {
  const limits = logStatus.value?.limits;
  if (!limits) return false;
  return Number.isInteger(policy.maxFiles)
    && policy.maxFiles >= limits.maxFiles.min
    && policy.maxFiles <= limits.maxFiles.max
    && Number.isInteger(policy.maxAgeDays)
    && policy.maxAgeDays >= limits.maxAgeDays.min
    && policy.maxAgeDays <= limits.maxAgeDays.max
    && Number.isInteger(policy.maxFileMiB)
    && policy.maxFileMiB >= limits.maxFileBytes.min / MEBIBYTE
    && policy.maxFileMiB <= limits.maxFileBytes.max / MEBIBYTE
    && Number.isInteger(policy.maxTotalMiB)
    && policy.maxTotalMiB >= limits.maxTotalBytes.min / MEBIBYTE
    && policy.maxTotalMiB <= limits.maxTotalBytes.max / MEBIBYTE
    && policy.maxTotalMiB >= policy.maxFileMiB;
});
const policyDirty = computed(() => {
  const status = logStatus.value;
  if (!status) return false;
  return policy.maxFiles !== status.maxFiles
    || policy.maxAgeDays !== status.maxAgeDays
    || policy.maxFileMiB * MEBIBYTE !== status.maxFileBytes
    || policy.maxTotalMiB * MEBIBYTE !== status.maxTotalBytes;
});

function open(): void {
  const end = new Date();
  const start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
  startTime.value = localDateTimeValue(start);
  endTime.value = localDateTimeValue(end);
  logStatus.value = null;
  errorMessage.value = "";
  successMessage.value = "";
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
  void refreshStatus();
}

function close(): void {
  if (blocking.value) return;
  dialog.value?.close();
}

function applyLogStatus(status: Wc2DesktopLogStatus): void {
  logStatus.value = status;
  policy.maxFiles = status.maxFiles;
  policy.maxAgeDays = status.maxAgeDays;
  policy.maxFileMiB = Math.round(status.maxFileBytes / MEBIBYTE);
  policy.maxTotalMiB = Math.round(status.maxTotalBytes / MEBIBYTE);
}

function settingsBody(): Wc2DesktopLogSettings & { locale: "zh-CN" | "en-US" } {
  return {
    locale: locale.value,
    maxFiles: policy.maxFiles,
    maxAgeDays: policy.maxAgeDays,
    maxFileBytes: policy.maxFileMiB * MEBIBYTE,
    maxTotalBytes: policy.maxTotalMiB * MEBIBYTE
  };
}

function settingsSaved(status: Wc2DesktopLogStatus, message: string): void {
  applyLogStatus(status);
  successMessage.value = message;
  emit("status", message);
}

async function refreshStatus(): Promise<void> {
  if (!window.wc2Desktop) return;
  loading.value = true;
  try {
    applyLogStatus(await window.wc2Desktop.getLogStatus());
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logStatusRead");
  } finally {
    loading.value = false;
  }
}

async function saveSettings(): Promise<void> {
  if (!window.wc2Desktop || savingSettings.value || !policyValid.value) return;
  savingSettings.value = true;
  errorMessage.value = "";
  successMessage.value = "";
  try {
    const status = await window.wc2Desktop.updateLogSettings(settingsBody());
    settingsSaved(status, t("logs.settingsSaved"));
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logSettingsUpdate");
  } finally {
    savingSettings.value = false;
  }
}

async function chooseDirectory(): Promise<void> {
  if (!window.wc2Desktop || changingDirectory.value || !policyValid.value) return;
  changingDirectory.value = true;
  errorMessage.value = "";
  successMessage.value = "";
  try {
    const status = await window.wc2Desktop.chooseLogDirectory(settingsBody());
    if (status) settingsSaved(status, t("logs.directoryChanged"));
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logDirectoryChange");
  } finally {
    changingDirectory.value = false;
  }
}

async function resetDirectory(): Promise<void> {
  if (!window.wc2Desktop || resettingDirectory.value || !policyValid.value) return;
  resettingDirectory.value = true;
  errorMessage.value = "";
  successMessage.value = "";
  try {
    const status = await window.wc2Desktop.resetLogDirectory(settingsBody());
    settingsSaved(status, t("logs.directoryReset"));
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logDirectoryChange");
  } finally {
    resettingDirectory.value = false;
  }
}

async function revealDirectory(): Promise<void> {
  if (!window.wc2Desktop || openingDirectory.value) return;
  openingDirectory.value = true;
  errorMessage.value = "";
  try {
    await window.wc2Desktop.revealLogDirectory({ locale: locale.value });
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logDirectoryOpen");
  } finally {
    openingDirectory.value = false;
  }
}

async function exportRange(): Promise<void> {
  if (!window.wc2Desktop || exporting.value) return;
  errorMessage.value = "";
  successMessage.value = "";
  const start = new Date(startTime.value);
  const end = new Date(endTime.value);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    errorMessage.value = t("error.logRangeInvalid");
    return;
  }
  if (start > end) {
    errorMessage.value = t("error.logRangeOrder");
    return;
  }
  exporting.value = true;
  try {
    const result = await window.wc2Desktop.exportLogs({
      locale: locale.value,
      startTime: start.toISOString(),
      endTime: end.toISOString()
    });
    if (!result) return;
    successMessage.value = t("status.logsExported", {
      count: number(result.recordCount),
      path: result.filePath
    });
    emit("status", successMessage.value);
    await refreshStatus();
  } catch (error) {
    errorMessage.value = logOperationError(error, "error.logsExport");
  } finally {
    exporting.value = false;
  }
}

function localDateTimeValue(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19);
}

function logOperationError(error: unknown, fallbackKey: MessageKey): string {
  const message = error instanceof Error ? error.message : "";
  if (/No handler registered for ['"]logs:/i.test(message)) return t("error.logServiceRestart");
  return message || t(fallbackKey);
}

function formatBytes(bytes: number): string {
  const mebibytes = bytes / (1024 * 1024);
  if (mebibytes >= 1024) return `${number(Math.round(mebibytes / 10.24) / 100)} GB`;
  if (mebibytes >= 1) return `${number(Math.round(mebibytes * 10) / 10)} ${t('logs.mebibytesUnit')}`;
  return `${number(Math.round(bytes / 102.4) / 10)} KB`;
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog log-management-dialog"
    aria-labelledby="log-management-title"
    @cancel.prevent="close"
  >
    <form class="dialog-panel log-management-panel" :aria-busy="busy" @submit.prevent>
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><Logs :size="13" />{{ t('logs.eyebrow') }}</span>
          <h2 id="log-management-title">{{ t('logs.title') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" :disabled="blocking" @click="close"><X :size="18" /></button>
      </header>

      <section class="log-storage-section" aria-labelledby="log-storage-heading">
        <div class="log-section-heading">
          <div>
            <h3 id="log-storage-heading">{{ t('logs.storageTitle') }}</h3>
            <span v-if="logStatus">{{ storageLabel }}</span>
            <span v-else-if="loading" class="log-loading-state"><LoaderCircle class="spinning-icon" :size="12" />{{ t('logs.loading') }}</span>
          </div>
          <div class="log-directory-actions">
            <button class="command-button" type="button" :title="t('logs.openDirectory')" :aria-label="t('logs.openDirectory')" :disabled="busy || !logStatus" @click="revealDirectory">
              <LoaderCircle v-if="openingDirectory" class="spinning-icon" :size="15" />
              <FolderOpen v-else :size="15" />
              {{ t('logs.openDirectory') }}
            </button>
            <button class="command-button" type="button" :disabled="busy || !logStatus || !policyValid" @click="chooseDirectory">
              <LoaderCircle v-if="changingDirectory" class="spinning-icon" :size="15" />
              <FolderCog v-else :size="15" />
              {{ t('logs.changeDirectory') }}
            </button>
            <button v-if="logStatus?.configuredDirectory" class="command-button" type="button" :title="t('logs.resetDirectory')" :aria-label="t('logs.resetDirectory')" :disabled="busy || !policyValid" @click="resetDirectory">
              <LoaderCircle v-if="resettingDirectory" class="spinning-icon" :size="15" />
              <RotateCcw v-else :size="15" />
              {{ t('logs.resetDirectory') }}
            </button>
          </div>
        </div>
        <code v-if="logStatus" class="log-directory-path" :title="logStatus.directory">{{ logStatus.directory }}</code>
        <dl v-if="logStatus" class="log-stat-grid">
          <div><dt>{{ t('logs.fileCount') }}</dt><dd>{{ number(logStatus.fileCount) }} / {{ number(logStatus.maxFiles) }}</dd></div>
          <div><dt>{{ t('logs.diskUsage') }}</dt><dd>{{ formatBytes(logStatus.totalBytes) }} / {{ formatBytes(logStatus.maxTotalBytes) }}</dd></div>
          <div><dt>{{ t('logs.retention') }}</dt><dd>{{ t('logs.retentionValue', { days: number(logStatus.maxAgeDays), size: formatBytes(logStatus.maxFileBytes) }) }}</dd></div>
        </dl>
        <div v-if="storageFallbackMessage" class="diagnostic-item warning" role="status">
          <TriangleAlert :size="16" />
          <span>{{ storageFallbackMessage }}</span>
        </div>
        <div v-if="logStatus?.lastWriteError" class="diagnostic-item error" role="alert">
          <AlertCircle :size="16" />
          <span>{{ t('logs.writeError', { message: logStatus.lastWriteError }) }}</span>
        </div>
      </section>

      <section v-if="logStatus" class="log-policy-section" aria-labelledby="log-policy-heading">
        <div class="log-section-heading">
          <div>
            <h3 id="log-policy-heading">{{ t('logs.policyTitle') }}</h3>
            <span>{{ t('logs.policyDetail') }}</span>
          </div>
        </div>
        <div class="log-policy-grid">
          <label class="field-stack">
            <span>{{ t('logs.maxFiles') }}</span>
            <input v-model.number="policy.maxFiles" class="number-input" type="number" :min="logStatus.limits.maxFiles.min" :max="logStatus.limits.maxFiles.max" step="1" :disabled="busy" />
            <small>{{ t('logs.valueRange', { min: number(logStatus.limits.maxFiles.min), max: number(logStatus.limits.maxFiles.max) }) }}</small>
          </label>
          <label class="field-stack">
            <span>{{ t('logs.maxAgeDays') }}</span>
            <div class="log-number-with-unit"><input v-model.number="policy.maxAgeDays" class="number-input" type="number" :min="logStatus.limits.maxAgeDays.min" :max="logStatus.limits.maxAgeDays.max" step="1" :disabled="busy" /><span>{{ t('logs.daysUnit') }}</span></div>
            <small>{{ t('logs.valueRange', { min: number(logStatus.limits.maxAgeDays.min), max: number(logStatus.limits.maxAgeDays.max) }) }}</small>
          </label>
          <label class="field-stack">
            <span>{{ t('logs.maxFileSize') }}</span>
            <div class="log-number-with-unit"><input v-model.number="policy.maxFileMiB" class="number-input" type="number" :min="logStatus.limits.maxFileBytes.min / MEBIBYTE" :max="logStatus.limits.maxFileBytes.max / MEBIBYTE" step="1" :disabled="busy" /><span>{{ t('logs.mebibytesUnit') }}</span></div>
            <small>{{ t('logs.valueRange', { min: number(logStatus.limits.maxFileBytes.min / MEBIBYTE), max: number(logStatus.limits.maxFileBytes.max / MEBIBYTE) }) }}</small>
          </label>
          <label class="field-stack">
            <span>{{ t('logs.maxTotalSize') }}</span>
            <div class="log-number-with-unit"><input v-model.number="policy.maxTotalMiB" class="number-input" type="number" :min="logStatus.limits.maxTotalBytes.min / MEBIBYTE" :max="logStatus.limits.maxTotalBytes.max / MEBIBYTE" step="1" :disabled="busy" /><span>{{ t('logs.mebibytesUnit') }}</span></div>
            <small>{{ t('logs.valueRange', { min: number(logStatus.limits.maxTotalBytes.min / MEBIBYTE), max: number(logStatus.limits.maxTotalBytes.max / MEBIBYTE) }) }}</small>
          </label>
        </div>
        <div class="log-policy-footer">
          <span :class="['field-note', { error: !policyValid }]">{{ t(policyValid ? 'logs.policyRule' : 'logs.policyInvalid') }}</span>
          <button class="command-button primary" type="button" :disabled="busy || !policyValid || !policyDirty" @click="saveSettings">
            <LoaderCircle v-if="savingSettings" class="spinning-icon" :size="15" />
            <Save v-else :size="15" />
            {{ t('logs.saveSettings') }}
          </button>
        </div>
      </section>

      <section class="log-export-section" aria-labelledby="log-export-heading">
        <div class="log-section-heading">
          <div>
            <h3 id="log-export-heading">{{ t('logs.exportTitle') }}</h3>
            <span>{{ t('logs.exportFormat') }}</span>
          </div>
        </div>
        <div class="log-range-fields">
          <label class="field-stack">
            <span>{{ t('logs.startTime') }}</span>
            <input v-model="startTime" class="text-input" type="datetime-local" step="1" :disabled="busy" required />
          </label>
          <label class="field-stack">
            <span>{{ t('logs.endTime') }}</span>
            <input v-model="endTime" class="text-input" type="datetime-local" step="1" :disabled="busy" required />
          </label>
        </div>
        <button class="command-button primary log-export-button" type="button" :disabled="busy || !logStatus" @click="exportRange">
          <LoaderCircle v-if="exporting" class="spinning-icon" :size="16" />
          <FileDown v-else :size="16" />
          {{ t(exporting ? 'logs.exporting' : 'logs.exportAction') }}
        </button>
      </section>

      <div v-if="successMessage" class="diagnostic-item ok" role="status">
        <CheckCircle2 :size="16" />
        <span>{{ successMessage }}</span>
      </div>
      <div v-if="errorMessage" class="diagnostic-item error" role="alert">
        <AlertCircle :size="16" />
        <span>{{ errorMessage }}</span>
      </div>

      <footer class="dialog-actions">
        <button class="command-button primary" type="button" :disabled="blocking" @click="close">{{ t('common.close') }}</button>
      </footer>
    </form>
  </dialog>
</template>
