import type { MapAnnotationAsset } from "@wc2/domain";
import { t, type MessageKey } from "@wc2/i18n";

export interface SystemPaintIcon {
  id: string;
  labelKey: MessageKey;
  dataUrl: string;
}

const ICON_SIZE = 96;

export const SYSTEM_PAINT_ICONS: readonly SystemPaintIcon[] = [
  systemIcon("paint-system-arrow", "paint.systemIcon.arrow", [
    '<path d="M5 12h14"/>',
    '<path d="m13 6 6 6-6 6"/>'
  ]),
  systemIcon("paint-system-route", "paint.systemIcon.route", [
    '<circle cx="6" cy="18" r="2"/>',
    '<circle cx="18" cy="6" r="2"/>',
    '<path d="M8 18h3a3 3 0 0 0 3-3v-6a3 3 0 0 1 3-3h1"/>'
  ]),
  systemIcon("paint-system-trees", "paint.systemIcon.trees", [
    '<path d="M10 10v.2A3 3 0 0 1 8.9 16H5a3 3 0 0 1-1-5.8V10a3 3 0 0 1 6 0Z"/>',
    '<path d="M7 16v6"/>',
    '<path d="M13 19v3"/>',
    '<path d="M12 19h8.3a1 1 0 0 0 .7-1.7L18 14h.3a1 1 0 0 0 .7-1.7L16 9h.2a1 1 0 0 0 .8-1.7L13 3l-1.4 1.5"/>'
  ]),
  systemIcon("paint-system-pine", "paint.systemIcon.pine", [
    '<path d="m17 14 3 3.3a1 1 0 0 1-.7 1.7H4.7a1 1 0 0 1-.7-1.7L7 14"/>',
    '<path d="m15 9 3.2 3.2a1 1 0 0 1-.7 1.8h-11a1 1 0 0 1-.7-1.8L9 9"/>',
    '<path d="m13.7 4.3 2.5 3a1 1 0 0 1-.8 1.7H8.6a1 1 0 0 1-.8-1.7l2.5-3a2.2 2.2 0 0 1 3.4 0Z"/>',
    '<path d="M12 19v3"/>'
  ]),
  systemIcon("paint-system-grass", "paint.systemIcon.grass", [
    '<path d="M4 20c1-6 4-9 8-12"/>',
    '<path d="M10 20c0-7 2-12 6-16"/>',
    '<path d="M16 20c0-5 1-8 4-11"/>',
    '<path d="M3 20h18"/>'
  ]),
  systemIcon("paint-system-mountain", "paint.systemIcon.mountain", [
    '<path d="m3 20 6-10 4 6 2-3 6 7Z"/>',
    '<path d="m7.5 12.5 1.5 2 1.5-2"/>'
  ]),
  systemIcon("paint-system-castle", "paint.systemIcon.castle", [
    '<path d="M6 3v8M10 5V3M14 5V3M18 3v8M18 5H6M22 11H2"/>',
    '<path d="M22 9v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9"/>',
    '<path d="M15 21v-3a3 3 0 0 0-6 0v3"/>'
  ]),
  systemIcon("paint-system-flag", "paint.systemIcon.flag", [
    '<path d="M5 22V4"/>',
    '<path d="M5 4h11l-2 4 2 4H5"/>'
  ]),
  systemIcon("paint-system-ship", "paint.systemIcon.ship", [
    '<path d="M12 2v13M5 8h14l-7-6Z"/>',
    '<path d="m3 15 2 5h14l2-5Z"/>',
    '<path d="M2 22c2-1 3-1 5 0 2-1 3-1 5 0 2-1 3-1 5 0 2-1 3-1 5 0"/>'
  ]),
  systemIcon("paint-system-camp", "paint.systemIcon.camp", [
    '<path d="m4 20 8-16 8 16Z"/>',
    '<path d="M12 4v16M8 20l4-7 4 7"/>'
  ])
];

export function isSystemPaintIconId(id: string): boolean {
  return id.startsWith("paint-system-");
}

export async function materializeSystemPaintIcon(
  icon: SystemPaintIcon,
  name: string
): Promise<MapAnnotationAsset> {
  const image = await loadImage(icon.dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw new Error(t("error.annotationCanvas", { name }));
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);
  return {
    id: icon.id,
    name,
    mimeType: "image/png",
    dataUrl: canvas.toDataURL("image/png"),
    width: ICON_SIZE,
    height: ICON_SIZE
  };
}

function systemIcon(id: string, labelKey: MessageKey, nodes: readonly string[]): SystemPaintIcon {
  const source = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="0 0 24 24"`,
    ' fill="none" stroke="#111827" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">',
    ...nodes,
    "</svg>"
  ].join("");
  return {
    id,
    labelKey,
    dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
  };
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(t("error.annotationDecode")));
    image.src = source;
  });
}
