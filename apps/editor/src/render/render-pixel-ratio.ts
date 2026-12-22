import { memoryBudget } from "../services/memory-budget";

const MAX_RENDER_SURFACE_PIXELS = 8 * 1024 * 1024;

export function observeRenderPixelRatio(onChange: () => void): () => void {
  let query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  let disposed = false;
  const changed = (): void => {
    if (disposed) return;
    query.removeEventListener("change", changed);
    
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", changed);
    onChange();
  };
  query.addEventListener("change", changed);
  return () => {
    disposed = true;
    query.removeEventListener("change", changed);
  };
}

export function renderPixelRatio(
  _width: number,
  _height: number,
  maximumSurfacePixels = MAX_RENDER_SURFACE_PIXELS
): number {
  const displayRatio = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  const cssPixels = Math.max(1, _width) * Math.max(1, _height);
  const memoryBoundRatio = Math.sqrt(Math.max(1, Math.min(maximumSurfacePixels, memoryBudget().surfacePixels)) / cssPixels);
  return Math.min(displayRatio, memoryBoundRatio);
}
