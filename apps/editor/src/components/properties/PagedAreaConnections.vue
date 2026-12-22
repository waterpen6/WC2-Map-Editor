<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/composables/use-i18n";

const props = defineProps<{ ids: readonly number[] }>();
const { t } = useI18n();
const pageSize = 20;
const query = ref("");
const page = ref(1);
const matches = computed(() => {
  const value = query.value.trim();
  return value ? props.ids.filter(id => String(id).includes(value)) : props.ids;
});
const pageCount = computed(() => Math.max(1, Math.ceil(matches.value.length / pageSize)));
const currentPage = computed(() => Math.min(page.value, pageCount.value));
const visibleIds = computed(() => matches.value.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize));
watch(query, () => { page.value = 1; }, { flush: "sync" });
watch(pageCount, count => { page.value = Math.min(page.value, count); }, { flush: "sync" });
</script>

<template>
  <div class="paged-connections">
    <label v-if="ids.length > pageSize || query" class="field-stack">
      <span>{{ t('topology.findConnection') }}</span>
      <input v-model="query" class="text-input" type="search" inputmode="numeric" :placeholder="t('area.areaId')" />
    </label>
    <div class="paged-connections__navigation">
      <span>{{ t('topology.connectionCount', { count: ids.length }) }}</span>
      <nav v-if="pageCount > 1" :aria-label="t('topology.connectionPages')">
        <button class="command-button" type="button" :disabled="currentPage === 1"
          :aria-label="t('topology.previousConnections')" @click="page = currentPage - 1">‹</button>
        <span aria-live="polite">{{ currentPage }} / {{ pageCount }}</span>
        <button class="command-button" type="button" :disabled="currentPage === pageCount"
          :aria-label="t('topology.nextConnections')" @click="page = currentPage + 1">›</button>
      </nav>
    </div>
    <p v-if="!matches.length" class="empty-compact">{{ t('topology.noConnectionMatch') }}</p>
    <slot :ids="visibleIds" />
  </div>
</template>

<style scoped>
.paged-connections { display: grid; gap: 8px; min-width: 0; }
.paged-connections__navigation { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-muted); font-size: 12px; }
.paged-connections__navigation nav { display: flex; align-items: center; gap: 8px; }
.paged-connections__navigation button { min-width: 30px; justify-content: center; }
</style>
