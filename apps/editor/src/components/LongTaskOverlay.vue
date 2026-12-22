<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { X } from "@lucide/vue";
import { resolveMessage, message } from "@wc2/i18n";
import loadingLogoUrl from "@/assets/loading-logo.png";
import { useI18n } from "@/composables/use-i18n";
import { useLongTaskStore } from "@/stores/long-task";

const longTasks = useLongTaskStore();
const { activeTask } = storeToRefs(longTasks);
const { locale, t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const title = computed(() => activeTask.value
  ? t("operation.running", { name: resolveMessage(activeTask.value.label) })
  : "");
const detail = computed(() => {
  locale.value;
  return activeTask.value ? resolveMessage(activeTask.value.detail) : "";
});
const percent = computed(() => {
  const value = activeTask.value?.percent;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : null;
});

function cancel(): void {
  longTasks.cancel(message("operation.canceling"));
}

function handleCancel(event: Event): void {
  event.preventDefault();
  if (activeTask.value?.cancellable) cancel();
}

watch(activeTask, async (task) => {
  if (!task) return;
  await nextTick();
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}, { immediate: true });
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      v-if="activeTask"
      class="long-task-backdrop"
      aria-busy="true"
      aria-live="polite"
      aria-atomic="true"
      aria-labelledby="long-task-title"
      aria-describedby="long-task-detail"
      @cancel="handleCancel"
    >
      <section
        class="long-task-dialog"
      >
        <div
          class="long-task-logo"
          :style="{ '--long-task-logo-image': `url(${loadingLogoUrl})` }"
          aria-hidden="true"
        >
          <img :src="loadingLogoUrl" alt="" width="104" height="48" draggable="false" />
        </div>
        <div class="long-task-copy">
          <strong id="long-task-title">{{ title }}</strong>
          <span id="long-task-detail">{{ detail }}</span>
        </div>
        <div class="long-task-progress">
          <div
            class="long-task-meter"
            role="progressbar"
            :aria-label="t('operation.progress')"
            aria-describedby="long-task-detail"
            :aria-valuenow="percent ?? undefined"
            :aria-valuemin="0"
            :aria-valuemax="100"
          >
            <span
              :class="['long-task-meter-fill', { indeterminate: percent === null }]"
              :style="percent === null ? undefined : { width: `${percent}%` }"
            />
          </div>
          <output>{{ percent === null ? t('operation.processing') : `${Math.round(percent)}%` }}</output>
        </div>
        <button
          v-if="activeTask.cancellable"
          class="command-button long-task-cancel"
          type="button"
          @click="cancel"
        ><X :size="16" />{{ t('operation.cancel') }}</button>
      </section>
    </dialog>
  </Teleport>
</template>
