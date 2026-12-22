import { computed, ref } from "vue";

interface LocalFontData {
  family: string;
}

type LocalFontWindow = Window & {
  queryLocalFonts?: () => Promise<readonly LocalFontData[]>;
};

export function useLocalFonts() {
  const families = ref<string[]>([]);
  const loading = ref(false);
  const supported = computed(() => typeof (window as LocalFontWindow).queryLocalFonts === "function");

  async function load(): Promise<string[]> {
    const query = (window as LocalFontWindow).queryLocalFonts;
    if (!query) return [];
    loading.value = true;
    try {
      const fonts = await query.call(window);
      families.value = [...new Set(fonts.map((font) => font.family.trim()).filter(Boolean))]
        .sort((left, right) => left.localeCompare(right));
      return families.value;
    } finally {
      loading.value = false;
    }
  }

  return { families, loading, supported, load };
}
