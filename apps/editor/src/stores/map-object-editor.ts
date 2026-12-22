import { ref, triggerRef, type Ref, type ShallowRef } from "vue";
import {
  createUid,
  MAX_MAP_OBJECT_GROUPS,
  ValueChangeCommand,
  type Command,
  type MapAnnotation,
  type MapDocument,
  type MapLabel,
  type MapObjectGroup,
  type Point,
  type ToolMode
} from "@wc2/domain";
import { message, t, type MessageDescriptor } from "@wc2/i18n";
import {
  createAnnotationPatchCommand,
  createAnnotationPresenceCommand,
  createLabelPatchCommand,
  createLabelPresenceCommand,
  type MapLookup
} from "./map-edit-commands";

type PropertyTab = "area" | "effects" | "labels" | "annotations" | "topology" | "style";
type ObjectGroupKind = "label" | "annotation";
type ObjectMutationScope = "content" | "appearance";

interface ObjectGroupState {
  groups: MapObjectGroup[];
  memberships: Array<{ id: string; groupId: string | null }>;
}

interface ObjectScaleValues {
  scaleX: number;
  scaleY: number;
}

interface ObjectVisibilityState {
  id: string;
  visible: boolean;
}

export interface AnnotationPositionState {
  id: string;
  position: Point;
}

interface MapObjectTransformState extends AnnotationPositionState {
  rotation: number;
}

interface AnnotationGroupContentState {
  groups: MapObjectGroup[];
  annotations: MapAnnotation[];
}

interface LabelGroupContentState {
  groups: MapObjectGroup[];
  labels: MapLabel[];
}

interface MapObjectEditorOptions {
  activeMap: ShallowRef<MapDocument>;
  activeTool: Ref<ToolMode>;
  activeAnnotationAssetId: Ref<string | null>;
  activeAreaId: Ref<number | null>;
  propertyTab: Ref<PropertyTab>;
  rightPanelOpen: Ref<boolean>;
  selection: Ref<number[]>;
  selectionRevision: Ref<number>;
  surfaceRevision: Ref<number>;
  status: Ref<string>;
  mapById: MapLookup;
  commitMapCommand: (
    command: Command,
    mapId: number,
    statusMessage: string | MessageDescriptor,
    scope?: ObjectMutationScope
  ) => void;
}

export function createMapObjectEditor(options: MapObjectEditorOptions) {
  const selectedLabelId = ref<string | null>(null);
  const selectedLabelIds = ref<string[]>([]);
  const selectedAnnotationId = ref<string | null>(null);
  const selectedAnnotationIds = ref<string[]>([]);
  const movingAnnotationGroupId = ref<string | null>(null);

  function clearObjectSelection(): void {
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
    selectedAnnotationId.value = null;
    selectedAnnotationIds.value = [];
    movingAnnotationGroupId.value = null;
  }

  function clearLabelSelection(): void {
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
  }

  function clearAnnotationSelection(): void {
    selectedAnnotationId.value = null;
    selectedAnnotationIds.value = [];
    movingAnnotationGroupId.value = null;
  }

  function normalizeObjectSelection(): void {
    const existingLabels = new Set(options.activeMap.value.labels.map((label) => label.id));
    selectedLabelIds.value = selectedLabelIds.value.filter((id) => existingLabels.has(id));
    if (selectedLabelId.value && !existingLabels.has(selectedLabelId.value)) selectedLabelId.value = null;
    if (!selectedLabelId.value && selectedLabelIds.value.length > 0) {
      selectedLabelId.value = selectedLabelIds.value.at(-1) ?? null;
    }
    const existing = new Set(options.activeMap.value.annotations.map((annotation) => annotation.id));
    selectedAnnotationIds.value = selectedAnnotationIds.value.filter((id) => existing.has(id));
    if (selectedAnnotationId.value && !existing.has(selectedAnnotationId.value)) selectedAnnotationId.value = null;
    if (!selectedAnnotationId.value && selectedAnnotationIds.value.length > 0) {
      selectedAnnotationId.value = selectedAnnotationIds.value.at(-1) ?? null;
    }
    if (movingAnnotationGroupId.value && !options.activeMap.value.annotationGroups.some((group) => group.id === movingAnnotationGroupId.value)) {
      movingAnnotationGroupId.value = null;
    }
  }

  function selectLabel(id: string, additive = false): void {
    if (!options.activeMap.value.labels.some((label) => label.id === id)) return;
    clearAreaSelection();
    const next = additive ? [...selectedLabelIds.value] : [];
    const index = next.indexOf(id);
    if (additive && index >= 0) next.splice(index, 1);
    else next.push(id);
    selectedLabelIds.value = next;
    selectedLabelId.value = next.includes(id) ? id : next.at(-1) ?? null;
    selectedAnnotationId.value = null;
    selectedAnnotationIds.value = [];
    movingAnnotationGroupId.value = null;
    openObjectPanel("labels");
  }

  function selectAnnotation(id: string, additive = false): void {
    if (!options.activeMap.value.annotations.some((annotation) => annotation.id === id)) return;
    clearAreaSelection();
    const next = additive ? [...selectedAnnotationIds.value] : [];
    const index = next.indexOf(id);
    if (additive && index >= 0) next.splice(index, 1);
    else next.push(id);
    selectedAnnotationIds.value = next;
    selectedAnnotationId.value = next.includes(id) ? id : next.at(-1) ?? null;
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
    movingAnnotationGroupId.value = null;
    openObjectPanel("annotations");
  }

  function clearAreaSelection(): void {
    options.selection.value = [];
    options.activeAreaId.value = null;
    options.selectionRevision.value += 1;
  }

  function openObjectPanel(tab: "labels" | "annotations"): void {
    options.propertyTab.value = tab;
    options.rightPanelOpen.value = true;
    options.activeTool.value = "select";
  }

  function addLabel(
    position = { x: options.activeMap.value.width / 2, y: options.activeMap.value.height / 2 },
    text = t("common.newLabel"),
    groupId: string | null = null
  ): MapLabel {
    const map = options.activeMap.value;
    const label: MapLabel = {
      id: createUid("label"),
      text,
      groupId: map.labelGroups.some((group) => group.id === groupId) ? groupId : null,
      boundaryPlacement: "inherit",
      position: clampMapPoint(position),
      fontFamily: "Georgia, 'Times New Roman', 'Noto Serif SC', serif",
      fontSize: 28,
      color: map.style.labelColor,
      strokeColor: map.style.labelStrokeColor,
      strokeWidth: 3,
      align: "center",
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      bend: 0,
      opacity: 1,
      visible: true
    };
    options.commitMapCommand(
      createLabelPresenceCommand(options.mapById, map.mapId, label, false, true),
      map.mapId,
      message("status.labelAdded")
    );
    options.propertyTab.value = "labels";
    options.rightPanelOpen.value = true;
    selectedLabelId.value = label.id;
    selectedLabelIds.value = [label.id];
    selectedAnnotationId.value = null;
    selectedAnnotationIds.value = [];
    movingAnnotationGroupId.value = null;
    return options.activeMap.value.labels.find((item) => item.id === label.id) ?? label;
  }

  function patchLabel(id: string, values: Partial<MapLabel>): void {
    const label = options.activeMap.value.labels.find((item) => item.id === id);
    if (!label) return;
    const before = Object.fromEntries(Object.keys(values).map((key) => [key, structuredClone(label[key as keyof MapLabel])])) as Partial<MapLabel>;
    if (JSON.stringify(before) === JSON.stringify(values)) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createLabelPatchCommand(options.mapById, mapId, id, before, values),
      mapId,
      message("status.labelUpdated")
    );
  }

  function removeLabel(id: string): void {
    const label = options.activeMap.value.labels.find((item) => item.id === id);
    if (!label) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createLabelPresenceCommand(options.mapById, mapId, label, true, false),
      mapId,
      message("status.labelDeleted")
    );
    if (selectedLabelIds.value.includes(id)) {
      selectedLabelIds.value = selectedLabelIds.value.filter((candidate) => candidate !== id);
      if (selectedLabelId.value === id) {
        selectedLabelId.value = selectedLabelIds.value.at(-1) ?? null;
      }
    }
  }

  function duplicateLabel(id: string, position?: Point): MapLabel | null {
    const source = options.activeMap.value.labels.find((label) => label.id === id);
    if (!source) return null;
    const duplicate = createLabelDuplicate(source, position);
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createLabelPresenceCommand(options.mapById, mapId, duplicate, false, true),
      mapId,
      message("status.labelDuplicated")
    );
    selectLabel(duplicate.id);
    return options.activeMap.value.labels.find((label) => label.id === duplicate.id) ?? duplicate;
  }

  function previewLabelPosition(id: string, position: Point): void {
    const label = options.activeMap.value.labels.find((item) => item.id === id);
    if (!label) return;
    label.position = clampMapPoint(position);
    triggerRef(options.activeMap);
    options.surfaceRevision.value += 1;
  }

  function commitLabelMove(id: string, before: Point, after: Point): void {
    const normalizedAfter = clampMapPoint(after);
    if (before.x === normalizedAfter.x && before.y === normalizedAfter.y) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createLabelPatchCommand(options.mapById, mapId, id, { position: before }, { position: normalizedAfter }),
      mapId,
      message("status.labelMoved")
    );
  }

  function previewLabelScale(id: string, values: ObjectScaleValues): void {
    const label = options.activeMap.value.labels.find((item) => item.id === id);
    if (!label) return;
    label.scaleX = values.scaleX;
    label.scaleY = values.scaleY;
    triggerRef(options.activeMap);
    options.surfaceRevision.value += 1;
  }

  function commitLabelResize(id: string, before: ObjectScaleValues, after: ObjectScaleValues): void {
    if (sameScale(before, after)) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createLabelPatchCommand(options.mapById, mapId, id, before, after),
      mapId,
      message("status.labelResized")
    );
  }

  function selectLabelGroup(groupId: string): string[] {
    const ids = options.activeMap.value.labels
      .filter((label) => label.groupId === groupId)
      .map((label) => label.id);
    clearAreaSelection();
    selectedLabelIds.value = ids;
    selectedLabelId.value = ids.at(-1) ?? null;
    selectedAnnotationIds.value = [];
    selectedAnnotationId.value = null;
    movingAnnotationGroupId.value = null;
    openObjectPanel("labels");
    return ids;
  }

  function duplicateLabelGroup(groupId: string, targetPosition?: Point): MapObjectGroup | null {
    const map = options.activeMap.value;
    const sourceGroup = map.labelGroups.find((group) => group.id === groupId);
    if (!sourceGroup) return null;
    if (map.labelGroups.length >= MAX_MAP_OBJECT_GROUPS) {
      options.status.value = t("status.objectGroupCapacity", { count: MAX_MAP_OBJECT_GROUPS });
      return null;
    }
    const sourceItems = map.labels.filter((label) => label.groupId === groupId);
    const center = objectGroupCenter(sourceItems);
    const requestedDelta = targetPosition
      ? { x: targetPosition.x - center.x, y: targetPosition.y - center.y }
      : { x: 16, y: 16 };
    const delta = clampGroupDelta(sourceItems.map((item) => item.position), requestedDelta, map);
    const group: MapObjectGroup = {
      id: createUid("label-group"),
      name: t("common.copyName", { name: sourceGroup.name })
    };
    const copies = sourceItems.map((label) => ({
      ...structuredClone(label),
      id: createUid("label"),
      groupId: group.id,
      position: {
        x: label.position.x + delta.x,
        y: label.position.y + delta.y
      }
    }));
    const before = labelGroupContentState(map);
    const after: LabelGroupContentState = {
      groups: [...before.groups, group],
      labels: [...before.labels, ...copies]
    };
    commitLabelGroupContent(
      map,
      message("history.copyLabelGroup"),
      message("status.labelGroupCopied"),
      before,
      after
    );
    selectLabelGroup(group.id);
    return group;
  }

  function moveLabelsToGroup(ids: readonly string[], groupId: string | null): void {
    const map = options.activeMap.value;
    if (groupId !== null && !map.labelGroups.some((group) => group.id === groupId)) return;
    const requested = new Set(ids);
    const before = map.labels
      .filter((label) => requested.has(label.id))
      .map((label) => ({ id: label.id, groupId: label.groupId }));
    if (before.length === 0 || before.every((item) => item.groupId === groupId)) return;
    const after = before.map((item) => ({ id: item.id, groupId }));
    options.commitMapCommand(new ValueChangeCommand(
      message("history.editLabel"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const memberships = new Map(value.map((item) => [item.id, item.groupId]));
        for (const label of target.labels) {
          if (memberships.has(label.id)) label.groupId = memberships.get(label.id) ?? null;
        }
      }
    ), map.mapId, message("status.labelUpdated"));
  }

  function removeSelectedLabels(): void {
    const ids = new Set(selectedLabelIds.value);
    if (ids.size === 0 && selectedLabelId.value) ids.add(selectedLabelId.value);
    if (ids.size === 0) return;
    const map = options.activeMap.value;
    const before = structuredClone(map.labels);
    const after = before.filter((label) => !ids.has(label.id));
    if (before.length === after.length) return;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.deleteLabel"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (target) target.labels = structuredClone(value);
      }
    ), map.mapId, message("status.labelDeleted"));
    clearLabelSelection();
  }

  function labelGroupOpacity(groupId: string): number {
    const members = options.activeMap.value.labels.filter((label) => label.groupId === groupId);
    if (members.length === 0) return 1;
    return members.reduce((sum, label) => sum + label.opacity, 0) / members.length;
  }

  function setLabelGroupOpacity(groupId: string, opacity: number): void {
    const map = options.activeMap.value;
    const members = map.labels.filter((label) => label.groupId === groupId);
    const value = Math.max(0, Math.min(1, opacity));
    const before = members.map((label) => ({ id: label.id, opacity: label.opacity }));
    if (before.length === 0 || before.every((item) => item.opacity === value)) return;
    const after = before.map((item) => ({ ...item, opacity: value }));
    options.commitMapCommand(new ValueChangeCommand(
      message("history.transformLabelGroup"),
      before,
      after,
      (state) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const values = new Map(state.map((item) => [item.id, item.opacity]));
        for (const label of target.labels) {
          if (values.has(label.id)) label.opacity = values.get(label.id)!;
        }
      },
      `label-group-opacity:${map.mapId}:${groupId}`
    ), map.mapId, message("status.labelGroupTransformed"));
  }

  function labelGroupRotation(groupId: string): number {
    return groupRotation(options.activeMap.value.labels.filter((label) => label.groupId === groupId));
  }

  function setLabelGroupRotation(groupId: string, rotation: number): void {
    const map = options.activeMap.value;
    const before: MapObjectTransformState[] = map.labels
      .filter((label) => label.groupId === groupId)
      .map((label) => ({
        id: label.id,
        position: { ...label.position },
        rotation: label.rotation
      }));
    const after = rotatedGroupState(before, rotation, map);
    if (!after) return;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.transformLabelGroup"),
      before,
      after,
      (state) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const values = new Map(state.map((item) => [item.id, item]));
        for (const label of target.labels) {
          const value = values.get(label.id);
          if (!value) continue;
          label.position = { ...value.position };
          label.rotation = value.rotation;
        }
      },
      `label-group-rotation:${map.mapId}:${groupId}`
    ), map.mapId, message("status.labelGroupTransformed"));
  }

  function commitLabelGroupContent(
    map: MapDocument,
    historyLabel: MessageDescriptor,
    statusMessage: MessageDescriptor,
    before: LabelGroupContentState,
    after: LabelGroupContentState
  ): void {
    options.commitMapCommand(new ValueChangeCommand(
      historyLabel,
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        target.labelGroups = structuredClone(value.groups);
        target.labels = structuredClone(value.labels);
      }
    ), map.mapId, statusMessage);
  }

  function addAnnotation(
    position = { x: options.activeMap.value.width / 2, y: options.activeMap.value.height / 2 },
    assetId = options.activeAnnotationAssetId.value,
    groupId: string | null = null
  ): MapAnnotation | null {
    const map = options.activeMap.value;
    const asset = map.annotationAssets.find((item) => item.id === assetId);
    if (!asset) {
      options.status.value = t("status.annotationAssetRequired");
      options.propertyTab.value = "annotations";
      options.rightPanelOpen.value = true;
      return null;
    }
    const annotation: MapAnnotation = {
      id: createUid("annotation"),
      assetId: asset.id,
      name: asset.name,
      groupId: map.annotationGroups.some((group) => group.id === groupId) ? groupId : null,
      boundaryPlacement: "inherit",
      position: clampMapPoint(position),
      size: 48,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      bend: 0,
      opacity: 1,
      visible: true
    };
    options.commitMapCommand(
      createAnnotationPresenceCommand(options.mapById, map.mapId, annotation, false, true),
      map.mapId,
      message("status.annotationAdded"),
      "appearance"
    );
    options.propertyTab.value = "annotations";
    options.rightPanelOpen.value = true;
    selectedAnnotationId.value = annotation.id;
    selectedAnnotationIds.value = [annotation.id];
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
    movingAnnotationGroupId.value = null;
    return options.activeMap.value.annotations.find((item) => item.id === annotation.id) ?? annotation;
  }

  function patchAnnotation(id: string, values: Partial<MapAnnotation>): void {
    const annotation = options.activeMap.value.annotations.find((item) => item.id === id);
    if (!annotation) return;
    const before = Object.fromEntries(Object.keys(values).map((key) => [key, structuredClone(annotation[key as keyof MapAnnotation])])) as Partial<MapAnnotation>;
    if (JSON.stringify(before) === JSON.stringify(values)) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createAnnotationPatchCommand(options.mapById, mapId, id, before, values),
      mapId,
      message("status.annotationUpdated"),
      "appearance"
    );
  }

  function removeAnnotation(id: string): void {
    const annotation = options.activeMap.value.annotations.find((item) => item.id === id);
    if (!annotation) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createAnnotationPresenceCommand(options.mapById, mapId, annotation, true, false),
      mapId,
      message("status.annotationDeleted"),
      "appearance"
    );
    if (selectedAnnotationIds.value.includes(id)) {
      selectedAnnotationIds.value = selectedAnnotationIds.value.filter((candidate) => candidate !== id);
      if (selectedAnnotationId.value === id) {
        selectedAnnotationId.value = selectedAnnotationIds.value.at(-1) ?? null;
      }
    }
  }

  function duplicateAnnotation(id: string, position?: Point): MapAnnotation | null {
    const source = options.activeMap.value.annotations.find((annotation) => annotation.id === id);
    if (!source) return null;
    const duplicate = createAnnotationDuplicate(source, position);
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createAnnotationPresenceCommand(options.mapById, mapId, duplicate, false, true),
      mapId,
      message("status.annotationDuplicated"),
      "appearance"
    );
    selectAnnotation(duplicate.id);
    return options.activeMap.value.annotations.find((annotation) => annotation.id === duplicate.id) ?? duplicate;
  }

  function beginObjectDuplicatePreview(
    kind: ObjectGroupKind,
    sourceId: string,
    position: Point
  ): string | null {
    const map = options.activeMap.value;
    if (kind === "label") {
      const source = map.labels.find((label) => label.id === sourceId);
      if (!source) return null;
      const duplicate = createLabelDuplicate(source, position);
      map.labels.push(duplicate);
      notifyObjectPreview();
      selectLabel(duplicate.id);
      return duplicate.id;
    }
    const source = map.annotations.find((annotation) => annotation.id === sourceId);
    if (!source) return null;
    const duplicate = createAnnotationDuplicate(source, position);
    map.annotations.push(duplicate);
    notifyObjectPreview();
    selectAnnotation(duplicate.id);
    return duplicate.id;
  }

  function commitObjectDuplicatePreview(kind: ObjectGroupKind, previewId: string): boolean {
    const map = options.activeMap.value;
    if (kind === "label") {
      const duplicate = map.labels.find((label) => label.id === previewId);
      if (!duplicate) return false;
      options.commitMapCommand(
        createLabelPresenceCommand(options.mapById, map.mapId, duplicate, false, true),
        map.mapId,
        message("status.labelDuplicated")
      );
      selectLabel(previewId);
      return true;
    }
    const duplicate = map.annotations.find((annotation) => annotation.id === previewId);
    if (!duplicate) return false;
    options.commitMapCommand(
      createAnnotationPresenceCommand(options.mapById, map.mapId, duplicate, false, true),
      map.mapId,
      message("status.annotationDuplicated"),
      "appearance"
    );
    selectAnnotation(previewId);
    return true;
  }

  function cancelObjectDuplicatePreview(
    kind: ObjectGroupKind,
    previewId: string,
    sourceId: string
  ): void {
    const map = options.activeMap.value;
    const items = kind === "label" ? map.labels : map.annotations;
    const index = items.findIndex((item) => item.id === previewId);
    if (index >= 0) items.splice(index, 1);
    notifyObjectPreview();
    if (kind === "label") selectLabel(sourceId);
    else selectAnnotation(sourceId);
  }

  function previewAnnotationPosition(id: string, position: Point): void {
    const annotation = options.activeMap.value.annotations.find((item) => item.id === id);
    if (!annotation) return;
    annotation.position = clampMapPoint(position);
    triggerRef(options.activeMap);
    options.surfaceRevision.value += 1;
  }

  function commitAnnotationMove(id: string, before: Point, after: Point): void {
    const normalizedAfter = clampMapPoint(after);
    if (before.x === normalizedAfter.x && before.y === normalizedAfter.y) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createAnnotationPatchCommand(options.mapById, mapId, id, { position: before }, { position: normalizedAfter }),
      mapId,
      message("status.annotationMoved"),
      "appearance"
    );
  }

  function previewAnnotationScale(id: string, values: ObjectScaleValues): void {
    const annotation = options.activeMap.value.annotations.find((item) => item.id === id);
    if (!annotation) return;
    annotation.scaleX = values.scaleX;
    annotation.scaleY = values.scaleY;
    triggerRef(options.activeMap);
    options.surfaceRevision.value += 1;
  }

  function commitAnnotationResize(id: string, before: ObjectScaleValues, after: ObjectScaleValues): void {
    if (sameScale(before, after)) return;
    const mapId = options.activeMap.value.mapId;
    options.commitMapCommand(
      createAnnotationPatchCommand(options.mapById, mapId, id, before, after),
      mapId,
      message("status.annotationResized"),
      "appearance"
    );
  }

  function selectAnnotationGroup(groupId: string): string[] {
    const ids = options.activeMap.value.annotations
      .filter((annotation) => annotation.groupId === groupId)
      .map((annotation) => annotation.id);
    clearAreaSelection();
    selectedAnnotationIds.value = ids;
    selectedAnnotationId.value = ids.at(-1) ?? null;
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
    openObjectPanel("annotations");
    return ids;
  }

  function beginAnnotationGroupMove(groupId: string): void {
    if (!options.activeMap.value.annotationGroups.some((group) => group.id === groupId)) return;
    const ids = selectAnnotationGroup(groupId);
    if (ids.length === 0) return;
    movingAnnotationGroupId.value = groupId;
    options.status.value = t("status.annotationGroupMoveReady");
  }

  function cancelAnnotationGroupMove(): void {
    movingAnnotationGroupId.value = null;
  }

  function annotationGroupPositions(groupId: string): AnnotationPositionState[] {
    return options.activeMap.value.annotations
      .filter((annotation) => annotation.groupId === groupId)
      .map((annotation) => ({ id: annotation.id, position: { ...annotation.position } }));
  }

  function previewAnnotationGroupMove(
    groupId: string,
    before: readonly AnnotationPositionState[],
    delta: Point
  ): AnnotationPositionState[] {
    const map = options.activeMap.value;
    const ids = new Set(map.annotations.filter((annotation) => annotation.groupId === groupId).map((annotation) => annotation.id));
    const source = before.filter((item) => ids.has(item.id));
    const clampedDelta = clampGroupDelta(source.map((item) => item.position), delta, map);
    const after = source.map((item) => ({
      id: item.id,
      position: {
        x: item.position.x + clampedDelta.x,
        y: item.position.y + clampedDelta.y
      }
    }));
    applyAnnotationPositions(map, after);
    notifyObjectPreview();
    return after;
  }

  function commitAnnotationGroupMove(
    groupId: string,
    before: readonly AnnotationPositionState[],
    after: readonly AnnotationPositionState[]
  ): void {
    movingAnnotationGroupId.value = null;
    if (sameAnnotationPositions(before, after)) return;
    const map = options.activeMap.value;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.moveAnnotationGroup"),
      [...before],
      [...after],
      (value) => {
        const target = options.mapById(map.mapId);
        if (target) applyAnnotationPositions(target, value);
      }
    ), map.mapId, message("status.annotationGroupMoved"), "appearance");
    selectAnnotationGroup(groupId);
  }

  function duplicateAnnotationGroup(groupId: string, targetPosition?: Point): MapObjectGroup | null {
    const map = options.activeMap.value;
    const sourceGroup = map.annotationGroups.find((group) => group.id === groupId);
    if (!sourceGroup) return null;
    if (map.annotationGroups.length >= MAX_MAP_OBJECT_GROUPS) {
      options.status.value = t("status.objectGroupCapacity", { count: MAX_MAP_OBJECT_GROUPS });
      return null;
    }
    const sourceItems = map.annotations.filter((annotation) => annotation.groupId === groupId);
    const center = objectGroupCenter(sourceItems);
    const requestedDelta = targetPosition
      ? { x: targetPosition.x - center.x, y: targetPosition.y - center.y }
      : { x: 16, y: 16 };
    const delta = clampGroupDelta(sourceItems.map((item) => item.position), requestedDelta, map);
    const group: MapObjectGroup = {
      id: createUid("annotation-group"),
      name: t("common.copyName", { name: sourceGroup.name })
    };
    const copies = sourceItems.map((annotation) => ({
      ...structuredClone(annotation),
      id: createUid("annotation"),
      groupId: group.id,
      position: {
        x: annotation.position.x + delta.x,
        y: annotation.position.y + delta.y
      }
    }));
    const before = annotationGroupContentState(map);
    const after: AnnotationGroupContentState = {
      groups: [...before.groups, group],
      annotations: [...before.annotations, ...copies]
    };
    commitAnnotationGroupContent(
      map,
      message("history.copyAnnotationGroup"),
      message("status.annotationGroupCopied"),
      before,
      after
    );
    selectedAnnotationIds.value = copies.map((annotation) => annotation.id);
    selectedAnnotationId.value = selectedAnnotationIds.value.at(-1) ?? null;
    selectedLabelId.value = null;
    selectedLabelIds.value = [];
    movingAnnotationGroupId.value = null;
    openObjectPanel("annotations");
    return group;
  }

  function removeAnnotationGroupWithContents(groupId: string): void {
    const map = options.activeMap.value;
    if (!map.annotationGroups.some((group) => group.id === groupId)) return;
    const removedIds = new Set(map.annotations.filter((annotation) => annotation.groupId === groupId).map((annotation) => annotation.id));
    const before = annotationGroupContentState(map);
    const after: AnnotationGroupContentState = {
      groups: before.groups.filter((group) => group.id !== groupId),
      annotations: before.annotations.filter((annotation) => annotation.groupId !== groupId)
    };
    commitAnnotationGroupContent(
      map,
      message("history.deleteAnnotationGroupContents"),
      message("status.annotationGroupDeleted"),
      before,
      after
    );
    selectedAnnotationIds.value = selectedAnnotationIds.value.filter((id) => !removedIds.has(id));
    if (selectedAnnotationId.value && removedIds.has(selectedAnnotationId.value)) {
      selectedAnnotationId.value = selectedAnnotationIds.value.at(-1) ?? null;
    }
    if (movingAnnotationGroupId.value === groupId) movingAnnotationGroupId.value = null;
  }

  function moveAnnotationsToGroup(ids: readonly string[], groupId: string | null): void {
    const map = options.activeMap.value;
    if (groupId !== null && !map.annotationGroups.some((group) => group.id === groupId)) return;
    const requested = new Set(ids);
    const before = map.annotations
      .filter((annotation) => requested.has(annotation.id))
      .map((annotation) => ({ id: annotation.id, groupId: annotation.groupId }));
    if (before.length === 0 || before.every((item) => item.groupId === groupId)) return;
    const after = before.map((item) => ({ id: item.id, groupId }));
    options.commitMapCommand(new ValueChangeCommand(
      message("history.editAnnotation"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const memberships = new Map(value.map((item) => [item.id, item.groupId]));
        for (const annotation of target.annotations) {
          if (memberships.has(annotation.id)) annotation.groupId = memberships.get(annotation.id) ?? null;
        }
      }
    ), map.mapId, message("status.annotationUpdated"), "appearance");
  }

  function removeSelectedAnnotations(): void {
    const ids = new Set(selectedAnnotationIds.value);
    if (ids.size === 0 && selectedAnnotationId.value) ids.add(selectedAnnotationId.value);
    if (ids.size === 0) return;
    const map = options.activeMap.value;
    const before = structuredClone(map.annotations);
    const after = before.filter((annotation) => !ids.has(annotation.id));
    if (before.length === after.length) return;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.deleteAnnotation"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (target) target.annotations = structuredClone(value);
      }
    ), map.mapId, message("status.annotationDeleted"), "appearance");
    selectedAnnotationIds.value = [];
    selectedAnnotationId.value = null;
    movingAnnotationGroupId.value = null;
  }

  function annotationGroupOpacity(groupId: string): number {
    const members = options.activeMap.value.annotations.filter((annotation) => annotation.groupId === groupId);
    if (members.length === 0) return 1;
    return members.reduce((sum, annotation) => sum + annotation.opacity, 0) / members.length;
  }

  function setAnnotationGroupOpacity(groupId: string, opacity: number): void {
    const map = options.activeMap.value;
    const members = map.annotations.filter((annotation) => annotation.groupId === groupId);
    const value = Math.max(0, Math.min(1, opacity));
    const before = members.map((annotation) => ({ id: annotation.id, opacity: annotation.opacity }));
    if (before.length === 0 || before.every((item) => item.opacity === value)) return;
    const after = before.map((item) => ({ ...item, opacity: value }));
    options.commitMapCommand(new ValueChangeCommand(
      message("history.transformAnnotationGroup"),
      before,
      after,
      (state) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const values = new Map(state.map((item) => [item.id, item.opacity]));
        for (const annotation of target.annotations) {
          if (values.has(annotation.id)) annotation.opacity = values.get(annotation.id)!;
        }
      },
      `annotation-group-opacity:${map.mapId}:${groupId}`
    ), map.mapId, message("status.annotationGroupTransformed"), "appearance");
  }

  function annotationGroupRotation(groupId: string): number {
    return groupRotation(options.activeMap.value.annotations.filter((annotation) => annotation.groupId === groupId));
  }

  function setAnnotationGroupRotation(groupId: string, rotation: number): void {
    const map = options.activeMap.value;
    const before: MapObjectTransformState[] = map.annotations
      .filter((annotation) => annotation.groupId === groupId)
      .map((annotation) => ({
        id: annotation.id,
        position: { ...annotation.position },
        rotation: annotation.rotation
      }));
    const after = rotatedGroupState(before, rotation, map);
    if (!after) return;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.transformAnnotationGroup"),
      before,
      after,
      (state) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const values = new Map(state.map((item) => [item.id, item]));
        for (const annotation of target.annotations) {
          const value = values.get(annotation.id);
          if (!value) continue;
          annotation.position = { ...value.position };
          annotation.rotation = value.rotation;
        }
      },
      `annotation-group-rotation:${map.mapId}:${groupId}`
    ), map.mapId, message("status.annotationGroupTransformed"), "appearance");
  }

  function commitAnnotationGroupContent(
    map: MapDocument,
    historyLabel: MessageDescriptor,
    statusMessage: MessageDescriptor,
    before: AnnotationGroupContentState,
    after: AnnotationGroupContentState
  ): void {
    options.commitMapCommand(new ValueChangeCommand(
      historyLabel,
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        target.annotationGroups = structuredClone(value.groups);
        target.annotations = structuredClone(value.annotations);
      }
    ), map.mapId, statusMessage, "appearance");
  }

  function setAllObjectsVisible(kind: ObjectGroupKind, visible: boolean): void {
    const map = options.activeMap.value;
    const items = kind === "label" ? map.labels : map.annotations;
    const before: ObjectVisibilityState[] = items.map((item) => ({
      id: item.id,
      visible: item.visible
    }));
    if (before.length === 0 || before.every((item) => item.visible === visible)) return;
    const after = before.map((item) => ({ ...item, visible }));
    options.commitMapCommand(new ValueChangeCommand(
      message(kind === "label" ? "history.editLabel" : "history.editAnnotation"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        const visibility = new Map(value.map((item) => [item.id, item.visible]));
        if (kind === "label") {
          target.labels = target.labels.map((label) => ({
            ...label,
            visible: visibility.get(label.id) ?? label.visible
          }));
        } else {
          target.annotations = target.annotations.map((annotation) => ({
            ...annotation,
            visible: visibility.get(annotation.id) ?? annotation.visible
          }));
        }
      }
    ), map.mapId, message(kind === "label" ? "status.labelUpdated" : "status.annotationUpdated"), objectGroupScope(kind));
  }

  function createObjectGroup(kind: ObjectGroupKind, name: string): MapObjectGroup | null {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const map = options.activeMap.value;
    const before = structuredClone(objectGroups(map, kind));
    if (before.length >= MAX_MAP_OBJECT_GROUPS) {
      options.status.value = t("status.objectGroupCapacity", { count: MAX_MAP_OBJECT_GROUPS });
      return null;
    }
    const group = { id: createUid(`${kind}-group`), name: trimmed };
    const after = [...before, group];
    options.commitMapCommand(new ValueChangeCommand(
      message(kind === "label" ? "history.addLabelGroup" : "history.addAnnotationGroup"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (target) setObjectGroups(target, kind, value);
      }
    ), map.mapId, message("status.objectGroupAdded", { name: trimmed }), objectGroupScope(kind));
    return group;
  }

  function renameObjectGroup(kind: ObjectGroupKind, id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const map = options.activeMap.value;
    const before = structuredClone(objectGroups(map, kind));
    const after = structuredClone(before);
    const group = after.find((item) => item.id === id);
    if (!group || group.name === trimmed) return;
    group.name = trimmed;
    options.commitMapCommand(new ValueChangeCommand(
      message("history.renameObjectGroup"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (target) setObjectGroups(target, kind, value);
      }
    ), map.mapId, message("status.objectGroupRenamed", { name: trimmed }), objectGroupScope(kind));
  }

  function removeObjectGroup(kind: ObjectGroupKind, id: string): void {
    const map = options.activeMap.value;
    if (!objectGroups(map, kind).some((group) => group.id === id)) return;
    const before: ObjectGroupState = {
      groups: structuredClone(objectGroups(map, kind)),
      memberships: objectItems(map, kind).map((item) => ({ id: item.id, groupId: item.groupId }))
    };
    const after: ObjectGroupState = {
      groups: before.groups.filter((group) => group.id !== id),
      memberships: before.memberships.map((item) => item.groupId === id ? { ...item, groupId: null } : item)
    };
    options.commitMapCommand(new ValueChangeCommand(
      message("history.deleteObjectGroup"),
      before,
      after,
      (value) => {
        const target = options.mapById(map.mapId);
        if (!target) return;
        setObjectGroups(target, kind, value.groups);
        const memberships = new Map(value.memberships.map((item) => [item.id, item.groupId]));
        for (const item of objectItems(target, kind)) item.groupId = memberships.get(item.id) ?? null;
      }
    ), map.mapId, message("status.objectGroupDeleted"), objectGroupScope(kind));
    if (kind === "annotation" && movingAnnotationGroupId.value === id) movingAnnotationGroupId.value = null;
  }

  function moveObjectToGroup(kind: ObjectGroupKind, id: string, groupId: string | null): void {
    const map = options.activeMap.value;
    if (groupId !== null && !objectGroups(map, kind).some((group) => group.id === groupId)) return;
    const item = objectItems(map, kind).find((candidate) => candidate.id === id);
    if (!item || item.groupId === groupId) return;
    if (kind === "label") patchLabel(id, { groupId });
    else patchAnnotation(id, { groupId });
  }

  function objectGroups(map: MapDocument, kind: ObjectGroupKind): MapObjectGroup[] {
    return kind === "label" ? map.labelGroups : map.annotationGroups;
  }

  function objectItems(map: MapDocument, kind: ObjectGroupKind): Array<{ id: string; groupId: string | null }> {
    return kind === "label" ? map.labels : map.annotations;
  }

  function setObjectGroups(map: MapDocument, kind: ObjectGroupKind, groups: readonly MapObjectGroup[]): void {
    if (kind === "label") map.labelGroups = structuredClone([...groups]);
    else map.annotationGroups = structuredClone([...groups]);
  }

  function objectGroupScope(kind: ObjectGroupKind): ObjectMutationScope {
    return kind === "annotation" ? "appearance" : "content";
  }

  function clampMapPoint(point: Point): Point {
    return {
      x: Math.max(0, Math.min(options.activeMap.value.width, point.x)),
      y: Math.max(0, Math.min(options.activeMap.value.height, point.y))
    };
  }

  function createLabelDuplicate(source: MapLabel, position?: Point): MapLabel {
    return {
      ...structuredClone(source),
      id: createUid("label"),
      position: clampMapPoint(position ?? { x: source.position.x + 16, y: source.position.y + 16 })
    };
  }

  function createAnnotationDuplicate(source: MapAnnotation, position?: Point): MapAnnotation {
    return {
      ...structuredClone(source),
      id: createUid("annotation"),
      position: clampMapPoint(position ?? { x: source.position.x + 16, y: source.position.y + 16 })
    };
  }

  function notifyObjectPreview(): void {
    triggerRef(options.activeMap);
    options.surfaceRevision.value += 1;
  }

  function sameScale(left: ObjectScaleValues, right: ObjectScaleValues): boolean {
    return left.scaleX === right.scaleX && left.scaleY === right.scaleY;
  }

  return {
    selectedLabelId,
    selectedLabelIds,
    selectedAnnotationId,
    selectedAnnotationIds,
    movingAnnotationGroupId,
    clearObjectSelection,
    clearLabelSelection,
    clearAnnotationSelection,
    normalizeObjectSelection,
    addLabel,
    selectLabel,
    patchLabel,
    removeLabel,
    removeSelectedLabels,
    duplicateLabel,
    beginObjectDuplicatePreview,
    commitObjectDuplicatePreview,
    cancelObjectDuplicatePreview,
    previewLabelPosition,
    commitLabelMove,
    previewLabelScale,
    commitLabelResize,
    selectLabelGroup,
    duplicateLabelGroup,
    moveLabelsToGroup,
    labelGroupOpacity,
    setLabelGroupOpacity,
    labelGroupRotation,
    setLabelGroupRotation,
    setAllLabelsVisible: (visible: boolean) => setAllObjectsVisible("label", visible),
    createLabelGroup: (name: string) => createObjectGroup("label", name),
    renameLabelGroup: (id: string, name: string) => renameObjectGroup("label", id, name),
    removeLabelGroup: (id: string) => removeObjectGroup("label", id),
    moveLabelToGroup: (id: string, groupId: string | null) => moveObjectToGroup("label", id, groupId),
    addAnnotation,
    selectAnnotation,
    patchAnnotation,
    removeAnnotation,
    removeSelectedAnnotations,
    duplicateAnnotation,
    previewAnnotationPosition,
    commitAnnotationMove,
    previewAnnotationScale,
    commitAnnotationResize,
    selectAnnotationGroup,
    beginAnnotationGroupMove,
    cancelAnnotationGroupMove,
    annotationGroupPositions,
    previewAnnotationGroupMove,
    commitAnnotationGroupMove,
    duplicateAnnotationGroup,
    removeAnnotationGroupWithContents,
    moveAnnotationsToGroup,
    annotationGroupOpacity,
    setAnnotationGroupOpacity,
    annotationGroupRotation,
    setAnnotationGroupRotation,
    setAllAnnotationsVisible: (visible: boolean) => setAllObjectsVisible("annotation", visible),
    createAnnotationGroup: (name: string) => createObjectGroup("annotation", name),
    renameAnnotationGroup: (id: string, name: string) => renameObjectGroup("annotation", id, name),
    removeAnnotationGroup: (id: string) => removeObjectGroup("annotation", id),
    moveAnnotationToGroup: (id: string, groupId: string | null) => moveObjectToGroup("annotation", id, groupId)
  };
}

function annotationGroupContentState(map: MapDocument): AnnotationGroupContentState {
  return {
    groups: structuredClone(map.annotationGroups),
    annotations: structuredClone(map.annotations)
  };
}

function labelGroupContentState(map: MapDocument): LabelGroupContentState {
  return {
    groups: structuredClone(map.labelGroups),
    labels: structuredClone(map.labels)
  };
}

function objectGroupCenter(items: readonly { position: Point }[]): Point {
  if (items.length === 0) return { x: 0, y: 0 };
  return {
    x: items.reduce((sum, item) => sum + item.position.x, 0) / items.length,
    y: items.reduce((sum, item) => sum + item.position.y, 0) / items.length
  };
}

function clampGroupDelta(points: readonly Point[], delta: Point, map: MapDocument): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    x: Math.max(-Math.min(...xs), Math.min(map.width - Math.max(...xs), delta.x)),
    y: Math.max(-Math.min(...ys), Math.min(map.height - Math.max(...ys), delta.y))
  };
}

function applyAnnotationPositions(map: MapDocument, values: readonly AnnotationPositionState[]): void {
  const positions = new Map(values.map((item) => [item.id, item.position]));
  for (const annotation of map.annotations) {
    const position = positions.get(annotation.id);
    if (position) annotation.position = { ...position };
  }
}

function sameAnnotationPositions(
  left: readonly AnnotationPositionState[],
  right: readonly AnnotationPositionState[]
): boolean {
  if (left.length !== right.length) return false;
  const positions = new Map(right.map((item) => [item.id, item.position]));
  return left.every((item) => {
    const position = positions.get(item.id);
    return Boolean(position && position.x === item.position.x && position.y === item.position.y);
  });
}

function groupRotation(items: readonly { rotation: number }[]): number {
  if (items.length === 0) return 0;
  const radians = items.map((item) => finiteRotation(item.rotation) * Math.PI / 180);
  const angle = Math.atan2(
    radians.reduce((sum, value) => sum + Math.sin(value), 0),
    radians.reduce((sum, value) => sum + Math.cos(value), 0)
  ) * 180 / Math.PI;
  return normalizeRotation(angle);
}

function rotatedGroupState(
  before: readonly MapObjectTransformState[],
  targetRotation: number,
  map: MapDocument
): MapObjectTransformState[] | null {
  if (before.length === 0) return null;
  const delta = normalizeRotation(targetRotation - groupRotation(before));
  if (Math.abs(delta) < 1e-6) return null;
  const center = objectGroupCenter(before);
  const radians = delta * Math.PI / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const rotated = before.map((item): MapObjectTransformState => {
    const x = item.position.x - center.x;
    const y = item.position.y - center.y;
    return {
      ...item,
      position: {
        x: center.x + x * cosine - y * sine,
        y: center.y + x * sine + y * cosine
      },
      rotation: normalizeRotation(item.rotation + delta)
    };
  });
  const correction = clampGroupDelta(rotated.map((item) => item.position), { x: 0, y: 0 }, map);
  return rotated.map((item): MapObjectTransformState => ({
    ...item,
    position: {
      x: item.position.x + correction.x,
      y: item.position.y + correction.y
    }
  }));
}

function finiteRotation(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function normalizeRotation(value: number): number {
  const normalized = ((finiteRotation(value) + 180) % 360 + 360) % 360 - 180;
  return Math.abs(normalized) < 1e-9 ? 0 : normalized;
}
