import { mapContentLayer, type MapDocument, type MapVectorAreaShape, type Rect } from "@wc2/domain";
import { createAreaFillPathFactory, nativeAreaFillAreaRevision } from "@wc2/render-primitives";

export class AreaVectorPathCache {
  private key = "";
  private readonly paths = new Map<number, { path: Path2D; bounds: Rect; fillRevision: number }>();
  private sourceKey = '';
  private revision = -1;
  private raster: Int16Array | null = null;
  private createPath: ReturnType<typeof createAreaFillPathFactory> | null = null;
  private coastline: Parameters<typeof createAreaFillPathFactory>[1];
  private preparedLoops: Parameters<typeof createAreaFillPathFactory>[2];
  private shapes = new Map<number, MapVectorAreaShape[]>();

  usePreparedLoops(map: MapDocument, revision: number, loops: Parameters<typeof createAreaFillPathFactory>[2],
    coastline: Parameters<typeof createAreaFillPathFactory>[1], dirty?: { bounds: Rect; rasterBounds?: Rect }): void {
    if (this.preparedLoops !== loops) {
      this.preparedLoops = loops;
      this.key = '';
    }
    this.ensure(map, revision, coastline, dirty);
  }

  path(map: MapDocument, geometryRevision: number, areaId: number, coastline?: Parameters<typeof createAreaFillPathFactory>[1]): Path2D | null {
    this.ensure(map, geometryRevision, coastline);
    const cached = this.paths.get(areaId);
    const fillRevision = nativeAreaFillAreaRevision(map, areaId);
    if (cached?.fillRevision === fillRevision) return cached.path;
    const path = this.createPath!(areaId);
    if (!path) return null;
    this.paths.set(areaId, { path, bounds: this.createPath!.bounds(areaId)!, fillRevision });
    return path;
  }

  combinedPath(
    map: MapDocument,
    geometryRevision: number,
    areaIds: readonly number[],
    coastline?: Parameters<typeof createAreaFillPathFactory>[1]
  ): Path2D | null {
    const combined = new Path2D();
    let hasPath = false;
    for (const areaId of areaIds) {
      const path = this.path(map, geometryRevision, areaId, coastline);
      if (!path) continue;
      combined.addPath(path);
      hasPath = true;
    }
    return hasPath ? combined : null;
  }

  invalidate(): void {
    this.key = "";
    this.paths.clear();
    this.createPath = null;
    this.coastline = undefined;
    this.sourceKey = '';
    this.revision = -1;
    this.raster = null;
    this.preparedLoops = undefined;
    this.shapes.clear();
  }

  ensure(map: MapDocument, geometryRevision: number, coastline?: Parameters<typeof createAreaFillPathFactory>[1],
    dirty?: { bounds: Rect; rasterBounds?: Rect }): void {
    const sourceKey = `${map.uid}:${map.width}:${map.height}:${map.gridSize}:${map.wrapX}`;
    const key = `${sourceKey}:${geometryRevision}`;
    if (this.key === key && (!coastline || this.coastline === coastline)) return;
    const shapes = new Map<number, MapVectorAreaShape[]>();
    for (const shape of mapContentLayer(map)?.vectorAreaShapes ?? []) {
      const group = shapes.get(shape.areaId);
      if (group) group.push(shape); else shapes.set(shape.areaId, [shape]);
    }
    if (dirty && this.sourceKey === sourceKey && this.revision === geometryRevision - 1
      && (this.raster === map.areaIds || dirty.rasterBounds)) {
      const b = dirty.bounds;
      for (const [id, entry] of this.paths) {
        const a = entry.bounds;
        const before = this.shapes.get(id), after = shapes.get(id);
        
        const changed = before?.length !== after?.length
          || Boolean(after?.some((shape, i) => shape !== before?.[i]));
        if (!map.areas[id] || changed || a.x <= b.x + b.width && a.x + a.width >= b.x
          && a.y <= b.y + b.height && a.y + a.height >= b.y) this.paths.delete(id);
      }
    } else this.paths.clear();
    this.key = key;
    this.sourceKey = sourceKey;
    this.revision = geometryRevision;
    this.raster = map.areaIds;
    this.shapes = shapes;
    this.coastline = coastline;
    this.createPath = createAreaFillPathFactory(map, coastline, this.preparedLoops);
  }
}
