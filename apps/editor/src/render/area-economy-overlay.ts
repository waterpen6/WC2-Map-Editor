import type { AreaType, MapArea, MapDocument, Point, Rect } from "@wc2/domain";
import { uiRenderPalette } from "./ui-palette";

export type AreaEconomyField = "type" | "tax" | "industry";

export interface AreaEconomyLabels {
  tax: string;
  industry: string;
  areaTypes: Readonly<Record<AreaType, string>>;
}

export interface AreaEconomyOverlayFrame {
  map: MapDocument;
  zoom: number;
  pan: Point;
  viewport: { width: number; height: number };
  activeAreaId: number | null;
  labels: AreaEconomyLabels;
  theme: "dark" | "light";
}

export interface AreaEconomyLayout {
  areaId: number;
  panel: Rect;
  type: Rect;
  tax: Rect;
  industry: Rect;
  taxValue: Rect;
  industryValue: Rect;
}

export interface AreaEconomyHit {
  areaId: number;
  field: AreaEconomyField | null;
}

const PANEL_WIDTH = 72;
const TYPE_HEIGHT = 18;
const VALUE_ROW_HEIGHT = 18;
const PANEL_HEIGHT = TYPE_HEIGHT + VALUE_ROW_HEIGHT * 2;
const VALUE_COLUMN_WIDTH = 40;
const VALUE_GAP = 5;

export function areaEconomyLayouts(frame: AreaEconomyOverlayFrame): AreaEconomyLayout[] {
  const candidates: AreaEconomyLayout[] = [];
  for (const area of Object.values(frame.map.areas)) {
    const anchor = economyAnchor(frame.map, area);
    const screen = {
      x: frame.pan.x + anchor.x * frame.zoom,
      y: frame.pan.y + anchor.y * frame.zoom
    };
    if (
      screen.x < -PANEL_WIDTH || screen.x > frame.viewport.width + PANEL_WIDTH
      || screen.y < -PANEL_HEIGHT || screen.y > frame.viewport.height + PANEL_HEIGHT
    ) continue;
    const panel = {
      x: Math.round(screen.x - PANEL_WIDTH / 2),
      y: Math.round(screen.y - PANEL_HEIGHT / 2),
      width: PANEL_WIDTH,
      height: PANEL_HEIGHT
    };
    const type = { ...panel, height: TYPE_HEIGHT };
    const tax = { x: panel.x, y: panel.y + TYPE_HEIGHT, width: PANEL_WIDTH, height: VALUE_ROW_HEIGHT };
    const industry = { x: panel.x, y: tax.y + VALUE_ROW_HEIGHT, width: PANEL_WIDTH, height: VALUE_ROW_HEIGHT };
    candidates.push({
      areaId: area.id,
      panel,
      type,
      tax,
      industry,
      taxValue: valueRect(tax),
      industryValue: valueRect(industry)
    });
  }

  candidates.sort((left, right) => {
    if (left.areaId === frame.activeAreaId) return 1;
    if (right.areaId === frame.activeAreaId) return -1;
    return left.areaId - right.areaId;
  });
  return candidates;
}

export function drawAreaEconomyOverlay(
  context: CanvasRenderingContext2D,
  frame: AreaEconomyOverlayFrame,
  layouts = areaEconomyLayouts(frame)
): void {
  const palette = uiRenderPalette(frame.theme);
  context.save();
  context.textBaseline = "middle";
  for (const layout of layouts) {
    const area = frame.map.areas[layout.areaId];
    if (!area) continue;
    const active = area.id === frame.activeAreaId;
    context.font = '700 11px Inter, "Segoe UI", sans-serif';
    context.textAlign = "center";
    drawOutlinedText(
      context,
      frame.labels.areaTypes[area.type],
      layout.type.x + layout.type.width / 2,
      layout.type.y + layout.type.height / 2,
      active ? palette.economyActive : palette.economyText,
      palette.economyOutline
    );
    drawValueRow(context, layout.tax, frame.labels.tax, area.tax, palette.economyMuted, palette.economyTax, palette.economyOutline);
    drawValueRow(context, layout.industry, frame.labels.industry, area.industry, palette.economyMuted, palette.economyIndustry, palette.economyOutline);
  }
  context.restore();
}

export function hitAreaEconomyOverlay(layouts: readonly AreaEconomyLayout[], point: Point): AreaEconomyHit | null {
  for (let index = layouts.length - 1; index >= 0; index -= 1) {
    const layout = layouts[index]!;
    if (contains(layout.type, point)) return { areaId: layout.areaId, field: "type" };
    if (contains(layout.tax, point)) return { areaId: layout.areaId, field: "tax" };
    if (contains(layout.industry, point)) return { areaId: layout.areaId, field: "industry" };
    if (contains(layout.panel, point)) return { areaId: layout.areaId, field: null };
  }
  return null;
}

export function areaEconomyEditorRect(layout: AreaEconomyLayout, field: AreaEconomyField): Rect {
  if (field === "type") {
    return {
      x: layout.type.x + 1,
      y: layout.type.y + 1,
      width: layout.type.width - 2,
      height: layout.type.height - 2
    };
  }
  const target = field === "tax" ? layout.taxValue : layout.industryValue;
  return {
    x: target.x,
    y: target.y + 1,
    width: target.width,
    height: target.height - 2
  };
}

function drawValueRow(
  context: CanvasRenderingContext2D,
  rect: Rect,
  label: string,
  value: number,
  labelColor: string,
  valueColor: string,
  outlineColor: string
): void {
  const valueText = String(value);
  const labelFont = '650 10px Inter, "Segoe UI", sans-serif';
  const valueFont = '750 11px ui-monospace, "Cascadia Mono", Consolas, monospace';
  context.font = labelFont;
  const labelWidth = context.measureText(label).width;
  context.font = valueFont;
  const valueWidth = context.measureText(valueText).width;
  let x = rect.x + Math.max(2, (rect.width - labelWidth - VALUE_GAP - valueWidth) / 2);
  context.textAlign = "left";
  context.font = labelFont;
  drawOutlinedText(context, label, x, rect.y + rect.height / 2, labelColor, outlineColor);
  x += labelWidth + VALUE_GAP;
  context.font = valueFont;
  drawOutlinedText(context, valueText, x, rect.y + rect.height / 2, valueColor, outlineColor);
}

function drawOutlinedText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  outlineColor: string
): void {
  context.lineJoin = "round";
  context.lineWidth = 3;
  context.strokeStyle = outlineColor;
  context.strokeText(text, x, y);
  context.fillStyle = color;
  context.fillText(text, x, y);
}

function economyAnchor(map: MapDocument, area: MapArea): Point {
  const centerX = area.bounds.x + area.bounds.width / 2;
  return {
    x: map.wrapX ? ((centerX % map.width) + map.width) % map.width : centerX,
    y: area.bounds.y + area.bounds.height / 2
  };
}

function valueRect(row: Rect): Rect {
  return {
    x: row.x + row.width - VALUE_COLUMN_WIDTH,
    y: row.y,
    width: VALUE_COLUMN_WIDTH,
    height: row.height
  };
}

function contains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.y >= rect.y
    && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
}
