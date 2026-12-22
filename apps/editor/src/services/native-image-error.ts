import { t } from '@wc2/i18n';

 
export function nativeImageError(cause: unknown): Error {
  const message = cause instanceof Error ? cause.message : String(cause);
  const diagnostic = message.trim().split(/\r?\n/).at(-1)!;
  const code = diagnostic.includes('Error: ')
    ? diagnostic.slice(diagnostic.lastIndexOf('Error: ') + 7).trim() : diagnostic;
  switch (code) {
    case 'imageShapeCapacity':
    case 'Source regions exceed native area capacity':
      return new Error(t('error.imageShapeCapacity'), { cause });
    case 'Terrain regions exceed native area capacity':
      return new Error(t('error.areaCapacity'), { cause });
    case 'imageTerrainContrast':
      return new Error(t('error.imageTerrainContrast'), { cause });
    case 'imageStrictRegions':
      return new Error(t('error.imageStrictRegions'), { cause });
    default:
      return cause instanceof Error ? cause : new Error(message);
  }
}
