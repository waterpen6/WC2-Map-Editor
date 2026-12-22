import type { MapDocument, Point } from '@wc2/domain';

 
export function traceRasterBoundaryLoops(map: MapDocument, requested?: ReadonlySet<number>): Map<number, { points: Point[]; closed: true }[]> {
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  const ids = map.areaIds, remaining = new Uint8Array(ids.length);
  const result = new Map<number, { points: Point[]; closed: true }[]>();
  for (let y = 0, cell = 0; y < height; y++) for (let x = 0; x < width; x++, cell++) {
    const owner = ids[cell]!;
    if (owner < 0 || requested && !requested.has(owner)) continue;
    remaining[cell] = Number(y === 0 || ids[cell - width] !== owner)
      | (Number(x + 1 === width || ids[cell + 1] !== owner) << 1)
      | (Number(y + 1 === height || ids[cell + width] !== owner) << 2)
      | (Number(x === 0 || ids[cell - 1] !== owner) << 3);
  }
  const turns = [1, 0, 3, 2];
  for (let firstCell = 0; firstCell < ids.length; firstCell++) {
    if (!remaining[firstCell]) continue;
    const owner = ids[firstCell]!;
    let loops = result.get(owner);
    if (!loops) { loops = []; result.set(owner, loops); }
    for (let firstSide = 0; firstSide < 4; firstSide++) {
      if (!(remaining[firstCell]! & (1 << firstSide))) continue;
      let cell = firstCell, side = firstSide;
      const points: Point[] = [];
      const x0 = firstCell % width + Number(firstSide === 1 || firstSide === 2);
      const y0 = Math.floor(firstCell / width) + Number(firstSide >= 2);
      while (true) {
        remaining[cell] = remaining[cell]! & ~(1 << side);
        const x = cell % width, y = Math.floor(cell / width);
        points.push({ x: (x + Number(side === 1 || side === 2)) * map.gridSize,
          y: (y + Number(side >= 2)) * map.gridSize });
        const endX = x + Number(side < 2), endY = y + Number(side === 1 || side === 2);
        if (endX === x0 && endY === y0) break;
        let next = -1, nextSide = -1;
        for (const turn of turns) {
          const direction = (side + turn) & 3;
          const cx = endX - Number(direction === 1 || direction === 2);
          const cy = endY - Number(direction >= 2);
          if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;
          const candidate = cy * width + cx;
          if (ids[candidate] !== owner || !(remaining[candidate]! & (1 << direction))) continue;
          next = candidate; nextSide = direction; break;
        }
        if (next < 0) { points.length = 0; break; }
        cell = next; side = nextSide;
      }
      if (points.length >= 3) loops.push({ points, closed: true });
    }
  }
  return result;
}
