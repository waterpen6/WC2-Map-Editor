import { shallowRef } from "vue";

export interface NamedPreset {
  name: string;
}

export function usePresetLibrary<Preset extends NamedPreset>(
  storageKey: string,
  parse: (value: unknown) => Preset
) {
  const presets = shallowRef<Preset[]>(load());

  function load(): Preset[] {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? "[]") as unknown;
      if (!Array.isArray(value)) return [];
      return value.slice(0, 64).map(parse);
    } catch {
      return [];
    }
  }

  function persist(next: Preset[]): void {
    presets.value = next;
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      
    }
  }

  function save(preset: Preset): void {
    const normalizedName = preset.name.trim().toLocaleLowerCase();
    const next = presets.value.filter((item) => item.name.trim().toLocaleLowerCase() !== normalizedName);
    persist([...next, preset].slice(-64));
  }

  function remove(name: string): void {
    persist(presets.value.filter((preset) => preset.name !== name));
  }

  function find(name: string): Preset | undefined {
    return presets.value.find((preset) => preset.name === name);
  }

  return { presets, save, remove, find };
}
