import type { MapDocument, Point } from "@wc2/domain";

export function shouldOfferQuickLinework(
  points: readonly Point[],
  map: Pick<MapDocument, "width" | "height" | "gridSize" | "wrapX">,
  startTouchesBoundary: boolean,
  endTouchesBoundary: boolean
): boolean {
  if (points.length < 2) return false;
  const first = points[0]!;
  const last = points.at(-1)!;
  const tolerance = map.gridSize * 1.5;
  const closed = Math.hypot(last.x - first.x, last.y - first.y) <= tolerance;
  const startReady = startTouchesBoundary || pointTouchesFrame(first, map, tolerance);
  const endReady = endTouchesBoundary || pointTouchesFrame(last, map, tolerance);
  return !closed && !(startReady && endReady);
}

function pointTouchesFrame(
  point: Point,
  map: Pick<MapDocument, "width" | "height" | "wrapX">,
  tolerance: number
): boolean {
  return point.y <= tolerance || map.height - point.y <= tolerance || (
    !map.wrapX && (point.x <= tolerance || map.width - point.x <= tolerance)
  );
}
