<script setup lang="ts">
import { RotateCcw } from "@lucide/vue";
import { MIN_MAP_OBJECT_SCALE, type MapAnnotation, type MapLabel } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";
import { useRafObjectPatch } from "@/composables/use-raf-patch";
import { readObjectNumber } from "@/services/object-property-input";

type TransformableMapObject = Pick<
  MapLabel | MapAnnotation,
  "scaleX" | "scaleY" | "skewX" | "skewY" | "bend" | "opacity"
>;
type TransformKey = keyof TransformableMapObject;

const props = defineProps<{ value: TransformableMapObject; title: string }>();
const emit = defineEmits<{ patch: [values: Partial<TransformableMapObject>] }>();
const { t } = useI18n();
const patch = useRafObjectPatch<TransformableMapObject>((values) => emit("patch", values), () => props.value);
const defaults = { scaleX: 1, scaleY: 1, skewX: 0, skewY: 0, bend: 0, opacity: 1 } satisfies TransformableMapObject;

function queue(key: TransformKey, event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) patch.queue({ [key]: value });
}
</script>

<template>
  <fieldset class="style-subsection object-transform-controls">
    <legend><span>{{ title }}</span><button class="subsection-reset" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="patch.commit(defaults)"><RotateCcw :size="14" /></button></legend>
    <label class="style-scale-field"><span>{{ t('label.scaleX') }}</span><input class="number-input" type="number" :min="MIN_MAP_OBJECT_SCALE" step="any" :value="props.value.scaleX" @change="queue('scaleX', $event)" /></label>
    <label class="style-scale-field"><span>{{ t('label.scaleY') }}</span><input class="number-input" type="number" :min="MIN_MAP_OBJECT_SCALE" step="any" :value="props.value.scaleY" @change="queue('scaleY', $event)" /></label>
    <label class="style-range-field"><span>{{ t('label.skewX') }}</span><input type="range" min="-60" max="60" step="1" :value="props.value.skewX" @input="queue('skewX', $event)" /><output>{{ props.value.skewX.toFixed(0) }}°</output></label>
    <label class="style-range-field"><span>{{ t('label.skewY') }}</span><input type="range" min="-60" max="60" step="1" :value="props.value.skewY" @input="queue('skewY', $event)" /><output>{{ props.value.skewY.toFixed(0) }}°</output></label>
    <label class="style-range-field"><span>{{ t('label.bend') }}</span><input type="range" min="-1" max="1" step="0.02" :value="props.value.bend" @input="queue('bend', $event)" /><output>{{ props.value.bend.toFixed(2) }}</output></label>
    <label class="style-range-field"><span>{{ t('effects.opacity') }}</span><input type="range" min="0" max="1" step="0.02" :value="props.value.opacity" @input="queue('opacity', $event)" /><output>{{ Math.round(props.value.opacity * 100) }}%</output></label>
  </fieldset>
</template>
