import type { MapDocument } from '@wc2/domain';
import type { TransferableMapDocument, TransferableMapVectorBoundary, TransferableMapVectorAreaShape } from '../services/project-worker-snapshot';

type BoundaryMetadata = Omit<TransferableMapVectorBoundary, 'points'> & { pointRange: [number, number] };
type ShapeMetadata = Omit<TransferableMapVectorAreaShape, 'loops'> & { loopRanges: Array<[number, number]> };
export type MapEditChunk = { type: 'map-edit-chunk'; areas?: MapDocument['areas']; adjacency?: MapDocument['adjacency'];
  layerId?: string; boundaries?: BoundaryMetadata[]; shapes?: ShapeMetadata[] };



export async function postMapEditChunks(worker: Worker, map: TransferableMapDocument, isCurrent: () => boolean): Promise<{
  map: TransferableMapDocument; geometryPoints?: Float64Array;
}> {
  let started = performance.now();
  const post = async (chunk: MapEditChunk) => {
    if (!isCurrent()) throw new Error('地图已更新，请重试。');
    worker.postMessage(chunk);
    if (performance.now() - started > 4) {
      await new Promise(resolve => setTimeout(resolve, 0));
      started = performance.now();
    }
  };
  const areas = Object.entries(map.areas), adjacency = Object.entries(map.adjacency);
  for (let i = 0; i < Math.max(areas.length, adjacency.length); i += 128) {
    await post({ type: 'map-edit-chunk', areas: Object.fromEntries(areas.slice(i, i + 128)),
      adjacency: Object.fromEntries(adjacency.slice(i, i + 128)) });
  }
  let geometryPoints: Float64Array | undefined;
  const range = (points: Float64Array): [number, number] => {
    geometryPoints ??= new Float64Array(points.buffer);
    if (geometryPoints.buffer !== points.buffer) throw new Error('Map geometry buffers must share one snapshot');
    return [points.byteOffset / Float64Array.BYTES_PER_ELEMENT, points.length];
  };
  const visualLayers = [] as TransferableMapDocument['visualLayers'];
  for (const layer of map.visualLayers) {
    if (layer.kind !== 'map') { visualLayers.push(layer); continue; }
    for (let i = 0; i < layer.vectorBoundaries.length; i += 128) {
      await post({ type: 'map-edit-chunk', layerId: layer.id,
        boundaries: layer.vectorBoundaries.slice(i, i + 128).map(({ points, ...boundary }) => ({ ...boundary, pointRange: range(points) })) });
    }
    for (let i = 0; i < layer.vectorAreaShapes.length; i += 128) {
      await post({ type: 'map-edit-chunk', layerId: layer.id,
        shapes: layer.vectorAreaShapes.slice(i, i + 128).map(({ loops, ...shape }) => ({ ...shape, loopRanges: loops.map(range) })) });
    }
    visualLayers.push({ ...layer, vectorBoundaries: [], vectorAreaShapes: [] });
  }
  if (!isCurrent()) throw new Error('地图已更新，请重试。');
  return { map: { ...map, areas: {}, adjacency: {}, visualLayers }, ...(geometryPoints ? { geometryPoints } : {}) };
}

export class MapEditHydration {
  private areas: MapDocument['areas'] = {};
  private adjacency: MapDocument['adjacency'] = {};
  private layers = new Map<string, { boundaries: BoundaryMetadata[]; shapes: ShapeMetadata[] }>();

  receive(chunk: MapEditChunk): void {
    Object.assign(this.areas, chunk.areas);
    Object.assign(this.adjacency, chunk.adjacency);
    if (chunk.layerId) {
      let layer = this.layers.get(chunk.layerId);
      if (!layer) { layer = { boundaries: [], shapes: [] }; this.layers.set(chunk.layerId, layer); }
      if (chunk.boundaries) layer.boundaries.push(...chunk.boundaries);
      if (chunk.shapes) layer.shapes.push(...chunk.shapes);
    }
  }

  restore(map: TransferableMapDocument, points?: Float64Array): TransferableMapDocument {
    const decode = ([start, length]: [number, number]) => {
      if (!points || start < 0 || length < 0 || start + length > points.length) throw new Error('Invalid map geometry transfer');
      return points.subarray(start, start + length);
    };
    const result = { ...map, areas: { ...map.areas, ...this.areas }, adjacency: { ...map.adjacency, ...this.adjacency },
      visualLayers: map.visualLayers.map(layer => {
        const chunks = this.layers.get(layer.id);
        return layer.kind !== 'map' || !chunks ? layer : { ...layer,
          vectorBoundaries: chunks.boundaries.map(({ pointRange, ...boundary }) => ({ ...boundary, points: decode(pointRange) })),
          vectorAreaShapes: chunks.shapes.map(({ loopRanges, ...shape }) => ({ ...shape, loops: loopRanges.map(decode) })) };
      }) };
    this.areas = {}; this.adjacency = {}; this.layers.clear();
    return result;
  }
}
