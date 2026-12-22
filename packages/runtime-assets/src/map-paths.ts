import type { MapDocument } from "@wc2/domain";
import {
  createPathFromPolylines,
  createTerrainCoastlinePolylines,
  createTerrainClipPaths,
  nativeTerrainClipPaths,
  type TerrainClipPaths
} from "@wc2/render-primitives";

export function createRuntimeTerrainPaths(map: MapDocument): TerrainClipPaths {
  const native = nativeTerrainClipPaths(map);
  if (native) return native;
  const coastline = createPathFromPolylines(createTerrainCoastlinePolylines(map, 2));
  return createTerrainClipPaths(map, coastline);
}
