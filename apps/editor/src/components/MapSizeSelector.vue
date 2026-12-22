<script setup lang="ts">
import { useId } from "vue";
import { MAP_SIZE_PRESETS, type MapSizePresetId } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";

withDefaults(defineProps<{
  modelValue: MapSizePresetId | null;
  disabled?: boolean;
  legend?: string;
  showTarget?: boolean;
  compact?: boolean;
  width?: number;
  height?: number;
}>(), {
  disabled: false,
  showTarget: true
});

defineEmits<{
  "update:modelValue": [value: MapSizePresetId];
  "update:width": [value: number];
  "update:height": [value: number];
}>();
const groupName = `map-size-${useId()}`;
const { t, number } = useI18n();
</script>

<template>
  <fieldset class="map-size-selector" :disabled="disabled">
    <legend>{{ legend ?? t('mapSize.legend') }}</legend>
    <select v-if="compact" class="select-input" :aria-label="legend ?? t('mapSize.legend')" :value="modelValue ?? ''"
      @change="$emit('update:modelValue', ($event.target as HTMLSelectElement).value as MapSizePresetId)">
      <option v-for="preset in MAP_SIZE_PRESETS" :key="preset.id" :value="preset.id">
        {{ preset.label }} · {{ preset.id === 'custom' ? t('mapSize.userDefined') : `${preset.width} × ${preset.height}` }}
      </option>
    </select>
    <div v-else class="map-size-options">
      <label
        v-for="preset in MAP_SIZE_PRESETS"
        :key="preset.id"
        :class="['map-size-option', { active: modelValue === preset.id }]"
      >
        <input
          class="visually-hidden"
          type="radio"
          :name="groupName"
          :value="preset.id"
          :checked="modelValue === preset.id"
          @change="$emit('update:modelValue', preset.id)"
        />
        <span class="map-size-content">
          <span class="map-size-title"><strong>{{ preset.label }}</strong><small>{{ preset.description }}</small></span>
          <span class="map-size-dimensions">{{ preset.id === 'custom' ? t('mapSize.userDefined') : `${preset.width} × ${preset.height}` }}</span>
          <span v-if="showTarget && preset.id !== 'custom'" class="map-size-areas">{{ t('mapSize.smartTarget', { count: number(preset.targetAreaCount) }) }}</span>
        </span>
      </label>
    </div>
    <div v-if="modelValue === 'custom' && width !== undefined && height !== undefined" class="dialog-fields custom-map-dimensions">
      <label class="field-stack"><span>{{ t('common.width') }}</span>
        <input :value="width" type="number" class="number-input" min="1" step="1" required
          @input="$emit('update:width', ($event.target as HTMLInputElement).valueAsNumber)" />
      </label>
      <label class="field-stack"><span>{{ t('common.height') }}</span>
        <input :value="height" type="number" class="number-input" min="1" step="1" required
          @input="$emit('update:height', ($event.target as HTMLInputElement).valueAsNumber)" />
      </label>
    </div>
  </fieldset>
</template>
