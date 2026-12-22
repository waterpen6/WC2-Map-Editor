import type { AreaAnchors, MapDocument, Point } from "./types";
import { buildFlagRegions, placeFlag } from "./flag-placement";

export function createSeparatedAreaAnchors(center: Point): AreaAnchors {
  return {
    army: { ...center },
    construction: { x: center.x + 18, y: center.y },
    installation: { x: center.x - 18, y: center.y }
  };
}

function isGenerated(anchors: AreaAnchors): boolean {
  const { army, construction, installation } = anchors;
  const dx = construction.x - army.x;
  return ((dx === 0 || dx === 18) && construction.y === army.y
    && installation.x - army.x === -dx && installation.y === army.y)
    || (dx === 64 && construction.y - army.y === -24
      && installation.x - army.x === -48 && installation.y - army.y === 16);
}

export function separateLegacyMapAnchors(map: MapDocument): MapDocument {
  const generated = Object.values(map.areas).filter(area => isGenerated(area.anchors));
  if (!generated.length) return map;
  const regions = buildFlagRegions(map.areaIds, map.width / map.gridSize, map.height / map.gridSize, map.gridSize);
  let areas: MapDocument["areas"] | undefined;
  for (const area of generated) {
    const { army, construction } = area.anchors;
    
    const placement = placeFlag(regions.get(area.id) ?? [],
      { width: 32.5, height: 57.5, referenceX: 10.5, referenceY: 49.5 }, construction, 1,
      [{ x: army.x - 44, y: army.y - 76, width: 88, height: 90 }]);
    if (!placement) continue;
    
    const position = { x: Math.round(placement.position.x), y: Math.round(placement.position.y) };
    if (position.x === construction.x && position.y === construction.y) continue;
    const anchors = { ...area.anchors, construction: position };
    areas ??= { ...map.areas };
    areas[area.id] = { ...area, anchors };
  }
  
  return areas ? { ...map, areas } : map;
}
