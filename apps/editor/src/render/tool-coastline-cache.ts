import type { MapDocument } from '@wc2/domain';
import type { BoundaryPolyline } from '@wc2/render-primitives';

const coastlines = new WeakMap<MapDocument, { revision: number; lines: readonly BoundaryPolyline[] }>();

export function rememberToolCoastline(map: MapDocument, revision: number, lines: readonly BoundaryPolyline[]): void {
  coastlines.set(map, { revision, lines });
}

export function toolCoastline(map: MapDocument, revision: number): readonly BoundaryPolyline[] | undefined {
  const cached = coastlines.get(map);
  return cached?.revision === revision ? cached.lines : undefined;
}
