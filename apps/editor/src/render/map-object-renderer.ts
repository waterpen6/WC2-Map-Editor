import {
  resolveMapObjectBoundaryPlacement,
  type BoundaryPlacement,
  type MapDocument,
  type Point,
  type Rect
} from "@wc2/domain";
import {
  annotationBounds,
  drawMapAnnotation,
  drawMapLabel,
  mapLabelBounds
} from "@wc2/render-primitives";
import { renderPixelRatio } from "./render-pixel-ratio";

export interface ObjectRenderFrame {
  map: MapDocument;
  zoom: number;
  pan: Point;
  viewport: { width: number; height: number };
  annotationImages: ReadonlyMap<string, CanvasImageSource>;
}

export class MapObjectRenderer {
  render(canvas: HTMLCanvasElement, frame: ObjectRenderFrame, placement: BoundaryPlacement): void {
    const hasLabels = frame.map.layers.labels && frame.map.labels.some((label) =>
      label.visible
      && label.text
      && resolveMapObjectBoundaryPlacement(label.boundaryPlacement, frame.map.style.objectBoundaryPlacement) === placement
    );
    const hasAnnotations = frame.map.layers.annotations && frame.map.annotations.some((annotation) =>
      annotation.visible
      && frame.annotationImages.has(annotation.assetId)
      && resolveMapObjectBoundaryPlacement(annotation.boundaryPlacement, frame.map.style.objectBoundaryPlacement) === placement
    );
    if (!hasLabels && !hasAnnotations) {
      if (canvas.width !== 0) canvas.width = 0;
      if (canvas.height !== 0) canvas.height = 0;
      return;
    }
    const dpr = renderPixelRatio(frame.viewport.width, frame.viewport.height);
    const targetWidth = Math.round(frame.viewport.width * dpr);
    const targetHeight = Math.round(frame.viewport.height * dpr);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, frame.viewport.width, frame.viewport.height);
    context.save();
    context.translate(frame.pan.x, frame.pan.y);
    context.scale(frame.zoom, frame.zoom);
    context.beginPath();
    context.rect(0, 0, frame.map.width, frame.map.height);
    context.clip();
    if (frame.map.layers.annotations) this.drawAnnotations(context, frame, placement);
    if (frame.map.layers.labels) this.drawLabels(context, frame, placement);
    context.restore();
  }

  private drawLabels(
    context: CanvasRenderingContext2D,
    frame: ObjectRenderFrame,
    placement: BoundaryPlacement
  ): void {
    const visible = this.visibleRect(frame, 200);
    for (const label of frame.map.labels) {
      if (!label.visible || !label.text || !intersects(mapLabelBounds(label), visible)) continue;
      if (resolveMapObjectBoundaryPlacement(label.boundaryPlacement, frame.map.style.objectBoundaryPlacement) !== placement) continue;
      drawMapLabel(context, label);
    }
  }

  private drawAnnotations(
    context: CanvasRenderingContext2D,
    frame: ObjectRenderFrame,
    placement: BoundaryPlacement
  ): void {
    const visible = this.visibleRect(frame, 100);
    for (const annotation of frame.map.annotations) {
      if (!annotation.visible || !intersects(annotationBounds(annotation), visible)) continue;
      if (resolveMapObjectBoundaryPlacement(annotation.boundaryPlacement, frame.map.style.objectBoundaryPlacement) !== placement) continue;
      drawMapAnnotation(context, annotation, frame.annotationImages.get(annotation.assetId) ?? null);
    }
  }

  private visibleRect(frame: ObjectRenderFrame, padding: number): Rect {
    return {
      x: -frame.pan.x / frame.zoom - padding,
      y: -frame.pan.y / frame.zoom - padding,
      width: frame.viewport.width / frame.zoom + padding * 2,
      height: frame.viewport.height / frame.zoom + padding * 2
    };
  }
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y;
}
