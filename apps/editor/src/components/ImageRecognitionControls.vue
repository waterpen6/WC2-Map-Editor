<script setup lang="ts">
import { computed, useId } from 'vue';
import { MAX_IMAGE_MINIMUM_CELLS, MAX_IMAGE_MINIMUM_PIXELS, MAX_IMAGE_COLOR_TOLERANCE } from '@wc2/domain';
import { useI18n } from '@/composables/use-i18n';

const props = defineProps<{ strict: boolean; disabled?: boolean | undefined }>();
const threshold = defineModel<number>('threshold', { required: true });
const tolerance = defineModel<number>('tolerance', { required: true });
const { t, number } = useI18n();
const id = useId();
const minimum = computed(() => props.strict ? 0 : 1);
const maximum = computed(() => props.strict ? MAX_IMAGE_MINIMUM_PIXELS : MAX_IMAGE_MINIMUM_CELLS);
const position = computed(() => Math.round(Math.log1p(Math.max(0, threshold.value - minimum.value))
  / Math.log1p(maximum.value - minimum.value) * 1000));
function slideThreshold(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber;
  threshold.value = minimum.value + Math.round(Math.expm1(value / 1000 * Math.log1p(maximum.value - minimum.value)));
}
function enterNumber(event: Event, target: 'threshold' | 'tolerance', commit = false) {
  const input = event.target as HTMLInputElement;
  const model = target === 'threshold' ? threshold : tolerance;
  if (input.validity.valid && Number.isFinite(input.valueAsNumber)) model.value = input.valueAsNumber;
  else if (commit) input.value = String(model.value);
}
</script>

<template>
  <div class="recognition-controls">
    <div class="field-stack">
      <label :for="id + '-threshold'">{{ t(strict ? 'dialog.strictMinimumPixels' : 'dialog.minimumCells') }}</label>
      <div class="recognition-inputs">
        <input type="range" data-preview-control="threshold" min="0" max="1000" step="1" :value="position"
          :aria-label="t(strict ? 'dialog.strictMinimumPixels' : 'dialog.minimumCells')" :aria-valuetext="number(threshold)"
          :disabled="disabled" @input="slideThreshold" />
        <input :id="id + '-threshold'" class="number-input" type="number" :value="threshold" :min="minimum" :max="maximum"
          step="1" required :disabled="disabled" @input="enterNumber($event, 'threshold')" @change="enterNumber($event, 'threshold', true)" />
      </div>
      <small>{{ t('dialog.recognitionRange', { min: number(minimum), max: number(maximum) }) }} · {{ t('dialog.minimumCellsDetail') }}</small>
    </div>
    <div class="field-stack">
      <label :for="id + '-tolerance'">{{ t('style.colorTolerance') }}</label>
      <div class="recognition-inputs">
        <input v-model.number="tolerance" data-preview-control="tolerance" type="range" min="0" :max="MAX_IMAGE_COLOR_TOLERANCE"
          step="1" :aria-label="t('style.colorTolerance')" :disabled="disabled" />
        <input :id="id + '-tolerance'" class="number-input" type="number" :value="tolerance" min="0" :max="MAX_IMAGE_COLOR_TOLERANCE"
          step="1" required :disabled="disabled" @input="enterNumber($event, 'tolerance')" @change="enterNumber($event, 'tolerance', true)" />
      </div>
      <small>{{ t('dialog.recognitionRange', { min: 0, max: MAX_IMAGE_COLOR_TOLERANCE }) }} · {{ t('dialog.colorToleranceDetail') }}</small>
    </div>
  </div>
</template>

<style scoped>
.recognition-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 10px 24px; min-width: 0; }
.field-stack { min-width: 0; margin: 0; }
.recognition-inputs { display: grid; grid-template-columns: minmax(50px, 1fr) 112px; gap: 10px; align-items: center; }
.recognition-inputs input { min-width: 0; width: 100%; margin: 0; }
input[type="range"] { height: 30px; accent-color: var(--accent); }
small { color: var(--text-muted); line-height: 1.5; }
</style>
