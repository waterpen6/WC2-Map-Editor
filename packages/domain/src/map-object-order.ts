import type { BoundaryPlacement, MapObjectBoundaryPlacement } from "./types";

export function normalizeBoundaryPlacement(
  value: unknown,
  fallback: BoundaryPlacement = "above"
): BoundaryPlacement {
  return value === "above" || value === "below" ? value : fallback;
}

export function normalizeMapObjectBoundaryPlacement(value: unknown): MapObjectBoundaryPlacement {
  return value === "above" || value === "below" || value === "inherit" ? value : "inherit";
}

export function resolveMapObjectBoundaryPlacement(
  value: MapObjectBoundaryPlacement | undefined,
  globalPlacement: BoundaryPlacement | undefined
): BoundaryPlacement {
  if (value === "above" || value === "below") return value;
  return normalizeBoundaryPlacement(globalPlacement);
}
