import { separateLegacyMapAnchors, type MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { hasValidationErrors, validateMap } from "@wc2/validation";
import { encodeAdjacency, encodeAreaData, encodeAreaMark } from "./binary";
import type { NativeMapExport } from "./types";
import { serializeAreaEconomy } from "./xml";

export function exportNativeMap(map: MapDocument, canonicalTypes = false): NativeMapExport {
  const issues = validateMap(map);
  if (hasValidationErrors(issues)) {
    throw new Error(issues.filter((issue) => issue.level === "error").map((issue) => t(issue.messageKey, issue.params)).join("\n"));
  }
  map = separateLegacyMapAnchors(map);
  const areaCount = Object.keys(map.areas).length;
  return {
    mapId: map.mapId,
    areaCount,
    width: map.width,
    height: map.height,
    files: [
      { name: `area${map.mapId}.bin`, data: encodeAreaData(map), mimeType: "application/octet-stream" },
      { name: `areamark${map.mapId}.raw`, data: encodeAreaMark(map), mimeType: "application/octet-stream" },
      { name: `adjion${map.mapId}.bin`, data: encodeAdjacency(map), mimeType: "application/octet-stream" },
      { name: `areatax${map.mapId}.xml`, data: serializeAreaEconomy(map, canonicalTypes), mimeType: "application/xml" }
    ]
  };
}
