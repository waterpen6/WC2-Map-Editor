import type { TerrainColorMode } from "@wc2/domain";
import { t } from "@wc2/i18n";
import type { Rgb } from "./types";

function distance(left: Rgb, right: Rgb): number {
  return (left.r - right.r) ** 2 + (left.g - right.g) ** 2 + (left.b - right.b) ** 2;
}

function brightness(color: Rgb): number {
  return color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
}

function waterColorEvidence(color: Rgb): number {
  return color.b - color.r - Math.max(0, color.g - color.b) * 2;
}

export function inferSeaSources(
  sourceIds: Int32Array | Int16Array,
  palette: Rgb[],
  width: number,
  height: number,
  mode: TerrainColorMode = "auto",
  wrapX = false
): Set<number> {
  const counts = new Uint32Array(palette.length);
  let total = 0;
  for (const source of sourceIds) {
    if (source < 0 || source >= counts.length) continue;
    counts[source] = counts[source]! + 1;
    total++;
  }
  const populated = Array.from(counts.keys()).filter(source => counts[source]! > 0);
  if (!populated.length) return new Set();
  if (populated.length === 1) {
    const source = populated[0]!;
    return new Set(waterColorEvidence(palette[source]!) > 12 ? [source] : []);
  }
  let first = populated[0]!;
  for (const source of populated) if (counts[source]! > counts[first]!) first = source;
  let second = first;
  let separation = 0;
  for (const source of populated) {
    const score = distance(palette[source]!, palette[first]!) * Math.sqrt(counts[source]! / total);
    if (score > separation) { second = source; separation = score; }
  }
  const centers = [{ ...palette[first]! }, { ...palette[second]! }];
  const groups = new Uint8Array(palette.length);
  
  for (let iteration = 0; iteration < 16; iteration++) {
    const sums = [{ r: 0, g: 0, b: 0, count: 0 }, { r: 0, g: 0, b: 0, count: 0 }];
    let changed = false;
    for (const source of populated) {
      const color = palette[source]!;
      const group = distance(color, centers[0]!) <= distance(color, centers[1]!) ? 0 : 1;
      changed ||= groups[source] !== group;
      groups[source] = group;
      const sum = sums[group]!, count = counts[source]!;
      sum.r += color.r * count;
      sum.g += color.g * count;
      sum.b += color.b * count;
      sum.count += count;
    }
    for (let group = 0; group < 2; group++) {
      const sum = sums[group]!;
      if (!sum.count) throw new Error(t("error.imageTerrainContrast"));
      centers[group] = { r: sum.r / sum.count, g: sum.g / sum.count, b: sum.b / sum.count, a: 255 };
    }
    if (!changed) break;
  }
  if (distance(centers[0]!, centers[1]!) < 24 ** 2) throw new Error(t("error.imageTerrainContrast"));

  const brightnessDifference = brightness(centers[0]!) - brightness(centers[1]!);
  const lightGroup = brightnessDifference > 0 ? 0 : 1;
  let seaGroup: number;
  if (mode === "dark-land" || mode === "light-land") {
    seaGroup = mode === "dark-land" ? lightGroup : 1 - lightGroup;
  } else if (Math.abs(brightnessDifference) >= 20) {
    
    seaGroup = 1 - lightGroup;
  } else {
    const evidence = centers.map(waterColorEvidence);
    if (Math.max(...evidence) > 12 && Math.abs(evidence[0]! - evidence[1]!) > 10) {
      seaGroup = evidence[0]! > evidence[1]! ? 0 : 1;
    } else {
      
      const border = [0, 0];
      const add = (cell: number): void => {
        const source = sourceIds[cell] ?? -1;
        if (source >= 0) {
          const group = groups[source]!;
          border[group] = border[group]! + 1;
        }
      };
      for (let x = 0; x < width; x++) {
        add(x);
        if (height > 1) add((height - 1) * width + x);
      }
      if (!wrapX) for (let y = 1; y + 1 < height; y++) {
        add(y * width);
        if (width > 1) add((y + 1) * width - 1);
      }
      seaGroup = border[0]! >= border[1]! ? 0 : 1;
    }
  }
  return new Set(populated.filter(source => groups[source] === seaGroup));
}
