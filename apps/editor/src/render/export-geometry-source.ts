import type { MapDocument } from "@wc2/domain";
import type { PreparedBoundaryGeometry } from "./boundary-instance-geometry";

type GeometryReader = (map: MapDocument) => PreparedBoundaryGeometry | null;
const readers = new Set<GeometryReader>();

 
export function registerExportGeometrySource(reader: GeometryReader): () => void {
  readers.add(reader);
  return () => { readers.delete(reader); };
}

export function readExportGeometry(map: MapDocument): PreparedBoundaryGeometry | null {
  for (const reader of readers) {
    const prepared = reader(map);
    if (prepared) return prepared;
  }
  return null;
}
