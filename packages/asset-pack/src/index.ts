import JSZip from "jszip";
import type { MapStyle, SourceAsset } from "@wc2/domain";
import { t } from "@wc2/i18n";

export interface ImportedAssetPack {
  name: string;
  style: Partial<MapStyle>;
  areaTexture?: SourceAsset;
}

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const COLOR_STYLE_KEYS = [
  "oceanColor",
  "landColor",
  "borderColor",
  "seaBorderColor",
  "coastColor",
  "coastGlowColor",
  "coastShadowColor",
  "landTextureTint",
  "oceanTextureTint",
  "selectedColor",
  "blockedColor",
  "labelColor",
  "labelStrokeColor"
] as const;

const NUMBER_STYLE_RANGES = {
  borderWidth: [0.1, 20],
  seaBorderWidth: [0.1, 20],
  coastWidth: [0.1, 40],
  coastGlowWidth: [0, 100],
  coastGlowOffset: [0, 100],
  coastGlowOpacity: [0, 1],
  coastShadowWidth: [0, 100],
  coastShadowOffset: [0, 100],
  coastShadowOpacity: [0, 1],
  landTextureOpacity: [0, 1],
  landTextureScale: [0.1, 4],
  landTextureTintStrength: [0, 1],
  oceanTextureOpacity: [0, 1],
  oceanTextureScale: [0.1, 4],
  oceanTextureTintStrength: [0, 1],
  internalDashLength: [1, 40],
  internalDashGap: [1, 40],
  seaInternalDashLength: [1, 40],
  seaInternalDashGap: [1, 40]
} as const;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("error.assetInvalidRecord", { label }));
  return value as Record<string, unknown>;
}

function safePath(value: unknown): string {
  const path = String(value ?? "").replaceAll("\\", "/");
  if (!path || path.startsWith("/") || path.includes("../") || /^[a-zA-Z]:/.test(path)) throw new Error(t("error.assetIllegalPath"));
  return path;
}

function mimeType(path: string): "image/png" | "image/webp" | "image/jpeg" {
  if (/\.webp$/i.test(path)) return "image/webp";
  if (/\.jpe?g$/i.test(path)) return "image/jpeg";
  if (/\.png$/i.test(path)) return "image/png";
  throw new Error(t("error.assetTextureType"));
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return `data:${mime};base64,${btoa(binary)}`;
}

function parseStyle(value: unknown): Partial<MapStyle> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const style: Partial<MapStyle> = {};
  for (const key of COLOR_STYLE_KEYS) {
    const color = source[key];
    if (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color)) Object.assign(style, { [key]: color });
  }
  for (const [key, [minimum, maximum]] of Object.entries(NUMBER_STYLE_RANGES)) {
    const number = source[key];
    if (typeof number === "number" && Number.isFinite(number)) Object.assign(style, { [key]: Math.max(minimum, Math.min(maximum, number)) });
  }
  if (style.landTextureOpacity === undefined && typeof source.textureOpacity === "number" && Number.isFinite(source.textureOpacity)) {
    style.landTextureOpacity = Math.max(0, Math.min(1, source.textureOpacity));
  }
  if (typeof source.textureScale === "number" && Number.isFinite(source.textureScale)) {
    const scale = Math.max(0.1, Math.min(4, source.textureScale));
    if (style.landTextureScale === undefined) style.landTextureScale = scale;
    if (style.oceanTextureScale === undefined) style.oceanTextureScale = scale;
  }
  for (const key of ["borderLineStyle", "seaBorderLineStyle", "coastLineStyle"] as const) {
    const lineStyle = source[key];
    if (lineStyle === "solid" || lineStyle === "dashed") Object.assign(style, { [key]: lineStyle });
  }
  for (const key of ["coastGlowEnabled", "coastShadowEnabled"] as const) {
    if (typeof source[key] === "boolean") Object.assign(style, { [key]: source[key] });
  }
  if (source.coastGlowPlacement === "inner" || source.coastGlowPlacement === "outer") {
    style.coastGlowPlacement = source.coastGlowPlacement;
  }
  if (source.coastEffectMode === "solid" || source.coastEffectMode === "gradient") {
    style.coastEffectMode = source.coastEffectMode;
  }
  if (source.objectBoundaryPlacement === "above" || source.objectBoundaryPlacement === "below") {
    style.objectBoundaryPlacement = source.objectBoundaryPlacement;
  }
  if (source.seaBorderColor === undefined && style.borderColor !== undefined) style.seaBorderColor = style.borderColor;
  if (source.seaBorderWidth === undefined && style.borderWidth !== undefined) style.seaBorderWidth = style.borderWidth;
  if (source.seaBorderLineStyle === undefined && style.borderLineStyle !== undefined) style.seaBorderLineStyle = style.borderLineStyle;
  if (source.seaInternalDashLength === undefined && style.internalDashLength !== undefined) style.seaInternalDashLength = style.internalDashLength;
  if (source.seaInternalDashGap === undefined && style.internalDashGap !== undefined) style.seaInternalDashGap = style.internalDashGap;
  return style;
}

export async function readAssetPack(input: ArrayBuffer | Uint8Array): Promise<ImportedAssetPack> {
  if (input.byteLength > MAX_ARCHIVE_BYTES) throw new Error(t("error.assetTooLarge"));
  const zip = await JSZip.loadAsync(input, { checkCRC32: true, createFolders: false });
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > 64) throw new Error(t("error.assetFileCount"));
  const manifestEntry = zip.file("asset-pack.json");
  if (!manifestEntry) throw new Error(t("error.assetManifestMissing"));
  const manifestText = await manifestEntry.async("text");
  if (manifestText.length > 256 * 1024) throw new Error(t("error.assetManifestLarge"));
  const manifest = record(JSON.parse(manifestText) as unknown, t("asset.manifestLabel"));
  if (manifest.format !== "wc2-map-assets" || manifest.version !== 1) throw new Error(t("error.assetFormat"));
  const texturePath = manifest.areaTexture === undefined ? null : safePath(manifest.areaTexture);
  let areaTexture: SourceAsset | undefined;
  if (texturePath) {
    const entry = zip.file(texturePath);
    if (!entry) throw new Error(t("error.assetTextureMissing", { path: texturePath }));
    const bytes = await entry.async("uint8array");
    if (bytes.byteLength > MAX_ENTRY_BYTES) throw new Error(t("error.assetTextureLarge"));
    const mime = mimeType(texturePath);
    areaTexture = { name: texturePath.split("/").at(-1) ?? "area-texture.png", mimeType: mime, dataUrl: dataUrl(bytes, mime) };
  }
  return {
    name: String(manifest.name ?? t("common.customAssetPack")).slice(0, 200),
    style: parseStyle(manifest.style),
    ...(areaTexture ? { areaTexture } : {})
  };
}
