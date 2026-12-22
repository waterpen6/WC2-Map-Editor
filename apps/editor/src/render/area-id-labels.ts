import { areaAtPoint, type MapArea, type MapDocument, type Point, type Rect } from "@wc2/domain";
import { currentUiRenderPalette } from "./ui-palette";

export interface AreaIdLabel {
  id: number;
  position: Point;
  selected: boolean;
}

export function areaIdLabelFont(zoom: number, selected: boolean): string {
  const fontSize = (selected ? 15 : 12) / Math.max(zoom, 0.0001);
  return `800 ${fontSize}px "Cascadia Mono", "Consolas", monospace`;
}

export function collectAreaIdLabels(
  map: MapDocument,
  visible: Rect,
  selectedIds: readonly number[],
  showAll: boolean,
  geometryRevision?: number
): AreaIdLabel[] {
  const selected = new Set(selectedIds);
  const ids = showAll
    ? Object.keys(map.areas).map(Number).sort((left, right) => left - right)
    : [...selected].sort((left, right) => left - right);
  const labels: AreaIdLabel[] = [];
  for (const id of ids) {
    const area = map.areas[id];
    if (!area) continue;
    const position = areaLabelPosition(map, id, geometryRevision);
    if (!contains(visible, position)) continue;
    labels.push({ id, position, selected: selected.has(id) });
  }
  return labels;
}

export function drawAreaIdLabels(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  visible: Rect,
  zoom: number,
  selectedIds: readonly number[],
  showAll: boolean,
  priorityIds: readonly number[] = [],
  geometryRevision?: number
): void {
  const labels = collectAreaIdLabels(map, visible, selectedIds, showAll, geometryRevision);
  if (labels.length === 0) return;
  const priorities = new Map(priorityIds.map((id, index) => [id, index]));
  const priority = (label: AreaIdLabel) => priorities.get(label.id)
    ?? priorityIds.length + (label.selected ? 0 : 1);
  labels.sort((left, right) => priority(left) - priority(right) || left.id - right.id);
  const occupied = new Map<string, Rect[]>();
  const safeZoom = Math.max(zoom, 0.0001);
  context.save();
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  context.setLineDash([]);
  const palette = currentUiRenderPalette();
  for (const label of labels) {
    const text = String(label.id);
    const strokeWidth = label.selected ? 4 : 3.2;
    context.font = areaIdLabelFont(1, label.selected);
    const metrics = context.measureText(text);
    const width = metrics.width + strokeWidth + 6;
    const height = Math.max(label.selected ? 15 : 12,
      metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) + strokeWidth + 6;
    
    if (!reserveLabelSpace({ x: label.position.x * safeZoom - width / 2,
      y: label.position.y * safeZoom - height / 2, width, height }, occupied)) continue;
    context.font = areaIdLabelFont(safeZoom, label.selected);
    context.lineWidth = strokeWidth / safeZoom;
    context.strokeStyle = palette.areaIdStroke;
    context.fillStyle = label.selected ? palette.areaIdSelected : palette.areaId;
    context.globalAlpha = 1;
    context.strokeText(text, label.position.x, label.position.y);
    context.fillText(text, label.position.x, label.position.y);
  }
  context.restore();
}

function reserveLabelSpace(bounds: Rect, occupied: Map<string, Rect[]>): boolean {
  const keys: string[] = [];
  for (let y = Math.floor(bounds.y / 64); y <= Math.floor((bounds.y + bounds.height) / 64); y++) {
    for (let x = Math.floor(bounds.x / 64); x <= Math.floor((bounds.x + bounds.width) / 64); x++) {
      const key = `${x}:${y}`;
      if (occupied.get(key)?.some(other => bounds.x < other.x + other.width
        && bounds.x + bounds.width > other.x && bounds.y < other.y + other.height
        && bounds.y + bounds.height > other.y)) return false;
      keys.push(key);
    }
  }
  for (const key of keys) {
    const bucket = occupied.get(key);
    if (bucket) bucket.push(bounds);
    else occupied.set(key, [bounds]);
  }
  return true;
}

const interiorPositions = new WeakMap<MapArea, Point>();
const labelPositions = new WeakMap<MapDocument, {
  revision: number; areaIds: Int16Array;
  positions: Map<number, { anchors: string; position: Point }>;
}>();

export function areaLabelPosition(map: MapDocument, areaId: number, geometryRevision?: number): Point {
  if (geometryRevision === undefined) return resolveAreaLabelPosition(map, areaId);
  let cache = labelPositions.get(map);
  if (!cache || cache.revision !== geometryRevision || cache.areaIds !== map.areaIds) {
    cache = { revision: geometryRevision, areaIds: map.areaIds, positions: new Map() };
    labelPositions.set(map, cache);
  }
  const area = map.areas[areaId]!;
  const anchors = [area.anchors.army, area.anchors.construction, area.anchors.installation]
    .map(point => `${point.x},${point.y}`).join(':');
  const cached = cache.positions.get(areaId);
  if (cached?.anchors === anchors) return cached.position;
  const position = { ...resolveAreaLabelPosition(map, areaId) };
  cache.positions.set(areaId, { anchors, position });
  return position;
}

function resolveAreaLabelPosition(map: MapDocument, areaId: number): Point {
  const area = map.areas[areaId]!;
  for (const position of [area.anchors.army, area.anchors.construction, area.anchors.installation]) {
    if (areaAtPoint(map, position) === areaId) return position;
  }
  const cached = interiorPositions.get(area);
  if (cached && areaAtPoint(map, cached) === areaId) return cached;
  const grid = map.gridSize, columns = map.width / grid, rows = map.height / grid;
  const centerX = area.bounds.x + area.bounds.width / 2, centerY = area.bounds.y + area.bounds.height / 2;
  const at = (x: number, y: number): number => {
    if (map.wrapX) x = (x % columns + columns) % columns;
    return x < 0 || x >= columns || y < 0 || y >= rows ? -1 : map.areaIds[y * columns + x]!;
  };
  let best: Point | undefined, score = Infinity;
  for (let y = Math.max(0, Math.floor(area.bounds.y / grid)); y < Math.min(rows, Math.ceil((area.bounds.y + area.bounds.height) / grid)); y++) {
    for (let x = Math.floor(area.bounds.x / grid); x < Math.ceil((area.bounds.x + area.bounds.width) / grid); x++) {
      if (at(x, y) !== areaId) continue;
      const wx = (x + .5) * grid, wy = (y + .5) * grid;
      const interior = at(x-1,y) === areaId && at(x+1,y) === areaId && at(x,y-1) === areaId && at(x,y+1) === areaId;
      const distance = (wx-centerX)**2 + (wy-centerY)**2 + (interior ? 0 : map.width**2 + map.height**2);
      if (distance < score) { score = distance; best = { x: (wx % map.width + map.width) % map.width, y: wy }; }
    }
  }
  
  const result = best ?? area.anchors.army;
  interiorPositions.set(area, result);
  return result;
}

function contains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}
