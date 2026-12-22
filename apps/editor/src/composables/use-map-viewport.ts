import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import type { MapDocument, Point } from "@wc2/domain";

const MIN_ZOOM = 1e-9;
const MAX_ZOOM = 8;

export function useMapViewport(
  host: Ref<HTMLDivElement | null>,
  canvas: Ref<HTMLCanvasElement | null>,
  map: Readonly<Ref<MapDocument>>,
  fitRequest: Ref<number>,
  scheduleDraw: () => void
) {
  const zoom = ref(0.2);
  const pan = ref<Point>({ x: 0, y: 0 });
  const interactive = ref(false);
  const zoomLabel = computed(() => {
    const percentage = zoom.value * 100;
    if (percentage >= 1) return `${Math.round(percentage)}%`;
    if (percentage >= 0.01) return `${percentage.toFixed(2)}%`;
    return `${percentage.toExponential(1)}%`;
  });
  let resizeObserver: ResizeObserver | null = null;
  let interactionTimer: ReturnType<typeof setTimeout> | undefined;
  let wheelFrame = 0;
  let pendingWheelDelta = 0;
  let pendingWheelPoint: Point | null = null;
  let viewportSize = { width: 1, height: 1 };

  function size(): { width: number; height: number } {
    return viewportSize;
  }

  function screenPoint(event: PointerEvent | WheelEvent): Point {
    const rect = canvas.value?.getBoundingClientRect();
    if (rect && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    return { x: event.offsetX, y: event.offsetY };
  }

  function screenToMap(point: Point): Point {
    return { x: (point.x - pan.value.x) / zoom.value, y: (point.y - pan.value.y) / zoom.value };
  }

  function fitMap(): void {
    const viewport = size();
    const padding = 36;
    const availableWidth = Math.max(1, viewport.width - padding * 2);
    const availableHeight = Math.max(1, viewport.height - padding * 2);
    zoom.value = Math.max(
      MIN_ZOOM,
      Math.min(2, Math.min(availableWidth / map.value.width, availableHeight / map.value.height))
    );
    pan.value = {
      x: (viewport.width - map.value.width * zoom.value) / 2,
      y: (viewport.height - map.value.height * zoom.value) / 2
    };
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    const modeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportSize.height : 1;
    const delta = Math.max(-240, Math.min(240, event.deltaY * modeScale));
    pendingWheelDelta += delta;
    pendingWheelPoint = screenPoint(event);
    interactive.value = true;
    if (!wheelFrame) wheelFrame = requestAnimationFrame(flushWheel);
    if (interactionTimer) clearTimeout(interactionTimer);
    interactionTimer = setTimeout(() => {
      interactive.value = false;
      interactionTimer = undefined;
      scheduleDraw();
    }, 90);
  }

  function flushWheel(): void {
    wheelFrame = 0;
    const delta = Math.max(-480, Math.min(480, pendingWheelDelta));
    const point = pendingWheelPoint;
    pendingWheelDelta = 0;
    pendingWheelPoint = null;
    if (!point || delta === 0) return;
    const before = screenToMap(point);
    const factor = Math.max(0.72, Math.min(1.38, Math.exp(-delta * 0.00155)));
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom.value * factor));
    zoom.value = nextZoom;
    pan.value = { x: point.x - before.x * nextZoom, y: point.y - before.y * nextZoom };
  }

  watch([zoom, pan], scheduleDraw, { deep: true });
  watch(fitRequest, () => nextTick(fitMap));
  watch(() => map.value.uid, () => nextTick(fitMap));

  onMounted(() => {
    const element = host.value;
    if (element) viewportSize = { width: Math.max(1, element.clientWidth), height: Math.max(1, element.clientHeight) };
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) viewportSize = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
      scheduleDraw();
    });
    if (host.value) resizeObserver.observe(host.value);
    nextTick(fitMap);
  });

  onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    if (interactionTimer) clearTimeout(interactionTimer);
    if (wheelFrame) cancelAnimationFrame(wheelFrame);
  });

  return { zoom, pan, interactive, zoomLabel, size, screenPoint, screenToMap, fitMap, onWheel };
}
