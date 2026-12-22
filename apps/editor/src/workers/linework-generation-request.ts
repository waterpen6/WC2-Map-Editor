import {
  mapContentLayer,
  snapshotAreaGeometryCache,
  type LineworkVisualLayer,
  type MapDocument
} from "@wc2/domain";
import { getLocale } from "@wc2/i18n";
import type { LineworkGenerationRequest } from "./linework-generation-protocol";

export function createLineworkGenerationRequest(
  map: MapDocument,
  mapRevision: number,
  geometryRevision: number,
  layer: LineworkVisualLayer,
  requestId: number
): LineworkGenerationRequest {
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
    landColor: map.style.landColor,
    locale: getLocale(),
    areaIds: map.areaIds.slice(),
    geometryCache: snapshotAreaGeometryCache(map),
    areas: map.areas,
    adjacency: map.adjacency,
    blockedEdges: map.blockedEdges,
    oneWayEdges: map.oneWayEdges,
    mapLayer: mapContentLayer(map) ?? null,
    lineworkLayerId: layer.id,
    strokes: layer.strokes.map((stroke) => ({
      ...stroke,
      points: stroke.points.map((point) => ({ ...point }))
    }))
  };
}
