import type { NativeVisualFile, NativeVisualSource } from '@wc2/domain';

interface DecodedTile { promise: Promise<ImageBitmap>; image: ImageBitmap | null; users: number }
const tiles = new Map<NativeVisualFile, DecodedTile>();
const loaders = new WeakMap<NativeVisualFile, () => Promise<Blob>>();
let maximumPixels = 8 * 1024 * 1024;
let decodedPixels = 0;

export function setNativeArtworkImageLoader(source: NativeVisualSource, load: (name: string) => Promise<Blob>): void {
  for (const file of source.files) loaders.set(file, () => load(file.name));
}

export function setNativeArtworkImageCacheBudget(bytes: number): void {
  maximumPixels = Math.max(0, Math.floor(bytes / 4));
  trim();
}

function trim(): void {
  for (const [file, tile] of tiles) {
    if (decodedPixels <= maximumPixels) break;
    if (tile.users || !tile.image) continue;
    decodedPixels -= tile.image.width * tile.image.height;
    tile.image.close(); tiles.delete(file);
  }
}


export async function withNativeArtworkImage(file: NativeVisualFile, draw: (image: ImageBitmap) => void): Promise<void> {
  let tile = tiles.get(file);
  if (!tile) {
    const promise = (async () => {
      const load = loaders.get(file);
      const blob = load ? await load() : new Blob([file.data.slice()], { type: file.name.endsWith('.png') ? 'image/png' : 'image/webp' });
      return createImageBitmap(blob);
    })();
    tile = { promise, image: null, users: 0 };
    const entry = tile;
    tile.promise = promise.then(image => { entry.image = image; decodedPixels += image.width * image.height; return image; }, error => {
      tiles.delete(file); throw error;
    });
    tiles.set(file, tile);
  } else { tiles.delete(file); tiles.set(file, tile); }
  tile.users++;
  try { draw(await tile.promise); }
  finally { tile.users--; trim(); }
}
