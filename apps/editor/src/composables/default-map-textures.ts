import type { SourceAsset } from '@wc2/domain';
import { publicAssetUrl } from './public-assets';

export { DEFAULT_GENERATED_MAP_STYLE } from '@wc2/domain';

export function defaultMapTexture(kind: 'land' | 'sea'): SourceAsset {
  const name = kind === 'land' ? 'template-land-parchment.png' : 'template-ocean-slate.png';
  return { name, mimeType: 'image/png', dataUrl: publicAssetUrl(`assets/${name}`), textureSampling: 'stretch' };
}
