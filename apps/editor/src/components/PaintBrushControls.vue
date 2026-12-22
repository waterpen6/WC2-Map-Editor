<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from "vue";
import { storeToRefs } from "pinia";
import {
  Blend,
  BringToFront,
  Brush,
  Eraser,
  Focus,
  Image as ImageIcon,
  LoaderCircle,
  Magnet,
  Paintbrush,
  Pin,
  PinOff,
  SendToBack,
  SlidersHorizontal,
  Sparkles,
  SprayCan,
  Stamp,
  Upload,
  X
} from "@lucide/vue";
import type { PaintBrushMode } from "@wc2/domain";
import ToolbarButton from "@/components/ToolbarButton.vue";
import EditableStyleRange from "@/components/properties/EditableStyleRange.vue";
import { useI18n } from "@/composables/use-i18n";
import { useShortcutCommands } from "@/composables/use-shortcut-commands";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import {
  importAnnotationIconFiles,
  loadAnnotationIconLibrary,
  persistAnnotationIcons
} from "@/services/annotation-icon-library";
import {
  isSystemPaintIconId,
  materializeSystemPaintIcon,
  SYSTEM_PAINT_ICONS,
  type SystemPaintIcon
} from "@/services/paint-icon-library";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const {
  activeTool,
  paintBrushMode,
  paintBoundaryPlacement,
  paintBrushSize,
  paintColor,
  paintOpacity,
  paintHardness,
  paintSpacing,
  paintDensity,
  paintScatter,
  paintFalloff,
  paintFlow,
  paintIntensity,
  paintIconAssetId,
  paintIconRotation,
  paintIconRotationMode,
  paintIconSizeJitter,
  paintIconAngleJitter,
  paintIconTintMode,
  paintMagnetic
} = storeToRefs(store);
const trigger = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const pinned = ref(false);
const iconSourceTab = ref<"system" | "custom">("system");
const iconInput = ref<HTMLInputElement | null>(null);
const iconBusy = ref(false);
const panelStyle = ref<CSSProperties>({});
const PANEL_ID = "paint-settings-popover";
const loadedIconLibraryMaps = new Set<string>();
const iconLibraryLoadPromises = new Map<string, Promise<void>>();
let iconSelectionGeneration = 0;

const modes = computed(() => [
  { id: "normal", label: t("paint.mode.normal"), icon: Brush, shortcutId: "paint.modeNormal" },
  { id: "dissolve", label: t("paint.mode.dissolve"), icon: Sparkles, shortcutId: "paint.modeDissolve" },
  { id: "airbrush", label: t("paint.mode.airbrush"), icon: SprayCan, shortcutId: "paint.modeAirbrush" },
  { id: "icon", label: t("paint.mode.icon"), icon: Stamp, shortcutId: null },
  { id: "blur", label: t("paint.mode.blur"), icon: Blend, shortcutId: "paint.modeBlur" },
  { id: "sharpen", label: t("paint.mode.sharpen"), icon: Focus, shortcutId: "paint.modeSharpen" },
  { id: "erase", label: t("paint.mode.erase"), icon: Eraser, shortcutId: "paint.modeErase" }
] as const);
const currentMode = computed(() => modes.value.find((mode) => mode.id === paintBrushMode.value) ?? modes.value[0]!);
const customPaintIcons = computed(() => store.activeMap.annotationAssets.filter((asset) =>
  !isSystemPaintIconId(asset.id)
));

function withShortcut(description: string, id: ShortcutCommandId): string {
  const binding = formatShortcut(shortcutBindings.value[id]);
  return binding ? t("shortcut.withBinding", { description, binding }) : description;
}

function modeTitle(mode: { label: string; shortcutId: ShortcutCommandId | null }): string {
  return mode.shortcutId ? withShortcut(mode.label, mode.shortcutId) : mode.label;
}

function setMode(mode: PaintBrushMode): void {
  activeTool.value = "paint";
  paintBrushMode.value = mode;
  if (mode === "icon") void prepareIconBrush();
}

function selectCustomIcon(id: string): void {
  iconSelectionGeneration += 1;
  iconBusy.value = false;
  iconSourceTab.value = "custom";
  paintIconAssetId.value = id;
}

async function selectSystemIcon(icon: SystemPaintIcon): Promise<void> {
  const generation = ++iconSelectionGeneration;
  const mapUid = store.activeMap.uid;
  iconBusy.value = true;
  try {
    let asset = store.activeMap.annotationAssets.find((candidate) => candidate.id === icon.id);
    if (!asset) asset = await materializeSystemPaintIcon(icon, t(icon.labelKey));
    if (generation !== iconSelectionGeneration || store.activeMap.uid !== mapUid) return;
    if (!store.activeMap.annotationAssets.some((candidate) => candidate.id === asset.id)) {
      store.mergeAnnotationAssets([asset]);
    }
    iconSourceTab.value = "system";
    paintIconAssetId.value = asset.id;
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.annotationImport");
  } finally {
    if (generation === iconSelectionGeneration) iconBusy.value = false;
  }
}

async function ensurePaintIconSource(): Promise<void> {
  const currentId = paintIconAssetId.value;
  if (currentId && store.activeMap.annotationAssets.some((asset) => asset.id === currentId)) {
    iconSourceTab.value = isSystemPaintIconId(currentId) ? "system" : "custom";
    return;
  }
  const systemIcon = SYSTEM_PAINT_ICONS.find((icon) => icon.id === currentId) ?? SYSTEM_PAINT_ICONS[0];
  if (systemIcon) await selectSystemIcon(systemIcon);
}

async function prepareIconBrush(): Promise<void> {
  const mapUid = store.activeMap.uid;
  await loadPersistedIconsForActiveMap(mapUid);
  if (store.activeMap.uid !== mapUid) return;
  await ensurePaintIconSource();
  if (store.activeMap.uid !== mapUid) return;
  if (!open.value) return;
  await nextTick();
  await positionPanel();
}

async function loadPersistedIconsForActiveMap(mapUid: string): Promise<void> {
  if (loadedIconLibraryMaps.has(mapUid) || store.activeMap.uid !== mapUid) return;
  const pending = iconLibraryLoadPromises.get(mapUid);
  if (pending) {
    await pending;
    return;
  }
  const load = loadPersistedIcons(mapUid);
  iconLibraryLoadPromises.set(mapUid, load);
  try {
    await load;
  } finally {
    if (iconLibraryLoadPromises.get(mapUid) === load) iconLibraryLoadPromises.delete(mapUid);
  }
}

async function loadPersistedIcons(mapUid: string): Promise<void> {
  try {
    const persisted = await loadAnnotationIconLibrary();
    if (store.activeMap.uid !== mapUid) return;
    const current = new Set(store.activeMap.annotationAssets.map((asset) => asset.id));
    store.mergeAnnotationAssets(persisted.filter((asset) => !current.has(asset.id)));
    loadedIconLibraryMaps.add(mapUid);
  } catch {
    if (store.activeMap.uid === mapUid) store.status = t("error.annotationLibraryRead");
  }
}

async function importIconFiles(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const files = Array.from(target.files ?? []);
  target.value = "";
  if (files.length === 0) return;
  const generation = ++iconSelectionGeneration;
  const mapUid = store.activeMap.uid;
  iconBusy.value = true;
  try {
    const assets = await importAnnotationIconFiles(files);
    await persistAnnotationIcons(assets);
    if (store.activeMap.uid !== mapUid) {
      loadedIconLibraryMaps.delete(mapUid);
      loadedIconLibraryMaps.delete(store.activeMap.uid);
      if (paintBrushMode.value === "icon") await prepareIconBrush();
      return;
    }
    store.mergeAnnotationAssets(assets);
    if (generation === iconSelectionGeneration) {
      iconSourceTab.value = "custom";
      paintIconAssetId.value = assets[0]?.id ?? paintIconAssetId.value;
    }
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.annotationImport");
  } finally {
    if (generation === iconSelectionGeneration) iconBusy.value = false;
  }
}

function togglePanel(): void {
  open.value = !open.value;
}

function togglePinned(): void {
  pinned.value = !pinned.value;
  if (!pinned.value && activeTool.value !== "paint") open.value = false;
}

async function positionPanel(): Promise<void> {
  const triggerElement = trigger.value;
  const anchor = triggerElement?.getBoundingClientRect();
  if (!anchor || anchor.width === 0 || !triggerElement || !panel.value) return;
  const viewportPadding = 8;
  const gap = 8;
  const dockRect = triggerElement.closest<HTMLElement>(".map-tool-options")?.getBoundingClientRect();
  const railRect = triggerElement.closest<HTMLElement>(".map-tool-rail")?.getBoundingClientRect();
  const placementRightEdge = railRect?.right ?? anchor.right;
  const placementLeftEdge = railRect?.left ?? anchor.left;
  const viewportWidth = Math.max(0, window.innerWidth - viewportPadding * 2);
  const preferredWidth = Math.min(356, viewportWidth);
  const rightAvailable = Math.max(0, window.innerWidth - placementRightEdge - gap - viewportPadding);
  const minPanelWidth = Math.min(280, preferredWidth);
  const width = !dockRect && rightAvailable >= minPanelWidth
    ? Math.min(preferredWidth, rightAvailable)
    : preferredWidth;
  const maxHeight = Math.max(80, dockRect
    ? dockRect.top - gap - viewportPadding : window.innerHeight - viewportPadding * 2);
  const positioned = Boolean(panelStyle.value.top && panelStyle.value.left);
  panelStyle.value = {
    ...panelStyle.value,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    visibility: positioned ? "visible" : "hidden"
  };
  await nextTick();
  const panelRect = panel.value?.getBoundingClientRect();
  if (!panelRect) {
    panelStyle.value = { ...panelStyle.value, visibility: "visible" };
    return;
  }
  const rightPlacement = placementRightEdge + gap;
  const leftPlacement = placementLeftEdge - panelRect.width - gap;
  const maxLeft = window.innerWidth - viewportPadding - panelRect.width;
  const left = dockRect ? Math.max(viewportPadding, Math.min(maxLeft, anchor.right - panelRect.width)) : rightPlacement <= maxLeft
    ? rightPlacement
    : leftPlacement >= viewportPadding
      ? leftPlacement
      : Math.max(viewportPadding, Math.min(maxLeft, placementRightEdge - panelRect.width));
  const maxTop = Math.max(viewportPadding, window.innerHeight - viewportPadding - panelRect.height);
  const centeredTop = dockRect ? dockRect.top - gap - panelRect.height : anchor.top + (anchor.height - panelRect.height) / 2;
  const top = Math.max(viewportPadding, Math.min(maxTop, centeredTop));
  panelStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    visibility: "visible"
  };
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (pinned.value || !open.value || !target || trigger.value?.contains(target) || panel.value?.contains(target)) return;
  open.value = false;
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === "Escape" && open.value) open.value = false;
}

useShortcutCommands({
  "paint.openSettings": () => { open.value = true; },
  "paint.toggleSettingsPin": togglePinned
});

watch(open, async (visible) => {
  if (!visible) return;
  await nextTick();
  await positionPanel();
  if (paintBrushMode.value === "icon") await prepareIconBrush();
});

watch(activeTool, (tool) => {
  if (tool !== "paint" && !pinned.value) open.value = false;
});

watch(() => store.activeMap.uid, async () => {
  if (paintBrushMode.value !== "icon") return;
  await prepareIconBrush();
});

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeyDown);
  window.addEventListener("resize", positionPanel);
  window.addEventListener("scroll", positionPanel, true);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeyDown);
  window.removeEventListener("resize", positionPanel);
  window.removeEventListener("scroll", positionPanel, true);
});
</script>

<template>
  <div v-if="activeTool === 'paint'" class="paint-toolbar-controls">
    <label class="paint-color-control" :title="t('paint.color')">
      <Paintbrush :size="14" aria-hidden="true" />
      <input v-model="paintColor" type="color" :aria-label="t('paint.color')" />
    </label>
    <EditableStyleRange v-model="paintBrushSize" class="tool-size-control" :label="t('toolbar.brushSize')"
      :min="1" :max="1024" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
    <ToolbarButton
      class="icon-button"
      :class="{ active: paintMagnetic }"
      :label="t('paint.magnetic')"
      :description="withShortcut(t('paint.magneticHint'), 'paint.toggleMagnetic')"
      :aria-pressed="paintMagnetic"
      @click="paintMagnetic = !paintMagnetic"
    ><Magnet :size="17" /></ToolbarButton>
    <span ref="trigger" class="paint-settings-anchor">
      <ToolbarButton
        class="command-button paint-settings-trigger"
        :class="{ active: open }"
        :label="t('paint.settings')"
        :description="withShortcut(currentMode.label, 'paint.openSettings')"
        :aria-expanded="open"
        :aria-controls="PANEL_ID"
        @click="togglePanel"
      ><SlidersHorizontal :size="14" /></ToolbarButton>
    </span>
  </div>

  <Teleport to="body">
    <section
      v-if="open && (activeTool === 'paint' || pinned)"
      :id="PANEL_ID"
      ref="panel"
      :class="['paint-settings-popover', { pinned }]"
      :style="panelStyle"
      role="dialog"
      :aria-label="t('paint.settings')"
      :data-pinned="pinned"
    >
      <header class="paint-settings-header">
        <h2>{{ t('paint.settings') }}</h2>
        <div class="paint-settings-header-actions">
          <button
            :class="['icon-button paint-settings-pin', { active: pinned }]"
            type="button"
            :title="withShortcut(t(pinned ? 'paint.unpinSettings' : 'paint.pinSettings'), 'paint.toggleSettingsPin')"
            :aria-label="t(pinned ? 'paint.unpinSettings' : 'paint.pinSettings')"
            :aria-pressed="pinned"
            @click="togglePinned"
          >
            <PinOff v-if="pinned" :size="16" aria-hidden="true" />
            <Pin v-else :size="16" aria-hidden="true" />
          </button>
          <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="open = false"><X :size="17" /></button>
        </div>
      </header>

      <div class="paint-mode-grid" :aria-label="t('paint.mode')">
        <button
          v-for="mode in modes"
          :key="mode.id"
          type="button"
          :class="{ active: paintBrushMode === mode.id }"
          :aria-pressed="paintBrushMode === mode.id"
          :title="modeTitle(mode)"
          @click="setMode(mode.id)"
        ><component :is="mode.icon" :size="17" /><span>{{ mode.label }}</span></button>
      </div>

      <section v-if="paintBrushMode === 'icon'" class="paint-icon-source" :aria-busy="iconBusy">
        <header class="paint-icon-source-header">
          <strong>{{ t('paint.iconSource') }}</strong>
          <button
            class="command-button paint-icon-upload"
            type="button"
            :disabled="iconBusy"
            :title="t(iconBusy ? 'paint.iconUploading' : 'paint.iconUpload')"
            @click="iconInput?.click()"
          >
            <LoaderCircle v-if="iconBusy" class="spinning-icon" :size="14" aria-hidden="true" />
            <Upload v-else :size="14" aria-hidden="true" />
            <span>{{ t(iconBusy ? 'paint.iconUploading' : 'paint.iconUpload') }}</span>
          </button>
        </header>
        <div class="paint-icon-source-tabs" role="tablist" :aria-label="t('paint.iconSource')">
          <button type="button" role="tab" :aria-selected="iconSourceTab === 'system'" :class="{ active: iconSourceTab === 'system' }" @click="iconSourceTab = 'system'">{{ t('paint.iconSource.system') }}</button>
          <button type="button" role="tab" :aria-selected="iconSourceTab === 'custom'" :class="{ active: iconSourceTab === 'custom' }" @click="iconSourceTab = 'custom'">{{ t('paint.iconSource.custom') }}</button>
        </div>
        <div v-if="iconSourceTab === 'system'" class="paint-icon-grid" role="listbox" :aria-label="t('paint.iconSource.system')">
          <button
            v-for="icon in SYSTEM_PAINT_ICONS"
            :key="icon.id"
            type="button"
            role="option"
            :class="{ active: paintIconAssetId === icon.id }"
            :aria-selected="paintIconAssetId === icon.id"
            :title="t(icon.labelKey)"
            :disabled="iconBusy"
            @click="selectSystemIcon(icon)"
          ><img :src="icon.dataUrl" alt="" /><span>{{ t(icon.labelKey) }}</span></button>
        </div>
        <div v-else-if="customPaintIcons.length" class="paint-icon-grid" role="listbox" :aria-label="t('paint.iconSource.custom')">
          <button
            v-for="asset in customPaintIcons"
            :key="asset.id"
            type="button"
            role="option"
            :class="{ active: paintIconAssetId === asset.id }"
            :aria-selected="paintIconAssetId === asset.id"
            :title="asset.name"
            @click="selectCustomIcon(asset.id)"
          ><img :src="asset.dataUrl" alt="" /><span>{{ asset.name }}</span></button>
        </div>
        <div v-else class="paint-icon-empty"><ImageIcon :size="17" aria-hidden="true" /><span>{{ t('paint.iconEmptyCustom') }}</span></div>
        <input ref="iconInput" class="visually-hidden" type="file" multiple accept="image/png,image/svg+xml,image/jpeg,image/webp,.png,.svg,.jpg,.jpeg,.webp" @change="importIconFiles" />
      </section>

      <div class="paint-settings-fields">
        <label v-if="paintBrushMode !== 'icon' || paintIconTintMode !== 'none'" class="paint-setting paint-setting-color">
          <span>{{ t('paint.color') }}</span>
          <span class="paint-color-value"><input v-model="paintColor" type="color" :aria-label="t('paint.color')" /><output>{{ paintColor }}</output></span>
        </label>
        <EditableStyleRange class="paint-setting" :label="t(paintBrushMode === 'icon' ? 'paint.iconScale' : 'toolbar.brushSize')"
          v-model="paintBrushSize"
          :min="1" :max="1024" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <EditableStyleRange class="paint-setting" :label="t('paint.opacity')" unit="%"
          :model-value="paintOpacity * 100" @update:model-value="paintOpacity = $event / 100"
          :min="0" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <EditableStyleRange v-if="paintBrushMode !== 'icon'" class="paint-setting" :label="t('paint.hardness')" unit="%"
          :model-value="paintHardness * 100" @update:model-value="paintHardness = $event / 100"
          :min="0" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <div class="paint-setting paint-boundary-placement-setting">
          <span>{{ t('paint.boundaryPlacement') }}</span>
          <div class="paint-boundary-placement" role="group" :aria-label="t('paint.boundaryPlacement')">
            <button
              type="button"
              :class="{ active: paintBoundaryPlacement === 'below' }"
              :aria-pressed="paintBoundaryPlacement === 'below'"
              :title="withShortcut(t('paint.boundaryBelowHint'), 'paint.boundaryBelow')"
              @click="paintBoundaryPlacement = 'below'"
            ><SendToBack :size="15" aria-hidden="true" /><span>{{ t('paint.boundaryBelow') }}</span></button>
            <button
              type="button"
              :class="{ active: paintBoundaryPlacement === 'above' }"
              :aria-pressed="paintBoundaryPlacement === 'above'"
              :title="withShortcut(t('paint.boundaryAboveHint'), 'paint.boundaryAbove')"
              @click="paintBoundaryPlacement = 'above'"
            ><BringToFront :size="15" aria-hidden="true" /><span>{{ t('paint.boundaryAbove') }}</span></button>
          </div>
        </div>
        <EditableStyleRange v-if="paintBrushMode === 'normal' || paintBrushMode === 'icon'" class="paint-setting" :label="t('paint.spacing')" unit="%"
          :model-value="paintSpacing * 100" @update:model-value="paintSpacing = $event / 100"
          :min="1" :max="250" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <template v-if="paintBrushMode === 'icon'">
          <div class="paint-setting paint-boundary-placement-setting">
            <span>{{ t('paint.iconRotationMode') }}</span>
            <div class="paint-boundary-placement" role="group" :aria-label="t('paint.iconRotationMode')">
              <button type="button" :class="{ active: paintIconRotationMode === 'fixed' }" :aria-pressed="paintIconRotationMode === 'fixed'" @click="paintIconRotationMode = 'fixed'">{{ t('paint.iconRotationFixed') }}</button>
              <button type="button" :class="{ active: paintIconRotationMode === 'follow-path' }" :aria-pressed="paintIconRotationMode === 'follow-path'" @click="paintIconRotationMode = 'follow-path'">{{ t('paint.iconRotationFollow') }}</button>
            </div>
          </div>
          <EditableStyleRange class="paint-setting" :label="t('paint.iconRotation')" unit="°"
            v-model="paintIconRotation"
            :min="-180" :max="180" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
          <EditableStyleRange class="paint-setting" :label="t('paint.iconSizeJitter')" unit="%"
            :model-value="paintIconSizeJitter * 100" @update:model-value="paintIconSizeJitter = $event / 100"
            :min="0" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
          <EditableStyleRange class="paint-setting" :label="t('paint.iconAngleJitter')" unit="°"
            v-model="paintIconAngleJitter"
            :min="0" :max="180" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
          <EditableStyleRange class="paint-setting" :label="t('paint.scatter')" unit="%"
            :model-value="paintScatter * 100" @update:model-value="paintScatter = $event / 100"
            :min="0" :max="200" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
          <label class="paint-setting paint-setting-select">
            <span>{{ t('paint.iconTintMode') }}</span>
            <select v-model="paintIconTintMode">
              <option value="none">{{ t('paint.iconTintNone') }}</option>
              <option value="tint">{{ t('paint.iconTintOverlay') }}</option>
              <option value="colorize">{{ t('paint.iconTintReplace') }}</option>
            </select>
          </label>
        </template>
        <template v-if="paintBrushMode === 'dissolve'">
          <EditableStyleRange class="paint-setting" :label="t('paint.density')" unit="%"
            :model-value="paintDensity * 100" @update:model-value="paintDensity = $event / 100"
            :min="1" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
          <EditableStyleRange class="paint-setting" :label="t('paint.scatter')" unit="%"
            :model-value="paintScatter * 100" @update:model-value="paintScatter = $event / 100"
            :min="0" :max="200" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        </template>
        <template v-if="paintBrushMode === 'airbrush'">
          <label class="paint-setting paint-setting-select">
            <span>{{ t('paint.falloff') }}</span>
            <select v-model="paintFalloff">
              <option value="linear">{{ t('paint.falloff.linear') }}</option>
              <option value="exponential">{{ t('paint.falloff.exponential') }}</option>
              <option value="soft">{{ t('paint.falloff.soft') }}</option>
            </select>
          </label>
          <EditableStyleRange class="paint-setting" :label="t('paint.flow')" unit="%"
            :model-value="paintFlow * 100" @update:model-value="paintFlow = $event / 100"
            :min="1" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        </template>
        <EditableStyleRange v-if="paintBrushMode === 'blur' || paintBrushMode === 'sharpen'" class="paint-setting" :label="t('paint.intensity')" unit="%"
          :model-value="paintIntensity * 100" @update:model-value="paintIntensity = $event / 100"
          :min="1" :max="100" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <label class="paint-magnetic-toggle">
          <input v-model="paintMagnetic" type="checkbox" />
          <Magnet :size="16" aria-hidden="true" />
          <span>{{ t('paint.magnetic') }}</span>
        </label>
      </div>
    </section>
  </Teleport>
</template>
