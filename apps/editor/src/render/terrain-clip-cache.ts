import type { MapDocument } from "@wc2/domain";
import {
  createPathFromPolylines,
  createTerrainCoastlinePolylines,
  createTerrainClipPaths,
  nativeTerrainClipPaths,
  type TerrainClipPaths
} from "@wc2/render-primitives";
import { BOUNDARY_INSTANCE_STRIDE } from "./boundary-instance-geometry";

export class TerrainClipCache {
  private key = "";
  private paths: TerrainClipPaths | null = null;
  private source: Float32Array | null = null;

  clips(
    map: MapDocument,
    geometryRevision: number,
    terrainCoast?: Float32Array | null
  ): TerrainClipPaths {
    const native = nativeTerrainClipPaths(map, () => terrainCoast
      ? createPathFromBoundaryInstances(terrainCoast) : createPathFromPolylines(createTerrainCoastlinePolylines(map)));
    if (native) return native;
    const key = `${map.uid}:${geometryRevision}:${terrainCoast ? "worker" : "map"}`;
    if (this.key !== key || this.source !== (terrainCoast ?? null) || !this.paths) this.rebuild(map, key, terrainCoast);
    return this.paths!;
  }

  invalidate(): void {
    this.key = "";
    this.paths = null;
    this.source = null;
  }

  private rebuild(map: MapDocument, key: string, terrainCoast?: Float32Array | null): void {
    const coastline = terrainCoast
      ? createPathFromBoundaryInstances(terrainCoast)
      : createPathFromPolylines(createTerrainCoastlinePolylines(map, 2));
    this.paths = createTerrainClipPaths(map, coastline);
    this.key = key;
    this.source = terrainCoast ?? null;
  }
}

const instancePaths = new WeakMap<Float32Array, Path2D>();

export function createPathFromBoundaryInstances(source: Float32Array): Path2D {
  const cached = instancePaths.get(source);
  if (cached) return cached;
  const path = new Path2D();
  for (const _ of appendInstancePath(source, path)) {   }
  instancePaths.set(source, path);
  return path;
}

export async function prepareBoundaryTerrainPath(source: Float32Array, isCurrent: () => boolean): Promise<void> {
  if (instancePaths.has(source)) return;
  const path = new Path2D();
  let started = performance.now();
  for (const _ of appendInstancePath(source, path)) if (performance.now() - started > 4) {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!isCurrent()) return;
    started = performance.now();
  }
  instancePaths.set(source, path);
}

function* appendInstancePath(source: Float32Array, path: Path2D): Generator<void> {
  let hasSubpath = false;
  let previousEndX = 0;
  let previousEndY = 0;
  for (let offset = 0; offset + BOUNDARY_INSTANCE_STRIDE <= source.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const startX = source[offset]!;
    const startY = source[offset + 1]!;
    const endX = source[offset + 2]!;
    const endY = source[offset + 3]!;
    const distance = source[offset + 4]!;
    if (!hasSubpath || distance === 0) {
      path.moveTo(startX, startY);
      hasSubpath = true;
    } else if (startX !== previousEndX || startY !== previousEndY) {
      path.lineTo(startX, startY);
    }
    path.lineTo(endX, endY);
    previousEndX = endX;
    previousEndY = endY;
    if (offset % (BOUNDARY_INSTANCE_STRIDE * 2048) === 0) yield;
  }
}
