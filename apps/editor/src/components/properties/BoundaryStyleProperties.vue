<script setup lang="ts">
import type { BoundaryLineStyle, CoastEffectMode, CoastGlowPlacement, MapStyle } from "@wc2/domain";
import { RotateCcw, Waves } from "@lucide/vue";
import EditableStyleRange from "@/components/properties/EditableStyleRange.vue";
import { useI18n } from "@/composables/use-i18n";
import { useRafObjectPatch } from "@/composables/use-raf-patch";
import { useEditorStore } from "@/stores/editor";
import {
  COASTLINE_KEYS,
  COAST_EFFECT_KEYS,
  LAND_BOUNDARY_KEYS,
  SEA_BOUNDARY_KEYS,
  defaultStyleValues
} from "@/components/properties/style-groups";

const store = useEditorStore();
const { t } = useI18n();
const stylePatch = useRafObjectPatch<MapStyle>((values) => store.patchMapStyle(values), () => store.activeMap);
const internalBoundaryGroups = [
  {
    id: "land",
    labelKey: "style.landBoundary",
    keys: LAND_BOUNDARY_KEYS,
    colorKey: "borderColor",
    widthKey: "borderWidth",
    lineStyleKey: "borderLineStyle",
    dashLengthKey: "internalDashLength",
    dashGapKey: "internalDashGap"
  },
  {
    id: "sea",
    labelKey: "style.seaBoundary",
    keys: SEA_BOUNDARY_KEYS,
    colorKey: "seaBorderColor",
    widthKey: "seaBorderWidth",
    lineStyleKey: "seaBorderLineStyle",
    dashLengthKey: "seaInternalDashLength",
    dashGapKey: "seaInternalDashGap"
  }
] as const;

function patchColor(key: keyof MapStyle, event: Event): void {
  stylePatch.queue({ [key]: (event.target as HTMLInputElement).value });
}

function patchNumber(key: keyof MapStyle, event: Event): void {
  stylePatch.queue({ [key]: Number.parseFloat((event.target as HTMLInputElement).value) });
}

function patchNumberValue(key: keyof MapStyle, value: number): void {
  stylePatch.queue({ [key]: value });
}

function patchBoolean(key: keyof MapStyle, event: Event): void {
  store.patchMapStyle({ [key]: (event.target as HTMLInputElement).checked });
}

function patchLineStyle(
  key: "borderLineStyle" | "seaBorderLineStyle" | "coastLineStyle",
  value: BoundaryLineStyle
): void {
  store.patchMapStyle({ [key]: value });
}

function patchGlowPlacement(value: CoastGlowPlacement): void {
  store.patchMapStyle({ coastGlowPlacement: value });
}

function patchEffectMode(value: CoastEffectMode): void {
  store.patchMapStyle({ coastEffectMode: value });
}
</script>

<template>
  <section class="property-section boundary-style-section">
    <header class="section-header">
      <div class="section-title"><Waves :size="16" />{{ t('style.boundaryLines') }}</div>
    </header>

    <fieldset v-for="group in internalBoundaryGroups" :key="group.id" class="style-subsection">
      <legend><span>{{ t(group.labelKey) }}</span><button class="subsection-reset" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(group.keys))"><RotateCcw :size="14" /></button></legend>
      <label class="style-compact-field">
        <span>{{ t('style.color') }}</span>
        <input type="color" :value="store.activeMap.style[group.colorKey]" @input="patchColor(group.colorKey, $event)" />
        <code>{{ store.activeMap.style[group.colorKey] }}</code>
      </label>
      <EditableStyleRange :key="`${store.activeMap.uid}:${group.widthKey}`" :label="t('style.width')" :model-value="store.activeMap.style[group.widthKey]"
        :min="0.1" :max="20" :step="0.1" :digits="1" show-input unit="px"
        :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue(group.widthKey, $event)" />
      <div class="style-mode-field">
        <span>{{ t('style.lineType') }}</span>
        <div class="style-mode-control" role="group" :aria-label="t('style.lineType')">
          <button v-for="value in (['solid', 'dashed'] as const)" :key="value" type="button" :class="{ active: store.activeMap.style[group.lineStyleKey] === value }" :aria-pressed="store.activeMap.style[group.lineStyleKey] === value" @click="patchLineStyle(group.lineStyleKey, value)">{{ t(`style.${value}`) }}</button>
        </div>
      </div>
      <div v-if="store.activeMap.style[group.lineStyleKey] === 'dashed'" class="two-column-fields style-number-fields">
        <label>{{ t('style.dashLength') }}<input class="number-input" type="number" min="1" max="40" step="1" :value="store.activeMap.style[group.dashLengthKey]" @input="patchNumber(group.dashLengthKey, $event)" /></label>
        <label>{{ t('style.dashGap') }}<input class="number-input" type="number" min="1" max="40" step="1" :value="store.activeMap.style[group.dashGapKey]" @input="patchNumber(group.dashGapKey, $event)" /></label>
      </div>
    </fieldset>

    <fieldset class="style-subsection">
      <legend><span>{{ t('style.coastline') }}</span><button class="subsection-reset" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(COASTLINE_KEYS))"><RotateCcw :size="14" /></button></legend>
      <label class="style-compact-field">
        <span>{{ t('style.color') }}</span>
        <input type="color" :value="store.activeMap.style.coastColor" @input="patchColor('coastColor', $event)" />
        <code>{{ store.activeMap.style.coastColor }}</code>
      </label>
      <EditableStyleRange :key="`${store.activeMap.uid}:coastWidth`" :label="t('style.width')" :model-value="store.activeMap.style.coastWidth"
        :min="0.1" :max="40" :step="0.1" :digits="1" show-input unit="px"
        :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastWidth', $event)" />
      <div class="style-mode-field">
        <span>{{ t('style.lineType') }}</span>
        <div class="style-mode-control" role="group" :aria-label="t('style.lineType')">
          <button v-for="value in (['solid', 'dashed'] as const)" :key="value" type="button" :class="{ active: store.activeMap.style.coastLineStyle === value }" :aria-pressed="store.activeMap.style.coastLineStyle === value" @click="patchLineStyle('coastLineStyle', value)">{{ t(`style.${value}`) }}</button>
        </div>
      </div>
    </fieldset>

    <fieldset class="style-subsection effect-toggle-group">
      <legend><span>{{ t('style.coastEffects') }}</span><button class="subsection-reset" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(COAST_EFFECT_KEYS))"><RotateCcw :size="14" /></button></legend>
      <div class="style-mode-field">
        <span>{{ t('style.effectMode') }}</span>
        <div class="style-mode-control" role="group" :aria-label="t('style.effectMode')">
          <button v-for="value in (['solid', 'gradient'] as const)" :key="value" type="button" :class="{ active: store.activeMap.style.coastEffectMode === value }" :aria-pressed="store.activeMap.style.coastEffectMode === value" @click="patchEffectMode(value)">{{ t(`style.${value}Effect`) }}</button>
        </div>
      </div>
      <label class="checkbox-row"><input type="checkbox" :checked="store.activeMap.style.coastGlowEnabled" @change="patchBoolean('coastGlowEnabled', $event)" />{{ t('style.glow') }}</label>
      <div v-if="store.activeMap.style.coastGlowEnabled" class="style-effect-fields">
        <label class="style-compact-field"><span>{{ t('style.color') }}</span><input type="color" :value="store.activeMap.style.coastGlowColor" @input="patchColor('coastGlowColor', $event)" /><code>{{ store.activeMap.style.coastGlowColor }}</code></label>
        <div class="style-mode-field">
          <span>{{ t('style.glowPlacement') }}</span>
          <div class="style-mode-control" role="group" :aria-label="t('style.glowPlacement')">
            <button v-for="value in (['inner', 'outer'] as const)" :key="value" type="button" :class="{ active: store.activeMap.style.coastGlowPlacement === value }" :aria-pressed="store.activeMap.style.coastGlowPlacement === value" @click="patchGlowPlacement(value)">{{ t(`style.${value}Glow`) }}</button>
          </div>
        </div>
        <EditableStyleRange :label="t('style.effectRange')" :model-value="store.activeMap.style.coastGlowWidth" :min="0" :max="100" :step="0.5" :digits="1" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastGlowWidth', $event)" />
        <EditableStyleRange :label="t('style.effectDistance')" :model-value="store.activeMap.style.coastGlowOffset" :min="0" :max="100" :step="0.5" :digits="1" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastGlowOffset', $event)" />
        <EditableStyleRange :label="t('style.opacity')" :model-value="store.activeMap.style.coastGlowOpacity" :min="0" :max="1" :step="0.01" :digits="2" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastGlowOpacity', $event)" />
      </div>
      <label class="checkbox-row"><input type="checkbox" :checked="store.activeMap.style.coastShadowEnabled" @change="patchBoolean('coastShadowEnabled', $event)" />{{ t('style.shadow') }}</label>
      <div v-if="store.activeMap.style.coastShadowEnabled" class="style-effect-fields">
        <label class="style-compact-field"><span>{{ t('style.color') }}</span><input type="color" :value="store.activeMap.style.coastShadowColor" @input="patchColor('coastShadowColor', $event)" /><code>{{ store.activeMap.style.coastShadowColor }}</code></label>
        <EditableStyleRange :label="t('style.effectRange')" :model-value="store.activeMap.style.coastShadowWidth" :min="0" :max="100" :step="0.5" :digits="1" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastShadowWidth', $event)" />
        <EditableStyleRange :label="t('style.effectDistance')" :model-value="store.activeMap.style.coastShadowOffset" :min="0" :max="100" :step="0.5" :digits="1" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastShadowOffset', $event)" />
        <EditableStyleRange :label="t('style.opacity')" :model-value="store.activeMap.style.coastShadowOpacity" :min="0" :max="1" :step="0.01" :digits="2" :edit-hint="t('style.editValueHint')" @update:model-value="patchNumberValue('coastShadowOpacity', $event)" />
      </div>
    </fieldset>
  </section>
</template>
