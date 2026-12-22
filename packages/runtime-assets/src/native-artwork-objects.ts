import { nativeVisualOverlays, resolveMapObjectBoundaryPlacement, type BoundaryPlacement, type MapDocument, type Rect } from "@wc2/domain";
import { annotationBounds, drawMapAnnotation, drawMapLabel, mapLabelBounds } from "@wc2/render-primitives";
import { createRuntimeBoundaryPaths, createRuntimeTileBoundaryGeometry } from "./render-tile";
import { colorDistance, type NativeArtworkStyle, type Rgb } from "./native-artwork-style";

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function nativeBelowObjects(map: MapDocument): boolean {
  const overlay = nativeVisualOverlays(map);
  return [...(map.layers.labels ? overlay.labels : []), ...(map.layers.annotations ? overlay.annotations : [])]
    .some(item => item.visible && item.opacity > 0 && resolveMapObjectBoundaryPlacement(item.boundaryPlacement, map.style.objectBoundaryPlacement) === "below");
}

export async function drawNativeObjectOverlays(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, map: MapDocument, rect: Rect,
  sx: number, sy: number, placement: BoundaryPlacement, images?: ReadonlyMap<string, CanvasImageSource>): Promise<boolean> {
  const overlay = nativeVisualOverlays(map);
  const belongs = (item: { visible: boolean; opacity: number; boundaryPlacement: "above" | "below" | "inherit" }): boolean =>
    item.visible && item.opacity > 0 && resolveMapObjectBoundaryPlacement(item.boundaryPlacement, map.style.objectBoundaryPlacement) === placement;
  const labels = map.layers.labels ? overlay.labels.filter(item => belongs(item) && intersects(mapLabelBounds(item), rect)) : [];
  const annotations = map.layers.annotations ? overlay.annotations.filter(item => belongs(item) && intersects(annotationBounds(item), rect)) : [];
  if (!labels.length && !annotations.length) return false;
  context.save(); context.setTransform(sx, 0, 0, sy, -rect.x * sx, -rect.y * sy);
  try {
    for (const item of annotations) {
      const ready = images?.get(item.assetId);
      if (ready) { drawMapAnnotation(context, item, ready); continue; }
      const asset = map.annotationAssets.find(asset => asset.id === item.assetId);
      if (!asset) throw new Error(`Missing annotation asset ${item.assetId}`);
      const bitmap = await createImageBitmap(asset.blob ?? await (await fetch(asset.dataUrl)).blob());
      try { drawMapAnnotation(context, item, bitmap); } finally { bitmap.close(); }
    }
    for (const label of labels) drawMapLabel(context, label);
  } finally { context.restore(); }
  return true;
}




export async function drawNativeBelowObjects(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, map: MapDocument, rect: Rect,
  scale: number, profile: NativeArtworkStyle): Promise<void> {
  if (!nativeBelowObjects(map)) return;
  const canvas = new OffscreenCanvas(context.canvas.width, context.canvas.height);
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    if (!await drawNativeObjectOverlays(ctx, map, rect, scale, scale, "below")) return;
    const mask = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const original = map.layers.borders ? context.getImageData(0, 0, canvas.width, canvas.height) : null;
    context.save(); context.setTransform(1, 0, 0, 1, 0, 0); context.drawImage(canvas, 0, 0); context.restore();
    if (!original) return;
    ctx.reset(); ctx.scale(scale, scale); ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.lineWidth = map.gridSize * 4 + Math.max(profile.borderWidth, profile.seaBorderWidth, profile.coastWidth);
    const paths = createRuntimeBoundaryPaths(map, { ...rect, inset: 0 }, createRuntimeTileBoundaryGeometry(map));
    for (const path of [paths.land, paths.sea, paths.coast]) ctx.stroke(path);
    const boundaries = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const result = context.getImageData(0, 0, canvas.width, canvas.height);
    const colors = [profile.border, profile.seaBorder, profile.coast];
    const step = Math.ceil(scale * (map.gridSize * 2 + Math.max(profile.borderWidth, profile.seaBorderWidth, profile.coastWidth)));
    const sample = (x: number, y: number): Rgb => {
      const p = (Math.max(0, Math.min(canvas.height - 1, y)) * canvas.width + Math.max(0, Math.min(canvas.width - 1, x))) * 4;
      return original.data.subarray(p, p + 3) as unknown as Rgb;
    };
    for (let i = 0; i < mask.length; i += 4) {
      if (!mask[i + 3] || !boundaries[i + 3]) continue;
      const color = original.data.subarray(i, i + 3) as unknown as Rgb;
      const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
      const across = Math.max(Math.min(colorDistance(color, sample(x - step, y)), colorDistance(color, sample(x + step, y))),
        Math.min(colorDistance(color, sample(x, y - step)), colorDistance(color, sample(x, y + step))));
      if (colors.some(line => colorDistance(color, line) < 20) || across > 24) result.data.set(original.data.subarray(i, i + 4), i);
    }
    context.putImageData(result, 0, 0);
  } finally { canvas.width = canvas.height = 0; }
}
