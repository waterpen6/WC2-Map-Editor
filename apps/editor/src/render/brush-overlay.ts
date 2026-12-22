import type { BrushShape, Point, TerrainType } from "@wc2/domain";
import { currentUiRenderPalette } from "./ui-palette";

export interface BrushCursor {
  position: Point;
  size: number;
  shape: BrushShape;
  terrain: TerrainType;
  erasing: boolean;
  color?: string;
  hardness?: number;
  eyedropper?: boolean;
}

export function drawBrushCursor(
  context: CanvasRenderingContext2D,
  cursor: BrushCursor,
  zoom: number
): void {
  const palette = currentUiRenderPalette();
  const radius = cursor.size / 2;
  const path = createCursorPath(cursor.position, radius, cursor.shape);
  const pixel = 1 / zoom;
  context.save();
  if (cursor.eyedropper) {
    context.beginPath();
    context.arc(cursor.position.x, cursor.position.y, 7 * pixel, 0, Math.PI * 2);
    context.fillStyle = palette.snapFill;
    context.fill();
    context.lineWidth = 1.5 * pixel;
    context.strokeStyle = palette.cursorEyedropperStroke;
    context.stroke();
    context.beginPath();
    context.arc(cursor.position.x, cursor.position.y, 2.5 * pixel, 0, Math.PI * 2);
    context.fillStyle = cursor.color ?? palette.cursorEyedropperFill;
    context.fill();
    context.restore();
    return;
  }
  context.fillStyle = cursor.erasing
    ? palette.cursorEraseFill
    : cursor.color
      ? `${cursor.color}38`
    : cursor.terrain === "sea"
      ? palette.cursorSeaFill
      : palette.cursorLandFill;
  context.fill(path);
  context.setLineDash([5 * pixel, 4 * pixel]);
  context.lineWidth = 3 * pixel;
  context.strokeStyle = palette.cursorOutline;
  context.stroke(path);
  if (cursor.hardness !== undefined && cursor.hardness > 0 && cursor.hardness < 0.995) {
    context.beginPath();
    context.arc(cursor.position.x, cursor.position.y, radius * cursor.hardness, 0, Math.PI * 2);
    context.setLineDash([3 * pixel, 3 * pixel]);
    context.lineWidth = pixel;
    context.strokeStyle = palette.cursorHardness;
    context.stroke();
  }
  context.lineWidth = 1.25 * pixel;
  context.strokeStyle = palette.outlineLight;
  context.stroke(path);
  context.setLineDash([]);
  context.beginPath();
  context.moveTo(cursor.position.x - 3 * pixel, cursor.position.y);
  context.lineTo(cursor.position.x + 3 * pixel, cursor.position.y);
  context.moveTo(cursor.position.x, cursor.position.y - 3 * pixel);
  context.lineTo(cursor.position.x, cursor.position.y + 3 * pixel);
  context.lineWidth = pixel;
  context.strokeStyle = palette.cursorCrosshair;
  context.stroke();
  context.restore();
}

function createCursorPath(position: Point, radius: number, shape: BrushShape): Path2D {
  const path = new Path2D();
  if (shape === "circle") {
    path.arc(position.x, position.y, radius, 0, Math.PI * 2);
    return path;
  }
  if (shape === "diamond") {
    path.moveTo(position.x, position.y - radius);
    path.lineTo(position.x + radius, position.y);
    path.lineTo(position.x, position.y + radius);
    path.lineTo(position.x - radius, position.y);
    path.closePath();
    return path;
  }
  path.rect(position.x - radius, position.y - radius, radius * 2, radius * 2);
  return path;
}
