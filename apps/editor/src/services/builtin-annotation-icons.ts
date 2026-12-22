import type { MapAnnotationAsset } from "@wc2/domain";

let icons: readonly MapAnnotationAsset[] | undefined;

export function builtinAnnotationIcons(): readonly MapAnnotationAsset[] {
  if (icons) return icons;
  const names = ["普通城市·空心圆", "大城市·圆点", "首都·五角星"];
  icons = names.map((name, index) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法准备内置图标，请重新打开图标面板。");
    context.scale(3, 3);
    context.strokeStyle = context.fillStyle = "#302c25";
    context.lineWidth = 3;
    context.beginPath();
    context.arc(16, 16, 12, 0, Math.PI * 2);
    context.stroke();
    if (index === 1) {
      context.beginPath();
      context.arc(16, 16, 5.5, 0, Math.PI * 2);
      context.fill();
    } else if (index === 2) {
      context.beginPath();
      for (let point = 0; point < 10; point++) {
        const angle = -Math.PI / 2 + point * Math.PI / 5;
        const radius = point % 2 === 0 ? 10 : 4.2;
        const x = 16 + Math.cos(angle) * radius, y = 16 + Math.sin(angle) * radius;
        if (point === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();
      context.fill();
    }
    
    return { id: `wc2-builtin-city-v1-${index}`, name, mimeType: "image/png",
      width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL("image/png") };
  });
  return icons;
}
