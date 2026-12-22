import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

function manualChunk(id: string): string | undefined {
  const normalized = id.replaceAll("\\", "/");
  if (normalized.includes("/node_modules/jszip/")) return "vendor-archive";
  if (normalized.includes("/node_modules/@lucide/vue/")) return "vendor-icons";
  if (
    normalized.includes("/node_modules/vue/")
    || normalized.includes("/node_modules/@vue/")
    || normalized.includes("/node_modules/pinia/")
  ) return "vendor-vue";
  if (normalized.includes("/packages/runtime-assets/")) return "wc2-runtime";
  if (
    normalized.includes("/packages/project/")
    || normalized.includes("/packages/native-import/")
    || normalized.includes("/packages/asset-pack/")
  ) return "wc2-project-io";
  if (
    normalized.includes("/packages/i18n/")
    || normalized.includes("/packages/domain/")
    || normalized.includes("/packages/validation/")
    || normalized.includes("/packages/render-primitives/")
    || normalized.includes("/packages/wc2-codec/")
  ) return "wc2-core";
  if (normalized.includes("/apps/editor/src/render/")) return "editor-render";
  return undefined;
}

export default defineConfig({
  plugins: [vue()],
  base: "./",
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url))
    }
  },
  optimizeDeps: {
    include: ["fast-png"]
  },
  worker: {
    rollupOptions: {
      output: { inlineDynamicImports: true }
    }
  },
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        editor: fileURLToPath(new URL('./index.html', import.meta.url)),
        export: fileURLToPath(new URL('./export.html', import.meta.url))
      },
      output: {
        manualChunks: manualChunk
      }
    }
  },
  server: {
    strictPort: true
  }
});
