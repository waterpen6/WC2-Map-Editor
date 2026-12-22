import type { MapDocument } from '@wc2/domain';

const snapshots = new WeakSet<MapDocument>();


export function markNativeArtworkSnapshot(map: MapDocument): MapDocument { snapshots.add(map); return map; }
export function isNativeArtworkSnapshot(map: MapDocument): boolean { return snapshots.has(map); }
