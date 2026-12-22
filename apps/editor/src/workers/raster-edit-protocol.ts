import type { MapDocument, Point, Rect, TerrainType } from '@wc2/domain';
import type { TransferableMapDocument, TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';
import type { PreparedAreaSplitSuccess } from './area-split-protocol';
import type { MapLayerDelta } from './map-layer-delta';
import type { PackedTopology } from './topology-transfer';
import type { PackedCoastline } from './coastline-transfer';

export type RasterEditIntent =
  | { kind: 'brush'; cells: Uint32Array; terrain: TerrainType; preferredAreaId: number | null }
  | { kind: 'erase'; cells: Uint32Array; point: Point }
  | { kind: 'split'; points: Point[]; tolerance: number }
  | { kind: 'fill'; point: Point; terrain: TerrainType; lineworkLayerId?: string };

export interface RasterEditRequest {
  map: TransferableMapDocument;
  intent: RasterEditIntent;
  revision: number;
  geometryRevision: number;
  nativeArtwork?: boolean;
  partialGeometry?: boolean;
  packedTopology?: PackedTopology;
  geometryPoints?: Float64Array;
  coastline?: PackedCoastline;
}

export type RasterEditResult = PreparedAreaSplitSuccess & {
  timings?: Record<string, number>;
  unchanged?: boolean;
  rasterBounds?: Rect;
  stateDelta?: { removedAreaIds: number[]; removedAdjacencyIds: number[] };
  packedMapLayer?: TransferableMapContentVisualLayer;
  mapLayerDelta?: MapLayerDelta;
  lineworkConsumption?: { layerId: string; strokeIds: string[] };
};
export type RasterEditResponse = { ok: true; result: RasterEditResult } | { ok: false; message: string; details?: unknown };

export function rasterEditMap(map: MapDocument): MapDocument {
  
  
  const { nativeVisuals: _native, background: _background, sourceMask: _mask, sourceColorGrid: _color,
    areaTexture: _land, oceanTexture: _sea, textureLibrary: _library, ...geometry } = map;
  return { ...geometry, annotationAssets: [], labels: [], annotations: [],
    visualLayers: map.visualLayers.filter(layer => layer.kind === 'map' || layer.kind === 'linework') };
}
