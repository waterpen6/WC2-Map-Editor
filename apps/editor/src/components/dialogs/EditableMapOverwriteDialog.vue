<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from "vue";
import { AlertTriangle, FileArchive, FolderOpen, Save, X } from "@lucide/vue";
import type { EditableMapSource } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";

interface OverwriteSummary {
  mapCount: number;
  areaCount: number;
}

const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const source = shallowRef<EditableMapSource | null>(null);
const summary = shallowRef<OverwriteSummary>({ mapCount: 0, areaCount: 0 });
const gameProject = computed(() => source.value?.kind === "game-project");
let pendingPromise: Promise<boolean> | null = null;
let resolvePending: ((confirmed: boolean) => void) | null = null;

function open(nextSource: EditableMapSource, nextSummary: OverwriteSummary): Promise<boolean> {
  if (pendingPromise) return pendingPromise;
  source.value = nextSource;
  summary.value = nextSummary;
  pendingPromise = new Promise((resolve) => {
    resolvePending = resolve;
  });
  void nextTick(() => {
    if (dialog.value && !dialog.value.open) dialog.value.showModal();
  });
  return pendingPromise;
}

function settle(confirmed: boolean): void {
  const resolve = resolvePending;
  resolvePending = null;
  pendingPromise = null;
  if (dialog.value?.open) dialog.value.close();
  resolve?.(confirmed);
}

function handleClosed(): void {
  if (resolvePending) settle(false);
}

onBeforeUnmount(() => settle(false));

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog editable-map-overwrite-dialog"
    aria-labelledby="editable-map-overwrite-title"
    aria-describedby="editable-map-overwrite-warning"
    @cancel.prevent="settle(false)"
    @close="handleClosed"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><AlertTriangle :size="13" />{{ t('source.overwriteEyebrow') }}</span>
          <h2 id="editable-map-overwrite-title">{{ t(gameProject ? 'source.overwriteGameTitle' : 'source.overwritePackageTitle') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="settle(false)">
          <X :size="18" />
        </button>
      </header>

      <div class="editable-map-overwrite-target">
        <component :is="gameProject ? FolderOpen : FileArchive" :size="19" />
        <span>
          <strong>{{ source?.displayName }}</strong>
          <small :title="source?.filePath">{{ source?.filePath }}</small>
        </span>
      </div>

      <dl class="editable-map-overwrite-summary">
        <div><dt>{{ t('source.mapCount') }}</dt><dd>{{ summary.mapCount }}</dd></div>
        <div><dt>{{ t('source.areaCount') }}</dt><dd>{{ summary.areaCount }}</dd></div>
        <div><dt>{{ t('source.backupPolicy') }}</dt><dd>{{ t('source.backupEnabled') }}</dd></div>
      </dl>

      <p id="editable-map-overwrite-warning" class="editable-map-overwrite-warning">
        {{ t(gameProject ? 'source.gameProjectWarning' : 'source.packageWarning') }}
      </p>

      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="settle(false)">{{ t('common.cancel') }}</button>
        <button autofocus class="command-button editable-map-overwrite-confirm" type="button" @click="settle(true)">
          <Save :size="16" />{{ t(gameProject ? 'source.writeGameProject' : 'source.overwritePackage') }}
        </button>
      </footer>
    </section>
  </dialog>
</template>
