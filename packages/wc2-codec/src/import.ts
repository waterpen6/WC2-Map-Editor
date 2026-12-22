import {
  buildAdjacency,
  createMapDocument,
  edgeKey,
  type MapDocument
} from "@wc2/domain";
import { t } from "@wc2/i18n";
import { decodeAdjacency, decodeAreaData, decodeAreaMark } from "./binary";
import type { NativeMapFiles, NativeMapImport } from "./types";
import { applyAreaEconomyXml } from "./xml";

function applyImportedPassages(map: MapDocument, imported: Record<number, number[]>): void {
  const blocked = new Set<string>();
  map.oneWayEdges = [];
  for (const [idText, physicalNeighbors] of Object.entries(map.adjacency)) {
    const id = Number(idText);
    const importedNeighbors = new Set(imported[id] ?? []);
    for (const neighbor of physicalNeighbors) {
      if (id >= neighbor) continue;
      const outgoing = importedNeighbors.has(neighbor);
      const incoming = imported[neighbor]?.includes(id) ?? false;
      if (!outgoing && !incoming) blocked.add(edgeKey(id, neighbor));
      else if (outgoing !== incoming) map.oneWayEdges.push(outgoing ? { from: id, to: neighbor } : { from: neighbor, to: id });
    }
  }
  map.blockedEdges = [...blocked].sort();
}

export function importNativeMap(files: NativeMapFiles): NativeMapImport {
  const mark = decodeAreaMark(files.areaMark);
  const areas = decodeAreaData(files.areaData);
  const map = createMapDocument(files.mapId, files.name ?? t("common.mapPrefix", { id: files.mapId }), mark.width, mark.height);
  map.areaIds = mark.areaIds;
  map.areas = areas;
  const mappedIds = new Set(mark.areaIds);
  const unmappedAreaIds = Object.keys(areas).map(Number).filter(id => !mappedIds.has(id));
  if (unmappedAreaIds.length) map.unmappedAreaIds = unmappedAreaIds;
  map.adjacency = buildAdjacency(mark.areaIds, mark.width / map.gridSize, mark.height / map.gridSize, map.wrapX);
  const warnings: string[] = [];

  if (files.adjacency) {
    const imported = decodeAdjacency(files.adjacency, Object.keys(areas).length);
    
    
    for (const [idText, neighbors] of Object.entries(imported)) {
      const id = Number(idText);
      for (const neighbor of neighbors) {
        if (!map.adjacency[id]) map.adjacency[id] = [];
        if (!map.adjacency[neighbor]) map.adjacency[neighbor] = [];
        if (!map.adjacency[id]!.includes(neighbor)) map.adjacency[id]!.push(neighbor);
        if (!map.adjacency[neighbor]!.includes(id)) map.adjacency[neighbor]!.push(id);
      }
    }
    for (const neighbors of Object.values(map.adjacency)) neighbors.sort((a, b) => a - b);
    applyImportedPassages(map, imported);
  }
  if (files.economyXml) warnings.push(...applyAreaEconomyXml(map, files.economyXml));
  return { map, warnings };
}
