import type { Point } from '@wc2/domain';



export function sampleRasterBoundary(points: readonly Point[], closed: boolean, gridSize: number): Point[] {
  if (points.length < 3) return points.map(point => ({ ...point }));
  const sampled: Point[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (gridSize * .5)));
    for (let n = 0; n < steps; n++) {
      sampled.push({ x: a.x + (b.x - a.x) * n / steps, y: a.y + (b.y - a.y) * n / steps });
      
      if (n === 4 && steps > 9) n = steps - 5;
    }
  }
  if (!closed && points.length) sampled.push({ ...points.at(-1)! });
  return sampled;
}




export function smoothGeneratedBoundary(points: readonly Point[], closed: boolean,
  stepX: number, stepY = stepX, radiusCells = 2): Point[] {
  if (points.length < 3 || radiusCells <= 0) return points.map(p => ({ ...p }));
  const origin = points[0]!;
  const normalized = points.map(p => ({ x: (p.x - origin.x) / stepX, y: (p.y - origin.y) / stepY }));
  const path = closed ? [...normalized, normalized[0]!] : normalized;
  const distances = new Float64Array(path.length);
  const integralX = new Float64Array(path.length), integralY = new Float64Array(path.length);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    distances[i] = distances[i - 1]! + length;
    integralX[i] = integralX[i - 1]! + (a.x + b.x) * length / 2;
    integralY[i] = integralY[i - 1]! + (a.y + b.y) * length / 2;
  }
  const total = distances.at(-1)!;
  if (total === 0) return points.map(p => ({ ...p }));
  const integral = (position: number): Point => {
    const cycle = closed ? Math.floor(position / total) : 0;
    const s = Math.max(0, Math.min(total, position - cycle * total));
    let lo = 0, hi = path.length - 1;
    while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (distances[mid]! <= s) lo = mid; else hi = mid; }
    const a = path[lo]!, b = path[hi]!, span = distances[hi]! - distances[lo]!;
    const length = s - distances[lo]!, ratio = span === 0 ? 0 : length / span;
    return { x: cycle * integralX.at(-1)! + integralX[lo]! + length * (a.x + (b.x - a.x) * ratio / 2),
      y: cycle * integralY.at(-1)! + integralY[lo]! + length * (a.y + (b.y - a.y) * ratio / 2) };
  };
  return normalized.map((p, i) => {
    const s = distances[i]!;
    
    const radius = Math.min(radiusCells, total / 8, ...(closed ? [] : [s, total - s]));
    if (radius < 1e-9) return { ...points[i]! };
    const a = integral(s - radius), b = integral(s + radius);
    const dx = (b.x - a.x) / (2 * radius) - p.x, dy = (b.y - a.y) / (2 * radius) - p.y;
    const ratio = Math.min(1, 0.45 / Math.max(1e-12, Math.hypot(dx, dy)));
    return { x: origin.x + (p.x + dx * ratio) * stepX, y: origin.y + (p.y + dy * ratio) * stepY };
  });
}
