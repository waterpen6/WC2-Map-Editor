import { NATIVE_GRID_SIZE, type MapDocument } from '@wc2/domain';

export interface SourcePreviewShape { areaId: number; loops: Float64Array[] }
interface Edge { areaId: number; end: number; x: number; step: number }

 
export function rasterizeSourcePreview(map: MapDocument, shapes: SourcePreviewShape[]): Int16Array {
  const width = map.width / NATIVE_GRID_SIZE, height = map.height / NATIVE_GRID_SIZE;
  const starts: Edge[][] = Array.from({ length: height }, () => []);
  for (const shape of shapes) {
    if (!map.areas[shape.areaId]) throw new Error('Unknown source face');
    for (const loop of shape.loops) {
      if (loop.length < 6 || loop.length % 2) throw new Error('Invalid source face loop');
      for (let at = 0; at < loop.length; at += 2) {
        const next = (at + 2) % loop.length;
        let x0 = loop[at]! / NATIVE_GRID_SIZE, y0 = loop[at + 1]! / NATIVE_GRID_SIZE;
        let x1 = loop[next]! / NATIVE_GRID_SIZE, y1 = loop[next + 1]! / NATIVE_GRID_SIZE;
        if (![x0, y0, x1, y1].every(Number.isFinite)) throw new Error('Invalid source face coordinate');
        if (y0 === y1) continue;
        if (y0 > y1) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0]; }
        const first = Math.max(0, Math.ceil(y0 - .5)), end = Math.min(height, Math.ceil(y1 - .5));
        if (first >= end) continue;
        const step = (x1 - x0) / (y1 - y0);
        starts[first]!.push({ areaId: shape.areaId, end, step, x: x0 + (first + .5 - y0) * step });
      }
    }
  }
  const raster = new Int16Array(width * height).fill(-1);
  const counts = new Uint32Array(32768);
  let active: Edge[] = [];
  for (let y = 0; y < height; y++) {
    active = active.filter(edge => edge.end > y);
    for (const edge of starts[y]!) active.push(edge);
    starts[y] = [];
    active.sort((a, b) => a.areaId - b.areaId || a.x - b.x);
    for (let i = 0; i < active.length; i += 2) {
      const left = active[i]!, right = active[i + 1];
      if (!right || left.areaId !== right.areaId) throw new Error('Source face is not closed');
      const start = Math.max(0, Math.ceil(left.x - .5)), end = Math.min(width, Math.ceil(right.x - .5));
      const row = y * width;
      for (let x = start; x < end; x++) {
        if (raster[row + x] !== -1) throw new Error('Source faces overlap');
      }
      if (end > start) {
        raster.fill(left.areaId, row + start, row + end);
        counts[left.areaId]! += end - start;
      }
    }
    for (const edge of active) edge.x += edge.step;
  }
  
  
  const factor = map.gridSize / NATIVE_GRID_SIZE, columns = map.width / map.gridSize;
  for (let cell = 0; cell < map.areaIds.length; cell++) {
    const id = map.areaIds[cell]!;
    if (id < 0 || counts[id]) continue;
    const left = cell % columns * factor, top = Math.floor(cell / columns) * factor;
    for (let y = top; y < top + factor && !counts[id]; y++) for (let x = left; x < left + factor; x++) {
      const at = y * width + x, previous = raster[at]!;
      if (previous >= 0 && counts[previous]! <= 1) continue;
      if (previous >= 0) counts[previous]!--;
      raster[at] = id; counts[id] = 1; break;
    }
  }
  for (const id of Object.keys(map.areas).map(Number)) if (!counts[id]) throw new Error('Source area lost its hit grid');
  return raster;
}
