import type { MapDocument, Point } from "@wc2/domain";
import { areaIdLabelFont, areaLabelPosition } from "./area-id-labels";

export interface AreaPassageArrow {
  areaId: number;
  origin: Point;
  target: Point;
  mode: "both" | "outbound" | "inbound" | "blocked";
}
export interface AreaPassageOverlay {
  selectedId: number;
  arrows: AreaPassageArrow[];
}

const incomingIndexes = new WeakMap<MapDocument, {
  revision: number; adjacency: MapDocument["adjacency"]; incoming: Map<number, Set<number>>;
}>();

function incomingAreas(map: MapDocument, selectedId: number, revision?: number): Set<number> {
  if (revision === undefined) return new Set(Object.entries(map.adjacency)
    .filter(([, row]) => row.includes(selectedId)).map(([id]) => Number(id)));
  let index = incomingIndexes.get(map);
  if (!index || index.revision !== revision || index.adjacency !== map.adjacency) {
    const incoming = new Map<number, Set<number>>();
    for (const [source, row] of Object.entries(map.adjacency)) for (const target of row) {
      let ids = incoming.get(target);
      if (!ids) incoming.set(target, ids = new Set());
      ids.add(Number(source));
    }
    index = { revision, adjacency: map.adjacency, incoming };
    incomingIndexes.set(map, index);
  }
  return index.incoming.get(selectedId) ?? new Set();
}

export function collectAreaPassages(map: MapDocument, selection: readonly number[],
  versions: { revision?: number; geometryRevision?: number } = {}): AreaPassageOverlay | null {
  if (selection.length !== 1) return null;
  const selectedId = selection[0]!;
  if (!map.areas[selectedId]) return null;
  const origin = areaLabelPosition(map, selectedId, versions.geometryRevision);
  const outgoing = new Set(map.adjacency[selectedId] ?? []);
  const incoming = incomingAreas(map, selectedId, versions.revision);
  const blocked = new Set(map.blockedEdges);
  const directions = new Map<number, "inbound" | "outbound">();
  for (const edge of map.oneWayEdges ?? []) {
    if (edge.from === selectedId) directions.set(edge.to, "outbound");
    if (edge.to === selectedId) directions.set(edge.from, "inbound");
  }
  const arrows: AreaPassageArrow[] = [];
  for (const areaId of [...new Set([...outgoing, ...incoming])].sort((a, b) => a - b)) {
    if (!map.areas[areaId] || areaId === selectedId) continue;
    const target = areaLabelPosition(map, areaId, versions.geometryRevision);
    const key = `${Math.min(selectedId, areaId)}:${Math.max(selectedId, areaId)}`;
    const mode = blocked.has(key) ? "blocked" : directions.get(areaId)
      ?? (outgoing.has(areaId) && incoming.has(areaId) ? "both" : outgoing.has(areaId) ? "outbound" : "inbound");
    arrows.push({ areaId, origin: { ...origin }, target: { ...target }, mode });
  }
  return { selectedId, arrows };
}

export function passageArrowSegments(arrow: AreaPassageArrow, width: number, wrapX: boolean, zoom: number,
  clearance: { origin: number; target: number } = { origin: 15, target: 15 }) {
  let dx = arrow.target.x - arrow.origin.x;
  if (wrapX && Math.abs(dx) > width / 2) dx -= Math.sign(dx) * width;
  const dy = arrow.target.y - arrow.origin.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return [];
  const scale = Math.max(0.0001, zoom);
  const ux = dx / distance, uy = dy / distance;
  const startMargin = clearance.origin / scale;
  const endMargin = clearance.target / scale;
  const visibleLength = distance - startMargin - endMargin;
  if (visibleLength < 2 / scale) return [];
  const head = Math.min(8 / scale, visibleLength * 0.3);
  return (wrapX ? [-width, 0, width] : [0]).map(offset => ({
    start: { x: arrow.origin.x + ux * startMargin + offset, y: arrow.origin.y + uy * startMargin },
    end: { x: arrow.origin.x + dx - ux * endMargin + offset, y: arrow.target.y - uy * endMargin },
    ux, uy, head
  }));
}

const arrowPaths = new WeakMap<AreaPassageOverlay, {
  zoom: number; width: number; wrapX: boolean; paths: Map<AreaPassageArrow["mode"], Path2D>;
}>();

function passagePaths(context: CanvasRenderingContext2D, map: MapDocument, overlay: AreaPassageOverlay, zoom: number) {
  const cached = arrowPaths.get(overlay);
  if (cached?.zoom === zoom && cached.width === map.width && cached.wrapX === map.wrapX) return cached.paths;
  const paths = new Map<AreaPassageArrow["mode"], Path2D>();
  context.font = areaIdLabelFont(1, true);
  const labelClearance = (id: number) => Math.hypot(context.measureText(String(id)).width / 2, 7.5) + 6;
  const originClearance = labelClearance(overlay.selectedId);
  for (const arrow of overlay.arrows) {
    let path = paths.get(arrow.mode);
    if (!path) paths.set(arrow.mode, path = new Path2D());
    const clearance = { origin: originClearance, target: labelClearance(arrow.areaId) };
    for (const { start, end, ux, uy, head } of passageArrowSegments(arrow, map.width, map.wrapX, zoom, clearance)) {
      path.moveTo(start.x, start.y);
      path.lineTo(end.x, end.y);
      const tip = (at: Point, direction: number) => {
        path.moveTo(at.x - ux * head * direction - uy * head * 0.55, at.y - uy * head * direction + ux * head * 0.55);
        path.lineTo(at.x, at.y);
        path.lineTo(at.x - ux * head * direction + uy * head * 0.55, at.y - uy * head * direction - ux * head * 0.55);
      };
      if (arrow.mode !== "blocked") {
        if (arrow.mode !== "inbound") tip(end, 1);
        if (arrow.mode !== "outbound") tip(start, -1);
      }
    }
  }
  arrowPaths.set(overlay, { zoom, width: map.width, wrapX: map.wrapX, paths });
  return paths;
}

export function drawAreaPassages(context: CanvasRenderingContext2D, map: MapDocument,
  overlay: AreaPassageOverlay, zoom: number): void {
  const scale = Math.max(0.0001, zoom);
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  const paths = passagePaths(context, map, overlay, zoom);
  for (const [mode, path] of paths) {
    context.setLineDash(mode === "blocked" ? [5 / scale, 4 / scale] : []);
    context.strokeStyle = "rgba(255,248,230,0.9)";
    context.lineWidth = 6 / scale;
    context.stroke(path);
    context.strokeStyle = mode === "blocked" ? "#62666b" : mode === "inbound" ? "#784016" : "#123f32";
    context.lineWidth = 2.5 / scale;
    context.stroke(path);
  }
  context.restore();
}
