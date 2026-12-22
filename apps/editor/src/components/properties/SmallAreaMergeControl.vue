<script setup lang="ts">
import { useId } from "vue";
import { storeToRefs } from "pinia";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";
import { useSmallAreaMergeStore } from "@/stores/small-area-merge";

const store = useEditorStore();
const merge = useSmallAreaMergeStore();
const { t, number } = useI18n();
const { threshold, busy, canMerge, error, result, analysis } = storeToRefs(merge);
const id = useId();
</script>

<template>
  <section class="property-section small-area-merge" :aria-labelledby="`${id}-title`" :aria-busy="busy">
    <header class="section-header">
      <div :id="`${id}-title`" class="section-title">{{ t("topology.smallAreas") }}</div>
      <span>{{ number(Object.keys(store.activeMap.areas).length) }} {{ t("dialog.areaCount") }}</span>
    </header>
    <div class="field-stack">
      <label :for="`${id}-value`">{{ t("topology.smallAreaThreshold") }}</label>
      <div class="small-area-threshold-row">
        <input :id="`${id}-value`" v-model.number="threshold" class="number-input" type="number"
          min="0" step="1" :aria-describedby="`${id}-hint`" :aria-invalid="Boolean(error)" />
        <button class="command-button primary" type="button" :disabled="!canMerge" @click="merge.submit">
          {{ t("topology.smallAreaMergeAction") }}
        </button>
      </div>
    </div>
    <p :id="`${id}-hint`">{{ t("topology.smallAreaHint") }}</p>
    <p v-if="analysis">{{ t("topology.smallAreaAnalysis", { minimum: number(analysis.minimumAreaCells), count: number(analysis.candidateCount) }) }}</p>
    <p role="status">{{ result }}</p>
    <p v-if="error" class="small-area-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.small-area-merge { display: grid; gap: 10px; }
.small-area-merge .section-header { gap: 8px; flex-wrap: wrap; }
.small-area-threshold-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.small-area-threshold-row input { min-width: 0; width: 100%; }
.small-area-threshold-row button { white-space: nowrap; }
.small-area-merge p { margin: 0; font-size: 12px; line-height: 1.5; color: var(--text-muted); }
.small-area-merge .small-area-error { color: var(--danger); }
</style>
