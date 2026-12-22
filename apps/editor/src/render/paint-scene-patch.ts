import type { PaintRasterScene } from "../workers/paint-raster-protocol";
import { t } from "@wc2/i18n";

export interface PaintScenePatch extends Omit<PaintRasterScene, "strokes" | "boundaryGeometry"> {
  keep: number;
  strokes: PaintRasterScene["strokes"];
  boundaryGeometry?: PaintRasterScene["boundaryGeometry"];
}

export function createPaintScenePatch(previous: PaintRasterScene | null, current: PaintRasterScene): PaintScenePatch {
  let keep = 0;
  if (previous && previous.width === current.width && previous.height === current.height) {
    while (keep < previous.strokes.length && previous.strokes[keep] === current.strokes[keep]) keep += 1;
  }
  const patch: PaintScenePatch = { version: current.version, width: current.width, height: current.height,
    keep, strokes: current.strokes.slice(keep), boundaryStyle: current.boundaryStyle };
  if (!previous || previous.boundaryGeometry !== current.boundaryGeometry) patch.boundaryGeometry = current.boundaryGeometry;
  return patch;
}

export function applyPaintScenePatch(previous: PaintRasterScene | null, patch: PaintScenePatch): PaintRasterScene {
  if (patch.keep < 0 || patch.keep > (previous?.strokes.length ?? 0)) throw new Error(t("error.paintScenePrefix"));
  return { version: patch.version, width: patch.width, height: patch.height,
    strokes: [...(previous?.strokes.slice(0, patch.keep) ?? []), ...patch.strokes],
    boundaryStyle: patch.boundaryStyle,
    boundaryGeometry: patch.boundaryGeometry === undefined ? previous?.boundaryGeometry ?? null : patch.boundaryGeometry };
}
