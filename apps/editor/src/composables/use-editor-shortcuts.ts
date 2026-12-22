import { nextTick, onBeforeUnmount, onMounted } from "vue";
import { t } from "@wc2/i18n";
import type { useEditorStore } from "@/stores/editor";
import { useLongTaskStore } from "@/stores/long-task";
import { usePreferences } from "@/composables/use-preferences";
import {
  SHORTCUT_DEFINITIONS,
  dispatchShortcutCommand,
  shortcutBindings,
  shortcutFromKeyboardEvent,
  type ShortcutCommandId,
  type ShortcutDefinition
} from "@/services/keyboard-shortcuts";

type EditorStore = ReturnType<typeof useEditorStore>;

export interface EditorShortcutHandlers {
  returnHome(): void | Promise<void>;
  openRecentProjects(): void | Promise<void>;
  newMap(): void;
  openProject(): void;
  saveProject(): void | Promise<void>;
  replaceMap(): void;
  exportPackage(): void | Promise<void>;
  exportMapResources(): void | Promise<void>;
  generateLinework(): void | Promise<void>;
  removeSelectedArea(): void;
}

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable
    || target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement;
}

function selectTool(store: EditorStore, tool: EditorStore["activeTool"]): void {
  store.activeTool = tool;
  if (tool === "label") {
    store.propertyTab = "labels";
    store.rightPanelOpen = true;
    store.status = t("status.labelPlacementReady");
  } else if (tool === "tax") {
    store.propertyTab = "area";
    store.rightPanelOpen = true;
    store.status = t("status.taxModeReady");
  } else if (tool === "annotation") {
    store.propertyTab = "annotations";
    store.rightPanelOpen = true;
  }
}

type ObjectGroupTarget = { kind: "label" | "annotation"; id: string };

function selectedObjectGroup(store: EditorStore): ObjectGroupTarget | null {
  const labelGroups = new Set(store.selectedLabelIds.flatMap((id) => {
    const groupId = store.activeMap.labels.find((label) => label.id === id)?.groupId;
    return groupId ? [groupId] : [];
  }));
  if (labelGroups.size === 1) return { kind: "label", id: [...labelGroups][0]! };
  const annotationGroups = new Set(store.selectedAnnotationIds.flatMap((id) => {
    const groupId = store.activeMap.annotations.find((annotation) => annotation.id === id)?.groupId;
    return groupId ? [groupId] : [];
  }));
  return annotationGroups.size === 1 ? { kind: "annotation", id: [...annotationGroups][0]! } : null;
}

function activeLayerMoveTarget(store: EditorStore, direction: "up" | "down"): string | null {
  const id = store.activeVisualLayerId;
  if (!id) return null;
  const index = store.activeMap.visualLayers.findIndex((layer) => layer.id === id);
  const target = store.activeMap.visualLayers[index + (direction === "up" ? 1 : -1)];
  return target?.id ?? null;
}

function setPropertyTab(store: EditorStore, tab: EditorStore["propertyTab"]): void {
  store.propertyTab = tab;
  store.rightPanelOpen = true;
}

function setBrushSize(store: EditorStore, size: number): void {
  store.brushSize = Math.min(size, store.brushSizeMaximum);
  selectTool(store, "brush");
}

function setPaintMode(store: EditorStore, mode: EditorStore["paintBrushMode"]): void {
  store.paintBrushMode = mode;
  selectTool(store, "paint");
}

function dispatchPropertyCommand(
  store: EditorStore,
  tab: "labels" | "annotations",
  id: ShortcutCommandId
): void {
  setPropertyTab(store, tab);
  void nextTick(() => dispatchShortcutCommand(id));
}

function canExecute(id: ShortcutCommandId, store: EditorStore): boolean {
  if (id === "layer.freeTransform") return store.activeVisualLayer?.kind === "image";
  if (id === "application.openLogs" || id === "application.setExportDirectory") return Boolean(window.wc2Desktop);
  if (id === "edit.undo") return store.canUndo;
  if (id === "edit.redo") return store.canRedo;
  if (id === "edit.duplicateObject") {
    return store.selectedLabelIds.length + store.selectedAnnotationIds.length === 1;
  }
  if (id === "edit.deleteObject") {
    return store.selectedLabelIds.length > 0 || store.selectedAnnotationIds.length > 0;
  }
  if (id === "tool.generateLinework") {
    return store.activeVisualLayer?.kind === "linework" && store.activeVisualLayer.strokes.length > 0;
  }
  if (id === "brush.decrease" || id === "brush.increase") {
    return store.activeTool === "brush" || store.activeTool === "paint" || store.activeTool === "erase";
  }
  if (id === "layer.toggleActiveVisibility") return store.activeVisualLayer !== null;
  if (id === "layer.deleteActive") return Boolean(store.activeVisualLayer && store.activeVisualLayer.kind !== "map");
  if (id === "layer.moveActiveUp") return activeLayerMoveTarget(store, "up") !== null;
  if (id === "layer.moveActiveDown") return activeLayerMoveTarget(store, "down") !== null;
  if (id === "selection.expand" || id === "selection.shrink") return store.selection.length > 0;
  if (id === "selection.selectAll" || id === "selection.invert") return Object.keys(store.activeMap.areas).length > 0;
  if (id === "selection.removeArea") return store.selection.length === 1;
  if (id === "selection.clear") {
    return store.selection.length > 0
      || store.selectedLabelIds.length > 0
      || store.selectedAnnotationIds.length > 0;
  }
  if (id === "object.selectGroup" || id === "object.copyGroup" || id === "object.deleteGroup") {
    return selectedObjectGroup(store) !== null;
  }
  if (id === "object.moveGroup") return selectedObjectGroup(store)?.kind === "annotation";
  return true;
}

function createShortcutExecutors(
  store: EditorStore,
  handlers: EditorShortcutHandlers,
  toggleTheme: () => void,
  toggleLocale: () => void
): Record<ShortcutCommandId, () => void> {
  const local = (id: ShortcutCommandId): (() => void) => () => dispatchShortcutCommand(id);
  const propertyLocal = (tab: "labels" | "annotations", id: ShortcutCommandId): (() => void) =>
    () => dispatchPropertyCommand(store, tab, id);
  return {
    "application.home": () => { void handlers.returnHome(); },
    "application.recentProjects": () => { void handlers.openRecentProjects(); },
    "application.openShortcuts": local("application.openShortcuts"),
    "application.openLogs": local("application.openLogs"),
    "application.setExportDirectory": local("application.setExportDirectory"),
    "application.toggleTheme": toggleTheme,
    "application.toggleLocale": toggleLocale,
    "file.newMap": handlers.newMap,
    "file.duplicateMap": store.duplicateActiveMap,
    "file.open": handlers.openProject,
    "file.save": () => { void handlers.saveProject(); },
    "file.replaceMap": handlers.replaceMap,
    "file.exportMapResources": () => { void handlers.exportMapResources(); },
    "file.exportPackage": () => { void handlers.exportPackage(); },
    "edit.undo": store.undo,
    "edit.redo": store.redo,
    "edit.duplicateObject": () => {
      const labelId = store.selectedLabelIds[0];
      const annotationId = store.selectedAnnotationIds[0];
      if (labelId) store.duplicateLabel(labelId);
      else if (annotationId) store.duplicateAnnotation(annotationId);
    },
    "edit.deleteObject": () => {
      if (store.selectedLabelIds.length > 0) store.removeSelectedLabels();
      else store.removeSelectedAnnotations();
    },
    "view.fitMap": store.requestFit,
    "view.toggleAreaIds": () => { store.showAllAreaIds = !store.showAllAreaIds; },
    "view.toggleLeftPanel": () => { store.leftPanelOpen = !store.leftPanelOpen; },
    "view.toggleRightPanel": () => { store.rightPanelOpen = !store.rightPanelOpen; },
    "properties.area": () => setPropertyTab(store, "area"),
    "properties.effects": () => setPropertyTab(store, "effects"),
    "properties.labels": () => setPropertyTab(store, "labels"),
    "properties.annotations": () => setPropertyTab(store, "annotations"),
    "properties.topology": () => setPropertyTab(store, "topology"),
    "properties.style": () => setPropertyTab(store, "style"),
    "layer.toggleBackground": () => store.toggleLayer("background"),
    "layer.toggleTerrain": () => store.toggleLayer("terrain"),
    "layer.toggleBorders": () => store.toggleLayer("borders"),
    "layer.toggleAnnotations": () => store.toggleLayer("annotations"),
    "layer.toggleLabels": () => store.toggleLayer("labels"),
    "layer.addPaint": store.addPaintLayer,
    "layer.freeTransform": store.beginImageTransform,
    "tool.crop": store.beginMapCrop,
    "layer.addLinework": store.addLineworkLayer,
    "layer.importImage": () => {
      store.leftPanelOpen = true;
      void nextTick(() => dispatchShortcutCommand("layer.importImage"));
    },
    "layer.toggleActiveVisibility": () => {
      if (store.activeVisualLayerId) store.toggleVisualLayerVisibility(store.activeVisualLayerId);
    },
    "layer.moveActiveUp": () => {
      const target = activeLayerMoveTarget(store, "up");
      if (store.activeVisualLayerId && target) store.moveVisualLayer(store.activeVisualLayerId, target);
    },
    "layer.moveActiveDown": () => {
      const target = activeLayerMoveTarget(store, "down");
      if (store.activeVisualLayerId && target) store.moveVisualLayer(store.activeVisualLayerId, target);
    },
    "layer.deleteActive": () => {
      if (store.activeVisualLayerId && store.activeVisualLayer?.kind !== "map") {
        store.removeVisualLayer(store.activeVisualLayerId);
      }
    },
    "tool.select": () => selectTool(store, "select"),
    "tool.tax": () => selectTool(store, "tax"),
    "tool.brush": () => selectTool(store, "brush"),
    "tool.paint": () => selectTool(store, "paint"),
    "tool.linework": () => selectTool(store, "linework"),
    "tool.fill": () => selectTool(store, "fill"),
    "tool.erase": () => selectTool(store, "erase"),
    "tool.label": () => selectTool(store, "label"),
    "tool.annotation": () => selectTool(store, "annotation"),
    "tool.generateLinework": () => { void handlers.generateLinework(); },
    "brush.decrease": () => store.adjustBrushSize(-1),
    "brush.increase": () => store.adjustBrushSize(1),
    "brush.land": () => { store.brushTerrain = "land"; selectTool(store, "brush"); },
    "brush.sea": () => { store.brushTerrain = "sea"; selectTool(store, "brush"); },
    "brush.circle": () => { store.brushShape = "circle"; selectTool(store, "brush"); },
    "brush.square": () => { store.brushShape = "square"; selectTool(store, "brush"); },
    "brush.diamond": () => { store.brushShape = "diamond"; selectTool(store, "brush"); },
    "brush.snapFree": () => { store.lineworkSnapMode = "free"; selectTool(store, "linework"); },
    "brush.snapMagnetic": () => { store.lineworkSnapMode = "magnetic"; selectTool(store, "linework"); },
    "brush.eraseBoundary": () => { store.eraseMode = "boundary"; selectTool(store, "erase"); },
    "brush.eraseFree": () => { store.eraseMode = "free"; selectTool(store, "erase"); },
    "brush.size16": () => setBrushSize(store, 16),
    "brush.size32": () => setBrushSize(store, 32),
    "brush.size64": () => setBrushSize(store, 64),
    "brush.size128": () => setBrushSize(store, 128),
    "brush.sizeMaximum": () => setBrushSize(store, store.brushSizeMaximum),
    "paint.openSettings": () => { selectTool(store, "paint"); void nextTick(() => dispatchShortcutCommand("paint.openSettings")); },
    "paint.toggleSettingsPin": local("paint.toggleSettingsPin"),
    "paint.toggleMagnetic": () => { store.paintMagnetic = !store.paintMagnetic; selectTool(store, "paint"); },
    "paint.modeNormal": () => setPaintMode(store, "normal"),
    "paint.modeDissolve": () => setPaintMode(store, "dissolve"),
    "paint.modeAirbrush": () => setPaintMode(store, "airbrush"),
    "paint.modeBlur": () => setPaintMode(store, "blur"),
    "paint.modeSharpen": () => setPaintMode(store, "sharpen"),
    "paint.modeErase": () => setPaintMode(store, "erase"),
    "paint.boundaryBelow": () => { store.paintBoundaryPlacement = "below"; selectTool(store, "paint"); },
    "paint.boundaryAbove": () => { store.paintBoundaryPlacement = "above"; selectTool(store, "paint"); },
    "paint.falloffLinear": () => { store.paintFalloff = "linear"; setPaintMode(store, "airbrush"); },
    "paint.falloffExponential": () => { store.paintFalloff = "exponential"; setPaintMode(store, "airbrush"); },
    "paint.falloffSoft": () => { store.paintFalloff = "soft"; setPaintMode(store, "airbrush"); },
    "selection.clear": () => {
      store.setSelection([]);
      store.clearLabelSelection();
      store.clearAnnotationSelection();
    },
    "selection.expand": () => store.resizeSelection("expand"),
    "selection.shrink": () => store.resizeSelection("shrink"),
    "selection.selectAll": () => store.setSelection(Object.keys(store.activeMap.areas).map(Number)),
    "selection.invert": () => {
      const selected = new Set(store.selection);
      store.setSelection(Object.keys(store.activeMap.areas).map(Number).filter((id) => !selected.has(id)));
    },
    "selection.removeArea": handlers.removeSelectedArea,
    "object.selectGroup": () => {
      const group = selectedObjectGroup(store);
      if (group?.kind === "label") store.selectLabelGroup(group.id);
      else if (group) store.selectAnnotationGroup(group.id);
    },
    "object.moveGroup": () => {
      const group = selectedObjectGroup(store);
      if (group?.kind === "annotation") store.beginAnnotationGroupMove(group.id);
    },
    "object.copyGroup": () => {
      const group = selectedObjectGroup(store);
      if (group?.kind === "label") store.duplicateLabelGroup(group.id);
      else if (group) store.duplicateAnnotationGroup(group.id);
    },
    "object.deleteGroup": () => {
      const group = selectedObjectGroup(store);
      if (group?.kind === "label") store.removeLabelGroup(group.id);
      else if (group) store.removeAnnotationGroupWithContents(group.id);
    },
    "object.createLabelGroup": propertyLocal("labels", "object.createLabelGroup"),
    "object.expandLabels": propertyLocal("labels", "object.expandLabels"),
    "object.collapseLabels": propertyLocal("labels", "object.collapseLabels"),
    "object.importAnnotationAsset": propertyLocal("annotations", "object.importAnnotationAsset"),
    "object.createAnnotationGroup": propertyLocal("annotations", "object.createAnnotationGroup"),
    "object.expandAnnotations": propertyLocal("annotations", "object.expandAnnotations"),
    "object.collapseAnnotations": propertyLocal("annotations", "object.collapseAnnotations")
  };
}

export function useEditorShortcuts(store: EditorStore, handlers: EditorShortcutHandlers): void {
  const longTasks = useLongTaskStore();
  const { toggleLocale, toggleTheme } = usePreferences();
  const executors = createShortcutExecutors(store, handlers, toggleTheme, toggleLocale);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      longTasks.isActive
      || event.defaultPrevented
      || isTextEditingTarget(event.target)
      || document.querySelector("dialog[open]")
    ) return;
    const binding = shortcutFromKeyboardEvent(event);
    if (!binding) return;
    const definition = SHORTCUT_DEFINITIONS.find(
      (candidate) => shortcutBindings.value[candidate.id] === binding
    ) as ShortcutDefinition | undefined;
    if (!definition || (event.repeat && !definition.repeatable) || !canExecute(definition.id, store)) return;
    event.preventDefault();
    executors[definition.id]();
  };

  onMounted(() => window.addEventListener("keydown", onKeyDown));
  onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
}
