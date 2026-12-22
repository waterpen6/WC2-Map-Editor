import type { MapDocument } from "@wc2/domain";

export interface TerrainClipPaths {
  land: Path2D;
  sea: Path2D;
}

export function createTerrainClipPaths(map: MapDocument, landAreas: Path2D): TerrainClipPaths {
  const land = new Path2D();
  land.addPath(landAreas);
  const sea = new Path2D();
  
  
  sea.rect(0, 0, map.width, map.height);
  sea.addPath(landAreas);
  return { land, sea };
}
