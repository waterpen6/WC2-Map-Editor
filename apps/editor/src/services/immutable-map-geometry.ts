import type { MapContentVisualLayer, Point } from '@wc2/domain';

 
export async function freezeMapGeometry(layer: MapContentVisualLayer): Promise<void> {
  let started = performance.now(), count = 0;
  const freezePoints = async (points: Point[]) => {
    if (Object.isFrozen(points)) return;
    for (const point of points) {
      Object.freeze(point);
      if ((++count & 2047) === 0 && performance.now() - started > 4) {
        await new Promise(resolve => setTimeout(resolve, 0));
        started = performance.now();
      }
    }
    Object.freeze(points);
  };
  for (const boundary of layer.vectorBoundaries) if (!Object.isFrozen(boundary)) {
    await freezePoints(boundary.points);
    Object.freeze(boundary.bounds); Object.freeze(boundary);
  }
  for (const shape of layer.vectorAreaShapes) if (!Object.isFrozen(shape)) {
    for (const loop of shape.loops) await freezePoints(loop);
    Object.freeze(shape.loops); Object.freeze(shape);
  }
}
