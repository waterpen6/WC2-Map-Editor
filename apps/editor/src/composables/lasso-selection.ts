import type { MapDocument, Point } from "@wc2/domain";

export function lassoAreaIds(map: MapDocument, points: readonly Point[]): number[] {
  if (points.length < 3) return [];
  const size = map.gridSize;
  const columns = map.width / size;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const firstRow = Math.max(0, Math.ceil(minY / size - 0.5));
  const lastRow = Math.min(map.height / size, Math.ceil(maxY / size - 0.5));
  const ids = new Set<number>();
  
  
  for (let row = firstRow; row < lastRow; row += 1) {
    const y = (row + 0.5) * size;
    const crossings: number[] = [];
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index]!;
      const b = points[(index + 1) % points.length]!;
      if ((a.y > y) === (b.y > y)) continue;
      crossings.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    crossings.sort((a, b) => a - b);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const left = Math.max(0, Math.ceil(crossings[index]! / size - 0.5));
      const right = Math.min(columns, Math.ceil(crossings[index + 1]! / size - 0.5));
      for (let column = left; column < right; column += 1) {
        const id = map.areaIds[row * columns + column]!;
        if (id >= 0 && map.areas[id]) ids.add(id);
      }
    }
  }
  return [...ids];
}
