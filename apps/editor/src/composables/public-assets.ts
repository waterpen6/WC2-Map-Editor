export const ORIGINAL_AREA_TEXTURE_PATH = "assets/original-parchment-texture-v2.png";

export function resolvePublicAssetUrl(assetPath: string, baseUrl: string, pageUrl: string): string {
  const normalizedPath = assetPath.replace(/^\/+/, "");
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(`${normalizedBase}${normalizedPath}`, pageUrl).href;
}

export function publicAssetUrl(assetPath: string): string {
  return resolvePublicAssetUrl(assetPath, import.meta.env.BASE_URL, document.baseURI);
}
