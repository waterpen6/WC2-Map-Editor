import type { MapDocument, Point } from "./types";
import { MIN_SPLIT_AREA_CELLS, minimumSplitAreaCells } from "./area-split-policy";
import { areaSplitWorkspace } from "./area-split-workspace";
import { PackedRTree } from './spatial-index';

 
export function completeAreaSplitCells(map: MapDocument, areaId: number, points: readonly Point[]): number[] {
  const area = map.areas[areaId];
  if (!area || points.length === 0) return [];
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const startX = Math.floor(area.bounds.x / map.gridSize);
  const startY = Math.max(0, Math.floor(area.bounds.y / map.gridSize));
  const columns = Math.min(gridWidth, Math.ceil(area.bounds.width / map.gridSize));
  const rows = Math.min(gridHeight, Math.ceil((area.bounds.y + area.bounds.height) / map.gridSize)) - startY;
  if (columns * rows < MIN_SPLIT_AREA_CELLS * 2) return [];
  const frame = strokeFrame(points);
  const tolerance = map.gridSize * 2;
  const strokeSegments = new PackedRTree(points.slice(1).map((b, i) => {
    const a = points[i]!;
    return { bounds: { x: Math.min(a.x, b.x) - tolerance, y: Math.min(a.y, b.y) - tolerance,
      width: Math.abs(b.x - a.x) + tolerance * 2, height: Math.abs(b.y - a.y) + tolerance * 2 }, value: { a, b } };
  }));
  const cellIndex = (local: number): number => {
    const rawX = startX + local % columns;
    const x = map.wrapX ? (rawX % gridWidth + gridWidth) % gridWidth : rawX;
    return (startY + Math.floor(local / columns)) * gridWidth + x;
  };
  const offset = (local: number): Point => {
    const index = cellIndex(local);
    let x = (index % gridWidth + 0.5) * map.gridSize - frame.point.x;
    if (map.wrapX) x -= Math.round(x / map.width) * map.width;
    return { x, y: (Math.floor(index / gridWidth) + 0.5) * map.gridSize - frame.point.y };
  };
  let anchor = -1;
  let nearest = Number.POSITIVE_INFINITY;
  for (let local = 0; local < columns * rows; local += 1) {
    if (map.areaIds[cellIndex(local)] !== areaId) continue;
    const delta = offset(local);
    const distance = delta.x * delta.x + delta.y * delta.y;
    if (distance < nearest) {
      nearest = distance;
      anchor = local;
    }
  }
  if (anchor < 0) return [];

  const workspace = areaSplitWorkspace(columns * rows);
  const { labels, queue, component, parents } = workspace;
  const adjacent = (local: number, visit: (neighbor: number) => void): void => {
    const x = local % columns;
    const y = Math.floor(local / columns);
    if (x > 0) visit(local - 1);
    else if (map.wrapX && columns === gridWidth && columns > 1) visit(local + columns - 1);
    if (x + 1 < columns) visit(local + 1);
    else if (map.wrapX && columns === gridWidth && columns > 1) visit(local - columns + 1);
    if (y > 0) visit(local - columns);
    if (y + 1 < rows) visit(local + columns);
  };
  const followsStroke = (detached: number[]): boolean => {
    
    
    
    const cells = new Set(detached);
    for (const cell of detached) {
      const x = cell % gridWidth, y = Math.floor(cell / gridWidth);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (ny! < 0 || ny! >= gridHeight || !map.wrapX && (nx! < 0 || nx! >= gridWidth)) continue;
        const neighbor = ny! * gridWidth + (nx! + gridWidth) % gridWidth;
        if (map.areaIds[neighbor] !== areaId || cells.has(neighbor)) continue;
        const point = { x: (x + nx! + 1) * map.gridSize / 2, y: (y + ny! + 1) * map.gridSize / 2 };
        if (!strokeSegments.search({ ...point, width: 0, height: 0 }).some(({ a, b }) => {
          const dx = b.x - a.x, dy = b.y - a.y;
          const ratio = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          return Math.hypot(point.x - a.x - ratio * dx, point.y - a.y - ratio * dy) <= tolerance;
        })) return false;
      }
    }
    return true;
  };
  let head = 0;
  let tail = 1;
  component[0] = anchor;
  labels[anchor] = 1;
  parents[anchor] = -1;
  let parent = anchor;
  const collect = (local: number): void => {
    if (labels[local] || map.areaIds[cellIndex(local)] !== areaId) return;
    labels[local] = 1;
    parents[local] = parent;
    component[tail++] = local;
  };
  while (head < tail) {
    parent = component[head++]!;
    adjacent(parent, collect);
  }
  const componentCount = tail;
  const minimum = minimumSplitAreaCells(componentCount);
  if (componentCount < minimum * 2) return [];

  
  const { x: centerX, y: centerY } = offset(anchor);
  const seedDistance = Math.max(map.gridSize, Math.sqrt(componentCount) * map.gridSize * 0.25);
  const normal = { x: -frame.direction.y * seedDistance, y: frame.direction.x * seedDistance };
  let left = anchor;
  let right = anchor;
  let leftDistance = Number.POSITIVE_INFINITY;
  let rightDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < tail; index += 1) {
    const local = component[index]!;
    const delta = offset(local);
    const toLeft = (delta.x - centerX - normal.x) ** 2 + (delta.y - centerY - normal.y) ** 2;
    const toRight = (delta.x - centerX + normal.x) ** 2 + (delta.y - centerY + normal.y) ** 2;
    if (toLeft < leftDistance) { leftDistance = toLeft; left = local; }
    if (toRight < rightDistance) { rightDistance = toRight; right = local; }
  }
  if (left === right) {
    const origin = offset(left);
    let farthest = -1;
    for (let index = 0; index < tail; index += 1) {
      const local = component[index]!;
      const delta = offset(local);
      const distance = (delta.x - origin.x) ** 2 + (delta.y - origin.y) ** 2;
      if (distance > farthest) { farthest = distance; right = local; }
    }
  }
  for (let index = 0; index < tail; index += 1) labels[component[index]!] = 0;
  labels[left] = 1;
  labels[right] = 2;
  queue[0] = left;
  queue[1] = right;
  head = 0;
  tail = 2;
  const counts = [0, 1, 1];
  let owner = 1;
  const grow = (local: number): void => {
    if (labels[local] || map.areaIds[cellIndex(local)] !== areaId) return;
    labels[local] = owner;
    counts[owner] = counts[owner]! + 1;
    queue[tail++] = local;
  };
  
  while (head < tail) {
    const local = queue[head++]!;
    owner = labels[local]!;
    adjacent(local, grow);
  }
  if (Math.min(counts[1]!, counts[2]!) < minimum) {
    const { subtree } = workspace;
    for (let index = 0; index < componentCount; index += 1) subtree[component[index]!] = 1;
    for (let index = componentCount - 1; index > 0; index -= 1) {
      const local = component[index]!;
      const parent = parents[local]!;
      subtree[parent] = subtree[parent]! + subtree[local]!;
    }
    let branch = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let index = 1; index < componentCount; index += 1) {
      const local = component[index]!;
      const size = subtree[local]!;
      if (size < minimum || componentCount - size < minimum) continue;
      const delta = offset(local);
      const score = Math.hypot(delta.x - centerX, delta.y - centerY) / seedDistance +
        Math.abs(componentCount - size * 2) / componentCount;
      if (score < bestScore) { bestScore = score; branch = local; }
    }
    if (branch < 0) return [];
    
    const branchIsDetached = subtree[branch]! <= componentCount / 2;
    const detached: number[] = [];
    for (let index = 0; index < componentCount; index += 1) {
      const local = component[index]!;
      labels[local] = local === branch || parents[local]! >= 0 && labels[parents[local]!] === 1 ? 1 : 2;
      if ((labels[local] === 1) === branchIsDetached) detached.push(cellIndex(local));
    }
    return followsStroke(detached) ? detached : [];
  }
  const detachedOwner = counts[1]! <= counts[2]! ? 1 : 2;
  const detached: number[] = [];
  for (let index = 0; index < tail; index += 1) {
    const local = queue[index]!;
    if (labels[local] === detachedOwner) detached.push(cellIndex(local));
  }
  return followsStroke(detached) ? detached : [];
}

function strokeFrame(points: readonly Point[]): { point: Point; direction: Point } {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += Math.hypot(points[index]!.x - points[index - 1]!.x, points[index]!.y - points[index - 1]!.y);
  }
  let remaining = total * 0.5;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    if (remaining <= length) return {
      point: { x: start.x + dx * remaining / length, y: start.y + dy * remaining / length },
      direction: { x: dx / length, y: dy / length }
    };
    remaining -= length;
  }
  return { point: points[0]!, direction: { x: 1, y: 0 } };
}
