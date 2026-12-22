import { t } from '@wc2/i18n';

 
export function fitRegionGrid(grid: Int16Array, columns: number, rows: number,
  source: Int16Array, width: number, height: number, terrain: Uint8Array): Int32Array {
  const counts = new Uint32Array(terrain.length);
  for (const id of grid) if (id >= 0) counts[id] = counts[id]! + 1;
  const owners = Int32Array.from(terrain, (_, id) => id);
  if (counts.every(count => count > 0)) return owners;

  const footprints = Array.from(counts, count => count === 0 ? new Map<number, number>() : null);
  const sizes = new Uint32Array(terrain.length);
  for (let y = 0; y < height; y++) {
    const row = Math.min(rows - 1, Math.floor((y + .5) * rows / height)) * columns;
    for (let x = 0; x < width; x++) {
      const id = source[y * width + x]!;
      if (id < 0) continue;
      const footprint = footprints[id];
      if (!footprint) continue;
      const cell = row + Math.min(columns - 1, Math.floor((x + .5) * columns / width));
      footprint.set(cell, (footprint.get(cell) ?? 0) + 1);
      sizes[id] = sizes[id]! + 1;
    }
  }
  const missing = Array.from(counts.keys()).filter(id => counts[id] === 0)
    .sort((a, b) => sizes[b]! - sizes[a]! || a - b);
  for (const id of missing) {
    const candidates = [...footprints[id]!.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const available = candidates.find(([cell]) => grid[cell]! < 0 || counts[grid[cell]!]! > 1);
    if (available) {
      const cell = available[0], previous = grid[cell]!;
      if (previous >= 0) counts[previous] = counts[previous]! - 1;
      grid[cell] = id;
      counts[id] = 1;
    }
  }
  const terrainOwner = new Int32Array(2).fill(-1);
  for (let id = 0; id < counts.length; id++) {
    const kind = terrain[id]!, previous = terrainOwner[kind]!;
    if (counts[id]! > 0 && (previous < 0 || counts[id]! > counts[previous]!)) terrainOwner[kind] = id;
  }
  for (const id of missing) {
    if (counts[id]! > 0) continue;
    
    
    const candidates = [...footprints[id]!.entries()].sort((a, b) =>
      Number(terrain[grid[b[0]]!] === terrain[id]) - Number(terrain[grid[a[0]]!] === terrain[id])
      || b[1] - a[1] || a[0] - b[0]);
    const target = candidates.find(([cell]) => grid[cell]! >= 0);
    if (!target) throw new Error(t('error.imageStrictInvariant'));
    const overlapping = grid[target[0]]!, sameTerrain = terrainOwner[terrain[id]!]!;
    
    
    owners[id] = terrain[overlapping] === terrain[id] || sameTerrain < 0 ? overlapping : sameTerrain;
  }
  const verified = new Uint8Array(terrain.length);
  for (const id of grid) {
    if (id < -1 || id >= terrain.length || id >= 0 && owners[id] !== id) throw new Error(t('error.imageStrictInvariant'));
    if (id >= 0) verified[id] = 1;
  }
  for (let id = 0; id < owners.length; id++) {
    if (!verified[owners[id]!]) throw new Error(t('error.imageStrictInvariant'));
  }
  return owners;
}
