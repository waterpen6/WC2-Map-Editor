import { mapContentLayer, areaVisualTerrain, normalizeVectorAreaLoops, type MapDocument, type Point, type Rect } from "@wc2/domain";
import {
  createExactCoastlineOverlay,
  createSmoothedCoastlinePolylines,
  createTerrainCoastlinePolylines,
  hasSourceContourTopology,
  hasCompleteVectorCoastline,
  createSmoothedBoundaryPolylines,
  visitClosedMarchingSquaresCoastline,
  type BoundaryPolyline,
  type BoundarySegment
} from "@wc2/render-primitives";
import { createTerrainCoastlineInstanceGeometry } from "../render/boundary-instance-geometry";

const TILE_CELLS = 128;
const COAST_PRECISION = 1e-7;



function canonicalLoops(loops: readonly Point[][]): Point[][] {
  return loops.map(loop => loop.map(point => ({
    x: Math.round(point.x / COAST_PRECISION) * COAST_PRECISION,
    y: Math.round(point.y / COAST_PRECISION) * COAST_PRECISION
  })));
}

function loopBounds(loops: readonly Point[][]): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const loop of loops) for (const point of loop) {
    left = Math.min(left, point.x); top = Math.min(top, point.y);
    right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
  }
  return { x: left-COAST_PRECISION, y: top-COAST_PRECISION,
    width: right-left+COAST_PRECISION*2, height: bottom-top+COAST_PRECISION*2 };
}

 
export class BoundaryCoastlineCache {
  private mapKey = "";
  private revision = -1;
  private terrainRevision = -1;
  private readonly tiles = new Map<number, BoundarySegment[]>();
  private segments: BoundarySegment[] = [];
  private polylines: BoundaryPolyline[] = [];
  private terrainCoast: Float32Array = new Float32Array();
  private terrainCoastline: BoundaryPolyline[] = [];
  private landLoops = new Set<Point[]>();

  prepare(map: MapDocument, revision: number, terrainRevision: number, dirtyBounds?: Rect): {
    coastline: readonly BoundaryPolyline[];
    terrainCoast: Float32Array;
    terrainCoastline: readonly BoundaryPolyline[];
  } {
    const completeCoast = hasCompleteVectorCoastline(map);
    const sourceContours = completeCoast || hasSourceContourTopology(map);
    const mapKey = `${map.uid}:${map.width}:${map.height}:${map.gridSize}:${map.wrapX}:${sourceContours}:${mapContentLayer(map)?.sourceCoastVersion}`;
    const sameMap = this.mapKey === mapKey;
    if (sourceContours) {
      if (!sameMap || this.revision !== revision || this.terrainRevision !== terrainRevision) {
        this.tiles.clear(); this.segments = [];
        if (completeCoast) {
          const prior = new Map<string, Point[][]>();
          const key = (loop: Point[]) => `${loop.length}:${loop[0]?.x}:${loop[0]?.y}:${loop.at(-1)?.x}:${loop.at(-1)?.y}`;
          for (const loop of this.landLoops) {
            const bucket = prior.get(key(loop)); if (bucket) bucket.push(loop); else prior.set(key(loop), [loop]);
          }
          const loops = new Set((mapContentLayer(map)?.vectorAreaShapes ?? [])
            .filter(shape => areaVisualTerrain(map.areas[shape.areaId]) === 'land').flatMap(shape => shape.loops));
          for (const loop of loops) {
            if (this.landLoops.has(loop)) continue;
            const same = prior.get(key(loop))?.find(candidate => candidate.every((p, i) => p.x === loop[i]!.x && p.y === loop[i]!.y));
            if (same) { loops.delete(loop); loops.add(same); }
          }
          const removed = [...this.landLoops].filter(loop => !loops.has(loop));
          const added = [...loops].filter(loop => !this.landLoops.has(loop));
          if ((mapContentLayer(map)?.sourceCoastVersion ?? 0) >= 9) {
            const incremental = sameMap && this.landLoops.size > 0;
            if (!incremental || removed.length || added.length) {
              const changes = canonicalLoops([...removed, ...added]);
              const input = incremental ? [...this.polylines.map(line => line.points), ...changes] : canonicalLoops([...loops]);
              const coast = normalizeVectorAreaLoops(input, COAST_PRECISION/4,
                incremental ? loopBounds(changes) : undefined);
              this.polylines = canonicalLoops(coast).map(points => ({ points, closed: true }));
            }
          } else this.polylines = createSmoothedCoastlinePolylines(map);
          this.landLoops = loops;
        } else {
          this.landLoops.clear();
          this.polylines = createSmoothedCoastlinePolylines(map);
        }
        this.terrainCoastline = completeCoast ? this.polylines : createTerrainCoastlinePolylines(map);
        this.terrainCoast = createTerrainCoastlineInstanceGeometry(map, this.terrainCoastline);
        this.mapKey = mapKey; this.revision = revision; this.terrainRevision = terrainRevision;
      }
      return { coastline: this.polylines, terrainCoast: this.terrainCoast, terrainCoastline: this.terrainCoastline };
    }
    if (!sameMap || this.terrainRevision !== terrainRevision) {
      this.landLoops.clear();
      const incremental = sameMap && this.revision === revision - 1 && dirtyBounds;
      if (!incremental) this.tiles.clear();
      const width = map.width / map.gridSize;
      const height = map.height / map.gridSize;
      const columns = Math.ceil((width + 1) / TILE_CELLS);
      const rows = Math.ceil((height + 1) / TILE_CELLS);
      
      const dirty = incremental ? {
        left: Math.floor(incremental.x / map.gridSize) - 3,
        top: Math.floor(incremental.y / map.gridSize) - 3,
        right: Math.ceil((incremental.x + incremental.width) / map.gridSize) + 3,
        bottom: Math.ceil((incremental.y + incremental.height) / map.gridSize) + 3
      } : null;
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const x = column * TILE_CELLS - 1;
          const y = row * TILE_CELLS - 1;
          if (dirty && (x >= dirty.right || y >= dirty.bottom ||
            x + TILE_CELLS <= dirty.left || y + TILE_CELLS <= dirty.top)) continue;
          const segments: BoundarySegment[] = [];
          visitClosedMarchingSquaresCoastline(map, (x1, y1, x2, y2, kind) => {
            segments.push({ x1, y1, x2, y2, kind });
          }, { x, y, width: TILE_CELLS, height: TILE_CELLS });
          this.tiles.set(row * columns + column, segments);
        }
      }
      this.segments = [...this.tiles.values()].flat();
      this.polylines = this.smooth(this.segments, map.gridSize);
      this.terrainCoastline = this.polylines.filter((polyline) => polyline.closed);
      this.terrainCoast = createTerrainCoastlineInstanceGeometry(map, this.terrainCoastline);
      this.mapKey = mapKey;
      this.terrainRevision = terrainRevision;
    }
    this.revision = revision;
    const exact = createExactCoastlineOverlay(map);
    const coastline = exact.polylines.length === 0 ? this.polylines : [
      ...this.smooth(this.segments.filter((segment) =>
        !exact.coversSegment(segment.x1, segment.y1, segment.x2, segment.y2)), map.gridSize),
      ...exact.polylines
    ];
    return { coastline, terrainCoast: this.terrainCoast, terrainCoastline: this.terrainCoastline };
  }

  private smooth(segments: readonly BoundarySegment[], gridSize: number): BoundaryPolyline[] {
    return createSmoothedBoundaryPolylines(segments, {
      coastIterations: 2,
      coastGridSize: gridSize,
      internalIterations: 0
    }).coast;
  }
}
