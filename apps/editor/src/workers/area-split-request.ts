import {
  createUid,
  mapContentLayer,
  snapshotAreaGeometryCache,
  type MapDocument,
  type Point
} from "@wc2/domain";
import { getLocale } from "@wc2/i18n";
import type { AreaSplitRequest } from "./area-split-protocol";

export function createAreaSplitRequest(
  map: MapDocument,
  mapRevision: number,
  geometryRevision: number,
  points: readonly Point[],
  requestId: number,
  _simplificationTolerance = map.gridSize * 0.25
): AreaSplitRequest {
  return {
    requestId,
    mapUid: map.uid,
    mapRevision,
    geometryRevision,
    width: map.width,
    height: map.height,
    gridSize: map.gridSize,
    wrapX: map.wrapX,
    nativeArtwork: Boolean(map.nativeVisuals),
    locale: getLocale(),
    areaIds: map.areaIds.slice(),
    geometryCache: snapshotAreaGeometryCache(map),
    areas: map.areas,
    adjacency: map.adjacency,
    blockedEdges: map.blockedEdges,
    oneWayEdges: map.oneWayEdges,
    mapLayer: mapContentLayer(map) ?? null,
    points: points.map(point => ({ ...point })),
    boundaryStrokeId: createUid("boundary-stroke")
  };
}
