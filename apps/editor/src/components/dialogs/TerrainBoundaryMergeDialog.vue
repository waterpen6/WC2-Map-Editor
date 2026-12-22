<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { Mountain, Waves, X } from "@lucide/vue";
import type { TerrainType } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";

const emit = defineEmits<{ closed: [] }>();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
let resolveChoice: ((terrain: TerrainType | null) => void) | null = null;

function open(): Promise<TerrainType | null> {
  resolveCurrent(null);
  const element = dialog.value;
  if (!element) return Promise.resolve(null);
  if (!element.open) element.showModal();
  return new Promise((resolve) => {
    resolveChoice = resolve;
  });
}

function choose(terrain: TerrainType): void {
  close(terrain);
}

function close(terrain: TerrainType | null = null): void {
  dialog.value?.close();
  resolveCurrent(terrain);
  emit("closed");
}

function resolveCurrent(terrain: TerrainType | null): void {
  const resolve = resolveChoice;
  resolveChoice = null;
  resolve?.(terrain);
}

onBeforeUnmount(() => resolveCurrent(null));
defineExpose({ open, close });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog terrain-boundary-merge-dialog"
    aria-labelledby="terrain-boundary-merge-title"
    aria-describedby="terrain-boundary-merge-description"
    @cancel.prevent="close()"
  >
    <section class="dialog-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow">{{ t('dialog.terrainBoundary') }}</span>
          <h2 id="terrain-boundary-merge-title">{{ t('dialog.chooseMergedTerrain') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close()"><X :size="18" /></button>
      </header>
      <p id="terrain-boundary-merge-description" class="terrain-boundary-merge-description">{{ t('dialog.chooseMergedTerrainDetail') }}</p>
      <div class="terrain-boundary-merge-options">
        <button class="terrain-boundary-merge-option land" type="button" @click="choose('land')">
          <Mountain :size="22" />
          <span><strong>{{ t('dialog.keepLand') }}</strong><small>{{ t('dialog.keepLandDetail') }}</small></span>
        </button>
        <button class="terrain-boundary-merge-option sea" type="button" @click="choose('sea')">
          <Waves :size="22" />
          <span><strong>{{ t('dialog.keepSea') }}</strong><small>{{ t('dialog.keepSeaDetail') }}</small></span>
        </button>
      </div>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="close()">{{ t('common.cancel') }}</button>
      </footer>
    </section>
  </dialog>
</template>
