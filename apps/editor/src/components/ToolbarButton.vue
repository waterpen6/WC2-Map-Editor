<script setup lang="ts">
import { onBeforeUnmount, ref, useId } from "vue";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  label: string;
  description?: string | undefined;
  disabled?: boolean | undefined;
}>();

const anchor = ref<HTMLElement | null>(null);
const tooltip = ref<HTMLElement | null>(null);
const descriptionId = useId();
const visible = ref(false);
const position = ref({ left: -9999, top: -9999 });
let showTimer: number | null = null;

function positionTooltip(): void {
  if (!anchor.value || !tooltip.value) return;
  const anchorRect = anchor.value.getBoundingClientRect();
  const tooltipRect = tooltip.value.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  const centeredLeft = anchorRect.left + (anchorRect.width - tooltipRect.width) / 2;
  const maxLeft = Math.max(margin, window.innerWidth - tooltipRect.width - margin);
  const left = Math.min(Math.max(centeredLeft, margin), maxLeft);
  const below = anchorRect.bottom + gap;
  const top = below + tooltipRect.height <= window.innerHeight - margin
    ? below
    : anchorRect.top - tooltipRect.height - gap;
  position.value = { left: Math.round(left), top: Math.round(Math.max(margin, top)) };
}

function showTooltip(): void {
  if (showTimer !== null) window.clearTimeout(showTimer);
  showTimer = null;
  positionTooltip();
  visible.value = true;
}

function queueTooltip(): void {
  if (showTimer !== null) window.clearTimeout(showTimer);
  showTimer = window.setTimeout(showTooltip, 260);
}

function hideTooltip(): void {
  if (showTimer !== null) window.clearTimeout(showTimer);
  showTimer = null;
  visible.value = false;
}

onBeforeUnmount(hideTooltip);
</script>

<template>
  <span
    ref="anchor"
    class="toolbar-tooltip-anchor"
    @mouseenter="queueTooltip"
    @mouseleave="hideTooltip"
    @focusin="showTooltip"
    @focusout="hideTooltip"
    @keydown.esc="hideTooltip"
  >
    <button v-bind="$attrs" type="button" :aria-label="label" :aria-describedby="description ? descriptionId : undefined" :disabled="disabled">
      <slot />
    </button>
    <span v-if="description" :id="descriptionId" class="toolbar-tooltip-description">{{ description }}</span>
  </span>
  <Teleport to="body">
    <div
      ref="tooltip"
      class="toolbar-tooltip"
      :class="{ 'is-visible': visible }"
      :style="{ left: `${position.left}px`, top: `${position.top}px` }"
      role="tooltip"
      aria-hidden="true"
    >
      <strong>{{ label }}</strong>
      <span v-if="description">{{ description }}</span>
    </div>
  </Teleport>
</template>
