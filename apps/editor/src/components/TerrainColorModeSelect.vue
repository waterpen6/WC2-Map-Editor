<script setup lang="ts">
import type { TerrainColorMode } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";

defineProps<{ modelValue: TerrainColorMode; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: TerrainColorMode] }>();
const { t } = useI18n();
</script>

<template>
  <label class="field-stack">
    <span>{{ t('dialog.terrainColorMode') }}</span>
    <select
      class="select-input"
      :value="modelValue"
      :disabled="disabled"
      @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value as TerrainColorMode)"
    >
      <option value="light-land">{{ t('dialog.terrainColorLightLand') }}</option>
      <option value="dark-land">{{ t('dialog.terrainColorDarkLand') }}</option>
      <option value="auto">{{ t('dialog.terrainColorAuto') }}</option>
    </select>
    <small>{{ t('dialog.terrainColorModeHint') }}</small>
  </label>
</template>
