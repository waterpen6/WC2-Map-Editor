export interface AreaShape {
  cells: number;
  perimeter: number;
  minX: number; maxX: number; minY: number; maxY: number;
}

export function combineAreaShapes(left: AreaShape, right: AreaShape, shared: number, wrapWidth: number): AreaShape {
  const shift = wrapWidth ? Math.round(((left.minX + left.maxX) - (right.minX + right.maxX)) / (2 * wrapWidth)) * wrapWidth : 0;
  return {
    cells: left.cells + right.cells,
    perimeter: left.perimeter + right.perimeter - shared * 2,
    minX: Math.min(left.minX, right.minX + shift), maxX: Math.max(left.maxX, right.maxX + shift),
    minY: Math.min(left.minY, right.minY), maxY: Math.max(left.maxY, right.maxY)
  };
}

function aspect(shape: AreaShape): number {
  const width = shape.maxX - shape.minX + 1, height = shape.maxY - shape.minY + 1;
  return Math.max(width, height) / Math.min(width, height);
}

function compactness(shape: AreaShape): number {
  return shape.perimeter ** 2 / (16 * shape.cells);
}

 
export function areaMergeShapeScore(left: AreaShape, right: AreaShape, combined: AreaShape, shared: number): number | null {
  if (shared < Math.min(32, Math.max(1, Math.sqrt(Math.min(left.cells, right.cells)) * 0.18))) return null;
  const ratio = aspect(combined), compact = compactness(combined);
  if (ratio > Math.max(3.6, aspect(left), aspect(right))
    || compact > Math.max(4.5, compactness(left), compactness(right))) return null;
  const fill = combined.cells / ((combined.maxX - combined.minX + 1) * (combined.maxY - combined.minY + 1));
  return shared / Math.min(left.perimeter, right.perimeter) * 5
    + 2 / compact + fill + Math.sqrt(1 / ratio);
}
