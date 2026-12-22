import { readonly } from "vue";
import { colorTheme, interfaceLocale } from "@/services/preferences";

export function usePreferences() {
  const toggleTheme = (): void => {
    colorTheme.value = colorTheme.value === "dark" ? "light" : "dark";
  };
  const toggleLocale = (): void => {
    interfaceLocale.value = interfaceLocale.value === "zh-CN" ? "en-US" : "zh-CN";
  };
  return {
    theme: readonly(colorTheme),
    locale: readonly(interfaceLocale),
    toggleTheme,
    toggleLocale
  };
}
