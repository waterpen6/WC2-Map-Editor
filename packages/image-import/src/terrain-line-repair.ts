import type { Rgb } from "./types";

const MAXIMUM_INK_RADIUS = 6;
const DIRECTIONS = [[1, 0], [0, 1], [1, 1], [1, -1]] as const;

function brightness(color: Rgb): number {
  return color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
}

function saturation(color: Rgb): number {
  return Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
}

function distanceSquared(a: Rgb, b: Rgb): number {
  return (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;
}

 
export function repairTerrainInk(
  sourceIds: Int32Array,
  palette: readonly Rgb[],
  terrain: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  land: number,
  sea: number
): Int32Array {
  const counts = new Uint32Array(palette.length);
  for (let cell = 0; cell < sourceIds.length; cell++) {
    const source = sourceIds[cell]!;
    if (source >= 0 && terrain[cell] === sea) counts[source] = counts[source]! + 1;
  }
  let dominant = -1;
  for (let source = 0; source < counts.length; source++) {
    if (counts[source]! > 0 && (dominant < 0 || counts[source]! > counts[dominant]!)) dominant = source;
  }
  if (dominant < 0) return terrain;
  const water = palette[dominant]!;
  const ink = new Uint8Array(palette.length);
  let inkColors = 0;
  for (let source = 0; source < palette.length; source++) {
    const color = palette[source]!;
    if (!counts[source] || source === dominant
      || saturation(color) > Math.max(24, saturation(water) * 0.65)
      || Math.abs(brightness(color) - brightness(water)) < 24
      || distanceSquared(color, water) < 48 ** 2) continue;
    ink[source] = 1;
    inkColors++;
  }
  if (!inkColors) return terrain;

  const result = terrain.slice();
  const indexAt = (x: number, y: number): number => {
    if (y < 0 || y >= height) return -1;
    if (x < 0 || x >= width) {
      if (!wrapX) return -1;
      x = ((x % width) + width) % width;
    }
    return y * width + x;
  };
  for (let cell = 0; cell < terrain.length; cell++) {
    const source = sourceIds[cell]!;
    if (terrain[cell] !== sea || source < 0 || !ink[source]) continue;
    const center = palette[source]!;
    const x = cell % width, y = Math.floor(cell / width);
    for (let radius = 1; radius <= MAXIMUM_INK_RADIUS && result[cell] === sea; radius++) {
      for (const [dx, dy] of DIRECTIONS) {
        const first = indexAt(x - dx * radius, y - dy * radius);
        const second = indexAt(x + dx * radius, y + dy * radius);
        if (first < 0 || second < 0 || first === second
          || terrain[first] !== land || terrain[second] !== land) continue;
        const a = palette[sourceIds[first]!]!, b = palette[sourceIds[second]!]!;
        if (distanceSquared(a, b) > 64 ** 2
          || distanceSquared(center, a) < 48 ** 2
          || distanceSquared(center, b) < 48 ** 2) continue;
        
        let supported = true;
        for (let step = 1 - radius; step < radius; step++) {
          const between = indexAt(x + dx * step, y + dy * step);
          if (between < 0 || terrain[between]! < 0
            || (terrain[between] === sea && !ink[sourceIds[between]!])) {
            supported = false;
            break;
          }
        }
        if (supported) { result[cell] = land; break; }
      }
    }
  }
  return result;
}
