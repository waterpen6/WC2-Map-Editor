<script setup lang="ts">
import { RotateCcw, SlidersHorizontal } from "@lucide/vue";
import { computed, onBeforeUnmount } from "vue";
import {
  DEFAULT_AREA_EFFECTS,
  createAreaEffectPreset,
  parseAreaEffectPreset,
  type AreaEffectScope,
  type AreaEffectPreset,
  type AreaEffects
} from "@wc2/domain";
import { saveBlob } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";
import { usePresetLibrary } from "@/composables/use-preset-library";
import { useEditorStore } from "@/stores/editor";
import PresetManager from "@/components/properties/PresetManager.vue";

interface EffectField {
  key: keyof AreaEffects;
  label: string;
  min: number;
  max: number;
  step: number;
}

interface EffectGroup {
  label: string;
  fields: EffectField[];
}

const store = useEditorStore();
const { t } = useI18n();
const presetLibrary = usePresetLibrary<AreaEffectPreset>("wc2-map-editor.effect-presets.v1", parseAreaEffectPreset);
const effectPresets = presetLibrary.presets;
const current = computed(() => {
  store.effectsRevision;
  store.effectPreviewRevision;
  const area = store.activeMap.areas[store.effectTargetIds[0] ?? -1];
  if (!area) return null;
  const effects = { ...area.effects };
  const preview = store.areaEffectPreview;
  if (preview?.mapUid === store.activeMap.uid && preview.targetAreaIds.has(area.id)) {
    effects[preview.key] = preview.value;
  }
  return { ...area, effects };
});
const scopes = computed<Array<{ value: AreaEffectScope; label: string }>>(() => [
  { value: "selection", label: t("effects.scopeSelection") },
  { value: "global", label: t("effects.scopeGlobal") },
  { value: "land", label: t("effects.scopeLand") },
  { value: "sea", label: t("effects.scopeSea") }
]);
const groups = computed<EffectGroup[]>(() => [
  { label: t("effects.basic"), fields: [
    field("opacity", "effects.opacity", 0, 1, 0.01),
    field("contrast", "effects.contrast", 0.25, 3, 0.05),
    field("exposure", "effects.exposure", -3, 3, 0.05)
  ] },
  { label: t("effects.detail"), fields: [
    field("gaussianBlur", "effects.gaussianBlur", 0, 24, 0.5),
    field("sharpen", "effects.sharpen", 0, 2, 0.05),
    field("noise", "effects.noise", 0, 1, 0.02),
    field("dustAndScratches", "effects.dustAndScratches", 0, 1, 0.02)
  ] },
  { label: t("effects.artistic"), fields: [
    field("emboss", "effects.emboss", 0, 1, 0.02),
    field("pointillize", "effects.pointillize", 0, 1, 0.02),
    field("highPass", "effects.highPass", 0, 1, 0.02),
    field("stylize", "effects.stylize", 0, 1, 0.02)
  ] },
  { label: t("effects.distortion"), fields: [
    field("extrude", "effects.extrude", 0, 1, 0.02),
    field("wave", "effects.wave", 0, 1, 0.02),
    field("ripple", "effects.ripple", 0, 1, 0.02),
    field("squeeze", "effects.squeeze", -1, 1, 0.02),
    field("distort", "effects.distort", 0, 1, 0.02),
    field("stretch", "effects.stretch", -1, 1, 0.02)
  ] }
]);

function field(key: keyof AreaEffects, labelKey: Parameters<typeof t>[0], min: number, max: number, step: number): EffectField {
  return { key, label: t(labelKey), min, max, step };
}

function inputValue(event: Event): number {
  return Number.parseFloat((event.target as HTMLInputElement).value);
}

function commitPreview(): void {
  store.commitAreaEffectPreview();
}

function selectScope(scope: AreaEffectScope): void {
  commitPreview();
  store.effectScope = scope;
}

async function exportPreset(name?: string): Promise<void> {
  if (!current.value) return;
  const preset = (name ? presetLibrary.find(name) : undefined)
    ?? createAreaEffectPreset(current.value.name, current.value.effects);
  const blob = new Blob([`${JSON.stringify(preset, null, 2)}\n`], { type: "application/json" });
  await saveBlob(blob, `${current.value.name.replace(/[\\/:*?"<>|]+/g, "-")}-effects.json`, t("effects.presetFile"), ["json"]);
  store.status = t("status.effectPresetExported");
}

async function importPreset(file: File): Promise<void> {
  if (!file || file.size > 256 * 1024) {
    if (file) store.status = t("error.effectPresetTooLarge");
    return;
  }
  try {
    const preset = parseAreaEffectPreset(JSON.parse(await file.text()) as unknown);
    presetLibrary.save(preset);
    store.applyAreaEffects(preset.effects);
    store.status = t("status.effectPresetImported", { name: preset.name });
  } catch {
    store.status = t("error.effectPresetInvalid");
  }
}

function createPreset(name: string): void {
  if (!current.value) return;
  presetLibrary.save(createAreaEffectPreset(name, current.value.effects));
  store.status = t("status.presetCreated", { name });
}

function applyPreset(name: string): void {
  const preset = presetLibrary.find(name);
  if (!preset) return;
  store.applyAreaEffects(preset.effects);
  store.status = t("status.presetApplied", { name });
}

function removePreset(name: string): void {
  presetLibrary.remove(name);
  store.status = t("status.presetDeleted", { name });
}

function resetGroup(group: EffectGroup): void {
  store.patchAreaEffects(Object.fromEntries(
    group.fields.map((item) => [item.key, DEFAULT_AREA_EFFECTS[item.key]])
  ) as Partial<AreaEffects>);
}

onBeforeUnmount(commitPreview);
</script>

<template>
  <div class="property-scroll">
    <section class="property-section">
      <header class="section-header">
        <div class="section-title"><SlidersHorizontal :size="16" />{{ t('effects.areaEffects') }}</div>
        <button class="icon-button" type="button" :disabled="!current" :title="t('preset.resetPanel')" :aria-label="t('preset.resetPanel')" @click="store.applyAreaEffects({ ...DEFAULT_AREA_EFFECTS })"><RotateCcw :size="16" /></button>
      </header>
      <PresetManager
        :presets="effectPresets"
        :default-name="current?.name ?? t('effects.areaEffects')"
        :disabled="!current"
        @create="createPreset"
        @apply="applyPreset"
        @remove="removePreset"
        @import="importPreset"
        @export="exportPreset"
      />
      <div class="effect-scope-block">
        <span class="field-label">{{ t('effects.scope') }}</span>
        <div class="effect-scope-control" role="group" :aria-label="t('effects.scope')">
          <button
            v-for="scope in scopes"
            :key="scope.value"
            type="button"
            :class="{ active: store.effectScope === scope.value }"
            :aria-pressed="store.effectScope === scope.value"
            @click="selectScope(scope.value)"
          >{{ scope.label }}</button>
        </div>
        <span class="effect-target-count">{{ t('effects.targetCount', { count: store.effectTargetIds.length }) }}</span>
      </div>
      <div v-if="current" class="effect-groups">
        <fieldset v-for="group in groups" :key="group.label" class="effect-group">
          <legend><span>{{ group.label }}</span><button class="subsection-reset" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="resetGroup(group)"><RotateCcw :size="14" /></button></legend>
          <label v-for="item in group.fields" :key="item.key" class="effect-control">
            <span>{{ item.label }}</span>
            <input
              type="range"
              :min="item.min"
              :max="item.max"
              :step="item.step"
              :value="current.effects[item.key]"
              @input="store.previewAreaEffect(item.key, inputValue($event))"
              @change="commitPreview"
            />
            <output>{{ current.effects[item.key].toFixed(item.step < 0.1 ? 2 : 1) }}</output>
          </label>
        </fieldset>
      </div>
      <div v-else class="empty-state">{{ t('area.noneSelected') }}</div>
    </section>
  </div>
</template>
