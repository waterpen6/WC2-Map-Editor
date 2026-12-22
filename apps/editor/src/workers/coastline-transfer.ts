import type { BoundaryPolyline } from '@wc2/render-primitives';

export interface PackedCoastline {
  points: Float64Array; offsets: Uint32Array; closed: Uint8Array;
  sources?: Array<{ index: number; points: Float64Array; distances: Float64Array; positions: Float64Array }>;
}

export function packCoastline(lines: readonly BoundaryPolyline[]): PackedCoastline {
  const points = new Float64Array(lines.reduce((sum, line) => sum + line.points.length * 2, 0));
  const offsets = new Uint32Array(lines.length + 1), closed = new Uint8Array(lines.length);
  let offset = 0;
  lines.forEach((line, i) => {
    offsets[i] = offset; closed[i] = Number(line.closed);
    for (const point of line.points) { points[offset++] = point.x; points[offset++] = point.y; }
  });
  offsets[lines.length] = offset;
  const sources = lines.flatMap((line, index) => line.source ? [{ index,
    points: Float64Array.from(line.source.points.flatMap(point => [point.x, point.y])),
    distances: line.source.distances.slice(), positions: line.source.positions.slice()
  }] : []);
  return { points, offsets, closed, ...(sources.length ? { sources } : {}) };
}

export async function unpackCoastline(packed: PackedCoastline, isCurrent: () => boolean): Promise<BoundaryPolyline[] | null> {
  const lines: BoundaryPolyline[] = [];
  let started = performance.now();
  for (let i = 0; i < packed.closed.length; i++) {
    const points: BoundaryPolyline['points'] = [];
    for (let j = packed.offsets[i]!; j < packed.offsets[i + 1]!; j += 2) {
      points.push({ x: packed.points[j]!, y: packed.points[j + 1]! });
      if ((j & 8191) === 0 && performance.now() - started > 4) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!isCurrent()) return null;
        started = performance.now();
      }
    }
    lines.push({ points, closed: Boolean(packed.closed[i]) });
  }
  restoreSources(packed, lines);
  return lines;
}

export function restoreCoastline(packed: PackedCoastline): BoundaryPolyline[] {
  const lines = Array.from(packed.closed, (closed, i) => ({ closed: Boolean(closed),
    points: Array.from({ length: (packed.offsets[i + 1]! - packed.offsets[i]!) / 2 }, (_, j) => {
      const at = packed.offsets[i]! + j * 2;
      return { x: packed.points[at]!, y: packed.points[at + 1]! };
    }) }));
  restoreSources(packed, lines);
  return lines;
}

function restoreSources(packed: PackedCoastline, lines: BoundaryPolyline[]): void {
  for (const source of packed.sources ?? []) lines[source.index]!.source = {
    points: Array.from({ length: source.points.length / 2 }, (_, i) => ({ x: source.points[i * 2]!, y: source.points[i * 2 + 1]! })),
    distances: source.distances, positions: source.positions
  };
}

export function coastlineBuffers(packed: PackedCoastline): ArrayBuffer[] {
  return [packed.points.buffer, packed.offsets.buffer, packed.closed.buffer,
    ...(packed.sources ?? []).flatMap(source => [source.points.buffer, source.distances.buffer, source.positions.buffer])] as ArrayBuffer[];
}
