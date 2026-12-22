import type {
  MapDocument,
  MapContentVisualLayer,
  MapProject,
  MapVectorAreaShape,
  MapVectorBoundary,
  MapVisualLayer,
  LineworkStroke,
  LineworkVisualLayer,
  PaintStroke,
  PaintVisualLayer,
  SourceAsset
} from "@wc2/domain";

const SNAPSHOT_CHUNK_CELLS = 128 * 1024;
const SNAPSHOT_CHUNK_POINTS = 16 * 1024;
const SNAPSHOT_TIME_BUDGET_MS = 4;

export type TransferablePaintStroke = Omit<PaintStroke, "points"> & { points: Float64Array };
export type TransferablePaintVisualLayer = Omit<PaintVisualLayer, "strokes"> & {
  strokes: TransferablePaintStroke[];
};
export type TransferableMapVectorBoundary = Omit<MapVectorBoundary, "points"> & { points: Float64Array };
export type TransferableMapVectorAreaShape = Omit<MapVectorAreaShape, "loops"> & { loops: Float64Array[] };
export type TransferableMapContentVisualLayer = Omit<
  MapContentVisualLayer,
  "vectorBoundaries" | "vectorAreaShapes"
> & {
  vectorBoundaries: TransferableMapVectorBoundary[];
  vectorAreaShapes: TransferableMapVectorAreaShape[];
};
export type TransferableLineworkStroke = Omit<LineworkStroke, "points"> & { points: Float64Array };
export type TransferableLineworkVisualLayer = Omit<LineworkVisualLayer, "strokes"> & {
  strokes: TransferableLineworkStroke[];
};
export type TransferableMapVisualLayer =
  | Exclude<MapVisualLayer, PaintVisualLayer | MapContentVisualLayer | LineworkVisualLayer>
  | TransferablePaintVisualLayer
  | TransferableMapContentVisualLayer
  | TransferableLineworkVisualLayer;
export type TransferableMapDocument = Omit<MapDocument, "visualLayers"> & {
  visualLayers: TransferableMapVisualLayer[];
};
export type TransferableMapProject = Omit<MapProject, "maps"> & { maps: TransferableMapDocument[] };

export interface TransferableProjectSnapshot {
  project: TransferableMapProject;
  transfer: ArrayBuffer[];
}

export interface ProjectSnapshotOptions {
  includeAssetData?: boolean;
}

export function packMapContentLayer(layer: MapContentVisualLayer): { layer: TransferableMapContentVisualLayer; transfer: ArrayBuffer[] } {
  const packing: PointPacking = { storage: new Float64Array(visualLayerPointCount(layer) * 2), offset: 0, copies: [] };
  const result = packVisualLayer(layer, packing) as TransferableMapContentVisualLayer;
  for (const { source, target } of packing.copies) for (let i = 0; i < source.length; i++) {
    target[i * 2] = source[i]!.x; target[i * 2 + 1] = source[i]!.y;
  }
  return { layer: result, transfer: [packing.storage.buffer as ArrayBuffer] };
}

export async function packMapContentLayerAsync(layer: MapContentVisualLayer, isCurrent: () => boolean) {
  const packing: PointPacking = { storage: new Float64Array(visualLayerPointCount(layer) * 2), offset: 0, copies: [] };
  const result = packVisualLayer(layer, packing) as TransferableMapContentVisualLayer;
  let started = performance.now(), count = 0;
  for (const { source, target } of packing.copies) for (let i = 0; i < source.length; i++) {
    target[i * 2] = source[i]!.x; target[i * 2 + 1] = source[i]!.y;
    if ((++count & 2047) === 0 && performance.now() - started >= SNAPSHOT_TIME_BUDGET_MS) {
      await yieldToMainThread();
      if (!isCurrent()) return null;
      started = performance.now();
    }
  }
  return isCurrent() ? { layer: result, transfer: [packing.storage.buffer as ArrayBuffer] } : null;
}

export function unpackMapContentLayer(layer: TransferableMapContentVisualLayer): MapContentVisualLayer {
  return { ...layer,
    vectorBoundaries: layer.vectorBoundaries.map(boundary => ({ ...boundary, points: unpackPoints(boundary.points) })),
    vectorAreaShapes: layer.vectorAreaShapes.map(shape => ({ ...shape, loops: shape.loops.map(unpackPoints) })) };
}

export async function unpackMapContentLayerAsync(layer: TransferableMapContentVisualLayer, immutable = false): Promise<MapContentVisualLayer> {
  let started = performance.now(), count = 0;
  const unpack = async (values: Float64Array) => {
    if (!(values instanceof Float64Array) || values.length % 2 !== 0) throw new Error('自动存档的地图坐标格式无效，原存档已保留。');
    const points: Array<{ x: number; y: number }> = new Array(values.length / 2);
    for (let i = 0; i < points.length; i++) {
      points[i] = { x: values[i * 2]!, y: values[i * 2 + 1]! };
      if (!Number.isFinite(points[i]!.x) || !Number.isFinite(points[i]!.y)) throw new Error('自动存档的地图坐标损坏，原存档已保留。');
      if (immutable) Object.freeze(points[i]);
      if ((++count & 2047) === 0 && performance.now() - started >= SNAPSHOT_TIME_BUDGET_MS) {
        await yieldToMainThread(); started = performance.now();
      }
    }
    if (immutable) Object.freeze(points);
    return points;
  };
  const vectorBoundaries: MapVectorBoundary[] = [], vectorAreaShapes: MapVectorAreaShape[] = [];
  for (const boundary of layer.vectorBoundaries ?? []) vectorBoundaries.push({ ...boundary, points: await unpack(boundary.points) });
  for (const shape of layer.vectorAreaShapes ?? []) {
    const loops = [];
    for (const loop of shape.loops) loops.push(await unpack(loop));
    vectorAreaShapes.push({ ...shape, loops });
  }
  return { ...layer, vectorBoundaries, vectorAreaShapes };
}

export async function createTransferableProjectSnapshot(
  project: MapProject,
  isCurrent: () => boolean = () => true,
  options: ProjectSnapshotOptions = {}
): Promise<TransferableProjectSnapshot | null> {
  if (!isCurrent()) return null;
  let sliceStarted = performance.now();
  const pointPacking = createPointPacking(project);
  const maps: TransferableMapDocument[] = [];
  for (const map of project.maps) {
    const source = options.includeAssetData === false ? withoutAssetData(map) : map;
    const visualLayers: TransferableMapVisualLayer[] = [];
    for (const layer of source.visualLayers) {
      if (layer.kind !== 'map') { visualLayers.push(packVisualLayer(layer, pointPacking)); continue; }
      const boundaries: TransferableMapVectorBoundary[] = [], shapes: TransferableMapVectorAreaShape[] = [];
      for (let i = 0; i < Math.max(layer.vectorBoundaries.length, layer.vectorAreaShapes.length); i++) {
        const boundary = layer.vectorBoundaries[i], shape = layer.vectorAreaShapes[i];
        if (boundary) boundaries.push({ ...boundary, points: packPoints(boundary.points, pointPacking) });
        if (shape) shapes.push({ ...shape, loops: shape.loops.map(loop => packPoints(loop, pointPacking)) });
        if ((i & 127) === 127 && performance.now() - sliceStarted >= SNAPSHOT_TIME_BUDGET_MS) {
          await yieldToMainThread(); sliceStarted = performance.now();
          if (!isCurrent()) return null;
        }
      }
      visualLayers.push({ ...layer, vectorBoundaries: boundaries, vectorAreaShapes: shapes });
    }
    maps.push({
      ...source,
      areaIds: new Int16Array(map.areaIds.length),
      visualLayers
    });
  }
  for (let mapIndex = 0; mapIndex < project.maps.length; mapIndex += 1) {
    const source = project.maps[mapIndex]!.areaIds;
    const target = maps[mapIndex]!.areaIds;
    for (let offset = 0; offset < source.length; offset += SNAPSHOT_CHUNK_CELLS) {
      if (!isCurrent()) return null;
      const end = Math.min(source.length, offset + SNAPSHOT_CHUNK_CELLS);
      target.set(source.subarray(offset, end), offset);
      if (performance.now() - sliceStarted >= SNAPSHOT_TIME_BUDGET_MS) {
        await yieldToMainThread();
        sliceStarted = performance.now();
      }
    }
  }
  for (let copyIndex = 0; copyIndex < pointPacking.copies.length; copyIndex += 1) {
    const { source, target } = pointPacking.copies[copyIndex]!;
    for (let offset = 0; offset < source.length; offset += SNAPSHOT_CHUNK_POINTS) {
      if (!isCurrent()) return null;
      const end = Math.min(source.length, offset + SNAPSHOT_CHUNK_POINTS);
      for (let index = offset; index < end; index += 1) {
        const point = source[index]!;
        target[index * 2] = point.x;
        target[index * 2 + 1] = point.y;
      }
      if (performance.now() - sliceStarted >= SNAPSHOT_TIME_BUDGET_MS) {
        await yieldToMainThread();
        sliceStarted = performance.now();
      }
    }
  }
  if (!isCurrent()) return null;
  return {
    project: { ...project, maps },
    transfer: [
      ...maps.map((map) => map.areaIds.buffer as ArrayBuffer),
      ...(pointPacking.storage.byteLength > 0 ? [pointPacking.storage.buffer as ArrayBuffer] : [])
    ]
  };
}

export function restoreTransferableProjectSnapshot(project: TransferableMapProject): MapProject {
  return {
    ...project,
    maps: project.maps.map((map) => ({
      ...map,
      visualLayers: (map.visualLayers ?? []).map((layer): MapVisualLayer => {
        if (layer.kind === "paint") return {
            ...layer,
            strokes: layer.strokes.map((stroke): PaintStroke => ({
              ...stroke,
              points: unpackPoints(stroke.points)
            }))
          };
        if (layer.kind === "linework") return {
          ...layer,
          strokes: layer.strokes.map((stroke): LineworkStroke => ({
            ...stroke,
            points: unpackPoints(stroke.points)
          }))
        };
        if (layer.kind === "map") return {
          ...layer,
          vectorBoundaries: (layer.vectorBoundaries ?? []).map((boundary): MapVectorBoundary => ({
            ...boundary,
            points: unpackPoints(boundary.points)
          })),
          vectorAreaShapes: (layer.vectorAreaShapes ?? []).map((shape): MapVectorAreaShape => ({
            ...shape,
            loops: shape.loops.map(unpackPoints)
          }))
        };
        return layer;
      })
    }))
  };
}



export async function restoreTransferableProjectSnapshotAsync(project: TransferableMapProject): Promise<MapProject> {
  const maps: MapDocument[] = [];
  for (const map of project.maps) {
    const visualLayers: MapVisualLayer[] = [];
    for (const layer of map.visualLayers ?? []) {
      if (layer.kind === 'map') visualLayers.push(await unpackMapContentLayerAsync(layer, true));
      else {
        const restored = restoreTransferableProjectSnapshot({ ...project, maps: [{ ...map, visualLayers: [layer] }] });
        visualLayers.push(...restored.maps[0]!.visualLayers);
      }
      await yieldToMainThread();
    }
    maps.push({ ...map, visualLayers });
  }
  return { ...project, maps };
}

interface PointCopy {
  source: readonly { x: number; y: number }[];
  target: Float64Array;
}

interface PointPacking {
  storage: Float64Array;
  offset: number;
  copies: PointCopy[];
}

function createPointPacking(project: MapProject): PointPacking {
  const pointCount = project.maps.reduce((total, map) => (
    total + map.visualLayers.reduce((layerTotal, layer) => layerTotal + visualLayerPointCount(layer), 0)
  ), 0);
  return { storage: new Float64Array(pointCount * 2), offset: 0, copies: [] };
}

function visualLayerPointCount(layer: MapVisualLayer): number {
  if (layer.kind === "paint" || layer.kind === "linework") {
    return layer.strokes.reduce((total, stroke) => total + stroke.points.length, 0);
  }
  if (layer.kind === "map") {
    return layer.vectorBoundaries.reduce((total, boundary) => total + boundary.points.length, 0)
      + layer.vectorAreaShapes.reduce((total, shape) => (
        total + shape.loops.reduce((loopTotal, loop) => loopTotal + loop.length, 0)
      ), 0);
  }
  return 0;
}

function packVisualLayer(layer: MapVisualLayer, pointPacking: PointPacking): TransferableMapVisualLayer {
  if (layer.kind === "paint") return packPaintLayer(layer, pointPacking);
  if (layer.kind === "linework") {
    return {
      ...layer,
      strokes: layer.strokes.map((stroke) => ({
        ...stroke,
        points: packPoints(stroke.points, pointPacking)
      }))
    };
  }
  if (layer.kind === "map") {
    return {
      ...layer,
      vectorBoundaries: layer.vectorBoundaries.map((boundary) => ({
        ...boundary,
        points: packPoints(boundary.points, pointPacking)
      })),
      vectorAreaShapes: layer.vectorAreaShapes.map((shape) => ({
        ...shape,
        loops: shape.loops.map((loop) => packPoints(loop, pointPacking))
      }))
    };
  }
  return layer;
}

function packPaintLayer(
  layer: PaintVisualLayer,
  pointPacking: PointPacking
): TransferablePaintVisualLayer {
  return {
    ...layer,
    strokes: layer.strokes.map((stroke) => {
      return { ...stroke, points: packPoints(stroke.points, pointPacking) };
    })
  };
}

function packPoints(points: readonly { x: number; y: number }[], pointPacking: PointPacking): Float64Array {
  const start = pointPacking.offset;
  const end = start + points.length * 2;
  const packed = pointPacking.storage.subarray(start, end);
  pointPacking.offset = end;
  pointPacking.copies.push({ source: points, target: packed });
  return packed;
}

function unpackPoints(points: Float64Array): PaintStroke["points"] {
  const unpacked: PaintStroke["points"] = new Array(Math.floor(points.length / 2));
  for (let index = 0; index < unpacked.length; index += 1) {
    unpacked[index] = { x: points[index * 2]!, y: points[index * 2 + 1]! };
  }
  return unpacked;
}

function withoutAssetData(map: MapDocument): MapDocument {
  return {
    ...map,
    visualLayers: map.visualLayers.map((layer) => layer.kind === "image"
      ? { ...layer, asset: assetMetadata(layer.asset) }
      : layer),
    annotationAssets: map.annotationAssets.map((asset) => {
      const { blob: _blob, ...metadata } = asset;
      return { ...metadata, dataUrl: "" };
    }),
    ...(map.background ? { background: assetMetadata(map.background) } : {}),
    ...(map.sourceMask ? { sourceMask: assetMetadata(map.sourceMask) } : {}),
    ...(map.sourceColorGrid ? { sourceColorGrid: assetMetadata(map.sourceColorGrid) } : {}),
    ...(map.areaTexture ? { areaTexture: assetMetadata(map.areaTexture) } : {}),
    ...(map.oceanTexture ? { oceanTexture: assetMetadata(map.oceanTexture) } : {}),
    ...(map.textureLibrary ? {
      textureLibrary: map.textureLibrary.map((entry) => {
        const { blob: _blob, ...metadata } = entry;
        return { ...metadata, dataUrl: "" };
      })
    } : {})
  };
}

function assetMetadata(asset: SourceAsset): SourceAsset {
  const { blob: _blob, ...metadata } = asset;
  return { ...metadata, dataUrl: "" };
}

function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & {
    scheduler?: { yield?: () => Promise<void> };
  }).scheduler;
  return scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0));
}
