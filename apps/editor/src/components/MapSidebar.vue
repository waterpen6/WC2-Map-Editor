<script setup lang="ts">
import { computed, nextTick, ref, watch, onBeforeUnmount, type ComponentPublicInstance } from "vue";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  ImagePlus,
  Layers3,
  LockKeyhole,
  Map,
  Paintbrush,
  PenLine,
  Plus,
  Trash2
} from "@lucide/vue";
import type { MapDocument, MapVisualLayer } from "@wc2/domain";
import { assertSafeImageFile } from "@/composables/image-file-policy";
import { acquireLayerPreview } from "@/render/image-preview-decoder";
import { useI18n } from "@/composables/use-i18n";
import { useShortcutCommands } from "@/composables/use-shortcut-commands";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import { useEditorStore } from "@/stores/editor";
import ImageLayerThumbnail from "@/components/ImageLayerThumbnail.vue";
import LayerContextMenu from "@/components/LayerContextMenu.vue";

defineEmits<{
  create: [];
  remove: [mapId: number];
}>();
const store = useEditorStore();
const { t } = useI18n();
const imageLayerInput = ref<HTMLInputElement | null>(null);
const layerMenu = ref<InstanceType<typeof LayerContextMenu> | null>(null);
const draggedLayerId = ref<string | null>(null);
const renameInput = ref<HTMLInputElement | null>(null);
const renameTarget = ref<{ kind: "map"; id: number } | { kind: "layer"; id: string } | null>(null);
const renameDraft = ref("");
const visualLayers = computed(() => [...store.activeMap.visualLayers].reverse());

function setRenameInput(element: Element | ComponentPublicInstance | null): void {
  renameInput.value = element instanceof HTMLInputElement ? element : null;
}

function isRenaming(kind: "map" | "layer", id: number | string): boolean {
  return renameTarget.value?.kind === kind && renameTarget.value.id === id;
}

async function beginMapRename(map: MapDocument): Promise<void> {
  if (store.activeMap.mapId !== map.mapId) store.activateMap(map.mapId);
  renameTarget.value = { kind: "map", id: map.mapId };
  renameDraft.value = map.name;
  await focusRenameInput();
}

async function beginLayerRename(layer: MapVisualLayer): Promise<void> {
  store.selectVisualLayer(layer.id);
  renameTarget.value = { kind: "layer", id: layer.id };
  renameDraft.value = layer.name;
  await focusRenameInput();
}

async function focusRenameInput(): Promise<void> {
  await nextTick();
  renameInput.value?.focus({ preventScroll: true });
  renameInput.value?.select();
}

function commitRename(): void {
  const target = renameTarget.value;
  const name = renameDraft.value.trim();
  renameTarget.value = null;
  if (!target || !name) return;
  if (target.kind === "map") store.renameMap(target.id, name);
  else store.renameVisualLayer(target.id, name);
}

function cancelRename(): void {
  renameTarget.value = null;
  renameDraft.value = "";
}

function withShortcut(description: string, id: ShortcutCommandId): string {
  const binding = formatShortcut(shortcutBindings.value[id]);
  return binding ? t("shortcut.withBinding", { description, binding }) : description;
}

type ResizableSection = "maps" | "visualLayers" | "features";

const sectionMinimums: Record<ResizableSection, number> = {
  maps: 112,
  visualLayers: 142,
  features: 102
};
const sectionHeights = ref<Record<ResizableSection, number>>({
  maps: 164,
  visualLayers: 204,
  features: 196
});
const collapsedSections = ref<Set<ResizableSection>>(new Set());
const COLLAPSED_SECTION_HEIGHT = 54;
let resizeSession: {
  pointerId: number;
  startY: number;
  section: ResizableSection;
  startHeight: number;
} | null = null;

function sectionStyle(section: ResizableSection): { height: string } {
  const height = isSectionCollapsed(section) ? COLLAPSED_SECTION_HEIGHT : sectionHeights.value[section];
  return { height: `${height}px` };
}

function isSectionCollapsed(section: ResizableSection): boolean {
  return collapsedSections.value.has(section);
}

function toggleSection(section: ResizableSection): void {
  const next = new Set(collapsedSections.value);
  if (next.has(section)) next.delete(section);
  else next.add(section);
  collapsedSections.value = next;
}

function resizeSection(section: ResizableSection, delta: number): void {
  sectionHeights.value = {
    ...sectionHeights.value,
    [section]: Math.max(sectionMinimums[section], sectionHeights.value[section] + delta)
  };
}

function beginSectionResize(event: PointerEvent, section: ResizableSection): void {
  if (event.button !== 0 || isSectionCollapsed(section)) return;
  const handle = event.currentTarget as HTMLElement;
  handle.focus();
  handle.setPointerCapture(event.pointerId);
  resizeSession = {
    pointerId: event.pointerId,
    startY: event.clientY,
    section,
    startHeight: sectionHeights.value[section]
  };
  event.preventDefault();
}

function continueSectionResize(event: PointerEvent): void {
  const session = resizeSession;
  if (!session || session.pointerId !== event.pointerId) return;
  sectionHeights.value = {
    ...sectionHeights.value,
    [session.section]: Math.max(
      sectionMinimums[session.section],
      session.startHeight + event.clientY - session.startY
    )
  };
}

function endSectionResize(event: PointerEvent): void {
  if (resizeSession?.pointerId === event.pointerId) resizeSession = null;
}

function resizeSectionWithKeyboard(event: KeyboardEvent, section: ResizableSection): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  resizeSection(section, event.key === "ArrowUp" ? -12 : 12);
  event.preventDefault();
}

const layerNames = computed(() => ({
  background: t("layer.background"),
  terrain: t("layer.terrain"),
  borders: t("layer.borders"),
  annotations: t("layer.annotations"),
  labels: t("layer.labels")
} as const));

let imageLoad: AbortController | undefined;
watch(() => store.activeMap, () => imageLoad?.abort());
onBeforeUnmount(() => imageLoad?.abort());

async function chooseImageLayer(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!/^image\/(?:png|webp|jpeg)$/i.test(file.type)) {
    store.status = t("error.imageLayerType");
    return;
  }
  imageLoad?.abort();
  const controller = imageLoad = new AbortController();
  const map = store.activeMap;
  store.status = t("status.imageLayerReading");
  let temporaryUrl: string | undefined;
  try {
    await assertSafeImageFile(file);
    if (controller.signal.aborted) return;
    const blob = file.slice(0, file.size, file.type);
    const dataUrl = temporaryUrl = URL.createObjectURL(blob);
    const preview = await acquireLayerPreview(dataUrl, map.width, map.height, controller.signal, blob);
    try {
      if (controller.signal.aborted || store.activeMap !== map) return;
      if (store.addImageLayer({ name: file.name, mimeType: file.type, dataUrl, blob })) {
        temporaryUrl = undefined;
        await nextTick();
      }
    } finally {
      preview.release();
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    store.status = error instanceof Error ? error.message : t("error.imageLayerRead");
  } finally {
    if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    if (imageLoad === controller) imageLoad = undefined;
  }
}

function beginLayerDrag(event: DragEvent, id: string): void {
  draggedLayerId.value = id;
  event.dataTransfer?.setData("text/plain", id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function dropLayer(targetId: string): void {
  const sourceId = draggedLayerId.value;
  draggedLayerId.value = null;
  if (sourceId) store.moveVisualLayer(sourceId, targetId);
}

function moveSelectedLayer(direction: "up" | "down"): void {
  const id = store.activeVisualLayerId;
  if (!id) return;
  const layers = store.activeMap.visualLayers;
  const index = layers.findIndex((layer) => layer.id === id);
  const targetIndex = index + (direction === "up" ? 1 : -1);
  const target = layers[targetIndex];
  if (target) store.moveVisualLayer(id, target.id);
}

function canMoveSelectedLayer(direction: "up" | "down"): boolean {
  const id = store.activeVisualLayerId;
  if (!id) return false;
  const layers = store.activeMap.visualLayers;
  const index = layers.findIndex((layer) => layer.id === id);
  return direction === "up" ? index >= 0 && index < layers.length - 1 : index > 0;
}

useShortcutCommands({
  "layer.importImage": () => imageLayerInput.value?.click()
});
</script>

<template>
  <aside class="sidebar sidebar-left" :aria-label="t('sidebar.mapsAndLayers')">
    <section :class="['sidebar-section map-section resizable-sidebar-section', { collapsed: isSectionCollapsed('maps') }]" :style="sectionStyle('maps')">
      <header class="section-header">
        <button class="section-title section-collapse-button" type="button" :title="t(isSectionCollapsed('maps') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-label="t(isSectionCollapsed('maps') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-expanded="!isSectionCollapsed('maps')" @click="toggleSection('maps')">
          <component :is="isSectionCollapsed('maps') ? ChevronRight : ChevronDown" :size="14" />
          <Map :size="16" />
          <span>{{ t('sidebar.maps') }}</span>
        </button>
        <div class="icon-actions">
          <button class="icon-button" type="button" :title="withShortcut(t('sidebar.newMap'), 'file.newMap')" :aria-label="t('sidebar.newMap')" @click="$emit('create')">
            <Plus :size="17" />
          </button>
          <button class="icon-button" type="button" :title="withShortcut(t('sidebar.duplicateMap'), 'file.duplicateMap')" :aria-label="t('sidebar.duplicateMap')" @click="store.duplicateActiveMap">
            <Copy :size="16" />
          </button>
          <button class="icon-button danger" type="button" :disabled="store.project.maps.length <= 1" :title="t('sidebar.deleteMap')" :aria-label="t('sidebar.deleteMap')" @click="$emit('remove', store.activeMap.mapId)">
            <Trash2 :size="16" />
          </button>
        </div>
      </header>
      <div class="map-list" role="list">
        <div
          v-for="mapItem in store.project.maps"
          :key="mapItem.uid"
          :class="['map-list-item', { active: mapItem.mapId === store.activeMap.mapId }]"
          :title="`${mapItem.name} · ${t('sidebar.renameWithContextMenu')}`"
          role="listitem"
          @contextmenu.prevent.stop="beginMapRename(mapItem)"
        >
          <button class="map-list-select" type="button" @click="store.activateMap(mapItem.mapId)">
            <span class="map-id">{{ mapItem.mapId }}</span>
            <span class="map-item-copy">
              <strong>{{ mapItem.name }}</strong>
              <small>{{ mapItem.width }} × {{ mapItem.height }} · {{ t('common.areaCount', { count: Object.keys(mapItem.areas).length }) }}</small>
            </span>
          </button>
          <input
            v-if="isRenaming('map', mapItem.mapId)"
            :ref="setRenameInput"
            v-model="renameDraft"
            class="sidebar-rename-input map-row-rename-input"
            maxlength="200"
            :aria-label="t('sidebar.renameMap')"
            @pointerdown.stop
            @click.stop
            @contextmenu.stop
            @keydown.enter.prevent.stop="commitRename"
            @keydown.esc.prevent.stop="cancelRename"
            @blur="commitRename"
          />
        </div>
      </div>
    </section>

    <div
      v-if="!isSectionCollapsed('maps')"
      class="sidebar-section-resize-handle"
      role="separator"
      tabindex="0"
      aria-orientation="horizontal"
      :aria-label="t('sidebar.resizeSections')"
      :aria-valuemin="sectionMinimums.maps"
      :aria-valuenow="sectionHeights.maps"
      @pointerdown="beginSectionResize($event, 'maps')"
      @pointermove="continueSectionResize"
      @pointerup="endSectionResize"
      @pointercancel="endSectionResize"
      @keydown="resizeSectionWithKeyboard($event, 'maps')"
    />

    <section :class="['sidebar-section visual-layers-section resizable-sidebar-section', { collapsed: isSectionCollapsed('visualLayers') }]" :style="sectionStyle('visualLayers')">
      <header class="section-header">
        <button class="section-title section-collapse-button" type="button" :title="t(isSectionCollapsed('visualLayers') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-label="t(isSectionCollapsed('visualLayers') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-expanded="!isSectionCollapsed('visualLayers')" @click="toggleSection('visualLayers')">
          <component :is="isSectionCollapsed('visualLayers') ? ChevronRight : ChevronDown" :size="14" />
          <Layers3 :size="16" />
          <span>{{ t('sidebar.visualLayers') }}</span>
        </button>
        <div class="icon-actions">
          <button class="icon-button" type="button" :title="withShortcut(t('sidebar.addPaintLayer'), 'layer.addPaint')" :aria-label="t('sidebar.addPaintLayer')" @click="store.addPaintLayer">
            <Paintbrush :size="16" />
          </button>
          <button class="icon-button" type="button" :title="withShortcut(t('sidebar.addLineworkLayer'), 'layer.addLinework')" :aria-label="t('sidebar.addLineworkLayer')" @click="store.addLineworkLayer">
            <PenLine :size="16" />
          </button>
          <button class="icon-button" type="button" :title="withShortcut(t('sidebar.importImageLayer'), 'layer.importImage')" :aria-label="t('sidebar.importImageLayer')" @click="imageLayerInput?.click()">
            <ImagePlus :size="16" />
          </button>
          <button
            class="icon-button danger"
            type="button"
            :disabled="!store.activeVisualLayer || store.activeVisualLayer.kind === 'map'"
            :title="withShortcut(t('sidebar.deleteVisualLayer'), 'layer.deleteActive')"
            :aria-label="t('sidebar.deleteVisualLayer')"
            @click="store.activeVisualLayerId && store.removeVisualLayer(store.activeVisualLayerId)"
          >
            <Trash2 :size="16" />
          </button>
        </div>
      </header>
      <div class="visual-layer-list" role="listbox" :aria-label="t('sidebar.visualLayers')">
        <div
          v-for="layer in visualLayers"
          :key="layer.id"
          :class="['visual-layer-row', { active: layer.id === store.activeVisualLayerId, dragging: layer.id === draggedLayerId }]"
          :draggable="!isRenaming('layer', layer.id)"
          :title="`${layer.name} · ${t('sidebar.renameWithContextMenu')}`"
          @dragstart="beginLayerDrag($event, layer.id)"
          @dragend="draggedLayerId = null"
          @dragover.prevent
          @drop.prevent="dropLayer(layer.id)"
          @contextmenu.prevent.stop="layerMenu?.open($event, layer)"
          @keydown.shift.f10.prevent.stop="layerMenu?.open($event as unknown as MouseEvent, layer)"
          @dblclick="beginLayerRename(layer)"
        >
          <button
            class="visual-layer-visibility"
            type="button"
            :title="layer.id === store.activeVisualLayerId
              ? withShortcut(layer.visible ? t('layer.hide') : t('layer.show'), 'layer.toggleActiveVisibility')
              : layer.visible ? t('layer.hide') : t('layer.show')"
            :aria-label="layer.visible ? t('layer.hide') : t('layer.show')"
            @click="store.toggleVisualLayerVisibility(layer.id)"
          >
            <component :is="layer.visible ? Eye : EyeOff" :size="15" />
          </button>
          <button class="visual-layer-select" type="button" role="option" :aria-selected="layer.id === store.activeVisualLayerId" @click="store.selectVisualLayer(layer.id)">
            <GripVertical class="visual-layer-grip" :size="14" />
            <span class="visual-layer-thumbnail">
              <ImageLayerThumbnail v-if="layer.kind === 'image'" :source="layer.asset.dataUrl"
                :map-width="store.activeMap.width" :map-height="store.activeMap.height"
                :visible="layer.visible && layer.opacity > 0 && store.activeMap.layers.background" />
              <Map v-else-if="layer.kind === 'map'" :size="15" />
              <Paintbrush v-else-if="layer.kind === 'paint'" :size="15" />
              <PenLine v-else :size="15" />
            </span>
            <span class="visual-layer-copy">
              <strong>{{ layer.name }}</strong>
              <small>{{ t(layer.kind === 'image' && layer.texture ? `layer.type.texture.${layer.textureTerrain ?? 'both'}` : `layer.type.${layer.kind}`) }}</small>
            </span>
            <LockKeyhole v-if="layer.kind === 'map'" :size="13" />
          </button>
          <input
            v-if="isRenaming('layer', layer.id)"
            :ref="setRenameInput"
            v-model="renameDraft"
            class="sidebar-rename-input visual-layer-rename-input"
            maxlength="200"
            :aria-label="t('sidebar.renameLayer')"
            @pointerdown.stop
            @click.stop
            @contextmenu.stop
            @keydown.enter.prevent.stop="commitRename"
            @keydown.esc.prevent.stop="cancelRename"
            @blur="commitRename"
          />
        </div>
      </div>
      <div v-if="store.activeVisualLayer" class="visual-layer-controls">
        <label :for="`layer-opacity-${store.activeVisualLayer.id}`">{{ t('sidebar.layerOpacity') }}</label>
        <input
          :id="`layer-opacity-${store.activeVisualLayer.id}`"
          type="range"
          min="0"
          max="100"
          step="1"
          :value="Math.round(store.activeVisualLayer.opacity * 100)"
          @input="store.setVisualLayerOpacity(store.activeVisualLayer!.id, Number(($event.target as HTMLInputElement).value) / 100)"
        />
        <output>{{ Math.round(store.activeVisualLayer.opacity * 100) }}%</output>
        <button class="icon-button" type="button" :disabled="!canMoveSelectedLayer('up')" :title="withShortcut(t('sidebar.moveLayerUp'), 'layer.moveActiveUp')" :aria-label="t('sidebar.moveLayerUp')" @click="moveSelectedLayer('up')"><ArrowUp :size="15" /></button>
        <button class="icon-button" type="button" :disabled="!canMoveSelectedLayer('down')" :title="withShortcut(t('sidebar.moveLayerDown'), 'layer.moveActiveDown')" :aria-label="t('sidebar.moveLayerDown')" @click="moveSelectedLayer('down')"><ArrowDown :size="15" /></button>
      </div>
      <input ref="imageLayerInput" class="visually-hidden" type="file" accept="image/png,image/webp,image/jpeg" @change="chooseImageLayer" />
    </section>

    <div
      v-if="!isSectionCollapsed('visualLayers')"
      class="sidebar-section-resize-handle"
      role="separator"
      tabindex="0"
      aria-orientation="horizontal"
      :aria-label="t('sidebar.resizeSections')"
      :aria-valuemin="sectionMinimums.visualLayers"
      :aria-valuenow="sectionHeights.visualLayers"
      @pointerdown="beginSectionResize($event, 'visualLayers')"
      @pointermove="continueSectionResize"
      @pointerup="endSectionResize"
      @pointercancel="endSectionResize"
      @keydown="resizeSectionWithKeyboard($event, 'visualLayers')"
    />

    <section :class="['sidebar-section layer-section resizable-sidebar-section', { collapsed: isSectionCollapsed('features') }]" :style="sectionStyle('features')">
      <header class="section-header">
        <button class="section-title section-collapse-button" type="button" :title="t(isSectionCollapsed('features') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-label="t(isSectionCollapsed('features') ? 'sidebar.expandSection' : 'sidebar.collapseSection')" :aria-expanded="!isSectionCollapsed('features')" @click="toggleSection('features')">
          <component :is="isSectionCollapsed('features') ? ChevronRight : ChevronDown" :size="14" />
          <Layers3 :size="16" />
          <span>{{ t('sidebar.featureSwitches') }}</span>
        </button>
      </header>
      <div class="layer-list">
        <button
          v-for="(label, key) in layerNames"
          :key="key"
          type="button"
          class="layer-row"
          role="switch"
          :aria-checked="store.activeMap.layers[key]"
          @click="store.toggleLayer(key)"
        >
          <component :is="store.activeMap.layers[key] ? Eye : EyeOff" :size="16" />
          <span>{{ label }}</span>
          <span :class="['switch-track', { on: store.activeMap.layers[key] }]"><span /></span>
        </button>
      </div>
    </section>

    <div
      v-if="!isSectionCollapsed('features')"
      class="sidebar-section-resize-handle"
      role="separator"
      tabindex="0"
      aria-orientation="horizontal"
      :aria-label="t('sidebar.resizeSections')"
      :aria-valuemin="sectionMinimums.features"
      :aria-valuenow="sectionHeights.features"
      @pointerdown="beginSectionResize($event, 'features')"
      @pointermove="continueSectionResize"
      @pointerup="endSectionResize"
      @pointercancel="endSectionResize"
      @keydown="resizeSectionWithKeyboard($event, 'features')"
    />
    <LayerContextMenu ref="layerMenu" @rename="beginLayerRename" />
  </aside>
</template>
