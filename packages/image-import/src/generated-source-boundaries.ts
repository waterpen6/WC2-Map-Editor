import { smoothGeneratedBoundary } from '@wc2/render-primitives';
import type { SourceContourVertex } from './source-contours';

 
export function smoothGeneratedSourceVertices(vertices: Map<number, SourceContourVertex>,
  sourceRegions: ReadonlyMap<number, number>): Set<number> {
  const movable = new Set<number>();
  for (const [key, v] of vertices) {
    const owners = [...v.owners];
    if (v.neighbors.size === 2 && owners.length === 2
      && sourceRegions.get(owners[0]!) === sourceRegions.get(owners[1]!)) movable.add(key);
  }
  const visited = new Set<number>();
  const trace = (start: number, next: number) => {
    if (!movable.has(next) || visited.has(next)) return;
    const chain = [start];
    let previous = start, current = next;
    while (current !== start) {
      chain.push(current);
      if (!movable.has(current)) break;
      visited.add(current);
      const next = [...vertices.get(current)!.neighbors].find(key => key !== previous)!;
      previous = current; current = next;
    }
    const closed = current === start;
    if (closed) visited.add(start);
    const smoothed = smoothGeneratedBoundary(chain.map(key => vertices.get(key)!.source), closed, 1);
    chain.forEach((key, i) => { if (movable.has(key)) vertices.get(key)!.fitted = smoothed[i]!; });
  };
  for (const [key, v] of vertices) if (!movable.has(key)) for (const next of v.neighbors) trace(key, next);
  for (const key of movable) trace(key, vertices.get(key)!.neighbors.values().next().value!);
  return movable;
}
