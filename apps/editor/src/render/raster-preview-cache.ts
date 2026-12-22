import { areaDisplayColor, areaVisualTerrain, type MapDocument, type RasterAreaStyle, type RasterChange, type Rect } from "@wc2/domain";

type PreviewBoundaryKind = "land" | "sea" | "coast";

interface PreviewBoundaryEdge {
  kind: PreviewBoundaryKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PreviewBoundaryStyle {
  color: string;
  width: number;
  dashed: boolean;
  dash: number;
  gap: number;
}

interface PreviewBoundaryTilePaths {
  paths: Record<PreviewBoundaryKind, Path2D>;
  counts: Record<PreviewBoundaryKind, number>;
}

const PREVIEW_BOUNDARY_TILE_CELLS = 64;
const PREVIEW_BOUNDARY_KINDS = ["land", "sea", "coast"] as const;

export interface RasterPreviewSnapshot {
  id: number;
  mapUid: string;
  changes: readonly RasterChange[];
  style?: RasterAreaStyle;
  committedRevision?: number;
  session?: number;
}

export class RasterPreviewCache {
  matches(mapUid: string, session: number | undefined): boolean { return this.mapUid === mapUid && this.session === session; }
  private readonly canvases = new Map<number, HTMLCanvasElement | OffscreenCanvas>();
  private columns = 0;
  private rows = 0;
  private session = -1;
  private mapUid = "";
  private bounds: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private readonly overrides = new Map<number, number>();
  private overrideCount = 0;
  private readonly edges = new Map<string, PreviewBoundaryEdge>();
  private readonly edgeTiles = new Map<string, Set<string>>();
  private readonly dirtyEdgeTiles = new Set<string>();
  private readonly tilePaths = new Map<string, PreviewBoundaryTilePaths>();
  private fallbackStyle: RasterAreaStyle | undefined;

  update(
    map: MapDocument,
    session: number,
    delta: readonly RasterChange[],
    fallbackStyle?: RasterAreaStyle
  ): void {
    const gridWidth = map.width / map.gridSize;
    const gridHeight = map.height / map.gridSize;
    const reusable = this.mapUid === map.uid && this.columns === gridWidth && this.rows === gridHeight;
    if (!reusable || this.session !== session) this.resetSessionState();
    this.columns = gridWidth;
    this.rows = gridHeight;
    this.mapUid = map.uid;
    this.session = session;
    const previousStyle = this.fallbackStyle;
    const sameStyle = previousStyle?.areaId === fallbackStyle?.areaId && previousStyle?.color === fallbackStyle?.color
      && previousStyle?.terrain === fallbackStyle?.terrain || !previousStyle && fallbackStyle
      && map.areas[fallbackStyle.areaId] && areaDisplayColor(map, map.areas[fallbackStyle.areaId]!) === fallbackStyle.color;
    this.fallbackStyle = fallbackStyle;
    if (delta.length === 0) return;
    for (const change of delta) {
      if (change.index < 0 || change.index >= map.areaIds.length) continue;
      if (sameStyle && this.overrides.get(change.index) === change.after) continue;
      const x = change.index % gridWidth;
      const y = Math.floor(change.index / gridWidth);
      const tileColumns = Math.ceil(gridWidth / PREVIEW_BOUNDARY_TILE_CELLS);
      const tileX = Math.floor(x / PREVIEW_BOUNDARY_TILE_CELLS), tileY = Math.floor(y / PREVIEW_BOUNDARY_TILE_CELLS);
      const tileKey = tileY * tileColumns + tileX;
      let tile = this.canvases.get(tileKey);
      if (!tile) {
        tile = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(PREVIEW_BOUNDARY_TILE_CELLS, PREVIEW_BOUNDARY_TILE_CELLS) : document.createElement('canvas');
        tile.width = tile.height = PREVIEW_BOUNDARY_TILE_CELLS;
        this.canvases.set(tileKey, tile);
      }
      const context = tile.getContext('2d');
      if (!context) continue;
      const localX = x % PREVIEW_BOUNDARY_TILE_CELLS, localY = y % PREVIEW_BOUNDARY_TILE_CELLS;
      const overridden = change.after !== change.before;
      if (overridden) {
        if (!this.hasOverride(change.index)) this.overrideCount += 1;
        this.overrides.set(change.index, change.after);
        if (!this.bounds) this.bounds = { minX: x, minY: y, maxX: x, maxY: y };
        else {
          this.bounds.minX = Math.min(this.bounds.minX, x);
          this.bounds.minY = Math.min(this.bounds.minY, y);
          this.bounds.maxX = Math.max(this.bounds.maxX, x);
          this.bounds.maxY = Math.max(this.bounds.maxY, y);
        }
      } else if (this.hasOverride(change.index)) {
        this.overrides.delete(change.index);
        this.overrideCount -= 1;
      }
      if (!overridden || change.after < 0) context.clearRect(localX, localY, 1, 1);
      else {
        const area = map.areas[change.after];
        const color = change.after === fallbackStyle?.areaId ? fallbackStyle.color
          : area ? areaDisplayColor(map, area) : map.style.landColor;
        context.fillStyle = color;
        context.fillRect(localX, localY, 1, 1);
      }
      this.updateCellEdges(map, change.index);
    }
    if (this.overrideCount === 0) this.bounds = null;
  }

  draw(context: CanvasRenderingContext2D, map: MapDocument, visible: Rect, zoom = 1): void {
    if (this.bounds) {
      const size = PREVIEW_BOUNDARY_TILE_CELLS * map.gridSize;
      const columns = Math.ceil(this.columns / PREVIEW_BOUNDARY_TILE_CELLS);
      context.save();
      context.imageSmoothingEnabled = false;
      for (const [key, tile] of this.canvases) {
        const x = key % columns * size, y = Math.floor(key / columns) * size;
        if (x > visible.x + visible.width || y > visible.y + visible.height || x + size < visible.x || y + size < visible.y) continue;
        context.drawImage(tile, x, y, size, size);
      }
      context.restore();
    }
    if (map.layers.borders && this.edges.size > 0) this.drawBoundaries(context, map, visible, zoom);
  }

  get hasContent(): boolean {
    return Boolean(this.bounds || this.edges.size > 0);
  }

  invalidate(): void {
    this.resetSessionState();
    this.session = -1;
    this.mapUid = "";
    this.bounds = null;
    this.overrides.clear();
    this.overrideCount = 0;
    this.resetBoundaryState();
    this.fallbackStyle = undefined;
  }

  private resetSessionState(): void {
    this.bounds = null;
    for (const canvas of this.canvases.values()) canvas.width = canvas.height = 0;
    this.canvases.clear();
    this.overrides.clear();
    this.overrideCount = 0;
    this.resetBoundaryState();
  }

  private resetBoundaryState(): void {
    this.edges.clear();
    this.edgeTiles.clear();
    this.dirtyEdgeTiles.clear();
    this.tilePaths.clear();
  }

  private updateCellEdges(map: MapDocument, index: number): void {
    const gridWidth = map.width / map.gridSize;
    const gridHeight = map.height / map.gridSize;
    const x = index % gridWidth;
    const y = Math.floor(index / gridWidth);
    this.updateVerticalEdge(map, x, y, gridWidth, gridHeight);
    this.updateVerticalEdge(map, x + 1, y, gridWidth, gridHeight);
    if (map.wrapX && x === 0) this.updateVerticalEdge(map, gridWidth, y, gridWidth, gridHeight);
    if (map.wrapX && x === gridWidth - 1) this.updateVerticalEdge(map, 0, y, gridWidth, gridHeight);
    this.updateHorizontalEdge(map, x, y, gridWidth, gridHeight);
    this.updateHorizontalEdge(map, x, y + 1, gridWidth, gridHeight);
  }

  private updateVerticalEdge(
    map: MapDocument,
    edgeX: number,
    y: number,
    gridWidth: number,
    gridHeight: number
  ): void {
    const key = `v:${edgeX}:${y}`;
    if (y < 0 || y >= gridHeight || edgeX < 0 || edgeX > gridWidth) {
      this.deleteBoundaryEdge(key);
      return;
    }
    let leftX = edgeX - 1;
    let rightX = edgeX;
    if (edgeX === 0 || edgeX === gridWidth) {
      if (!map.wrapX || gridWidth < 2) {
        this.deleteBoundaryEdge(key);
        return;
      }
      leftX = gridWidth - 1;
      rightX = 0;
    }
    this.updateBoundaryEdge(
      map,
      key,
      y * gridWidth + leftX,
      y * gridWidth + rightX,
      { x1: edgeX, y1: y, x2: edgeX, y2: y + 1 }
    );
  }

  private updateHorizontalEdge(
    map: MapDocument,
    x: number,
    edgeY: number,
    gridWidth: number,
    gridHeight: number
  ): void {
    const key = `h:${x}:${edgeY}`;
    if (x < 0 || x >= gridWidth || edgeY <= 0 || edgeY >= gridHeight) {
      this.deleteBoundaryEdge(key);
      return;
    }
    this.updateBoundaryEdge(
      map,
      key,
      (edgeY - 1) * gridWidth + x,
      edgeY * gridWidth + x,
      { x1: x, y1: edgeY, x2: x + 1, y2: edgeY }
    );
  }

  private updateBoundaryEdge(
    map: MapDocument,
    key: string,
    firstIndex: number,
    secondIndex: number,
    edge: Omit<PreviewBoundaryEdge, "kind">
  ): void {
    if (!this.hasOverride(firstIndex) && !this.hasOverride(secondIndex)) {
      this.deleteBoundaryEdge(key);
      return;
    }
    const firstAreaId = this.finalAreaId(map, firstIndex);
    const secondAreaId = this.finalAreaId(map, secondIndex);
    if (firstAreaId < 0 || secondAreaId < 0 || firstAreaId === secondAreaId) {
      this.deleteBoundaryEdge(key);
      return;
    }
    const firstTerrain = this.areaTerrain(map, firstAreaId);
    const secondTerrain = this.areaTerrain(map, secondAreaId);
    const kind: PreviewBoundaryKind = firstTerrain !== secondTerrain
      ? "coast"
      : firstTerrain === "sea"
        ? "sea"
        : "land";
    this.setBoundaryEdge(key, { ...edge, kind });
  }

  private setBoundaryEdge(key: string, edge: PreviewBoundaryEdge): void {
    const previous = this.edges.get(key);
    if (previous && samePreviewBoundaryEdge(previous, edge)) return;
    if (previous) this.removeEdgeFromTile(key, previous);
    this.edges.set(key, edge);
    const tileKey = boundaryTileKey(edge);
    let tile = this.edgeTiles.get(tileKey);
    if (!tile) {
      tile = new Set();
      this.edgeTiles.set(tileKey, tile);
    }
    tile.add(key);
    this.dirtyEdgeTiles.add(tileKey);
  }

  private deleteBoundaryEdge(key: string): void {
    const previous = this.edges.get(key);
    if (!previous) return;
    this.edges.delete(key);
    this.removeEdgeFromTile(key, previous);
  }

  private removeEdgeFromTile(key: string, edge: PreviewBoundaryEdge): void {
    const tileKey = boundaryTileKey(edge);
    const tile = this.edgeTiles.get(tileKey);
    tile?.delete(key);
    if (tile?.size === 0) {
      this.edgeTiles.delete(tileKey);
      this.tilePaths.delete(tileKey);
      this.dirtyEdgeTiles.delete(tileKey);
    } else {
      this.dirtyEdgeTiles.add(tileKey);
    }
  }

  private finalAreaId(map: MapDocument, index: number): number {
    return this.overrides.get(index) ?? map.areaIds[index] ?? -1;
  }

  private hasOverride(index: number): boolean {
    return this.overrides.has(index);
  }

  private areaTerrain(map: MapDocument, areaId: number): "land" | "sea" {
    if (areaId === this.fallbackStyle?.areaId) return this.fallbackStyle.terrain;
    return areaVisualTerrain(map.areas[areaId]) ?? "land";
  }

  private drawBoundaries(context: CanvasRenderingContext2D, map: MapDocument, visible: Rect, zoom: number): void {
    const safeZoom = Math.max(zoom, 1e-4);
    context.save();
    context.lineCap = "butt";
    context.lineJoin = "miter";
    if (typeof Path2D === "function") this.drawCachedBoundaries(context, map, visible, safeZoom);
    else this.drawImmediateBoundaries(context, map, visible, safeZoom);
    context.restore();
  }

  private drawCachedBoundaries(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    visible: Rect,
    safeZoom: number
  ): void {
    const visibleTiles = this.visibleBoundaryTiles(map, visible);
    for (const kind of PREVIEW_BOUNDARY_KINDS) {
      const style = previewBoundaryStyle(map, kind);
      if (style.width <= 0) continue;
      context.strokeStyle = style.color;
      context.lineWidth = style.width / safeZoom;
      context.setLineDash(style.dashed ? [style.dash / safeZoom, style.gap / safeZoom] : []);
      for (const tileKey of visibleTiles) {
        const cached = this.pathsForTile(tileKey, map.gridSize);
        if (cached.counts[kind] > 0) context.stroke(cached.paths[kind]);
      }
    }
  }

  private drawImmediateBoundaries(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    visible: Rect,
    safeZoom: number
  ): void {
    for (const kind of PREVIEW_BOUNDARY_KINDS) {
      const style = previewBoundaryStyle(map, kind);
      if (style.width <= 0) continue;
      let hasEdges = false;
      context.beginPath();
      for (const edge of this.edges.values()) {
        if (edge.kind !== kind || !edgeIntersects(edge, visible, map.gridSize)) continue;
        context.moveTo(edge.x1 * map.gridSize, edge.y1 * map.gridSize);
        context.lineTo(edge.x2 * map.gridSize, edge.y2 * map.gridSize);
        hasEdges = true;
      }
      if (!hasEdges) continue;
      context.strokeStyle = style.color;
      context.lineWidth = style.width / safeZoom;
      context.setLineDash(style.dashed ? [style.dash / safeZoom, style.gap / safeZoom] : []);
      context.stroke();
    }
  }

  private visibleBoundaryTiles(map: MapDocument, visible: Rect): string[] {
    const margin = map.gridSize;
    const cellSize = map.gridSize * PREVIEW_BOUNDARY_TILE_CELLS;
    const minX = Math.floor((visible.x - margin) / cellSize);
    const minY = Math.floor((visible.y - margin) / cellSize);
    const maxX = Math.floor((visible.x + visible.width + margin) / cellSize);
    const maxY = Math.floor((visible.y + visible.height + margin) / cellSize);
    const result: string[] = [];
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const key = `${x}:${y}`;
        if (this.edgeTiles.has(key)) result.push(key);
      }
    }
    return result;
  }

  private pathsForTile(tileKey: string, gridSize: number): PreviewBoundaryTilePaths {
    const current = this.tilePaths.get(tileKey);
    if (current && !this.dirtyEdgeTiles.has(tileKey)) return current;
    const paths: Record<PreviewBoundaryKind, Path2D> = {
      land: new Path2D(),
      sea: new Path2D(),
      coast: new Path2D()
    };
    const counts: Record<PreviewBoundaryKind, number> = { land: 0, sea: 0, coast: 0 };
    for (const edgeKey of this.edgeTiles.get(tileKey) ?? []) {
      const edge = this.edges.get(edgeKey);
      if (!edge) continue;
      const path = paths[edge.kind];
      path.moveTo(edge.x1 * gridSize, edge.y1 * gridSize);
      path.lineTo(edge.x2 * gridSize, edge.y2 * gridSize);
      counts[edge.kind] += 1;
    }
    const next = { paths, counts };
    this.tilePaths.set(tileKey, next);
    this.dirtyEdgeTiles.delete(tileKey);
    return next;
  }
}

function boundaryTileKey(edge: PreviewBoundaryEdge): string {
  const x = Math.floor(Math.min(edge.x1, edge.x2) / PREVIEW_BOUNDARY_TILE_CELLS);
  const y = Math.floor(Math.min(edge.y1, edge.y2) / PREVIEW_BOUNDARY_TILE_CELLS);
  return `${x}:${y}`;
}

function samePreviewBoundaryEdge(left: PreviewBoundaryEdge, right: PreviewBoundaryEdge): boolean {
  return left.kind === right.kind
    && left.x1 === right.x1
    && left.y1 === right.y1
    && left.x2 === right.x2
    && left.y2 === right.y2;
}

function previewBoundaryStyle(map: MapDocument, kind: PreviewBoundaryKind): PreviewBoundaryStyle {
  if (kind === "coast") {
    return {
      color: map.style.coastColor,
      width: map.style.coastWidth,
      dashed: map.style.coastLineStyle === "dashed",
      dash: map.style.internalDashLength,
      gap: map.style.internalDashGap
    };
  }
  if (kind === "sea") {
    return {
      color: map.style.seaBorderColor,
      width: map.style.seaBorderWidth,
      dashed: map.style.seaBorderLineStyle === "dashed",
      dash: map.style.seaInternalDashLength,
      gap: map.style.seaInternalDashGap
    };
  }
  return {
    color: map.style.borderColor,
    width: map.style.borderWidth,
    dashed: map.style.borderLineStyle === "dashed",
    dash: map.style.internalDashLength,
    gap: map.style.internalDashGap
  };
}

function edgeIntersects(edge: PreviewBoundaryEdge, visible: Rect, gridSize: number): boolean {
  const minX = Math.min(edge.x1, edge.x2) * gridSize;
  const minY = Math.min(edge.y1, edge.y2) * gridSize;
  const maxX = Math.max(edge.x1, edge.x2) * gridSize;
  const maxY = Math.max(edge.y1, edge.y2) * gridSize;
  const margin = gridSize;
  return maxX >= visible.x - margin && minX <= visible.x + visible.width + margin
    && maxY >= visible.y - margin && minY <= visible.y + visible.height + margin;
}
