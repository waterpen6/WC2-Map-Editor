export type MapObjectDragKind = "label" | "annotation";
export type MapObjectGroupDragKind = MapObjectDragKind;
export const LABEL_GROUP_DRAG_TYPE = "application/x-wc2-label-group";
export const ANNOTATION_GROUP_DRAG_TYPE = "application/x-wc2-annotation-group";

interface ActiveMapObjectDrag {
  kind: MapObjectDragKind;
  id: string;
}

interface ActiveMapObjectGroupDrag {
  kind: MapObjectGroupDragKind;
  id: string;
}

let activeDrag: ActiveMapObjectDrag | null = null;
let activeGroupDrag: ActiveMapObjectGroupDrag | null = null;

function dragType(kind: MapObjectDragKind): string {
  return `application/x-wc2-${kind}-instance`;
}

function groupDragType(kind: MapObjectGroupDragKind): string {
  return kind === "label" ? LABEL_GROUP_DRAG_TYPE : ANNOTATION_GROUP_DRAG_TYPE;
}

export function beginMapObjectDrag(event: DragEvent, kind: MapObjectDragKind, id: string): void {
  activeGroupDrag = null;
  activeDrag = { kind, id };
  const transfer = event.dataTransfer;
  if (!transfer) return;
  transfer.effectAllowed = "move";
  transfer.setData(dragType(kind), id);
  transfer.setData("text/plain", id);
}

export function hasMapObjectDrag(event: DragEvent, kind: MapObjectDragKind): boolean {
  return activeDrag?.kind === kind
    || Array.from(event.dataTransfer?.types ?? []).includes(dragType(kind));
}

export function mapObjectIdFromDrop(event: DragEvent, kind: MapObjectDragKind): string | null {
  if (!hasMapObjectDrag(event, kind)) return null;
  return event.dataTransfer?.getData(dragType(kind))
    || (activeDrag?.kind === kind ? activeDrag.id : null);
}

export function endMapObjectDrag(): void {
  activeDrag = null;
}

export function beginMapObjectGroupDrag(
  event: DragEvent,
  kind: MapObjectGroupDragKind,
  groupId: string
): void {
  activeDrag = null;
  const transfer = event.dataTransfer;
  if (!transfer) {
    activeGroupDrag = null;
    return;
  }
  activeGroupDrag = { kind, id: groupId };
  transfer.effectAllowed = "copy";
  transfer.setData(groupDragType(kind), groupId);
  transfer.setData("text/plain", groupId);
}

export function hasMapObjectGroupDrag(event: DragEvent, kind: MapObjectGroupDragKind): boolean {
  return activeGroupDrag?.kind === kind
    || Array.from(event.dataTransfer?.types ?? []).includes(groupDragType(kind));
}

export function mapObjectGroupIdFromDrop(event: DragEvent, kind: MapObjectGroupDragKind): string | null {
  if (!hasMapObjectGroupDrag(event, kind)) return null;
  return event.dataTransfer?.getData(groupDragType(kind))
    || (activeGroupDrag?.kind === kind ? activeGroupDrag.id : null);
}

export function endMapObjectGroupDrag(): void {
  activeGroupDrag = null;
}

export function beginAnnotationGroupDrag(event: DragEvent, groupId: string): void {
  beginMapObjectGroupDrag(event, "annotation", groupId);
}

export function hasAnnotationGroupDrag(event: DragEvent): boolean {
  return hasMapObjectGroupDrag(event, "annotation");
}

export function annotationGroupIdFromDrop(event: DragEvent): string | null {
  return mapObjectGroupIdFromDrop(event, "annotation");
}

export function endAnnotationGroupDrag(): void {
  endMapObjectGroupDrag();
}

export function beginLabelGroupDrag(event: DragEvent, groupId: string): void {
  beginMapObjectGroupDrag(event, "label", groupId);
}

export function hasLabelGroupDrag(event: DragEvent): boolean {
  return hasMapObjectGroupDrag(event, "label");
}

export function labelGroupIdFromDrop(event: DragEvent): string | null {
  return mapObjectGroupIdFromDrop(event, "label");
}

export function endLabelGroupDrag(): void {
  endMapObjectGroupDrag();
}
