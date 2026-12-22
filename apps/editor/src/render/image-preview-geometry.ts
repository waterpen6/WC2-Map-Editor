import { cloneMapState, mapContentLayer, type MapDocument, type MapVectorAreaShape, type MapVectorBoundary, type Point } from '@wc2/domain';
import type { PreparedBoundaryGeometry } from './boundary-instance-geometry';
import { hasSourceContourTopology } from '@wc2/render-primitives';
import { yieldToMainThread } from '../services/cooperative-work';

type ImageGeometry = Omit<PreparedBoundaryGeometry, 'mapUid' | 'revision'>;


export const imagePreviewGeometry = new WeakMap<MapDocument, ImageGeometry>();

function immutablePoints(points: Point[]): Point[] {
  const copy = points.map(p => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new Error('Invalid generated contour coordinate');
    return Object.freeze({ ...p });
  });
  Object.freeze(copy);
  return copy;
}

function immutableBoundary(boundary: MapVectorBoundary): MapVectorBoundary {
  if (Object.isFrozen(boundary) && Object.isFrozen(boundary.points)) return boundary;
  return Object.freeze({ ...boundary, bounds: Object.freeze({ ...boundary.bounds }), points: immutablePoints(boundary.points) });
}

function immutableShape(shape: MapVectorAreaShape): MapVectorAreaShape {
  if (Object.isFrozen(shape) && Object.isFrozen(shape.loops) && shape.loops.every(Object.isFrozen)) return shape;
  const loops = shape.loops.map(immutablePoints);
  Object.freeze(loops);
  return Object.freeze({ ...shape, loops });
}

export function cloneImagePreviewMapState(map: MapDocument): MapDocument {
  const prepared = imagePreviewGeometry.get(map);
  const source = mapContentLayer(map);
  if (!source || !prepared && !hasSourceContourTopology(map)) return cloneMapState(map);
  const copy = cloneMapState({
    ...map,
    visualLayers: map.visualLayers.map(layer => layer === source
      ? { ...layer, vectorBoundaries: [], vectorAreaShapes: [] }
      : layer)
  });
  
  
  const layer = mapContentLayer(copy)!;
  layer.vectorBoundaries = source.vectorBoundaries.map(immutableBoundary);
  layer.vectorAreaShapes = source.vectorAreaShapes.map(immutableShape);
  if (prepared) imagePreviewGeometry.set(copy, prepared);
  return copy;
}

export async function cloneImagePreviewMapStateAsync(map: MapDocument, signal?: AbortSignal): Promise<MapDocument> {
  const source = mapContentLayer(map);
  const copy = cloneMapState({ ...map, areas: {}, areaIds: new Int16Array(0),
    visualLayers: map.visualLayers.map(layer => layer.kind === 'map'
      ? { ...layer, vectorBoundaries: [], vectorAreaShapes: [] } : layer) });
  const pause = () => yieldToMainThread(signal);
  signal?.throwIfAborted();
  
  
  const entries = Object.entries(map.areas);
  for (let index = 0; index < entries.length; index += 512) {
    Object.assign(copy.areas, structuredClone(Object.fromEntries(entries.slice(index, index + 512))));
    await pause();
  }
  copy.areaIds = new Int16Array(map.areaIds.length);
  for (let offset = 0; offset < map.areaIds.length; offset += 524288) {
    copy.areaIds.set(map.areaIds.subarray(offset, offset + 524288), offset);
    await pause();
  }
  if (source) {
    const layer = mapContentLayer(copy)!;
    for (let index = 0; index < source.vectorBoundaries.length; index++) {
      const boundary = source.vectorBoundaries[index]!;
      layer.vectorBoundaries.push(immutableBoundary(boundary));
      if (index % 256 === 255) await pause();
    }
    for (let index = 0; index < source.vectorAreaShapes.length; index++) {
      const shape = source.vectorAreaShapes[index]!;
      layer.vectorAreaShapes.push(immutableShape(shape));
      if (index % 256 === 255) await pause();
    }
  }
  const prepared = imagePreviewGeometry.get(map);
  if (prepared) imagePreviewGeometry.set(copy, prepared);
  return copy;
}

const committed = new WeakMap<MapDocument, {
  revision: number;
  terrainRevision: number;
  data: ImageGeometry;
}>();

export function publishImagePreviewGeometry(
  source: MapDocument, target: MapDocument, revision: number, terrainRevision: number
): void {
  const data = imagePreviewGeometry.get(source);
  if (!data) return;
  imagePreviewGeometry.set(target, data);
  committed.set(target, { revision, terrainRevision, data });
}

export function takePublishedImageGeometry(
  map: MapDocument, revision: number, terrainRevision: number
): PreparedBoundaryGeometry | null {
  const entry = committed.get(map);
  committed.delete(map);
  return entry?.revision === revision && entry.terrainRevision === terrainRevision
    ? { ...entry.data, mapUid: map.uid, revision }
    : null;
}
