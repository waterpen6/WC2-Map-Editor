const thinning = [new Uint8Array(256), new Uint8Array(256)];
const endpointX = new Int8Array(256), endpointY = new Int8Array(256), endpoint = new Uint8Array(256);
for (let mask = 0; mask < 256; mask++) {
  const p = Array.from({ length: 8 }, (_, i) => (mask >> i) & 1);
  const count = p.reduce((sum, n) => sum + n, 0);
  let transitions = 0;
  for (let i = 0; i < 8; i++) if (!p[i] && p[(i + 1) & 7]) transitions++;
  if (count >= 2 && count <= 6 && transitions === 1) {
    thinning[0]![mask] = Number(!(p[0]! * p[2]! * p[4]! || p[2]! * p[4]! * p[6]!));
    thinning[1]![mask] = Number(!(p[0]! * p[2]! * p[6]! || p[0]! * p[4]! * p[6]!));
  }
  endpointX[mask] = p[5]! + p[6]! + p[7]! - p[1]! - p[2]! - p[3]!;
  endpointY[mask] = p[0]! + p[1]! + p[7]! - p[3]! - p[4]! - p[5]!;
  endpoint[mask] = Number(transitions === 1 && count <= 3 && (endpointX[mask] !== 0 || endpointY[mask] !== 0));
}

function interiorMask(data: Uint8Array, cell: number, width: number): number {
  return data[cell-width]! | data[cell-width+1]! << 1 | data[cell+1]! << 2 | data[cell+width+1]! << 3
    | data[cell+width]! << 4 | data[cell+width-1]! << 5 | data[cell-1]! << 6 | data[cell-width-1]! << 7;
}

 
export function sourceStrokeBarriers(ink: Uint8Array, fills: Int16Array, width: number, height: number): Uint8Array {
  const result = ink.slice();
  const offsets = [-width, -width + 1, 1, width + 1, width, width - 1, -1, -width - 1];
  const remove: number[] = [];
  const candidates: number[] = [];
  for (let y = 1; y + 1 < height; y++) for (let x = 1; x + 1 < width; x++) {
    const cell = y * width + x;
    if (result[cell]) candidates.push(cell);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      remove.length = 0;
      for (const cell of candidates) {
        if (!result[cell]) continue;
        if (thinning[pass]![interiorMask(result, cell, width)]) remove.push(cell);
      }
      for (const cell of remove) result[cell] = 0;
      changed ||= remove.length > 0;
    }
  }
  const original = result.slice();
  const repairOffsets: { sx: number; sy: number; distance: number }[] = [];
  for (let sy = -6; sy <= 6; sy++) for (let sx = -6; sx <= 6; sx++) {
    const distance = Math.hypot(sx, sy);
    if (distance >= 1.5 && distance <= 6) repairOffsets.push({ sx, sy, distance });
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cell = y * width + x;
    if (!original[cell]) continue;
    let mask = 0;
    if (x > 0 && x + 1 < width && y > 0 && y + 1 < height) mask = interiorMask(original, cell, width);
    else for (let i = 0; i < 8; i++) {
      const n = cell + offsets[i]!;
      if (n >= 0 && n < original.length && Math.abs(n % width - x) <= 1) mask |= original[n]! << i;
    }
    if (!endpoint[mask]) continue;
    let dx = endpointX[mask]!, dy = endpointY[mask]!;
    let walkX = x, walkY = y, inwardX = -dx, inwardY = -dy;
    const walked = new Set([cell]);
    for (let step = 0; step < 4; step++) {
      let nextX = walkX, nextY = walkY, score = -Infinity;
      for (let sy = -1; sy <= 1; sy++) for (let sx = -1; sx <= 1; sx++) {
        const nx = walkX + sx, ny = walkY + sy;
        if (!sx && !sy || nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const n = ny * width + nx;
        if (!original[n] || walked.has(n)) continue;
        const alignment = (sx * inwardX + sy * inwardY) / Math.hypot(sx, sy);
        if (alignment > score) { score = alignment; nextX = nx; nextY = ny; }
      }
      if (!Number.isFinite(score)) break;
      inwardX = nextX - walkX; inwardY = nextY - walkY;
      walkX = nextX; walkY = nextY; walked.add(walkY * width + walkX);
    }
    dx = x - walkX; dy = y - walkY;
    const directionLength = Math.hypot(dx, dy);
    let best = Infinity, targetX = x, targetY = y;
    for (const { sx, sy, distance } of repairOffsets) {
      const alignment = (sx * dx + sy * dy) / (distance * directionLength);
      if (alignment < 0.5) continue;
      const nx = x + sx, ny = y + sy;
      const outside = nx < 0 || nx >= width || ny < 0 || ny >= height;
      const n = ny * width + nx;
      if (!outside && !original[n] && fills[n] === fills[cell]) continue;
      if (distance > 3.2 && !outside && fills[n] === fills[cell]) continue;
      if (distance < best) { best = distance; targetX = nx; targetY = ny; }
    }
    if (!Number.isFinite(best)) continue;
    const steps = Math.ceil(best * 2);
    for (let i = 1; i <= steps; i++) {
      const nx = Math.round(x + (targetX - x) * i / steps), ny = Math.round(y + (targetY - y) * i / steps);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      if (fills[ny * width + nx] === fills[cell]) result[ny * width + nx] = 1;
    }
  }
  return result;
}
