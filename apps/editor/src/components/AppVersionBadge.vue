<script setup lang="ts">
defineProps<{ version: string }>();
</script>

<template>
  <span class="app-version-badge">{{ version }}</span>
</template>

<style scoped>
.app-version-badge {
  -webkit-app-region: no-drag;
  gap: 5px;
  cursor: default;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  min-height: 26px;
  padding: 3px 8px;
  border: 1px solid var(--accent-border);
  border-radius: 4px;
  color: var(--accent-text);
  background: var(--bg-accent-icon);
  font-size: 13px;
  font-weight: 750;
  line-height: 18px;
  letter-spacing: 0;
  white-space: nowrap;
}
</style>
