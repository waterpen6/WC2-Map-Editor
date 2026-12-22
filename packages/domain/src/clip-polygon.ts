import type { Point, Rect } from "./types";

export function clipPolygonsToRect(loops: readonly (readonly Point[])[], rect: Rect): Point[][] {
  return loops.map(loop => {
    let points = [...loop];
    for (const [axis, edge, sign] of [
      ["x", rect.x, 1], ["x", rect.x + rect.width, -1],
      ["y", rect.y, 1], ["y", rect.y + rect.height, -1]
    ] as const) {
      const output: Point[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!, b = points[(i + 1) % points.length]!;
        const insideA = (a[axis] - edge) * sign >= 0, insideB = (b[axis] - edge) * sign >= 0;
        if (insideA) output.push(a);
        if (insideA !== insideB) {
          const ratio = (edge - a[axis]) / (b[axis] - a[axis]);
          output.push({ x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio });
        }
      }
      points = output;
    }
    return points;
  }).filter(points => points.length >= 3);
}
