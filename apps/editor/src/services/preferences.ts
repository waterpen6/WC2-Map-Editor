import { ref, watch } from "vue";
import { isLocale, setLocale, t, type Locale } from "@wc2/i18n";

export type ColorTheme = "dark" | "light";

const THEME_KEY = "wc2-map-editor.theme";
const LOCALE_KEY = "wc2-map-editor.locale";

function preferredTheme(): ColorTheme {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return "light";
}

function preferredLocale(): Locale {
  const saved = localStorage.getItem(LOCALE_KEY);
  if (isLocale(saved)) return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

export const colorTheme = ref<ColorTheme>(preferredTheme());
export const interfaceLocale = ref<Locale>(preferredLocale());

function applyTheme(value: ColorTheme): void {
  document.documentElement.dataset.theme = value;
  document.documentElement.style.colorScheme = value;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", value === "light" ? "#f1f2f2" : "#101411");
  window.wc2Desktop?.setNativeTheme?.(value);
  localStorage.setItem(THEME_KEY, value);
}

function applyLocale(value: Locale): void {
  document.documentElement.lang = value;
  localStorage.setItem(LOCALE_KEY, value);
  setLocale(value);
  document.title = t("app.officialName");
}

export function initializePreferences(): void {
  applyTheme(colorTheme.value);
  applyLocale(interfaceLocale.value);
}

watch(colorTheme, applyTheme);
watch(interfaceLocale, applyLocale);
