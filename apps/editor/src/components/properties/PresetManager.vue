<script setup lang="ts">
import { Check, Download, Save, Trash2, Upload } from "@lucide/vue";
import { ref, watch } from "vue";
import { useI18n } from "@/composables/use-i18n";

const props = defineProps<{
  presets: readonly { name: string }[];
  defaultName: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  create: [name: string];
  apply: [name: string];
  remove: [name: string];
  import: [file: File];
  export: [name: string | undefined];
}>();
const { t } = useI18n();
const name = ref(props.defaultName);
const selected = ref("");
const fileInput = ref<HTMLInputElement | null>(null);

watch(() => props.presets, (presets) => {
  if (!presets.some((preset) => preset.name === selected.value)) selected.value = presets.at(-1)?.name ?? "";
}, { immediate: true });

function create(): void {
  const value = name.value.trim() || props.defaultName;
  emit("create", value);
  selected.value = value;
}

function importFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) emit("import", file);
}
</script>

<template>
  <div class="preset-manager">
    <div class="preset-heading">{{ t('preset.library') }}</div>
    <div class="preset-create-row">
      <input v-model.trim="name" class="text-input" maxlength="120" :placeholder="t('preset.name')" :aria-label="t('preset.name')" @keydown.enter.prevent="create" />
      <button class="icon-button" type="button" :disabled="disabled" :title="t('preset.create')" :aria-label="t('preset.create')" @click="create"><Save :size="16" /></button>
    </div>
    <div class="preset-select-row">
      <select v-model="selected" class="select-input" :aria-label="t('preset.saved')" :disabled="presets.length === 0">
        <option value="" disabled>{{ t('preset.saved') }}</option>
        <option v-for="preset in presets" :key="preset.name" :value="preset.name">{{ preset.name }}</option>
      </select>
      <button class="icon-button" type="button" :disabled="disabled || !selected" :title="t('preset.apply')" :aria-label="t('preset.apply')" @click="emit('apply', selected)"><Check :size="16" /></button>
      <button class="icon-button danger" type="button" :disabled="!selected" :title="t('preset.delete')" :aria-label="t('preset.delete')" @click="emit('remove', selected)"><Trash2 :size="15" /></button>
    </div>
    <div class="preset-file-actions">
      <input ref="fileInput" class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
      <button class="secondary-button compact-command" type="button" :disabled="disabled" @click="fileInput?.click()"><Upload :size="15" />{{ t('preset.import') }}</button>
      <button class="secondary-button compact-command" type="button" :disabled="disabled" @click="emit('export', selected || undefined)"><Download :size="15" />{{ t('preset.export') }}</button>
    </div>
  </div>
</template>
