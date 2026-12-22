import type { Rect } from "@wc2/domain";
import { BOUNDARY_INSTANCE_STRIDE } from "./boundary-instance-geometry";

export interface BoundaryGeometryBatch { offset: number; count: number; bounds: Rect }
export interface BoundarySpatialIndex { order: Uint32Array; batches: BoundaryGeometryBatch[] }
const CELL_SIZE = 512;


export function indexBoundaryGeometry(source: Float32Array, width: number, height: number): BoundarySpatialIndex {
  const columns = Math.max(1, Math.min(128, Math.ceil(width / CELL_SIZE)));
  const rows = Math.max(1, Math.min(128, Math.ceil(height / CELL_SIZE)));
  const cellWidth = Math.max(1, width / columns), cellHeight = Math.max(1, height / rows);
  const counts = new Uint32Array(columns * rows);
  const cell = (offset: number): number => {
    const column = Math.max(0, Math.min(columns - 1, Math.floor((source[offset]! + source[offset + 2]!) / 2 / cellWidth)));
    const row = Math.max(0, Math.min(rows - 1, Math.floor((source[offset + 1]! + source[offset + 3]!) / 2 / cellHeight)));
    return row * columns + column;
  };
  for (let offset = 0; offset + 3 < source.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    if (validBoundarySegment(source, offset)) counts[cell(offset)]! += 1;
  }
  const starts = new Uint32Array(counts.length);
  let total = 0;
  for (let i = 0; i < counts.length; i++) { starts[i] = total; total += counts[i]!; }
  const cursors = starts.slice();
  const extents = new Float64Array(counts.length * 4);
  for (let i = 0; i < counts.length; i++) {
    extents[i * 4] = extents[i * 4 + 1] = Infinity;
    extents[i * 4 + 2] = extents[i * 4 + 3] = -Infinity;
  }
  const order = new Uint32Array(total);
  for (let offset = 0; offset + 3 < source.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    if (!validBoundarySegment(source, offset)) continue;
    const index = cell(offset), target = cursors[index]!;
    cursors[index] = target + 1;
    order[target] = offset / BOUNDARY_INSTANCE_STRIDE;
    const e = index * 4;
    extents[e] = Math.min(extents[e]!, source[offset]!, source[offset + 2]!);
    extents[e + 1] = Math.min(extents[e + 1]!, source[offset + 1]!, source[offset + 3]!);
    extents[e + 2] = Math.max(extents[e + 2]!, source[offset]!, source[offset + 2]!);
    extents[e + 3] = Math.max(extents[e + 3]!, source[offset + 1]!, source[offset + 3]!);
  }
  const batches: BoundaryGeometryBatch[] = [];
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue;
    const e = i * 4;
    batches.push({ offset: starts[i]!, count: counts[i]!, bounds: { x: extents[e]!, y: extents[e + 1]!,
      width: extents[e + 2]! - extents[e]!, height: extents[e + 3]! - extents[e + 1]! } });
  }
  return { order, batches };
}

export function validBoundarySegment(source: Float32Array, offset: number): boolean {
  return Number.isFinite(source[offset]) && Number.isFinite(source[offset + 1])
    && Number.isFinite(source[offset + 2]) && Number.isFinite(source[offset + 3])
    && (source[offset] !== source[offset + 2] || source[offset + 1] !== source[offset + 3]);
}

export function packBoundaryGeometry(source: Float32Array, width: number, height: number,
  spatial = indexBoundaryGeometry(source, width, height)): { data: Float32Array; batches: BoundaryGeometryBatch[] } {
  const data = new Float32Array(source.length);
  for (let index = 0; index < spatial.order.length; index++) {
    const start = spatial.order[index]! * BOUNDARY_INSTANCE_STRIDE;
    const target = index * BOUNDARY_INSTANCE_STRIDE;
    for (let j = 0; j < BOUNDARY_INSTANCE_STRIDE; j++) data[target + j] = source[start + j]!;
  }
  return { data, batches: spatial.batches };
}

export function visibleBoundaryRanges(batches: readonly BoundaryGeometryBatch[], visible: Rect): Array<{ offset: number; count: number }> {
  const ranges: Array<{ offset: number; count: number }> = [];
  for (const batch of batches) {
    const b = batch.bounds;
    if (b.x > visible.x + visible.width || b.x + b.width < visible.x
      || b.y > visible.y + visible.height || b.y + b.height < visible.y) continue;
    const previous = ranges.at(-1);
    if (previous && previous.offset + previous.count === batch.offset) previous.count += batch.count;
    else ranges.push({ offset: batch.offset, count: batch.count });
  }
  return ranges;
}
