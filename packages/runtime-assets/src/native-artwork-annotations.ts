import { nativeVisualTransform, nativeVisualObjectChanges, type MapDocument, type NativeVisualSource } from "@wc2/domain";

export function transformNativeAnnotationXml(data: Uint8Array, source: NativeVisualSource, map: MapDocument): Uint8Array {
  const changed = nativeVisualObjectChanges(map).annotations;
  if (!source.canvasBounds && !changed.size && source.mapId === map.mapId && source.width === map.width && source.height === map.height) return data;
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(data);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("原图标注 XML 包含不支持的声明");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror") || document.documentElement.tagName !== "mapAnnotations") {
    throw new Error("原图标注 XML 格式无法安全转换，请保留原工程。");
  }
  const { scaleX: sx, scaleY: sy, offsetX: ox, offsetY: oy } = nativeVisualTransform(map);
  for (const asset of document.querySelectorAll("asset[file]")) {
    asset.setAttribute("file", asset.getAttribute("file")!.replace(`mapicon-m${source.mapId}-`, `mapicon-m${map.mapId}-`));
  }
  const number = (node: Element, name: string, fallback?: number): number => {
    const text = node.getAttribute(name), value = text === null ? fallback : Number(text);
    if (value === undefined || !Number.isFinite(value)) throw new Error(`原图标注 ${name} 属性无效`);
    return value;
  };
  for (const node of document.querySelectorAll("annotation")) {
    
    
    if (changed.has(node.getAttribute("id") ?? "")) { node.remove(); continue; }
    const rotation = number(node, "rotation", 0) * Math.PI / 180;
    const c = Math.cos(rotation), s = Math.sin(rotation);
    if (Math.abs((sx * sx - sy * sy) * c * s) > 1e-8) {
      throw new Error("原生标注不支持此非等比例旋转变换，请保持地图宽高比例；原工程数据已保留。");
    }
    node.setAttribute("x", String(number(node, "x") * sx + ox));
    node.setAttribute("y", String(number(node, "y") * sy + oy));
    node.setAttribute("scaleX", String(number(node, "scaleX", 1) * Math.hypot(sx * c, sy * s)));
    node.setAttribute("scaleY", String(number(node, "scaleY", 1) * Math.hypot(sx * s, sy * c)));
    node.setAttribute("rotation", String(Math.atan2(sy * s, sx * c) * 180 / Math.PI));
  }
  return new TextEncoder().encode(new XMLSerializer().serializeToString(document));
}
