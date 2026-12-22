<script setup lang="ts">
import AreaProperties from "@/components/properties/AreaProperties.vue";
import AreaEffectsProperties from "@/components/properties/AreaEffectsProperties.vue";
import AnnotationProperties from "@/components/properties/AnnotationProperties.vue";
import LabelProperties from "@/components/properties/LabelProperties.vue";
import TopologyProperties from "@/components/properties/TopologyProperties.vue";
import StyleProperties from "@/components/properties/StyleProperties.vue";
import { useI18n } from "@/composables/use-i18n";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();

function tabTitle(label: string, id: ShortcutCommandId): string {
  const binding = formatShortcut(shortcutBindings.value[id]);
  return binding ? t("shortcut.withBinding", { description: label, binding }) : label;
}
</script>

<template>
  <aside class="sidebar sidebar-right" :aria-label="t('properties.monitor')">
    <nav class="property-tabs" :aria-label="t('properties.views')">
      <button type="button" :title="tabTitle(t('properties.area'), 'properties.area')" :class="{ active: store.propertyTab === 'area' }" @click="store.propertyTab = 'area'">{{ t('properties.area') }}</button>
      <button type="button" :title="tabTitle(t('properties.effects'), 'properties.effects')" :class="{ active: store.propertyTab === 'effects' }" @click="store.propertyTab = 'effects'">{{ t('properties.effects') }}</button>
      <button type="button" :title="tabTitle(t('properties.text'), 'properties.labels')" :class="{ active: store.propertyTab === 'labels' }" @click="store.propertyTab = 'labels'">{{ t('properties.text') }}</button>
      <button type="button" :title="tabTitle(t('properties.annotations'), 'properties.annotations')" :class="{ active: store.propertyTab === 'annotations' }" @click="store.propertyTab = 'annotations'">{{ t('properties.annotations') }}</button>
      <button type="button" :title="tabTitle(t('properties.topology'), 'properties.topology')" :class="{ active: store.propertyTab === 'topology' }" @click="store.propertyTab = 'topology'">{{ t('properties.topology') }}</button>
      <button type="button" :title="tabTitle(t('properties.style'), 'properties.style')" :class="{ active: store.propertyTab === 'style' }" @click="store.propertyTab = 'style'">{{ t('properties.style') }}</button>
    </nav>
    <AreaProperties v-if="store.propertyTab === 'area'" />
    <AreaEffectsProperties v-else-if="store.propertyTab === 'effects'" />
    <LabelProperties v-else-if="store.propertyTab === 'labels'" />
    <AnnotationProperties v-else-if="store.propertyTab === 'annotations'" />
    <TopologyProperties v-else-if="store.propertyTab === 'topology'" />
    <StyleProperties v-else />
  </aside>
</template>
