import { nativeVisualAppearance, type MapDocument, type NativeVisualSource, type SourceAsset } from '@wc2/domain';
import { readAssetBytes } from './assets';

async function assetHash(asset: SourceAsset): Promise<string> {
  const bytes = await readAssetBytes(asset);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice().buffer)), value => value.toString(16).padStart(2,'0')).join('');
}

 
export async function bindNativeAppearanceAssets(map: MapDocument, source: NativeVisualSource,
  legacyUnchangedBackground = false): Promise<NativeVisualSource> {
  const appearance = JSON.parse(source.appearance);
  const current = JSON.parse(nativeVisualAppearance(map));
  const references: Array<{ owner: Record<string, unknown>; key: string; asset: SourceAsset }> = [];
  for (const key of ['areaTexture','oceanTexture'] as const) {
    const asset = map[key];
    if (asset) references.push({ owner: appearance, key, asset });
  }
  const layers = map.visualLayers.filter(layer => layer.kind === 'map' || layer.kind !== 'paint' || layer.strokes.length > 0);
  for (const [index,layer] of layers.entries()) if (layer.kind === 'image') {
    const before = appearance.visualLayers[index];
    if (!before || before.kind !== 'image' || !before.asset) return source;
    references.push({ owner: before.asset, key: 'dataUrl', asset: layer.asset });
  }
  const hashes = { ...source.appearanceAssetHashes };
  const replacements: Array<{ from: string; to: string; hash: string }> = [];
  for (const { owner, key, asset } of references) {
    const from = owner[key];
    if (typeof from !== 'string') return source;
    const hash = await assetHash(asset);
    if (from !== asset.dataUrl && source.appearanceAssetHashes?.[from] !== hash
      && !(legacyUnchangedBackground && !source.appearanceAssetHashes && from.startsWith('blob:') && asset.dataUrl.startsWith('blob:'))) return source;
    owner[key] = asset.dataUrl;
    replacements.push({ from, to: asset.dataUrl, hash });
  }
  
  if (JSON.stringify(appearance) !== JSON.stringify(current)) return source;
  for (const {from} of replacements) delete hashes[from];
  for (const {to,hash} of replacements) hashes[to] = hash;
  const rebound = JSON.stringify(appearance);
  return { ...source, appearance: rebound, appearanceAssetHashes: hashes,
    ...(source.recovery?.appearance === source.appearance
      ? { recovery: { ...source.recovery, appearance: rebound } } : {}) };
}
