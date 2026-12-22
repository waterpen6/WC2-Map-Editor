import { NATIVE_GRID_SIZE, placeAreaArmyAnchors, recomputeAreaGeometry, nonContactAdjacency, restoreNonContactPassages, type MapDocument } from '@wc2/domain';
import { rasterizeSourcePreview, type SourcePreviewShape } from './source-preview-raster';
type Request = MapDocument & { sourceShapes?: SourcePreviewShape[] };
const context = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void };

context.onmessage = (event: MessageEvent<Request>) => {
  try {
    const map = event.data;
    const factor = map.gridSize / NATIVE_GRID_SIZE;
    if (!Number.isInteger(factor) || factor < 1) throw new Error('Invalid preview raster scale');
    const columns = map.width / NATIVE_GRID_SIZE, rows = map.height / NATIVE_GRID_SIZE;
    const sourceColumns = columns / factor;
    if (!Number.isInteger(sourceColumns) || !Number.isInteger(rows / factor)
      || map.areaIds.length !== sourceColumns * (rows / factor)) throw new Error('Preview raster dimensions do not match the map');
    if (map.sourceShapes) placeAreaArmyAnchors(map, new Set(Object.keys(map.areas).map(Number)));
    const raster = map.sourceShapes ? rasterizeSourcePreview(map, map.sourceShapes)
      : factor === 1 ? map.areaIds : new Int16Array(columns * rows);
    if (factor > 1 && !map.sourceShapes) for (let sourceY = 0; sourceY < rows / factor; sourceY++) {
      const row = sourceY * factor * columns;
      for (let x = 0; x < sourceColumns; x++) raster.fill(map.areaIds[sourceY * sourceColumns + x]!, row + x * factor, row + (x + 1) * factor);
      for (let dy = 1; dy < factor; dy++) raster.copyWithin(row + dy * columns, row, row + columns);
    }
    const remote = map.sourceShapes ? nonContactAdjacency(map) : undefined;
    const passages = { blockedEdges: map.blockedEdges, ...(map.oneWayEdges ? { oneWayEdges: map.oneWayEdges } : {}) };
    map.areaIds = raster;
    map.gridSize = NATIVE_GRID_SIZE;
    if (map.sourceShapes) {
      recomputeAreaGeometry(map);
      restoreNonContactPassages(map, remote!, passages);
      const needsPlacement = new Set<number>();
      for (const area of Object.values(map.areas)) {
        for (const point of Object.values(area.anchors)) {
          const x = Math.floor(point.x / NATIVE_GRID_SIZE), y = Math.floor(point.y / NATIVE_GRID_SIZE);
          if (x < 0 || x >= columns || y < 0 || y >= rows || raster[y * columns + x] !== area.id) needsPlacement.add(area.id);
        }
      }
      placeAreaArmyAnchors(map, needsPlacement);
    } else {
      placeAreaArmyAnchors(map, new Set(Object.keys(map.areas).map(Number)));
    }
    context.postMessage({ ok: true, raster, anchors: Object.values(map.areas).map(area => [area.id, area.anchors]),
      ...(map.sourceShapes ? { topology: { areas: map.areas, adjacency: map.adjacency, blockedEdges: map.blockedEdges,
        ...(map.oneWayEdges ? { oneWayEdges: map.oneWayEdges } : {}) } } : {}) }, [raster.buffer]);
  } catch (error) {
    context.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
};
