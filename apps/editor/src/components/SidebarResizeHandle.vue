<script setup lang="ts">
const props = defineProps<{
  side: "left" | "right";
  modelValue: number;
  min: number;
  max: number;
  defaultValue: number;
  label: string;
}>();
const emit = defineEmits<{ "update:modelValue": [value: number] }>();
let pointerId: number | null = null;
let originX = 0;
let originWidth = 0;

function clamp(value: number): number {
  return Math.max(props.min, Math.min(props.max, Math.round(value)));
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  pointerId = event.pointerId;
  originX = event.clientX;
  originWidth = props.modelValue;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  event.preventDefault();
}

function onPointerMove(event: PointerEvent): void {
  if (pointerId !== event.pointerId) return;
  const direction = props.side === "left" ? 1 : -1;
  emit("update:modelValue", clamp(originWidth + (event.clientX - originX) * direction));
}

function releasePointer(event: PointerEvent): void {
  if (pointerId === event.pointerId) pointerId = null;
}

function onKeyDown(event: KeyboardEvent): void {
  const direction = props.side === "left" ? 1 : -1;
  if (event.key === "Home") emit("update:modelValue", props.min);
  else if (event.key === "End") emit("update:modelValue", props.max);
  else if (event.key === "ArrowLeft") emit("update:modelValue", clamp(props.modelValue - 12 * direction));
  else if (event.key === "ArrowRight") emit("update:modelValue", clamp(props.modelValue + 12 * direction));
  else return;
  event.preventDefault();
}
</script>

<template>
  <div
    :class="['sidebar-resize-handle', `resize-${side}`]"
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="modelValue"
    @dblclick="emit('update:modelValue', defaultValue)"
    @keydown="onKeyDown"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="releasePointer"
    @pointercancel="releasePointer"
  />
</template>
