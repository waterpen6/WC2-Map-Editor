<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

const props = withDefaults(defineProps<{
  label: string;
  modelValue: number;
  min: number;
  max: number;
  step: number;
  digits?: number;
  editHint: string;
  showInput?: boolean;
  unit?: string;
}>(), {
  digits: 1
});
const emit = defineEmits<{ "update:modelValue": [value: number] }>();
const editing = ref(false);
const draft = ref("");
const editor = ref<HTMLInputElement | null>(null);
const formattedValue = computed(() => props.modelValue.toFixed(props.digits));

function updateFromRange(event: Event): void {
  const value = (event.target as HTMLInputElement).valueAsNumber;
  if (Number.isFinite(value)) emit("update:modelValue", normalize(value));
}

async function beginEditing(): Promise<void> {
  draft.value = String(Number(props.modelValue.toFixed(props.digits)));
  editing.value = true;
  await nextTick();
  editor.value?.focus();
  editor.value?.select();
}

function commit(): void {
  const text = draft.value.trim();
  if (!text) {
    cancel();
    return;
  }
  const value = Number(text);
  if (Number.isFinite(value)) {
    const normalized = normalize(value);
    draft.value = String(normalized);
    emit("update:modelValue", normalized);
  } else draft.value = String(props.modelValue);
  editing.value = false;
}

function updateFromNumber(event: Event): void {
  const input = event.target as HTMLInputElement;
  draft.value = input.value;
  if (input.validity.valid && Number.isFinite(input.valueAsNumber)) {
    emit("update:modelValue", normalize(input.valueAsNumber));
  }
}

function cancel(): void {
  draft.value = String(Number(props.modelValue.toFixed(props.digits)));
  editing.value = false;
}

function normalize(value: number): number {
  const clamped = Math.max(props.min, Math.min(props.max, value));
  const stepped = props.min + Math.round((clamped - props.min) / props.step) * props.step;
  return Number(Math.max(props.min, Math.min(props.max, stepped)).toFixed(props.digits));
}

watch(() => props.modelValue, (value) => {
  if (!editing.value) draft.value = String(Number(value.toFixed(props.digits)));
}, { immediate: true });
</script>

<template>
  <div class="style-range-field editable-style-range-field">
    <span>{{ label }}<template v-if="unit"> ({{ unit }})</template></span>
    <input
      type="range"
      :aria-label="unit ? `${label} (${unit})` : label"
      :min="min"
      :max="max"
      :step="step"
      :value="modelValue"
      @input="updateFromRange"
    />
    <output
      v-if="!editing && !showInput"
      class="editable-style-range-output"
      role="button"
      tabindex="0"
      :title="editHint"
      :aria-label="`${label}: ${formattedValue}. ${editHint}`"
      @click.stop.prevent="beginEditing"
      @keydown.enter.prevent="beginEditing"
      @keydown.space.prevent="beginEditing"
      @keydown.f2.prevent="beginEditing"
    >{{ formattedValue }}</output>
    <input
      v-else
      ref="editor"
      v-model="draft"
      class="style-range-number-input"
      type="number"
      :aria-label="unit ? `${label} (${unit})` : label"
      :min="min"
      :max="max"
      :step="step"
      @focus="editing = true"
      @input="showInput && updateFromNumber($event)"
      @click.stop
      @blur="commit"
      @keydown.enter.prevent="commit"
      @keydown.esc.prevent="cancel"
    />
  </div>
</template>
