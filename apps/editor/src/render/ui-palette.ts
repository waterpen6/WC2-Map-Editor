export type UiTheme = "dark" | "light";

export interface UiRenderPalette {
  outlineDark: string;
  outlineLight: string;
  accent: string;
  accentStrong: string;
  accentSoft: string;
  selectionFill: string;
  selectionStroke: string;
  handleFill: string;
  handleStroke: string;
  snapFill: string;
  snapInner: string;
  snapStroke: string;
  snapCenter: string;
  paintSnapLine: string;
  paintSnapFill: string;
  paintSnapStroke: string;
  boundaryHighlight: string;
  boundaryHighlightOutline: string;
  cursorEyedropperFill: string;
  cursorEyedropperStroke: string;
  cursorLandFill: string;
  cursorSeaFill: string;
  cursorEraseFill: string;
  cursorOutline: string;
  cursorHardness: string;
  cursorCrosshair: string;
  areaId: string;
  areaIdSelected: string;
  areaIdStroke: string;
  economyActive: string;
  economyText: string;
  economyMuted: string;
  economyTax: string;
  economyIndustry: string;
  economyOutline: string;
  mapFrame: string;
}

const LIGHT_PALETTE: UiRenderPalette = Object.freeze({
  outlineDark: "rgba(17, 21, 19, 0.9)",
  outlineLight: "rgba(255, 255, 255, 0.98)",
  accent: "#a7e600",
  accentStrong: "#8dc600",
  accentSoft: "rgba(167, 230, 0, 0.16)",
  selectionFill: "rgba(167, 230, 0, 0.16)",
  selectionStroke: "rgba(128, 170, 0, 0.96)",
  handleFill: "rgba(255, 255, 255, 1)",
  handleStroke: "rgba(98, 134, 0, 1)",
  snapFill: "rgba(17, 21, 19, 0.92)",
  snapInner: "rgba(167, 230, 0, 1)",
  snapStroke: "rgba(255, 255, 255, 0.98)",
  snapCenter: "rgba(98, 134, 0, 1)",
  paintSnapLine: "rgba(128, 170, 0, 0.72)",
  paintSnapFill: "rgba(17, 21, 19, 0.78)",
  paintSnapStroke: "rgba(128, 170, 0, 0.96)",
  boundaryHighlight: "rgba(167, 230, 0, 0.98)",
  boundaryHighlightOutline: "rgba(17, 21, 19, 0.94)",
  cursorEyedropperFill: "rgba(167, 230, 0, 1)",
  cursorEyedropperStroke: "rgba(17, 21, 19, 0.98)",
  cursorLandFill: "rgba(167, 230, 0, 0.24)",
  cursorSeaFill: "rgba(95, 107, 101, 0.22)",
  cursorEraseFill: "rgba(217, 74, 67, 0.2)",
  cursorOutline: "rgba(17, 21, 19, 0.82)",
  cursorHardness: "rgba(255, 255, 255, 0.9)",
  cursorCrosshair: "rgba(17, 21, 19, 0.9)",
  areaId: "#f7f8f8",
  areaIdSelected: "#a7e600",
  areaIdStroke: "rgba(17, 21, 19, 0.96)",
  economyActive: "#4e6c00",
  economyText: "#111513",
  economyMuted: "#34403a",
  economyTax: "#4e6c00",
  economyIndustry: "#4e6c00",
  economyOutline: "rgba(255, 255, 255, 0.96)",
  mapFrame: "rgba(17, 21, 19, 0.34)"
});

const DARK_PALETTE: UiRenderPalette = Object.freeze({
  outlineDark: "rgba(16, 20, 17, 0.94)",
  outlineLight: "rgba(242, 245, 237, 0.98)",
  accent: "#a7e600",
  accentStrong: "#c0f33b",
  accentSoft: "rgba(167, 230, 0, 0.2)",
  selectionFill: "rgba(167, 230, 0, 0.2)",
  selectionStroke: "rgba(199, 240, 82, 0.98)",
  handleFill: "rgba(242, 245, 237, 1)",
  handleStroke: "rgba(167, 230, 0, 1)",
  snapFill: "rgba(16, 20, 17, 0.94)",
  snapInner: "rgba(192, 243, 59, 1)",
  snapStroke: "rgba(242, 245, 237, 0.98)",
  snapCenter: "rgba(167, 230, 0, 1)",
  paintSnapLine: "rgba(199, 240, 82, 0.74)",
  paintSnapFill: "rgba(16, 20, 17, 0.8)",
  paintSnapStroke: "rgba(199, 240, 82, 0.96)",
  boundaryHighlight: "rgba(192, 243, 59, 0.98)",
  boundaryHighlightOutline: "rgba(16, 20, 17, 0.96)",
  cursorEyedropperFill: "rgba(192, 243, 59, 1)",
  cursorEyedropperStroke: "rgba(242, 245, 237, 0.98)",
  cursorLandFill: "rgba(167, 230, 0, 0.25)",
  cursorSeaFill: "rgba(153, 165, 156, 0.24)",
  cursorEraseFill: "rgba(240, 106, 95, 0.22)",
  cursorOutline: "rgba(16, 20, 17, 0.86)",
  cursorHardness: "rgba(242, 245, 237, 0.78)",
  cursorCrosshair: "rgba(242, 245, 237, 0.92)",
  areaId: "#f2f5ed",
  areaIdSelected: "#c0f33b",
  areaIdStroke: "rgba(16, 20, 17, 0.96)",
  economyActive: "#d3f34a",
  economyText: "#f2f5ed",
  economyMuted: "#d0d8d0",
  economyTax: "#c7f052",
  economyIndustry: "#c7f052",
  economyOutline: "rgba(16, 20, 17, 0.96)",
  mapFrame: "rgba(216, 228, 216, 0.28)"
});

export const UI_RENDER_PALETTES: Readonly<Record<UiTheme, UiRenderPalette>> = Object.freeze({
  light: LIGHT_PALETTE,
  dark: DARK_PALETTE
});

export function uiRenderPalette(theme: UiTheme): UiRenderPalette {
  return UI_RENDER_PALETTES[theme];
}

export function currentUiRenderTheme(): UiTheme {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "dark"
    ? "dark"
    : "light";
}

export function currentUiRenderPalette(): UiRenderPalette {
  return uiRenderPalette(currentUiRenderTheme());
}
