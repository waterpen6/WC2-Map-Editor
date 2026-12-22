<script setup lang="ts">
import { Palette, RotateCcw, SlidersHorizontal } from "@lucide/vue";
import { computed } from "vue";
import {
  DEFAULT_MAP_STYLE,
  createMapStylePreset,
  parseMapStylePreset,
  type MapStyle,
  type MapStylePreset
} from "@wc2/domain";
import { saveBlob } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";
import { usePresetLibrary } from "@/composables/use-preset-library";
import { useRafObjectPatch } from "@/composables/use-raf-patch";
import { useEditorStore } from "@/stores/editor";
import ImportRefinementProperties from "@/components/properties/ImportRefinementProperties.vue";
import BoundaryStyleProperties from "@/components/properties/BoundaryStyleProperties.vue";
import PresetManager from "@/components/properties/PresetManager.vue";
import { GLOBAL_COLOR_KEYS, defaultStyleValues } from "@/components/properties/style-groups";

const store = useEditorStore();
const { t } = useI18n();
const stylePatch = useRafObjectPatch<MapStyle>((values) => store.patchMapStyle(values), () => store.activeMap);
const presetLibrary = usePresetLibrary<MapStylePreset>("wc2-map-editor.style-presets.v1", parseMapStylePreset);
const stylePresets = presetLibrary.presets;
const fields = computed<Array<{ key: keyof MapStyle; label: string }>>(() => [
  { key: "oceanColor", label: t("style.ocean") },
  { key: "landColor", label: t("style.defaultLand") },
  { key: "selectedColor", label: t("style.selection") },
  { key: "blockedColor", label: t("style.blocked") },
  { key: "labelColor", label: t("style.defaultText") },
  { key: "labelStrokeColor", label: t("style.textStroke") }
]);

function patchColor(key: keyof MapStyle, event: Event): void {
  stylePatch.queue({ [key]: (event.target as HTMLInputElement).value,
    ...(key === 'landColor' ? { landTextureFollowsColor: true } : {}),
    ...(key === 'oceanColor' ? { oceanTextureFollowsColor: true } : {}) });
}

function commitColor(key: keyof MapStyle, event: Event): void {
  patchColor(key, event);
  stylePatch.flush();
}

function applyStyle(style: MapStyle): void {
  stylePatch.commit({ landTextureFollowsColor: false, oceanTextureFollowsColor: false, ...style });
}

function createPreset(name: string): void {
  stylePatch.flush();
  presetLibrary.save(createMapStylePreset(name, store.activeMap.style));
  store.status = t("status.presetCreated", { name });
}

function applyPreset(name: string): void {
  const preset = presetLibrary.find(name);
  if (!preset) return;
  applyStyle(preset.style);
  store.status = t("status.presetApplied", { name });
}

async function importPreset(file: File): Promise<void> {
  const targetMap = store.activeMap;
  if (file.size > 256 * 1024) {
    store.status = t("error.stylePresetTooLarge");
    return;
  }
  try {
    const preset = parseMapStylePreset(JSON.parse(await file.text()) as unknown);
    if (store.activeMap !== targetMap) {
      store.status = t("error.importTargetChanged");
      return;
    }
    presetLibrary.save(preset);
    applyStyle(preset.style);
    store.status = t("status.presetImported", { name: preset.name });
  } catch {
    store.status = t("error.stylePresetInvalid");
  }
}

async function exportPreset(name?: string): Promise<void> {
  stylePatch.flush();
  const preset = name ? presetLibrary.find(name) : undefined;
  const output = preset ?? createMapStylePreset(store.activeMap.name, store.activeMap.style);
  await saveBlob(
    new Blob([`${JSON.stringify(output, null, 2)}\n`], { type: "application/json" }),
    `${output.name.replace(/[\\/:*?"<>|]+/g, "-")}-style.json`,
    t("preset.styleFile"),
    ["json"]
  );
  store.status = t("status.presetExported", { name: output.name });
}

function removePreset(name: string): void {
  presetLibrary.remove(name);
  store.status = t("status.presetDeleted", { name });
}
</script>

<template>
  <div class="property-scroll">
    <section class="property-section">
      <header class="section-header">
        <div class="section-title"><SlidersHorizontal :size="16" />{{ t('preset.stylePanel') }}</div>
        <button class="icon-button" type="button" :title="t('preset.resetPanel')" :aria-label="t('preset.resetPanel')" @click="applyStyle({ ...DEFAULT_MAP_STYLE })"><RotateCcw :size="16" /></button>
      </header>
      <PresetManager
        :presets="stylePresets"
        :default-name="`${store.activeMap.name} ${t('properties.style')}`"
        @create="createPreset"
        @apply="applyPreset"
        @remove="removePreset"
        @import="importPreset"
        @export="exportPreset"
      />
    </section>
    <ImportRefinementProperties />
    <section class="property-section">
      <header class="section-header">
        <div class="section-title"><Palette :size="16" />{{ t('style.globalColors') }}</div>
        <button class="icon-button" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(GLOBAL_COLOR_KEYS))"><RotateCcw :size="16" /></button>
      </header>
      <div class="style-color-grid">
        <label v-for="field in fields" :key="field.key" class="style-color-field">
          <span>{{ field.label }}</span>
          <input type="color" :value="store.activeMap.style[field.key]" @input="patchColor(field.key, $event)" @change="commitColor(field.key, $event)" />
          <code>{{ store.activeMap.style[field.key] }}</code>
        </label>
      </div>
    </section>
    <BoundaryStyleProperties />
    <section class="property-section">
      <header class="section-header">
        <div class="section-title">{{ t('style.mapRules') }}</div>
        <button class="icon-button" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="store.setWrapX(true)"><RotateCcw :size="16" /></button>
      </header>
      <label class="checkbox-row rule-toggle">
        <input type="checkbox" :checked="store.activeMap.wrapX" @change="store.setWrapX(($event.target as HTMLInputElement).checked)" />
        {{ t('style.wrapX') }}
      </label>
    </section>
  </div>
</template>
