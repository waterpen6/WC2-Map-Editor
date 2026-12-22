import { MIN_MAP_OBJECT_SCALE, type MapDocument, type Point, type Rect } from "@wc2/domain";
import { annotationBounds, mapLabelBounds } from "@wc2/render-primitives";

export type MapObjectKind = "label" | "annotation";
export type ObjectResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface ObjectSelectionGeometry {
  kind: MapObjectKind;
  id: string;
  origin: Point;
  bounds: Rect;
  scaleX: number;
  scaleY: number;
}

export interface ObjectResizeHandlePoint extends Point {
  handle: ObjectResizeHandle;
  cursor: string;
}

export function selectedObjectGeometry(
  map: MapDocument,
  selectedLabelId: string | null,
  selectedAnnotationId: string | null
): ObjectSelectionGeometry | null {
  const label = selectedLabelId ? map.labels.find((item) => item.id === selectedLabelId) : undefined;
  if (label) {
    return {
      kind: "label",
      id: label.id,
      origin: { ...label.position },
      bounds: mapLabelBounds(label),
      scaleX: finiteScale(label.scaleX),
      scaleY: finiteScale(label.scaleY)
    };
  }
  const annotation = selectedAnnotationId
    ? map.annotations.find((item) => item.id === selectedAnnotationId)
    : undefined;
  if (!annotation) return null;
  return {
    kind: "annotation",
    id: annotation.id,
    origin: { ...annotation.position },
    bounds: annotationBounds(annotation),
    scaleX: finiteScale(annotation.scaleX),
    scaleY: finiteScale(annotation.scaleY)
  };
}

export function objectResizeHandles(bounds: Rect): ObjectResizeHandlePoint[] {
  const left = bounds.x;
  const centerX = bounds.x + bounds.width / 2;
  const right = bounds.x + bounds.width;
  const top = bounds.y;
  const centerY = bounds.y + bounds.height / 2;
  const bottom = bounds.y + bounds.height;
  return [
    { handle: "nw", cursor: "nwse-resize", x: left, y: top },
    { handle: "ne", cursor: "nesw-resize", x: right, y: top },
    { handle: "se", cursor: "nwse-resize", x: right, y: bottom },
    { handle: "sw", cursor: "nesw-resize", x: left, y: bottom },
    { handle: "n", cursor: "ns-resize", x: centerX, y: top },
    { handle: "e", cursor: "ew-resize", x: right, y: centerY },
    { handle: "s", cursor: "ns-resize", x: centerX, y: bottom },
    { handle: "w", cursor: "ew-resize", x: left, y: centerY }
  ];
}

export function objectResizeHandleAt(
  geometry: ObjectSelectionGeometry,
  point: Point,
  zoom: number
): ObjectResizeHandlePoint | null {
  const radius = 8 / Math.max(0.05, zoom);
  return objectResizeHandles(geometry.bounds).find((handle) => (
    Math.abs(point.x - handle.x) <= radius && Math.abs(point.y - handle.y) <= radius
  )) ?? null;
}

export function resizedObjectScale(
  geometry: ObjectSelectionGeometry,
  handle: ObjectResizeHandle,
  point: Point,
  preserveAspectRatio = false
): { scaleX: number; scaleY: number } {
  const startHandle = objectResizeHandles(geometry.bounds).find((item) => item.handle === handle)!;
  const horizontal = handle.includes("e") || handle.includes("w");
  const vertical = handle.includes("n") || handle.includes("s");
  if (preserveAspectRatio) {
    const dx = horizontal ? Math.abs(startHandle.x - geometry.origin.x) : 0;
    const dy = vertical ? Math.abs(startHandle.y - geometry.origin.y) : 0;
    const ratio = (Math.abs(point.x - geometry.origin.x) * dx + Math.abs(point.y - geometry.origin.y) * dy)
      / Math.max(1e-12, dx * dx + dy * dy);
    
    const scale = Math.max(ratio, MIN_MAP_OBJECT_SCALE / geometry.scaleX, MIN_MAP_OBJECT_SCALE / geometry.scaleY);
    return { scaleX: geometry.scaleX * scale, scaleY: geometry.scaleY * scale };
  }
  let scaleX = geometry.scaleX;
  let scaleY = geometry.scaleY;
  if (horizontal) {
    const ratio = Math.abs(point.x - geometry.origin.x)
      / Math.max(1e-6, Math.abs(startHandle.x - geometry.origin.x));
    scaleX = clampScale(geometry.scaleX * ratio);
  }
  if (vertical) {
    const ratio = Math.abs(point.y - geometry.origin.y)
      / Math.max(1e-6, Math.abs(startHandle.y - geometry.origin.y));
    scaleY = clampScale(geometry.scaleY * ratio);
  }
  return { scaleX, scaleY };
}

function finiteScale(value: number): number {
  return Number.isFinite(value) ? clampScale(value) : 1;
}

function clampScale(value: number): number {
  return Math.max(MIN_MAP_OBJECT_SCALE, value);
}
