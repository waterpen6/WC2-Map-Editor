export const ANNOTATION_ASSET_DRAG_TYPE = "application/x-wc2-annotation-asset";

let activeAnnotationAssetId: string | null = null;

export function beginAnnotationAssetDrag(event: DragEvent, assetId: string): void {
  const transfer = event.dataTransfer;
  if (!transfer) {
    activeAnnotationAssetId = null;
    return;
  }
  activeAnnotationAssetId = assetId;
  transfer.effectAllowed = "copy";
  transfer.setData(ANNOTATION_ASSET_DRAG_TYPE, assetId);
  transfer.setData("text/plain", assetId);
}

export function hasAnnotationAssetDrag(event: DragEvent): boolean {
  return activeAnnotationAssetId !== null
    || Array.from(event.dataTransfer?.types ?? []).includes(ANNOTATION_ASSET_DRAG_TYPE);
}

export function annotationAssetIdFromDrag(event: DragEvent): string | null {
  if (!hasAnnotationAssetDrag(event)) return null;
  return event.dataTransfer?.getData(ANNOTATION_ASSET_DRAG_TYPE) || activeAnnotationAssetId;
}

export function endAnnotationAssetDrag(): void {
  activeAnnotationAssetId = null;
}
