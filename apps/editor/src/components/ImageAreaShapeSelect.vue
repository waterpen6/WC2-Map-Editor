<script setup lang="ts">
import { useI18n } from "@/composables/use-i18n";

defineProps<{ modelValue: boolean; strictSourceRegions?: boolean; terrainOnly?: boolean; allowTerrainOnly?: boolean; disabled?: boolean }>();
const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  "update:strictSourceRegions": [value: boolean];
  "update:terrainOnly": [value: boolean];
}>();
const { t } = useI18n();
function selectMode(event: Event): void {
  const mode = (event.target as HTMLSelectElement).value;
  emit("update:terrainOnly", mode === "terrain");
  emit("update:modelValue", mode === "strict" || mode === "follow");
  emit("update:strictSourceRegions", mode === "strict");
}
</script>

<template>
  <label class="field-stack">
    <span>{{ t(allowTerrainOnly ? 'dialog.areaGeneration' : 'dialog.areaShapeMode') }}</span>
    <select
      class="select-input"
      :value="terrainOnly ? 'terrain' : strictSourceRegions ? 'strict' : modelValue ? 'follow' : 'compact'"
      :disabled="disabled"
      @change="selectMode"
    >
      <option value="strict">{{ t('dialog.strictSourceRegions') }}</option>
      <option value="follow">{{ t('dialog.reuseExistingAreas') }}</option>
      <option value="compact">{{ t('dialog.ignoreExistingAreas') }}</option>
      <option v-if="allowTerrainOnly" value="terrain">{{ t('dialog.terrainOnly') }}</option>
    </select>
    <small>{{ t(terrainOnly ? 'dialog.terrainOnlyDetail' : strictSourceRegions ? 'dialog.strictSourceRegionsDetail' : modelValue ? 'dialog.reuseExistingAreasDetail' : 'dialog.ignoreExistingAreasDetail') }}</small>
  </label>
</template>
