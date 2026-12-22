<script setup lang="ts">
import { BadgeDollarSign, Brush, Circle, Copy, Diamond, Eraser, FolderCog, Hand, MapPin, Mountain, Move, PaintBucket, Paintbrush, PenLine, Square, Trash2, Type, Waves } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { BrushShape, TerrainType, ToolMode } from "@wc2/domain";
import AreaRemovalDialog from "@/components/dialogs/AreaRemovalDialog.vue";
import { useI18n } from "@/composables/use-i18n";
import {
  formatShortcut,
  shortcutBindings,
  shortcutFromKeyboardEvent,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import { useEditorStore } from "@/stores/editor";

const store = useEditorStore();
const { t } = useI18n();
const visible = ref(false);
const objectTarget = ref<{ kind: "label" | "annotation"; id: string } | null>(null);
const areaTargetId = ref<number | null>(null);
const joinTarget = ref<Parameters<typeof store.mergeBoundaryTargetInWorker>[0] | null>(null);
const areaRemovalDialog = ref<{ open(id: number): void } | null>(null);
const brushSubmenuOpen = ref(false);
const labelSubmenuOpen = ref(false);
const groupSubmenuOpen = ref(false);
const submenuLeft = ref(false);
const x = ref(0);
const y = ref(0);
const root = ref<HTMLElement | null>(null);
const style = computed(() => ({ left: `${x.value}px`, top: `${y.value}px` }));
const hasTarget = computed(() => objectTarget.value !== null || areaTargetId.value !== null);
const deleteTargetLabel = computed(() => t(objectTarget.value?.kind === "label" ? "label.delete" : "annotation.delete"));
const annotationGroupTarget = computed(() => {
  const target = objectTarget.value;
  if (target?.kind !== "annotation") return null;
  const annotation = store.activeMap.annotations.find((item) => item.id === target.id);
  if (!annotation?.groupId) return null;
  return store.activeMap.annotationGroups.find((group) => group.id === annotation.groupId) ?? null;
});
const brushSizePresets = computed(() => [...new Set([16, 32, 64, 128, store.brushSizeMaximum]
  .map((size) => Math.min(size, store.brushSizeMaximum)))]);
const tools: Array<{ id: ToolMode; icon: typeof Hand; key: Parameters<typeof t>[0]; shortcutId: ShortcutCommandId; submenu?: "brush" | "label" }> = [
  { id: "select", icon: Hand, key: "tool.selectAndPan", shortcutId: "tool.select" },
  { id: "tax", icon: BadgeDollarSign, key: "tool.tax", shortcutId: "tool.tax" },
  { id: "brush", icon: Brush, key: "tool.brush", shortcutId: "tool.brush", submenu: "brush" },
  { id: "paint", icon: Paintbrush, key: "tool.paint", shortcutId: "tool.paint" },
  { id: "linework", icon: PenLine, key: "tool.linework", shortcutId: "tool.linework" },
  { id: "fill", icon: PaintBucket, key: "tool.fill", shortcutId: "tool.fill" },
  { id: "erase", icon: Eraser, key: "tool.erase", shortcutId: "tool.erase" },
  { id: "label", icon: Type, key: "tool.label", shortcutId: "tool.label", submenu: "label" },
  { id: "annotation", icon: MapPin, key: "tool.annotation", shortcutId: "tool.annotation" }
];

function shortcutLabel(id: ShortcutCommandId): string {
  return formatShortcut(shortcutBindings.value[id]);
}

function brushSizeShortcut(size: number): string {
  const id: ShortcutCommandId = size === 16
    ? "brush.size16"
    : size === 32
      ? "brush.size32"
      : size === 64
        ? "brush.size64"
        : size === 128
          ? "brush.size128"
          : "brush.sizeMaximum";
  return shortcutLabel(id);
}

function open(
  screenX: number,
  screenY: number,
  nextTarget: { kind: "label" | "annotation"; id: string } | null = null,
  nextAreaId: number | null = null
): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  objectTarget.value = nextTarget;
  areaTargetId.value = nextAreaId;
  const survivor = store.selection.length === 1 ? store.selection[0] : undefined;
  joinTarget.value = !nextTarget && survivor !== undefined && nextAreaId !== null && survivor !== nextAreaId
    && store.activeMap.areas[survivor]?.terrain === 'land' && store.activeMap.areas[nextAreaId]?.terrain === 'land'
    ? { mapUid: store.activeMap.uid, mapRevision: store.revision, geometryRevision: store.geometryRevision,
        survivorId: survivor, removedId: nextAreaId, sameTerrain: true, multipart: true } : null;
  submenuLeft.value = width >= 486 && screenX + 476 > width;
  brushSubmenuOpen.value = false;
  labelSubmenuOpen.value = false;
  groupSubmenuOpen.value = false;
  x.value = Math.max(6, Math.min(screenX, width - 242));
  const targetRows = Number(nextTarget !== null)
    + Number(joinTarget.value !== null)
    + Number(nextAreaId !== null)
    + Number(annotationGroupTarget.value !== null);
  y.value = Math.max(6, Math.min(screenY, height - (328 + targetRows * 44)));
  visible.value = true;
  requestAnimationFrame(() => root.value?.focus({ preventScroll: true }));
}

function close(): void {
  visible.value = false;
  objectTarget.value = null;
  areaTargetId.value = null;
  brushSubmenuOpen.value = false;
  labelSubmenuOpen.value = false;
  groupSubmenuOpen.value = false;
}

function deleteTarget(): void {
  const current = objectTarget.value;
  if (!current) return;
  if (current.kind === "label") store.removeLabel(current.id);
  else store.removeAnnotation(current.id);
  close();
}

function openGroupMenu(): void {
  brushSubmenuOpen.value = false;
  labelSubmenuOpen.value = false;
  groupSubmenuOpen.value = true;
}

function moveGroup(): void {
  const group = annotationGroupTarget.value;
  if (!group) return;
  close();
  store.beginAnnotationGroupMove(group.id);
}

function copyGroup(): void {
  const group = annotationGroupTarget.value;
  if (!group) return;
  store.duplicateAnnotationGroup(group.id);
  close();
}

function deleteGroup(): void {
  const group = annotationGroupTarget.value;
  if (!group) return;
  store.removeAnnotationGroupWithContents(group.id);
  close();
}

function removeAreaTarget(): void {
  const id = areaTargetId.value;
  if (id === null) return;
  close();
  areaRemovalDialog.value?.open(id);
}

async function joinTerritory(): Promise<void> {
  const target = joinTarget.value;
  close();
  if (!target) return;
  try { await store.mergeBoundaryTargetInWorker(target); }
  catch (error) { store.reportToolFailure(error instanceof Error ? error.message : t("error.boundaryMerge")); }
}

function chooseTool(tool: ToolMode): void {
  store.activeTool = tool;
  if (tool === "tax") {
    store.propertyTab = "area";
    store.rightPanelOpen = true;
    store.status = t("status.taxModeReady");
  } else if (tool === "annotation") {
    store.propertyTab = "annotations";
    store.rightPanelOpen = true;
  }
  close();
}

function openBrushMenu(): void {
  store.activeTool = "brush";
  groupSubmenuOpen.value = false;
  labelSubmenuOpen.value = false;
  brushSubmenuOpen.value = true;
}

function openLabelMenu(): void {
  groupSubmenuOpen.value = false;
  brushSubmenuOpen.value = false;
  labelSubmenuOpen.value = true;
}

function chooseLabelPlacement(): void {
  store.activeTool = "label";
  store.propertyTab = "labels";
  store.rightPanelOpen = true;
  store.status = t("status.labelPlacementReady");
  close();
}

function chooseTerrain(terrain: TerrainType): void {
  store.activeTool = "brush";
  store.brushTerrain = terrain;
  close();
}

function chooseShape(shape: BrushShape): void {
  store.activeTool = "brush";
  store.brushShape = shape;
  close();
}

function chooseSize(size: number): void {
  store.activeTool = "brush";
  store.brushSize = Math.min(size, store.brushSizeMaximum);
  close();
}

function onDocumentPointer(event: PointerEvent): void {
  if (visible.value && root.value && !root.value.contains(event.target as Node)) close();
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    close();
    return;
  }
  if (!hasTarget.value) return;
  const binding = shortcutFromKeyboardEvent(event);
  const matchesObject = objectTarget.value && binding === shortcutBindings.value["edit.deleteObject"];
  const matchesArea = areaTargetId.value !== null && binding === shortcutBindings.value["selection.removeArea"];
  if (!matchesObject && !matchesArea) return;
  event.preventDefault();
  event.stopPropagation();
  if (matchesObject) deleteTarget();
  else removeAreaTarget();
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointer, true);
  document.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointer, true);
  document.removeEventListener("keydown", onKey);
});
defineExpose({ open, close });
</script>

<template>
  <Teleport to="body">
  <nav v-if="visible" ref="root" class="map-context-menu" :style="style" role="menu" tabindex="-1" :aria-label="t('context.tools')" @contextmenu.prevent>
    <div v-if="annotationGroupTarget" class="context-menu-entry" :class="{ 'submenu-open': groupSubmenuOpen }">
      <button type="button" role="menuitem" aria-haspopup="menu" :aria-expanded="groupSubmenuOpen" @click="openGroupMenu">
        <FolderCog :size="16" /><span>{{ t('group.operations') }}</span><span class="submenu-arrow">›</span>
      </button>
      <div class="context-submenu" :class="{ left: submenuLeft }" role="menu" :aria-label="t('group.operations')">
        <button type="button" role="menuitem" @click="moveGroup"><Move :size="15" /><span>{{ t('group.move') }}</span><kbd v-if="shortcutLabel('object.moveGroup')" class="context-shortcut">{{ shortcutLabel('object.moveGroup') }}</kbd></button>
        <button type="button" role="menuitem" @click="copyGroup"><Copy :size="15" /><span>{{ t('group.copy') }}</span><kbd v-if="shortcutLabel('object.copyGroup')" class="context-shortcut">{{ shortcutLabel('object.copyGroup') }}</kbd></button>
        <div class="context-divider" role="separator" />
        <button class="danger" type="button" role="menuitem" @click="deleteGroup"><Trash2 :size="15" /><span>{{ t('group.deleteWithContents') }}</span><kbd v-if="shortcutLabel('object.deleteGroup')" class="context-shortcut">{{ shortcutLabel('object.deleteGroup') }}</kbd></button>
      </div>
    </div>
    <div v-if="annotationGroupTarget" class="context-divider" role="separator" />
    <div v-if="objectTarget" class="context-menu-entry">
      <button class="danger" type="button" role="menuitem" @click="deleteTarget">
        <Trash2 :size="16" /><span>{{ deleteTargetLabel }}</span><kbd v-if="shortcutLabel('edit.deleteObject')" class="context-shortcut">{{ shortcutLabel('edit.deleteObject') }}</kbd>
      </button>
    </div>
    <div v-if="objectTarget" class="context-divider" role="separator" />
    <div v-for="tool in tools" :key="tool.id" class="context-menu-entry" :class="{ 'submenu-open': tool.id === 'brush' ? brushSubmenuOpen : tool.id === 'label' && labelSubmenuOpen }">
      <button
        type="button"
        role="menuitem"
        :aria-haspopup="tool.submenu ? 'menu' : undefined"
        :aria-expanded="tool.submenu === 'brush' ? brushSubmenuOpen : tool.submenu === 'label' ? labelSubmenuOpen : undefined"
        @click="tool.submenu === 'brush' ? openBrushMenu() : tool.submenu === 'label' ? openLabelMenu() : chooseTool(tool.id)"
      >
        <component :is="tool.icon" :size="16" /><span>{{ t(tool.key) }}</span><span v-if="tool.submenu" class="submenu-arrow">›</span><kbd v-else-if="shortcutLabel(tool.shortcutId)" class="context-shortcut">{{ shortcutLabel(tool.shortcutId) }}</kbd>
      </button>
      <div v-if="tool.id === 'brush'" class="context-submenu" :class="{ left: submenuLeft }" role="menu" :aria-label="t('tool.brush')">
        <button type="button" role="menuitem" @click="chooseTerrain('land')"><Mountain :size="15" /><span>{{ t('area.land') }}</span><kbd v-if="shortcutLabel('brush.land')" class="context-shortcut">{{ shortcutLabel('brush.land') }}</kbd></button>
        <button type="button" role="menuitem" @click="chooseTerrain('sea')"><Waves :size="15" /><span>{{ t('area.sea') }}</span><kbd v-if="shortcutLabel('brush.sea')" class="context-shortcut">{{ shortcutLabel('brush.sea') }}</kbd></button>
        <div class="context-divider" />
        <button type="button" role="menuitem" @click="chooseShape('circle')"><Circle :size="15" /><span>{{ t('brush.circle') }}</span><kbd v-if="shortcutLabel('brush.circle')" class="context-shortcut">{{ shortcutLabel('brush.circle') }}</kbd></button>
        <button type="button" role="menuitem" @click="chooseShape('square')"><Square :size="15" /><span>{{ t('brush.square') }}</span><kbd v-if="shortcutLabel('brush.square')" class="context-shortcut">{{ shortcutLabel('brush.square') }}</kbd></button>
        <button type="button" role="menuitem" @click="chooseShape('diamond')"><Diamond :size="15" /><span>{{ t('brush.diamond') }}</span><kbd v-if="shortcutLabel('brush.diamond')" class="context-shortcut">{{ shortcutLabel('brush.diamond') }}</kbd></button>
        <div class="context-divider" />
        <div class="context-size-row" :aria-label="t('toolbar.brushSize')">
          <button v-for="size in brushSizePresets" :key="size" type="button" role="menuitem" :title="brushSizeShortcut(size) || undefined" @click="chooseSize(size)">{{ size }}</button>
        </div>
      </div>
      <div v-if="tool.id === 'label'" class="context-submenu" :class="{ left: submenuLeft }" role="menu" :aria-label="t('tool.label')">
        <button type="button" role="menuitem" @click="chooseLabelPlacement"><Type :size="15" /><span>{{ t('label.add') }}</span><kbd v-if="shortcutLabel('tool.label')" class="context-shortcut">{{ shortcutLabel('tool.label') }}</kbd></button>
      </div>
    </div>
    <div v-if="areaTargetId !== null" class="context-divider" role="separator" />
    <div v-if="joinTarget" class="context-menu-entry">
      <button type="button" role="menuitem" :disabled="!!store.mapTransformTask" @click="joinTerritory">
        <MapPin :size="16" /><span>{{ t('area.joinTerritory', { id: joinTarget.survivorId }) }}</span>
      </button>
    </div>
    <div v-if="areaTargetId !== null" class="context-menu-entry">
      <button class="danger" type="button" role="menuitem" @click="removeAreaTarget">
        <Trash2 :size="16" /><span>{{ t('area.remove') }}</span><kbd v-if="shortcutLabel('selection.removeArea')" class="context-shortcut">{{ shortcutLabel('selection.removeArea') }}</kbd>
      </button>
    </div>
  </nav>
  </Teleport>
  <Teleport to="body"><AreaRemovalDialog ref="areaRemovalDialog" /></Teleport>
</template>
